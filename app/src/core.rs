//! Page commands, the song queue and the worker that separates one song at a
//! time. Windows dialogs come through `Host`, so this runs in Linux tests
//! with the real ffmpeg and the real model.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use crate::analysis;
use crate::audio::{self, MashOpts, MixOpts, Quality, Tags};
use crate::engine::{self, Model, SR};

pub type Notify = Arc<dyn Fn(Value) + Send + Sync>;

pub trait Host: Send {
    fn pick_files(&self, start: &Path) -> Vec<PathBuf>;
    fn pick_folder(&self, start: &Path) -> Option<PathBuf>;
    fn show_file(&self, p: &Path);
    fn open_folder(&self, p: &Path);
    fn music_dir(&self) -> PathBuf;
    fn look_window(&self, _resolved: &Value) {}
    /// Flash the taskbar button: the queue is done.
    fn attention(&self) {}
}

/// Where the engine's files are: ONNX Runtime beside the exe, models in engine\.
#[derive(Clone)]
pub struct Paths {
    pub tools: PathBuf,
    pub runtime: PathBuf,
    pub models: PathBuf,
    pub data: PathBuf,
}

pub const PEAKS: usize = 800;

/// Shown order and names. "other" is whatever is left once the rest is out.
const LABELS: &[(&str, &str)] = &[("vocals", "Vocals"), ("drums", "Drums"), ("bass", "Bass"), ("guitar", "Guitar"), ("piano", "Piano"), ("other", "Other")];

/// Ready-made mixes saved beside the parts: (setting, name, the part left out).
const EXTRAS: &[(&str, &str, &str)] = &[("instrumental", "Instrumental", "vocals"), ("drumless", "No drums", "drums"), ("bassless", "No bass", "bass")];

/// Every setting, what it may be, and what it starts as.
fn defaults() -> Value {
    json!({
        "six": false, "quality": "normal", "format": "wav", "wavBits": 16, "mp3Rate": 320,
        "parts": {"vocals": true, "drums": true, "bass": true, "guitar": true, "piano": true, "other": true},
        "extras": {"instrumental": true, "drumless": false, "bassless": false},
        "where": "folder", "subfolder": true, "naming": "after", "analyse": true,
        "gpu": false, "cores": "all", "awake": true, "sound": true, "wave": "solid", "meters": true
    })
}

fn allowed(k: &str, v: &Value) -> Result<bool, String> {
    let one_of = |opts: &[&str]| v.as_str().map(|x| opts.contains(&x)).unwrap_or(false);
    let flags = |keys: &[&str]| v.as_object().map(|o| o.len() == keys.len() && keys.iter().all(|k| o.get(*k).map(|x| x.is_boolean()).unwrap_or(false))).unwrap_or(false);
    Ok(match k {
        "six" | "subfolder" | "analyse" | "gpu" | "awake" | "sound" | "meters" => v.is_boolean(),
        "quality" => one_of(&["fast", "normal", "best"]),
        "format" => one_of(FORMATS),
        "wavBits" => matches!(v.as_u64(), Some(16) | Some(24) | Some(32)),
        "mp3Rate" => matches!(v.as_u64(), Some(192) | Some(256) | Some(320)),
        "parts" => flags(&["vocals", "drums", "bass", "guitar", "piano", "other"]),
        "extras" => flags(&["instrumental", "drumless", "bassless"]),
        "where" => one_of(&["folder", "beside"]),
        "naming" => one_of(&["after", "before"]),
        "cores" => one_of(&["all", "half"]),
        "wave" => one_of(&["solid", "bars", "mirror"]),
        _ => return Err("That setting can't be changed.".into()),
    })
}

fn quality_of(v: &Value) -> Quality {
    Quality { bits: v["wavBits"].as_u64().unwrap_or(16) as u32, kbps: v["mp3Rate"].as_u64().unwrap_or(320) as u32 }
}

fn file_name(naming: &str, title: &str, label: &str, ext: &str) -> String {
    if naming == "before" { format!("{label} - {title}.{ext}") } else { format!("{title} ({label}).{ext}") }
}

pub struct State {
    pub jobs: Vec<Value>,
    cancel: HashMap<String, Arc<AtomicBool>>,
    quit: bool,
}

/// Set when the page's own process died and the window loaded the page again; the page says so once.
pub static RECOVERED: AtomicBool = AtomicBool::new(false);

pub struct Shared {
    pub state: Mutex<State>,
    wake: Condvar,
    paths: Paths,
    notify: Notify,
    cfg: Mutex<Value>,
}

pub struct Core {
    host: Box<dyn Host>,
    pub shared: Arc<Shared>,
}

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string()
}

fn new_id() -> String {
    static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let t = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    format!("{t:x}{:03x}", N.fetch_add(1, Ordering::Relaxed) & 0xfff)
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

impl Shared {
    fn save_cfg(&self) {
        let tmp = self.paths.data.join("settings.json.tmp");
        if std::fs::write(&tmp, serde_json::to_vec_pretty(&*self.cfg.lock().unwrap_or_else(|e| e.into_inner())).unwrap()).is_ok() {
            let _ = std::fs::rename(&tmp, self.paths.data.join("settings.json"));
        }
    }

    /// Finished songs are remembered; the queue is not.
    fn save_jobs(&self, st: &State) {
        let done: Vec<&Value> = st.jobs.iter().filter(|j| j["status"] == "done").collect();
        let tmp = self.paths.data.join("songs.json.tmp");
        if std::fs::write(&tmp, serde_json::to_vec(&done).unwrap()).is_ok() {
            let _ = std::fs::rename(&tmp, self.paths.data.join("songs.json"));
        }
    }

    pub(crate) fn update(&self, id: &str, f: impl FnOnce(&mut Value)) {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(j) = st.jobs.iter_mut().find(|j| j["id"] == id) {
            f(j);
            let mut light = j.clone();
            // Waveforms travel once, with the finished song.
            if light["status"] != "done" {
                light.as_object_mut().unwrap().remove("peaks");
            }
            drop(st);
            (self.notify)(json!({"type": "job", "job": light}));
        }
    }

    /// The path of a finished song's part or extra, for the player.
    pub fn file_of(&self, id: &str, n: usize) -> Option<PathBuf> {
        let st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let j = st.jobs.iter().find(|j| j["id"] == id && j["status"] == "done")?;
        let f = j["stems"].get(n)?["file"].as_str()?;
        Some(PathBuf::from(s(j, "dir")).join(f))
    }

    /// Where a mashup preview is rendered (one at a time, numbered so the page never plays a stale one).
    pub fn preview_path(&self, n: u64) -> PathBuf {
        self.paths.data.join("work").join(format!("preview-{n}.wav"))
    }

    /// A warped chunk made for the Remix (letters, digits and dashes only).
    pub fn remix_sample(&self, hash: &str) -> Option<PathBuf> {
        if hash.is_empty() || hash.len() > 120 || !hash.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return None;
        }
        Some(self.paths.data.join("work").join("remix").join(format!("{hash}.wav")))
    }

    /// One part of a song fitted to the mashup's tempo and key, made once and
    /// kept until the app closes. Safe to call from any thread, and for
    /// several parts at once.
    pub fn mash_warp(&self, a: &Value) -> Result<Value, String> {
        let (id, part) = (s(a, "id"), s(a, "part"));
        let (rate, semis) = (a["rate"].as_f64().unwrap_or(0.0), a["semitones"].as_i64().unwrap_or(0));
        if !(0.5..=2.0).contains(&rate) {
            return Err("Those two tempos are too far apart to meet.".into());
        }
        if !(-12..=12).contains(&semis) {
            return Err("The key can move up to 12 semitones up or down.".into());
        }
        let file = {
            let st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let j = st.jobs.iter().find(|j| j["id"] == id.as_str() && j["status"] == "done").ok_or("One of those songs isn't on the list any more.")?;
            let dir = PathBuf::from(s(j, "dir"));
            let stem = j["stems"].as_array().and_then(|v| v.iter().find(|x| x["key"] == part.as_str())).map(|x| s(x, "file"));
            let extra = if part == "instrumental" { j["extras"].as_array().and_then(|v| v.iter().find(|x| x["label"] == "Instrumental")).map(|x| s(x, "file")) } else { None };
            dir.join(stem.or(extra).ok_or("That part of the song wasn't saved.")?)
        };
        if !file.is_file() {
            return Err(format!("{} has been moved or deleted.", file.display()));
        }
        let hash = format!("mw-{id}-{part}-{}-{}", (rate * 100000.0).round() as i64, semis).replace("--", "-m");
        let out = self.remix_sample(&hash).ok_or("That part can't be made.")?;
        if !out.is_file() {
            std::fs::create_dir_all(out.parent().unwrap()).map_err(|e| e.to_string())?;
            // Two requests for the same part: the second waits for the first.
            static BUSY: Mutex<Vec<String>> = Mutex::new(Vec::new());
            loop {
                let mut b = BUSY.lock().unwrap_or_else(|e| e.into_inner());
                if !b.contains(&hash) { b.push(hash.clone()); break; }
                drop(b);
                std::thread::sleep(std::time::Duration::from_millis(60));
            }
            let r = if out.is_file() { Ok(()) } else { audio::warp_whole(&self.paths.tools, &file, rate, semis as f64, &out) };
            BUSY.lock().unwrap_or_else(|e| e.into_inner()).retain(|h| h != &hash);
            r?;
        }
        Ok(json!({"hash": hash}))
    }

    /// The remix or mashup as the page rendered it (a WAV), saved as the chosen file type in <folder>\Remixes or <folder>\Mashups.
    pub fn save_remix(&self, name: &str, bpm: Option<f64>, key: &str, wav: &[u8], mashup: bool) -> Result<Value, String> {
        if wav.len() < 1000 || &wav[..4] != b"RIFF" {
            return Err("It didn't render. Try again.".into());
        }
        let cfg = self.cfg.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let fmt = s(&cfg, "format");
        let dir = PathBuf::from(s(&cfg, "folder")).join(if mashup { "Mashups" } else { "Remixes" });
        std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't make the folder {}: {e}", dir.display()))?;
        let name = audio::safe_name(name);
        let work = self.paths.data.join("work");
        std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
        let tmp = work.join("remix-render.wav");
        std::fs::write(&tmp, wav).map_err(|e| format!("Ran out of room while saving: {e}"))?;
        let out = dir.join(format!("{name}.{}", audio::ext(&fmt)?));
        let r = audio::transcode(&self.paths.tools, &tmp, &out, &fmt, quality_of(&cfg), &Tags { title: &name, bpm, key }, audio::Finish::default());
        let _ = std::fs::remove_file(&tmp);
        r?;
        Ok(json!({"path": out.display().to_string(), "name": out.file_name().unwrap().to_string_lossy(), "bytes": std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0)}))
    }

    /// A take recorded in the mixer (a WAV from the page), saved as an MP3
    /// beside the song's other files and listed with them.
    pub fn save_recording(&self, id: &str, kind: &str, finish: audio::Finish, wav: &[u8]) -> Result<Value, String> {
        let kind = match kind { "New beat" => "New beat", "Mix" => "Mix", _ => "Recording" };
        if wav.len() < 1000 || &wav[..4] != b"RIFF" {
            return Err("Nothing was recorded. Try again.".into());
        }
        let cfg = self.cfg.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let (dir, title, naming, bpm, key, taken) = {
            let st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let j = st.jobs.iter().find(|j| j["id"] == id && j["status"] == "done").ok_or("That song isn't on the list any more.")?;
            let taken: Vec<String> = j["extras"].as_array().map(|v| v.iter().map(|x| s(x, "label")).collect()).unwrap_or_default();
            (PathBuf::from(s(j, "dir")), s(j, "title"), s(j, "naming"), j["bpm"].as_f64(), s(j, "key"), taken)
        };
        // Recording 1, Recording 2...: the first number not on the list and not on disk.
        let (label, out) = (1..10000)
            .map(|n| { let l = format!("{kind} {n}"); let o = dir.join(file_name(&naming, &title, &l, "mp3")); (l, o) })
            .find(|(l, o)| !taken.contains(l) && !o.exists())
            .ok_or("There are too many recordings of this song. Delete some.")?;
        let work = self.paths.data.join("work");
        std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
        let tmp = work.join("recording.wav");
        std::fs::write(&tmp, wav).map_err(|e| format!("Ran out of room while saving: {e}"))?;
        let r = audio::transcode(&self.paths.tools, &tmp, &out, "mp3", quality_of(&cfg), &Tags { title: &format!("{title} ({label})"), bpm, key: &key }, finish);
        let _ = std::fs::remove_file(&tmp);
        r?;
        let file = out.file_name().unwrap().to_string_lossy().to_string();
        self.update(id, |j| {
            let mut ex = j["extras"].as_array().cloned().unwrap_or_default();
            ex.push(json!({"label": label, "file": file}));
            j["extras"] = json!(ex);
        });
        let st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        self.save_jobs(&st);
        Ok(json!({"path": out.display().to_string(), "name": file, "label": label}))
    }

    pub fn shutdown(&self) {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        st.quit = true;
        for c in st.cancel.values() {
            c.store(true, Ordering::Relaxed);
        }
        self.wake.notify_all();
    }
}

const FORMATS: &[&str] = &["wav", "flac", "mp3"];

impl Core {
    pub fn new(host: Box<dyn Host>, paths: Paths, notify: Notify) -> Core {
        let _ = std::fs::create_dir_all(&paths.data);
        let mut cfg = std::fs::read(paths.data.join("settings.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).filter(|v| v.is_object()).unwrap_or(json!({}));
        // 1.0 kept the instrumental as its own switch.
        if let Some(old) = cfg.get("instrumental").and_then(|x| x.as_bool()) {
            if cfg.get("extras").is_none() {
                cfg["extras"] = json!({"instrumental": old, "drumless": false, "bassless": false});
            }
            cfg.as_object_mut().unwrap().remove("instrumental");
        }
        for (k, v) in defaults().as_object().unwrap() {
            if cfg.get(k).map(|x| !allowed(k, x).unwrap_or(false)).unwrap_or(true) {
                cfg[k] = v.clone();
            }
        }
        if s(&cfg, "folder").is_empty() {
            cfg["folder"] = json!(host.music_dir().join("FusionStems").display().to_string());
        }
        // Songs separated before, if their files are still there.
        let mut jobs: Vec<Value> = std::fs::read(paths.data.join("songs.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        jobs.retain(|j| {
            let there = |k: &str| j[k].as_array().map(|a| a.iter().all(|x| Path::new(&s(j, "dir")).join(s(x, "file")).is_file())).unwrap_or(false);
            let any = j["stems"].as_array().map(|a| !a.is_empty()).unwrap_or(false) || j["extras"].as_array().map(|a| !a.is_empty()).unwrap_or(false);
            j["status"] == "done" && any && there("stems")
        });
        // Leftovers from a run that was closed mid-song.
        let _ = std::fs::remove_dir_all(paths.data.join("work"));
        let shared = Arc::new(Shared { state: Mutex::new(State { jobs, cancel: HashMap::new(), quit: false }), wake: Condvar::new(), paths, notify, cfg: Mutex::new(cfg) });
        let w = shared.clone();
        std::thread::Builder::new().name("separate".into()).spawn(move || worker(w)).expect("worker thread");
        Core { host, shared }
    }

    fn missing(&self) -> Vec<String> {
        let p = &self.shared.paths;
        let mut m = Vec::new();
        for n in ["ffmpeg"] {
            if !p.tools.join(audio::exe(n)).is_file() {
                m.push(format!("tools\\{}", audio::exe(n)));
            }
        }
        if !p.runtime.is_file() {
            m.push(p.runtime.file_name().map(|x| x.to_string_lossy().to_string()).unwrap_or_default());
        }
        for n in ["htdemucs.onnx", "htdemucs_6s.onnx"] {
            if !p.models.join(n).is_file() {
                m.push(format!("engine\\{n}"));
            }
        }
        m
    }

    fn jobs(&self) -> Value {
        json!(self.shared.state.lock().unwrap_or_else(|e| e.into_inner()).jobs)
    }

    /// Songs from files and folders (folders are looked through, two levels).
    fn add(&self, paths: Vec<PathBuf>) -> Result<Value, String> {
        let mut files = Vec::new();
        let mut skipped = 0usize;
        let mut walk = vec![];
        for p in paths {
            if p.is_dir() {
                walk.push((p, 0));
            } else if audio::is_audio(&p) && p.is_file() {
                files.push(p);
            } else {
                skipped += 1;
            }
        }
        while let Some((d, depth)) = walk.pop() {
            let Ok(rd) = std::fs::read_dir(&d) else { continue };
            let mut inside: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
            inside.sort();
            for p in inside {
                if p.is_dir() {
                    if depth < 2 {
                        walk.push((p, depth + 1));
                    }
                } else if audio::is_audio(&p) {
                    files.push(p);
                }
            }
        }
        let cfg = self.shared.cfg.lock().unwrap_or_else(|e| e.into_inner()).clone();
        self.queue(files, &cfg, skipped)
    }

    /// Nothing ticked means nothing would be written.
    fn saves_something(cfg: &Value) -> bool {
        let six = cfg["six"].as_bool().unwrap_or(false);
        let keys = if six { engine::SIX } else { engine::FOUR };
        keys.iter().any(|k| cfg["parts"][*k].as_bool().unwrap_or(false)) || EXTRAS.iter().any(|(k, _, _)| cfg["extras"][*k].as_bool().unwrap_or(false))
    }

    fn queue(&self, files: Vec<PathBuf>, cfg: &Value, skipped: usize) -> Result<Value, String> {
        if !Self::saves_something(cfg) {
            return Err("Nothing is ticked under What to save. Tick at least one part or mix.".into());
        }
        let mut st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
        let mut added = 0usize;
        let mut already = 0usize;
        for f in files.into_iter().take(200) {
            let src = f.display().to_string();
            if st.jobs.iter().any(|j| j["src"] == src.as_str() && (j["status"] == "queued" || j["status"] == "working")) {
                already += 1;
                continue;
            }
            let title = audio::safe_name(&f.file_stem().map(|x| x.to_string_lossy().to_string()).unwrap_or_default());
            let base = if cfg["where"] == "beside" { f.parent().map(|d| d.to_path_buf()).unwrap_or_default() } else { PathBuf::from(s(cfg, "folder")) };
            let dir = if cfg["subfolder"].as_bool().unwrap_or(true) { base.join(&title) } else { base };
            let job = json!({"id": new_id(), "src": src, "title": title, "dir": dir.display().to_string(), "six": cfg["six"], "format": cfg["format"],
                "quality": cfg["quality"], "wavBits": cfg["wavBits"], "mp3Rate": cfg["mp3Rate"], "wantParts": cfg["parts"], "wantExtras": cfg["extras"], "naming": cfg["naming"], "analyse": cfg["analyse"],
                "status": "queued", "step": "", "done": 0, "total": 0, "eta": Value::Null, "added": now()});
            // Newest first, but queued songs keep the order they were added in.
            let at = st.jobs.iter().position(|j| j["status"] != "queued" && j["status"] != "working").unwrap_or(st.jobs.len());
            st.jobs.insert(at, job);
            added += 1;
        }
        self.shared.wake.notify_all();
        Ok(json!({"jobs": st.jobs, "added": added, "skipped": skipped, "already": already}))
    }

    /// One song's vocals over another song's beat. The page sends the tempos
    /// (it shows them and lets them be corrected); this works out the speed
    /// of each side and where the vocals must start so the bars line up.
    fn mash(&self, a: &Value) -> Result<Value, String> {
        let num = |k: &str, d: f64| a[k].as_f64().unwrap_or(d);
        let (bpm_a, bpm_b, target) = (num("bpmA", 0.0), num("bpmB", 0.0), num("target", 0.0));
        for v in [bpm_a, bpm_b, target] {
            if !(40.0..=240.0).contains(&v) {
                return Err("Each tempo needs to be between 40 and 240 BPM.".into());
            }
        }
        let (vocal_rate, beat_rate) = (target / bpm_a, target / bpm_b);
        let (vocals, beat, grid_a, grid_b, title_a, title_b) = {
            let st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
            let find = |id: &str| st.jobs.iter().find(|j| j["id"] == id && j["status"] == "done").ok_or("One of those songs isn't on the list any more.");
            let (ja, jb) = (find(&s(a, "a"))?, find(&s(a, "b"))?);
            let dir_a = PathBuf::from(s(ja, "dir"));
            let dir_b = PathBuf::from(s(jb, "dir"));
            let vocals = ja["stems"].as_array().and_then(|x| x.iter().find(|x| x["key"] == "vocals")).map(|x| dir_a.join(s(x, "file"))).ok_or("That song's vocals weren't saved. Tick Vocals under What to save and split it again.")?;
            let want: Vec<String> = a["parts"].as_array().map(|x| x.iter().filter_map(|v| v.as_str().map(String::from)).collect()).unwrap_or_default();
            let mut beat: Vec<PathBuf> = jb["stems"].as_array().map(|x| x.iter().filter(|x| x["key"] != "vocals" && (want.is_empty() || want.iter().any(|w| x["key"] == w.as_str()))).map(|x| dir_b.join(s(x, "file"))).collect()).unwrap_or_default();
            if beat.is_empty() && want.is_empty() {
                // Only the ready-made instrumental was kept for that song.
                beat = jb["extras"].as_array().and_then(|x| x.iter().find(|x| x["label"] == "Instrumental")).map(|x| vec![dir_b.join(s(x, "file"))]).unwrap_or_default();
            }
            if beat.is_empty() {
                return Err("That song has no beat parts saved. Tick Drums, Bass and Other (or Instrumental) under What to save and split it again.".into());
            }
            (vocals, beat, a["gridA"].as_f64().or(ja["grid"].as_f64()).unwrap_or(0.0), a["gridB"].as_f64().or(jb["grid"].as_f64()).unwrap_or(0.0), s(ja, "title"), s(jb, "title"))
        };
        for p in beat.iter().chain([&vocals]) {
            if !p.is_file() {
                return Err(format!("{} has been moved or deleted.", p.display()));
            }
        }
        // After stretching, each song's first bar line moves with it. The
        // vocals wait just long enough for their bar lines to fall on the beat's.
        let bar = 240.0 / target;
        let mut delay = (grid_b / beat_rate - grid_a / vocal_rate).rem_euclid(bar);
        if bar - delay < 0.002 {
            delay = 0.0;
        }
        delay += (num("startBar", 1.0).clamp(1.0, 400.0) - 1.0).round() * bar + num("nudgeBeats", 0.0).clamp(-64.0, 64.0) * (60.0 / target) + num("nudgeMs", 0.0).clamp(-2000.0, 2000.0) / 1000.0;
        let o = MashOpts { vocals, beat, vocal_rate, beat_rate, semitones: num("semitones", 0.0), delay, vocal_vol: num("volA", 1.0), beat_vol: num("volB", 1.0) };
        if !(-12.0..=12.0).contains(&o.semitones) {
            return Err("The key can move up to 12 semitones up or down.".into());
        }
        let tools = &self.shared.paths.tools;
        if a["preview"].as_bool().unwrap_or(false) {
            static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
            let n = N.fetch_add(1, Ordering::Relaxed);
            let work = self.shared.paths.data.join("work");
            std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
            if n > 1 {
                let _ = std::fs::remove_file(self.shared.preview_path(n - 1));
            }
            audio::mashup(tools, &o, &self.shared.preview_path(n), "wav", Quality::default(), &Tags { title: "preview", bpm: None, key: "" })?;
            return Ok(json!({"preview": n, "delay": delay}));
        }
        let cfg = self.shared.cfg.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let fmt = s(&cfg, "format");
        let dir = PathBuf::from(s(&cfg, "folder")).join("Mashups");
        std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't make the folder {}: {e}", dir.display()))?;
        let name = match audio::safe_name(&s(a, "name")) {
            _ if s(a, "name").trim().is_empty() => audio::safe_name(&format!("{title_a} vocals x {title_b}")),
            n => n,
        };
        let out = dir.join(format!("{name}.{}", audio::ext(&fmt)?));
        audio::mashup(tools, &o, &out, &fmt, quality_of(&cfg), &Tags { title: &name, bpm: Some(target), key: "" })?;
        Ok(json!({"path": out.display().to_string(), "delay": delay}))
    }

    pub fn handle(&mut self, cmd: &str, a: &Value) -> Result<Value, String> {
        match cmd {
            "init" => Ok(json!({"version": env!("CARGO_PKG_VERSION"), "settings": *self.shared.cfg.lock().unwrap_or_else(|e| e.into_inner()), "jobs": self.jobs(), "missing": self.missing(),
                "maxMinutes": audio::MAX_SECONDS / 60, "recovered": RECOVERED.swap(false, Ordering::SeqCst)})),
            "jobs" => Ok(self.jobs()),
            "add" => {
                let start = self.host.music_dir();
                let picked = self.host.pick_files(&start);
                if picked.is_empty() {
                    return Ok(Value::Null);
                }
                self.add(picked)
            }
            "import_paths" => {
                let paths: Vec<PathBuf> = a["paths"].as_array().map(|x| x.iter().filter_map(|v| v.as_str().map(PathBuf::from)).collect()).unwrap_or_default();
                self.add(paths)
            }
            "set" => {
                let k = s(a, "key");
                let v = a.get("value").cloned().unwrap_or(Value::Null);
                let ok = allowed(&k, &v)?;
                if !ok {
                    return Err("That value isn't allowed.".into());
                }
                self.shared.cfg.lock().unwrap_or_else(|e| e.into_inner())[k.as_str()] = v;
                self.shared.save_cfg();
                Ok(Value::Null)
            }
            "folder" => {
                let start = PathBuf::from(s(&self.shared.cfg.lock().unwrap_or_else(|e| e.into_inner()), "folder"));
                let _ = std::fs::create_dir_all(&start);
                match self.host.pick_folder(&start) {
                    Some(p) => {
                        self.shared.cfg.lock().unwrap_or_else(|e| e.into_inner())["folder"] = json!(p.display().to_string());
                        self.shared.save_cfg();
                        Ok(json!(p.display().to_string()))
                    }
                    None => Ok(Value::Null),
                }
            }
            "stop" => {
                let id = s(a, "id");
                let mut st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(c) = st.cancel.get(&id) {
                    c.store(true, Ordering::Relaxed);
                }
                if let Some(j) = st.jobs.iter_mut().find(|j| j["id"] == id.as_str() && j["status"] == "queued") {
                    j["status"] = json!("stopped");
                }
                Ok(json!(st.jobs))
            }
            "retry" => {
                let id = s(a, "id");
                let mut st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(j) = st.jobs.iter_mut().find(|j| j["id"] == id.as_str() && (j["status"] == "stopped" || j["status"] == "error")) {
                    j["status"] = json!("queued");
                    j["error"] = Value::Null;
                    j["note"] = Value::Null;
                    j["done"] = json!(0);
                }
                self.shared.wake.notify_all();
                Ok(json!(st.jobs))
            }
            "remove" => {
                // Takes it off the list. The files stay where they are.
                let id = s(a, "id");
                let mut st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                st.jobs.retain(|j| !(j["id"] == id.as_str() && j["status"] != "working"));
                self.shared.save_jobs(&st);
                Ok(json!(st.jobs))
            }
            "resplit" => {
                // The same song again with the settings as they are now.
                let id = s(a, "id");
                let src = {
                    let st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                    st.jobs.iter().find(|j| j["id"] == id.as_str()).map(|j| PathBuf::from(s(j, "src"))).ok_or("That song isn't on the list any more.")?
                };
                if !src.is_file() {
                    return Err("The original song has been moved or deleted, so it can't be split again.".into());
                }
                let cfg = self.shared.cfg.lock().unwrap_or_else(|e| e.into_inner()).clone();
                self.queue(vec![src], &cfg, 0)
            }
            "clear" => {
                // Everything that isn't waiting or being worked on. Files stay.
                let mut st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                st.jobs.retain(|j| j["status"] == "queued" || j["status"] == "working");
                self.shared.save_jobs(&st);
                Ok(json!(st.jobs))
            }
            "stop_all" => {
                let mut st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                for c in st.cancel.values() {
                    c.store(true, Ordering::Relaxed);
                }
                for j in st.jobs.iter_mut().filter(|j| j["status"] == "queued") {
                    j["status"] = json!("stopped");
                }
                Ok(json!(st.jobs))
            }
            "attention" => {
                self.host.attention();
                Ok(Value::Null)
            }
            "open_out" => {
                let p = PathBuf::from(s(&self.shared.cfg.lock().unwrap_or_else(|e| e.into_inner()), "folder"));
                let _ = std::fs::create_dir_all(&p);
                self.host.open_folder(&p);
                Ok(Value::Null)
            }
            "show" => {
                let id = s(a, "id");
                let st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                let j = st.jobs.iter().find(|j| j["id"] == id.as_str()).ok_or("That song isn't on the list any more.")?;
                let dir = PathBuf::from(s(j, "dir"));
                let n = a["part"].as_u64().unwrap_or(0) as usize;
                let first = j["stems"].get(n).or_else(|| j["extras"].get(0)).map(|x| dir.join(s(x, "file")));
                drop(st);
                match first {
                    Some(f) if f.is_file() => self.host.show_file(&f),
                    _ if dir.is_dir() => self.host.open_folder(&dir),
                    _ => return Err("That folder has been moved or deleted.".into()),
                }
                Ok(Value::Null)
            }
            "save_mix" => {
                let id = s(a, "id");
                let (dir, title, fmt, q, naming, bpm, key, mut opts) = {
                    let st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                    let j = st.jobs.iter().find(|j| j["id"] == id.as_str() && j["status"] == "done").ok_or("That song isn't on the list any more.")?;
                    let dir = PathBuf::from(s(j, "dir"));
                    let stems = j["stems"].as_array().cloned().unwrap_or_default();
                    let gains = a["gains"].as_array().cloned().unwrap_or_default();
                    if gains.len() != stems.len() {
                        return Err("The volumes don't match the song's parts.".into());
                    }
                    let pans = a["pans"].as_array().cloned().unwrap_or_default();
                    let inputs = stems.iter().enumerate().map(|(i, x)| (dir.join(s(x, "file")), gains[i].as_f64().unwrap_or(0.0).clamp(0.0, 2.0), pans.get(i).and_then(|p| p.as_f64()).unwrap_or(0.0).clamp(-1.0, 1.0))).collect();
                    let fmt = match s(a, "format") {
                        f if f.is_empty() => s(j, "format"),
                        f => f,
                    };
                    (dir, s(j, "title"), fmt, quality_of(j), s(j, "naming"), j["bpm"].as_f64(), s(j, "key"), MixOpts { inputs, tempo: 1.0, semitones: 0.0, range: None, finish: audio::Finish { hiss: a["hiss"].as_u64().unwrap_or(0).min(2) as u8, louder: a["louder"].as_f64().unwrap_or(0.0).clamp(0.0, 12.0) } })
                };
                opts.tempo = a["tempo"].as_f64().unwrap_or(1.0);
                opts.semitones = a["semitones"].as_f64().unwrap_or(0.0);
                if !(0.5..=1.5).contains(&opts.tempo) || !(-12.0..=12.0).contains(&opts.semitones) {
                    return Err("That speed or key change is out of range.".into());
                }
                if let (Some(x), Some(y)) = (a["from"].as_f64(), a["to"].as_f64()) {
                    if !(x >= 0.0 && y - x >= 0.2) {
                        return Err("The loop is too short to save.".into());
                    }
                    opts.range = Some((x, y));
                }
                let name = audio::safe_name(&s(a, "name"));
                if name.is_empty() || s(a, "name").trim().is_empty() {
                    return Err("Give the mix a name.".into());
                }
                let out = dir.join(file_name(&naming, &title, &name, audio::ext(&fmt)?));
                if opts.inputs.iter().any(|(p, _, _)| *p == out) {
                    return Err("That name is one of the song's own parts. Pick another.".into());
                }
                // A key change moves the key, so the old one isn't written.
                let key = if opts.semitones.abs() > 0.001 { String::new() } else { key };
                let down = audio::mix(&self.shared.paths.tools, &opts, &out, &fmt, q, &Tags { title: &format!("{title} ({name})"), bpm, key: &key })?;
                let file = out.file_name().unwrap().to_string_lossy().to_string();
                self.shared.update(&id, |j| {
                    let mut ex = j["extras"].as_array().cloned().unwrap_or_default();
                    ex.retain(|x| x["file"] != file.as_str());
                    ex.push(json!({"label": name, "file": file}));
                    j["extras"] = json!(ex);
                });
                let st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                self.shared.save_jobs(&st);
                drop(st);
                Ok(json!({"path": out.display().to_string(), "turnedDown": down}))
            }
            "analyse" => {
                // Tempo, key and where the bars fall, for a song that has none yet
                // (split before 1.1, or with that option off).
                let id = s(a, "id");
                let (src, fallback) = {
                    let st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                    let j = st.jobs.iter().find(|j| j["id"] == id.as_str() && j["status"] == "done").ok_or("That song isn't on the list any more.")?;
                    let dir = PathBuf::from(s(j, "dir"));
                    let stems = j["stems"].as_array().cloned().unwrap_or_default();
                    let pick = stems.iter().find(|x| x["key"] == "drums").or_else(|| stems.iter().find(|x| x["key"] != "vocals")).or_else(|| stems.first()).map(|x| dir.join(s(x, "file")));
                    (PathBuf::from(s(j, "src")), pick)
                };
                let file = if src.is_file() { src } else { fallback.filter(|p| p.is_file()).ok_or("The song's files have been moved or deleted.")? };
                let mix = audio::decode(&self.shared.paths.tools, &file)?;
                if mix.len() < 2 * 5 * SR {
                    return Err("That song is too short to find a tempo in.".into());
                }
                let r = analysis::analyse(&analysis::mono_half(&mix));
                self.shared.update(&id, |j| {
                    j["bpm"] = json!(r.bpm);
                    j["key"] = json!(r.key);
                    j["camelot"] = json!(r.camelot);
                    j["grid"] = json!(r.grid);
                    j["energy"] = json!(r.energy);
                    j["drift"] = json!(r.drift_ms);
                    j["beatmap"] = json!(r.map);
                });
                let st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                self.shared.save_jobs(&st);
                Ok(json!({"bpm": r.bpm, "key": r.key, "camelot": r.camelot, "grid": r.grid, "drift": r.drift_ms, "energy": r.energy}))
            }
            "mash" => self.mash(a),
            "mash_warp" => self.shared.mash_warp(a),
            "remix_scan" => {
                // What the Remix needs to know about a song: tempo, key, where
                // the bars fall, and how loud each saved part is in every bar.
                let id = s(a, "id");
                let need = {
                    let st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                    let j = st.jobs.iter().find(|j| j["id"] == id.as_str() && j["status"] == "done").ok_or("That song isn't on the list any more.")?;
                    j["bpm"].as_f64().is_none() || j["grid"].as_f64().is_none()
                };
                if need {
                    self.handle("analyse", &json!({"id": id}))?;
                }
                let drift = { let st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner()); st.jobs.iter().find(|j| j["id"] == id.as_str()).and_then(|j| j["drift"].as_f64()) };
                let (dir, stems, bpm, grid, key, camelot, secs, kept) = {
                    let st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                    let j = st.jobs.iter().find(|j| j["id"] == id.as_str()).ok_or("That song isn't on the list any more.")?;
                    (PathBuf::from(s(j, "dir")), j["stems"].as_array().cloned().unwrap_or_default(), j["bpm"].as_f64().unwrap_or(120.0), j["grid"].as_f64().unwrap_or(0.0), s(j, "key"), s(j, "camelot"), j["seconds"].as_f64().unwrap_or(0.0), j["remix"].clone())
                };
                if stems.is_empty() {
                    return Err("That song has no separate parts saved, so there is nothing to remix. Split it again with its parts ticked.".into());
                }
                let bpm = a["bpm"].as_f64().filter(|b| (40.0..=240.0).contains(b)).unwrap_or(bpm);
                let bar = 240.0 / bpm;
                const RATE: usize = 11025;
                let mut acts = serde_json::Map::new();
                let mut levels = serde_json::Map::new();
                let mut fine = serde_json::Map::new();
                let mut bars = 0usize;
                for x in &stems {
                    let m = audio::decode_mono(&self.shared.paths.tools, &dir.join(s(x, "file")), RATE as u32)?;
                    let n = ((m.len() as f64 / RATE as f64 - grid) / bar).floor().max(0.0) as usize;
                    bars = bars.max(n);
                    let rms: Vec<f64> = (0..n).map(|b| {
                        let (i0, i1) = (((grid + b as f64 * bar) * RATE as f64) as usize, (((grid + (b + 1) as f64 * bar) * RATE as f64) as usize).min(m.len()));
                        if i1 <= i0 { 0.0 } else { (m[i0..i1].iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / (i1 - i0) as f64).sqrt() }
                    }).collect();
                    let top = rms.iter().cloned().fold(0.0, f64::max);
                    acts.insert(s(x, "key"), json!(rms.iter().map(|v| if top > 0.0 { (v / top * 1000.0).round() / 1000.0 } else { 0.0 }).collect::<Vec<_>>()));
                    // The same sixteen times finer, from two bars before bar 1: the page
                    // draws the part with it and finds where a sung line really starts.
                    let step = bar / 16.0;
                    let peak: Vec<f64> = (0..(n + 2) * 16).map(|k| {
                        let t0 = grid + (k as f64 - 32.0) * step;
                        if t0 + step <= 0.0 { return 0.0; }
                        let (i0, i1) = (((t0.max(0.0)) * RATE as f64) as usize, (((t0 + step) * RATE as f64) as usize).min(m.len()));
                        if i1 <= i0 { 0.0 } else { (m[i0..i1].iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / (i1 - i0) as f64).sqrt() }
                    }).collect();
                    let ptop = peak.iter().cloned().fold(0.0, f64::max);
                    fine.insert(s(x, "key"), json!(peak.iter().map(|v| if ptop > 0.0 { (v / ptop * 100.0).round() / 100.0 } else { 0.0 }).collect::<Vec<_>>()));
                    levels.insert(s(x, "key"), json!(top));
                }
                Ok(json!({"bpm": bpm, "grid": grid, "key": key, "camelot": camelot, "seconds": secs, "bars": bars, "acts": acts, "levels": levels, "fine": fine, "drift": drift,
                    "parts": stems.iter().map(|x| json!({"key": x["key"], "label": x["label"]})).collect::<Vec<_>>(), "kept": kept}))
            }
            "remix_clip" => {
                // One chunk of one part: `bars` bars from bar `bar`, at the remix's tempo.
                let id = s(a, "id");
                let part = s(a, "part");
                let (file, grid, secs, map) = {
                    let st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                    let j = st.jobs.iter().find(|j| j["id"] == id.as_str() && j["status"] == "done").ok_or("That song isn't on the list any more.")?;
                    let x = j["stems"].as_array().and_then(|v| v.iter().find(|x| x["key"] == part.as_str())).ok_or("That part of the song wasn't saved.")?;
                    let map: Vec<(f64, f64)> = j["beatmap"].as_array().map(|v| v.iter().filter_map(|m| Some((m.get(0)?.as_f64()?, m.get(1)?.as_f64()?))).collect()).unwrap_or_default();
                    (PathBuf::from(s(j, "dir")).join(s(x, "file")), j["grid"].as_f64().unwrap_or(0.0), j["seconds"].as_f64().unwrap_or(0.0), map)
                };
                let (song_bpm, bpm) = (a["songBpm"].as_f64().unwrap_or(0.0), a["bpm"].as_f64().unwrap_or(0.0));
                // Counted in beats from bar 1: `from` may be a beat or two before a
                // bar line (a sung line's lead-in), `beats` how many, and `tail` how
                // many of those at the end die away instead of being cut.
                let (from, beats, tail) = (a["from"].as_i64().unwrap_or(i64::MIN), a["beats"].as_i64().unwrap_or(0), a["tail"].as_i64().unwrap_or(0));
                let semis = a["semitones"].as_i64().unwrap_or(0);
                if !(40.0..=240.0).contains(&song_bpm) || !(60.0..=200.0).contains(&bpm) || !(1..=132).contains(&beats) || !(-8..=8000).contains(&from) || !(0..=4).contains(&tail) || tail >= beats || !(-12..=12).contains(&semis) {
                    return Err("That chunk can't be made.".into());
                }
                let start = grid + from as f64 * 60.0 / song_bpm;
                let dur = beats as f64 * 60.0 / song_bpm;
                // Where the song's beat has strayed from a steady count, the cut follows the beat.
                let late = analysis::late_at(&map, start).clamp(-0.4, 0.4);
                let start = if start + late >= 0.0 { start + late } else { start };
                if start < 0.0 {
                    return Err("That chunk starts before the song does.".into());
                }
                if start >= secs.max(dur) {
                    return Err("That chunk is past the end of the song.".into());
                }
                let _ = late;
                let hash = format!("{id}-{part}-b{from}-{beats}-{tail}-{}-{}-{}", (song_bpm * 100.0).round() as i64, (bpm * 100.0).round() as i64, semis).replace("--", "-m").replace("-b-", "-bm");
                let out = self.shared.remix_sample(&hash).ok_or("That chunk can't be made.")?;
                if !out.is_file() {
                    std::fs::create_dir_all(out.parent().unwrap()).map_err(|e| e.to_string())?;
                    audio::cut_warp(&self.shared.paths.tools, &file, start, dur, bpm / song_bpm, semis as f64, beats as f64 * 60.0 / bpm, tail as f64 * 60.0 / bpm, &out)?;
                }
                Ok(json!({"hash": hash}))
            }
            "remix_keep" => {
                // The remix as it stands, kept with the song so it opens the same next time.
                let id = s(a, "id");
                let state = a["state"].clone();
                if !state.is_object() || serde_json::to_vec(&state).map(|b| b.len()).unwrap_or(usize::MAX) > 65536 {
                    return Err("That remix can't be kept.".into());
                }
                let mut st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                let j = st.jobs.iter_mut().find(|j| j["id"] == id.as_str() && j["status"] == "done").ok_or("That song isn't on the list any more.")?;
                j["remix"] = state;
                self.shared.save_jobs(&st);
                Ok(Value::Null)
            }
            "show_path" => {
                // Only files inside a listed song's own folder.
                let p = PathBuf::from(s(a, "path"));
                let st = self.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                let mut ok = st.jobs.iter().any(|j| p.parent().map(|d| d == Path::new(&s(j, "dir"))).unwrap_or(false));
                drop(st);
                let mashups = PathBuf::from(s(&self.shared.cfg.lock().unwrap_or_else(|e| e.into_inner()), "folder")).join("Mashups");
                ok = ok || p.parent().map(|d| d == mashups || Some(d) == mashups.parent().map(|f| f.join("Remixes")).as_deref()).unwrap_or(false);
                if !ok || !p.is_file() {
                    return Err("That file has been moved or deleted.".into());
                }
                self.host.show_file(&p);
                Ok(Value::Null)
            }
            "look_set" => {
                crate::look::save(&self.shared.paths.data, "fusionstems", a)?;
                Ok(Value::Null)
            }
            "look_window" => {
                self.host.look_window(a);
                Ok(Value::Null)
            }
            _ => Err(format!("Unknown command {cmd}")),
        }
    }
}

// ------------------------------------------------------------------ worker

struct Loaded {
    model: Model,
    six: bool,
    threads: usize,
}

/// "Gentle" leaves about half the processor for everything else.
fn threads_for(cfg: &Value) -> usize {
    if cfg["cores"] == "half" {
        (std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2) / 4).max(1)
    } else {
        0
    }
}

fn worker(sh: Arc<Shared>) {
    let mut loaded: Option<Loaded> = None;
    loop {
        // Wait for the next queued song (the last one in the list is the oldest).
        let (job, cancel) = {
            let mut st = sh.state.lock().unwrap_or_else(|e| e.into_inner());
            loop {
                if st.quit {
                    return;
                }
                if let Some(i) = st.jobs.iter().rposition(|j| j["status"] == "queued") {
                    let c = Arc::new(AtomicBool::new(false));
                    let id = s(&st.jobs[i], "id");
                    st.cancel.insert(id, c.clone());
                    break (st.jobs[i].clone(), c);
                }
                // Nothing to do: let go of the model's memory and let the PC sleep.
                if loaded.take().is_some() {
                    continue;
                }
                #[cfg(windows)]
                crate::native::keep_awake(false);
                st = sh.wake.wait(st).unwrap_or_else(|e| e.into_inner());
            }
        };
        let id = s(&job, "id");
        #[cfg(windows)]
        crate::native::keep_awake(sh.cfg.lock().unwrap_or_else(|e| e.into_inner())["awake"].as_bool().unwrap_or(true));
        sh.update(&id, |j| {
            j["status"] = json!("working");
            j["step"] = json!("Reading the song");
        });
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run(&sh, &job, &cancel, &mut loaded))).unwrap_or_else(|_| {
            loaded = None;
            Err("Something went wrong inside the engine. Try again.".into())
        });
        let _ = std::fs::remove_dir_all(sh.paths.data.join("work").join(&id));
        (sh.notify)(json!({"type": "title", "text": "FusionStems"}));
        let stopped = cancel.load(Ordering::Relaxed);
        sh.update(&id, |j| match r {
            Ok(v) => {
                for (k, x) in v.as_object().unwrap() {
                    j[k.as_str()] = x.clone();
                }
                j["status"] = json!("done");
                j["finished"] = json!(now());
            }
            Err(_) if stopped => j["status"] = json!("stopped"),
            Err(e) => {
                j["status"] = json!("error");
                j["error"] = json!(e);
            }
        });
        let mut st = sh.state.lock().unwrap_or_else(|e| e.into_inner());
        st.cancel.remove(&id);
        // A finished song moves to the top of the finished ones.
        if let Some(i) = st.jobs.iter().position(|j| j["id"] == id.as_str()) {
            let j = st.jobs.remove(i);
            let at = st.jobs.iter().position(|x| x["status"] != "queued" && x["status"] != "working").unwrap_or(st.jobs.len());
            st.jobs.insert(at, j);
        }
        sh.save_jobs(&st);
        let all = json!(st.jobs.iter().map(|j| j["id"].clone()).collect::<Vec<_>>());
        let idle = !st.jobs.iter().any(|j| j["status"] == "queued");
        drop(st);
        (sh.notify)(json!({"type": "order", "ids": all}));
        if idle {
            (sh.notify)(json!({"type": "idle"}));
        }
    }
}

/// What the person is told when the graphics card could not do it. The
/// engine's own words go to engine.log in the app's data folder.
fn gpu_note(sh: &Shared, e: &str) -> String {
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(sh.paths.data.join("engine.log")) {
        let _ = writeln!(f, "{} graphics card: {}", now(), e.replace('\n', " | "));
    }
    if e.contains("No devices detected") {
        "This PC has no graphics card FusionStems can use, so the song was split on the processor.".into()
    } else {
        "The graphics card couldn't be used, so the song was split on the processor.".into()
    }
}

fn load_model(sh: &Shared, six: bool, gpu: bool, threads: usize) -> Result<Model, String> {
    engine::init_runtime(&sh.paths.runtime)?;
    let file = sh.paths.models.join(if six { "htdemucs_6s.onnx" } else { "htdemucs.onnx" });
    Model::load(&file, six, gpu, threads)
}

fn run(sh: &Shared, job: &Value, cancel: &AtomicBool, loaded: &mut Option<Loaded>) -> Result<Value, String> {
    let id = s(job, "id");
    let six = job["six"].as_bool().unwrap_or(false);
    let fmt = s(job, "format");
    let ext = audio::ext(&fmt)?;
    let q = quality_of(job);
    let naming = s(job, "naming");
    let title = s(job, "title");
    let dir = PathBuf::from(s(job, "dir"));
    let src = PathBuf::from(s(job, "src"));
    if !src.is_file() {
        return Err("That file has been moved or deleted.".into());
    }
    let mix = audio::decode(&sh.paths.tools, &src)?;
    let frames = mix.len() / 2;
    sh.update(&id, |j| j["seconds"] = json!(frames as f64 / SR as f64));
    if cancel.load(Ordering::Relaxed) {
        return Err("Stopped.".into());
    }

    // Tempo and key, for the list and the files' tags.
    let (mut bpm, mut key) = (None, String::new());
    if job["analyse"].as_bool().unwrap_or(true) && frames >= 10 * SR {
        sh.update(&id, |j| j["step"] = json!("Finding the tempo and key"));
        let a = analysis::analyse(&analysis::mono_half(&mix));
        if a.bpm.is_finite() && a.bpm > 0.0 {
            bpm = Some(a.bpm);
        }
        key = a.key;
        sh.update(&id, |j| {
            j["bpm"] = json!(bpm);
            j["key"] = json!(key);
            j["camelot"] = json!(a.camelot);
            j["grid"] = json!(a.grid);
            j["energy"] = json!(a.energy);
            j["drift"] = json!(a.drift_ms);
            j["beatmap"] = json!(a.map);
        });
    }
    if cancel.load(Ordering::Relaxed) {
        return Err("Stopped.".into());
    }

    let (want_gpu, threads) = {
        let cfg = sh.cfg.lock().unwrap_or_else(|e| e.into_inner());
        (cfg["gpu"].as_bool().unwrap_or(false), threads_for(&cfg))
    };
    let mut note = None;
    if loaded.as_ref().map(|l| l.six != six || l.model.gpu != want_gpu || l.threads != threads).unwrap_or(true) {
        *loaded = None;
        sh.update(&id, |j| j["step"] = json!("Starting the engine"));
        let model = match load_model(sh, six, want_gpu, threads) {
            Ok(m) => m,
            Err(e) if want_gpu => {
                note = Some(gpu_note(sh, &e));
                load_model(sh, six, false, threads)?
            }
            Err(e) => return Err(e),
        };
        *loaded = Some(Loaded { model, six, threads });
    }

    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't make the folder {}: {e}", dir.display()))?;
    let work = sh.paths.data.join("work").join(&id);
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;

    // Fast: segments share a tenth. Normal: a quarter, as Demucs does. Best:
    // twice, the second time with the song moved a little, and averaged
    // (Demucs' "shifts"), which evens out where the segment edges fall.
    let (overlap, leads): (f32, Vec<usize>) = match job["quality"].as_str() {
        Some("fast") => (0.1, vec![0]),
        Some("best") => (0.25, vec![0, SR * 37 / 100]),
        _ => (0.25, vec![0]),
    };
    let per_pass: Vec<usize> = leads.iter().map(|l| engine::segment_count(frames + l, overlap)).collect();
    let total: usize = per_pass.iter().sum();

    // On a graphics card failure mid-song, once more on the processor.
    let mut attempt = 0;
    let (sources, peaks) = 'whole: loop {
        attempt += 1;
        let sources = loaded.as_ref().unwrap().model.sources;
        let mut peaks = vec![vec![0u8; PEAKS]; sources.len()];
        let t0 = Instant::now();
        let mut before = 0usize;
        let mut failed = None;
        for (pass, &lead) in leads.iter().enumerate() {
            let model = &mut loaded.as_mut().unwrap().model;
            let mut files = Vec::new();
            for k in sources {
                files.push(std::io::BufWriter::with_capacity(1 << 20, std::fs::File::create(work.join(format!("{k}.{pass}.f32"))).map_err(|e| e.to_string())?));
            }
            // A later pass hears the song after a short silence; that much is dropped from what comes back.
            let shifted;
            let input: &[f32] = if lead == 0 {
                &mix
            } else {
                let mut v = vec![0f32; 2 * lead];
                v.extend_from_slice(&mix);
                shifted = v;
                &shifted
            };
            let mut pos = vec![0usize; sources.len()];
            let r = model.separate(
                input,
                overlap,
                cancel,
                |done, _| {
                    let d = before + done;
                    let eta = if d > 0 { Some((t0.elapsed().as_secs_f64() / d as f64 * (total - d) as f64).round()) } else { None };
                    sh.update(&id, |j| {
                        j["step"] = json!("Separating");
                        j["done"] = json!(d);
                        j["total"] = json!(total);
                        j["eta"] = json!(eta);
                    });
                    (sh.notify)(json!({"type": "title", "text": format!("{}% · {title} - FusionStems", d * 100 / total.max(1))}));
                },
                |src, block| {
                    let skip = lead.saturating_sub(pos[src]).min(block.len() / 2);
                    let start = (pos[src] + skip).saturating_sub(lead);
                    pos[src] += block.len() / 2;
                    let block = &block[2 * skip..];
                    let mut bytes = Vec::with_capacity(block.len() * 4);
                    for (n, f) in block.chunks_exact(2).enumerate() {
                        bytes.extend_from_slice(&f[0].to_le_bytes());
                        bytes.extend_from_slice(&f[1].to_le_bytes());
                        if pass == 0 {
                            let b = ((start + n) as u64 * PEAKS as u64 / frames as u64) as usize;
                            let v = (f[0].abs().max(f[1].abs()).min(1.0) * 255.0) as u8;
                            if b < PEAKS && v > peaks[src][b] {
                                peaks[src][b] = v;
                            }
                        }
                    }
                    files[src].write_all(&bytes).map_err(|e| format!("Ran out of room while working: {e}"))
                },
            );
            for f in &mut files {
                f.flush().map_err(|e| e.to_string())?;
            }
            if let Err(e) = r {
                failed = Some(e);
                break;
            }
            before += per_pass[pass];
        }
        match failed {
            None => break 'whole (sources, peaks),
            Some(e) if cancel.load(Ordering::Relaxed) => return Err(e),
            Some(e) if loaded.as_ref().unwrap().model.gpu && attempt == 1 => {
                note = Some(gpu_note(sh, &e));
                *loaded = None;
                sh.update(&id, |j| j["step"] = json!("Starting the engine"));
                *loaded = Some(Loaded { model: load_model(sh, six, false, threads)?, six, threads });
            }
            Some(e) => return Err(e),
        }
    };

    sh.update(&id, |j| {
        j["step"] = json!("Saving the files");
        j["eta"] = Value::Null;
    });
    (sh.notify)(json!({"type": "title", "text": format!("Saving · {title} - FusionStems")}));
    let passes = leads.len();
    let gain = 1.0 / passes as f32;
    let raws = |key: &str| -> Vec<PathBuf> { (0..passes).map(|p| work.join(format!("{key}.{p}.f32"))).collect() };
    // Saved in the order they are shown.
    let mut stems = Vec::new();
    let mut shown_peaks = Vec::new();
    for (key_, lab) in LABELS {
        let Some(i) = sources.iter().position(|k| k == key_) else { continue };
        if !job["wantParts"][*key_].as_bool().unwrap_or(true) {
            continue;
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("Stopped.".into());
        }
        let file = file_name(&naming, &title, lab, ext);
        audio::encode(&sh.paths.tools, &raws(key_), gain, &dir.join(&file), &fmt, q, &Tags { title: &format!("{title} ({lab})"), bpm, key: &key })?;
        stems.push(json!({"key": key_, "label": lab, "file": file}));
        shown_peaks.push(json!(peaks[i]));
    }
    let mut extras = Vec::new();
    for (setting, lab, without) in EXTRAS {
        if !job["wantExtras"][*setting].as_bool().unwrap_or(false) || !sources.contains(without) {
            continue;
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("Stopped.".into());
        }
        let all: Vec<PathBuf> = sources.iter().filter(|k| *k != without).flat_map(|k| raws(k)).collect();
        let file = file_name(&naming, &title, lab, ext);
        audio::encode(&sh.paths.tools, &all, gain, &dir.join(&file), &fmt, q, &Tags { title: &format!("{title} ({lab})"), bpm, key: &key })?;
        extras.push(json!({"label": lab, "file": file}));
    }
    Ok(json!({"stems": stems, "extras": extras, "peaks": shown_peaks, "note": note, "step": "", "eta": Value::Null}))
}
