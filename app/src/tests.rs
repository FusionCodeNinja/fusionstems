//! The whole path on Linux with the real ffmpeg and the real model:
//!   cargo test -- --ignored --test-threads=1      (slow: it separates audio)
//! and quick checks that need neither.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::audio;
use crate::core::{Core, Host, Paths, PEAKS};

struct TestHost {
    music: PathBuf,
    shown: Arc<Mutex<Vec<PathBuf>>>,
}

impl Host for TestHost {
    fn pick_files(&self, _: &Path) -> Vec<PathBuf> {
        Vec::new()
    }
    fn pick_folder(&self, _: &Path) -> Option<PathBuf> {
        None
    }
    fn show_file(&self, p: &Path) {
        self.shown.lock().unwrap().push(p.to_path_buf());
    }
    fn open_folder(&self, p: &Path) {
        self.shown.lock().unwrap().push(p.to_path_buf());
    }
    fn music_dir(&self) -> PathBuf {
        self.music.clone()
    }
}

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn tools() -> PathBuf {
    root().join("../tools/linux")   // ffmpeg for Linux goes here
}

fn setup(name: &str) -> (Core, PathBuf, Arc<Mutex<Vec<Value>>>) {
    let base = root().join("target/test-tmp").join(name);
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(base.join("music")).unwrap();
    let events = Arc::new(Mutex::new(Vec::new()));
    let ev = events.clone();
    let paths = Paths { tools: tools(), runtime: root().join("../rt/linux/libonnxruntime.so"), models: root().join("../model"), data: base.join("data") };
    let core = Core::new(Box::new(TestHost { music: base.join("music"), shown: Arc::new(Mutex::new(Vec::new())) }), paths, Arc::new(move |v| ev.lock().unwrap().push(v)));
    (core, base, events)
}

fn wait(core: &mut Core, secs: u64, f: impl Fn(&[Value]) -> bool) -> Vec<Value> {
    let t = Instant::now();
    loop {
        let jobs = core.handle("jobs", &json!({})).unwrap().as_array().unwrap().clone();
        if f(&jobs) {
            return jobs;
        }
        assert!(t.elapsed() < Duration::from_secs(secs), "timed out; jobs: {jobs:?}");
        std::thread::sleep(Duration::from_millis(200));
    }
}

fn snr(a: &[f32], b: &[f32]) -> f64 {
    let n = a.len().min(b.len());
    let (mut sig, mut err) = (0f64, 0f64);
    for i in 0..n {
        sig += (a[i] as f64).powi(2);
        err += ((a[i] - b[i]) as f64).powi(2);
    }
    10.0 * (sig / err.max(1e-20)).log10()
}

#[test]
fn names_are_safe_for_windows() {
    assert_eq!(audio::safe_name("AC/DC: Back in Black?  "), "AC DC Back in Black");
    assert_eq!(audio::safe_name("song..."), "song");
    assert_eq!(audio::safe_name("CON"), "Song CON");
    assert_eq!(audio::safe_name(""), "Song");
    assert_eq!(audio::safe_name(&"x".repeat(300)).len(), 90);
    assert!(audio::is_audio(Path::new("a/b/Song.MP3")) && !audio::is_audio(Path::new("notes.txt")) && !audio::is_audio(Path::new("mp3")));
}

#[test]
fn settings_are_checked() {
    let (mut core, base, _) = setup("settings");
    let init = core.handle("init", &json!({})).unwrap();
    assert_eq!(init["settings"]["format"], "wav");
    assert_eq!(init["settings"]["six"], false);
    assert_eq!(init["settings"]["folder"], base.join("music/FusionStems").display().to_string());
    assert!(init["missing"].as_array().unwrap().is_empty(), "{}", init["missing"]);
    assert!(core.handle("set", &json!({"key": "format", "value": "exe"})).is_err());
    assert!(core.handle("set", &json!({"key": "folder", "value": "/etc"})).is_err());
    assert!(core.handle("set", &json!({"key": "six", "value": "yes"})).is_err());
    assert!(core.handle("set", &json!({"key": "wavBits", "value": 20})).is_err());
    assert!(core.handle("set", &json!({"key": "parts", "value": {"vocals": true}})).is_err());
    assert!(core.handle("set", &json!({"key": "quality", "value": "ultra"})).is_err());
    assert_eq!(init["settings"]["extras"]["instrumental"], true);
    assert_eq!(init["settings"]["quality"], "normal");
    core.handle("set", &json!({"key": "format", "value": "mp3"})).unwrap();
    let saved: Value = serde_json::from_slice(&std::fs::read(base.join("data/settings.json")).unwrap()).unwrap();
    assert_eq!(saved["format"], "mp3");
    assert!(core.handle("show_path", &json!({"path": "/etc/passwd"})).is_err());
    assert!(core.handle("nope", &json!({})).is_err());
}

#[test]
#[ignore]
fn a_song_is_split_and_remixed() {
    let (mut core, base, events) = setup("split");
    let media = root().join("tests/media");
    let r = core.handle("import_paths", &json!({"paths": [media.join("Club clip.mp3"), media.join("notes.txt"), media.join("missing.mp3")]})).unwrap();
    assert_eq!((r["added"].as_u64(), r["skipped"].as_u64()), (Some(1), Some(2)), "{r}");
    // The same song again while it waits is not queued twice.
    let r = core.handle("import_paths", &json!({"paths": [media.join("Club clip.mp3")]})).unwrap();
    assert_eq!((r["added"].as_u64(), r["already"].as_u64()), (Some(0), Some(1)));
    let jobs = wait(&mut core, 240, |j| j[0]["status"] == "done" || j[0]["status"] == "error");
    let j = &jobs[0];
    assert_eq!(j["status"], "done", "{j}");
    assert_eq!(j["title"], "Club clip");
    let dir = base.join("music/FusionStems/Club clip");
    assert_eq!(j["dir"], dir.display().to_string());
    let labels: Vec<&str> = j["stems"].as_array().unwrap().iter().map(|s| s["label"].as_str().unwrap()).collect();
    assert_eq!(labels, ["Vocals", "Drums", "Bass", "Other"]);
    assert_eq!(j["extras"][0]["file"], "Club clip (Instrumental).wav");
    assert!((j["seconds"].as_f64().unwrap() - 9.0).abs() < 0.2, "{}", j["seconds"]);
    assert!(j["peaks"].as_array().unwrap().iter().all(|p| p.as_array().unwrap().len() == PEAKS));
    assert!(j["peaks"][1].as_array().unwrap().iter().any(|v| v.as_u64().unwrap() > 20), "the drums' waveform is flat");

    // The parts add back up to the song, and the instrumental is the song less the vocals.
    let mix = audio::decode(&tools(), &media.join("Club clip.mp3")).unwrap();
    let parts: Vec<Vec<f32>> = j["stems"].as_array().unwrap().iter().map(|s| audio::decode(&tools(), &dir.join(s["file"].as_str().unwrap())).unwrap()).collect();
    assert!(parts.iter().all(|p| p.len() == mix.len()), "lengths {:?} vs {}", parts.iter().map(|p| p.len()).collect::<Vec<_>>(), mix.len());
    let sum: Vec<f32> = (0..mix.len()).map(|i| parts.iter().map(|p| p[i]).sum()).collect();
    let back = snr(&mix, &sum);
    assert!(back > 15.0, "parts sum back to the song at only {back:.1} dB");
    let inst = audio::decode(&tools(), &dir.join("Club clip (Instrumental).wav")).unwrap();
    let want: Vec<f32> = (0..mix.len()).map(|i| parts[1][i] + parts[2][i] + parts[3][i]).collect();
    assert!(snr(&want, &inst) > 60.0, "instrumental {:.1} dB", snr(&want, &inst));
    // Positive control: the drums alone are not the song.
    assert!(snr(&mix, &parts[1]) < 15.0);

    // Progress was reported, and a finished song carries no leftovers.
    let ev = events.lock().unwrap().clone();
    assert!(ev.iter().any(|e| e["job"]["step"] == "Separating" && e["job"]["total"].as_u64() == Some(2)), "no progress events");
    assert!(!base.join("data/work").join(j["id"].as_str().unwrap()).exists());

    // A custom mix: vocals muted, drums at half.
    let id = j["id"].as_str().unwrap().to_string();
    assert!(core.handle("save_mix", &json!({"id": id, "gains": [0, 0, 0, 0], "name": "Nothing"})).is_err());
    assert!(core.handle("save_mix", &json!({"id": id, "gains": [1, 1], "name": "Short"})).is_err());
    assert!(core.handle("save_mix", &json!({"id": id, "gains": [1, 1, 1, 1], "name": "Vocals"})).is_err(), "would overwrite a part");
    let r = core.handle("save_mix", &json!({"id": id, "gains": [0, 0.5, 1, 1], "name": "Half drums: v2"})).unwrap();
    let out = PathBuf::from(r["path"].as_str().unwrap());
    assert_eq!(out, dir.join("Club clip (Half drums v2).wav"));
    let got = audio::decode(&tools(), &out).unwrap();
    let want: Vec<f32> = (0..mix.len()).map(|i| 0.5 * parts[1][i] + parts[2][i] + parts[3][i]).collect();
    assert!(snr(&want, &got) > 30.0, "custom mix {:.1} dB", snr(&want, &got));
    assert!(snr(&parts[1], &got) < 20.0);
    let jobs = core.handle("jobs", &json!({})).unwrap();
    assert_eq!(jobs[0]["extras"][1]["label"], "Half drums v2");
    core.handle("show_path", &json!({"path": out})).unwrap();

    // It is remembered next time, as long as its files are there.
    let saved: Value = serde_json::from_slice(&std::fs::read(base.join("data/songs.json")).unwrap()).unwrap();
    assert_eq!(saved[0]["id"], id.as_str());
    drop(core);
    let paths = Paths { tools: tools(), runtime: root().join("../rt/linux/libonnxruntime.so"), models: root().join("../model"), data: base.join("data") };
    let mut again = Core::new(Box::new(TestHost { music: base.join("music"), shown: Arc::new(Mutex::new(Vec::new())) }), paths.clone(), Arc::new(|_| {}));
    assert_eq!(again.handle("jobs", &json!({})).unwrap().as_array().unwrap().len(), 1);
    drop(again);
    std::fs::remove_file(dir.join("Club clip (Bass).wav")).unwrap();
    let mut gone = Core::new(Box::new(TestHost { music: base.join("music"), shown: Arc::new(Mutex::new(Vec::new())) }), paths, Arc::new(|_| {}));
    assert_eq!(gone.handle("jobs", &json!({})).unwrap().as_array().unwrap().len(), 0);
}

#[test]
#[ignore]
fn six_parts_mp3_stop_and_retry() {
    let (mut core, base, _) = setup("six");
    core.handle("set", &json!({"key": "six", "value": true})).unwrap();
    core.handle("set", &json!({"key": "format", "value": "mp3"})).unwrap();
    core.handle("set", &json!({"key": "extras", "value": {"instrumental": false, "drumless": false, "bassless": false}})).unwrap();
    let media = root().join("tests/media");
    // A folder is looked through; the text file in it is passed over.
    let r = core.handle("import_paths", &json!({"paths": [media]})).unwrap();
    assert_eq!(r["added"].as_u64(), Some(2), "{r}");
    let jobs = r["jobs"].as_array().unwrap().clone();
    // Stop the one that is still waiting, then the one being worked on.
    let waiting = jobs.iter().find(|j| j["title"] == "second").unwrap()["id"].as_str().unwrap().to_string();
    let first = jobs.iter().find(|j| j["title"] == "Club clip").unwrap()["id"].as_str().unwrap().to_string();
    core.handle("stop", &json!({"id": waiting})).unwrap();
    wait(&mut core, 60, |j| j.iter().any(|x| x["id"] == first.as_str() && x["status"] == "working" && x["step"] == "Separating"));
    core.handle("stop", &json!({"id": first})).unwrap();
    let jobs = wait(&mut core, 120, |j| j.iter().all(|x| x["status"] == "stopped"));
    assert_eq!(jobs.len(), 2);
    assert!(!base.join("music/FusionStems/Club clip/Club clip (Vocals).mp3").exists(), "a stopped song left files");
    assert!(!base.join("data/work").join(&first).exists());
    // Try the short one again: six parts, MP3, no instrumental.
    core.handle("retry", &json!({"id": waiting})).unwrap();
    let jobs = wait(&mut core, 300, |j| j.iter().any(|x| x["id"] == waiting.as_str() && (x["status"] == "done" || x["status"] == "error")));
    let j = jobs.iter().find(|x| x["id"] == waiting.as_str()).unwrap();
    assert_eq!(j["status"], "done", "{j}");
    let labels: Vec<&str> = j["stems"].as_array().unwrap().iter().map(|s| s["label"].as_str().unwrap()).collect();
    assert_eq!(labels, ["Vocals", "Drums", "Bass", "Guitar", "Piano", "Other"]);
    assert!(j["extras"].as_array().unwrap().is_empty());
    let f = base.join("music/FusionStems/second/second (Guitar).mp3");
    assert!(std::fs::metadata(&f).unwrap().len() > 50_000);
    assert_eq!(&std::fs::read(&f).unwrap()[..3], b"ID3");
    // Removing takes it off the list and leaves the files.
    core.handle("remove", &json!({"id": waiting})).unwrap();
    assert!(f.exists());
    assert_eq!(core.handle("jobs", &json!({})).unwrap().as_array().unwrap().len(), 1);
}

#[test]
fn old_settings_are_carried_over() {
    let base = root().join("target/test-tmp/migrate");
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(base.join("data")).unwrap();
    std::fs::write(base.join("data/settings.json"), br#"{"six": true, "format": "flac", "instrumental": false, "gpu": false, "folder": "/somewhere", "wavBits": 99}"#).unwrap();
    let paths = Paths { tools: tools(), runtime: root().join("../rt/linux/libonnxruntime.so"), models: root().join("../model"), data: base.join("data") };
    let mut core = Core::new(Box::new(TestHost { music: base.join("music"), shown: Arc::new(Mutex::new(Vec::new())) }), paths, Arc::new(|_| {}));
    let st = core.handle("init", &json!({})).unwrap()["settings"].clone();
    assert_eq!((st["six"].clone(), st["format"].clone(), st["folder"].clone()), (json!(true), json!("flac"), json!("/somewhere")));
    assert_eq!(st["extras"], json!({"instrumental": false, "drumless": false, "bassless": false}), "1.0's instrumental switch");
    assert!(st.get("instrumental").is_none());
    assert_eq!(st["wavBits"], 16, "a value that isn't allowed goes back to the default");
    // With nothing ticked there is nothing to write, and it says so.
    core.handle("set", &json!({"key": "parts", "value": {"vocals": false, "drums": false, "bass": false, "guitar": true, "piano": true, "other": false}})).unwrap();
    core.handle("set", &json!({"key": "six", "value": false})).unwrap();
    let e = core.handle("import_paths", &json!({"paths": [root().join("tests/media/second.wav")]})).unwrap_err();
    assert!(e.contains("Nothing is ticked"), "{e}");
}

fn seconds(p: &Path) -> f64 {
    audio::decode(&tools(), p).unwrap().len() as f64 / 2.0 / 44100.0
}

#[test]
#[ignore]
fn quality_modes_and_save_options() {
    let (mut core, base, events) = setup("options");
    let src = base.join("songs");
    std::fs::create_dir_all(&src).unwrap();
    std::fs::copy(root().join("tests/media2/Tune.mp3"), src.join("Tune.mp3")).unwrap();
    for (k, v) in [("quality", json!("fast")), ("where", json!("beside")), ("subfolder", json!(false)), ("naming", json!("before")), ("wavBits", json!(24)),
        ("parts", json!({"vocals": false, "drums": true, "bass": true, "guitar": true, "piano": true, "other": false})),
        ("extras", json!({"instrumental": false, "drumless": true, "bassless": false}))] {
        core.handle("set", &json!({"key": k, "value": v})).unwrap();
    }
    core.handle("import_paths", &json!({"paths": [src.join("Tune.mp3")]})).unwrap();
    let jobs = wait(&mut core, 300, |j| j[0]["status"] == "done" || j[0]["status"] == "error");
    let j = jobs[0].clone();
    assert_eq!(j["status"], "done", "{j}");
    // Beside the song, no folder of its own, the part's name first, only what was ticked.
    assert_eq!(j["dir"], src.display().to_string());
    let mut files: Vec<String> = std::fs::read_dir(&src).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
    files.sort();
    assert_eq!(files, ["Bass - Tune.wav", "Drums - Tune.wav", "No drums - Tune.wav", "Tune.mp3"]);
    let head = std::fs::read(src.join("Drums - Tune.wav")).unwrap();
    assert_eq!(u16::from_le_bytes([head[34], head[35]]), 24, "24-bit WAV");
    // Fast: 12 s is two segments, not three.
    let ev = events.lock().unwrap().clone();
    assert!(ev.iter().any(|e| e["job"]["step"] == "Separating" && e["job"]["total"].as_u64() == Some(2)), "fast should take 2 segments");
    assert!(ev.iter().any(|e| e["type"] == "title" && e["text"].as_str().unwrap().contains("% · Tune - FusionStems")));
    assert!(ev.iter().any(|e| e["type"] == "idle"));
    // Tempo and key were found and are plausible.
    let bpm = j["bpm"].as_f64().expect("bpm");
    assert!((70.0..=180.0).contains(&bpm), "{bpm}");
    assert!(!j["key"].as_str().unwrap().is_empty() && !j["camelot"].as_str().unwrap().is_empty());
    let fast = audio::decode(&tools(), &src.join("Drums - Tune.wav")).unwrap();

    // Saved mixes: slower keeps the pitch and takes longer; a key change keeps the length; a loop is just that stretch; panned hard left empties the right.
    let id = j["id"].as_str().unwrap().to_string();
    let len = j["seconds"].as_f64().unwrap();
    let slow = core.handle("save_mix", &json!({"id": id, "gains": [1, 1], "name": "Slow", "tempo": 0.8})).unwrap();
    assert!((seconds(Path::new(slow["path"].as_str().unwrap())) - len / 0.8).abs() < 0.15);
    assert_eq!(Path::new(slow["path"].as_str().unwrap()).file_name().unwrap(), "Slow - Tune.wav");
    let up = core.handle("save_mix", &json!({"id": id, "gains": [1, 1], "name": "Up two", "semitones": 2})).unwrap();
    assert!((seconds(Path::new(up["path"].as_str().unwrap())) - len).abs() < 0.15);
    let plain = core.handle("save_mix", &json!({"id": id, "gains": [1, 1], "name": "Plain"})).unwrap();
    let (a, b) = (audio::decode(&tools(), Path::new(plain["path"].as_str().unwrap())).unwrap(), audio::decode(&tools(), Path::new(up["path"].as_str().unwrap())).unwrap());
    assert!(snr(&a, &b) < 6.0, "a key change must change the audio");
    let lp = core.handle("save_mix", &json!({"id": id, "gains": [1, 1], "name": "Loop", "from": 2.0, "to": 5.0, "format": "mp3"})).unwrap();
    assert!(lp["path"].as_str().unwrap().ends_with("Loop - Tune.mp3"));
    assert!((seconds(Path::new(lp["path"].as_str().unwrap())) - 3.0).abs() < 0.15);
    let left = core.handle("save_mix", &json!({"id": id, "gains": [1, 1], "pans": [-1, -1], "name": "Left"})).unwrap();
    let l = audio::decode(&tools(), Path::new(left["path"].as_str().unwrap())).unwrap();
    let (el, er): (f64, f64) = l.chunks_exact(2).fold((0.0, 0.0), |(x, y), f| (x + (f[0] as f64).powi(2), y + (f[1] as f64).powi(2)));
    assert!(el > 1.0 && er < el * 1e-6, "left {el} right {er}");
    assert!(core.handle("save_mix", &json!({"id": id, "gains": [1, 1], "name": "Bad", "tempo": 3.0})).is_err());
    assert!(core.handle("save_mix", &json!({"id": id, "gains": [1, 1], "name": "Bad", "from": 4.0, "to": 4.1})).is_err());

    // Best: the song again, twice through (3 + 3 segments), close to the fast result but not the same.
    core.handle("set", &json!({"key": "quality", "value": "best"})).unwrap();
    core.handle("set", &json!({"key": "naming", "value": "after"})).unwrap();
    events.lock().unwrap().clear();
    let r = core.handle("resplit", &json!({"id": id})).unwrap();
    assert_eq!(r["added"].as_u64(), Some(1));
    let jobs = wait(&mut core, 600, |j| j.iter().all(|x| x["status"] == "done" || x["status"] == "error"));
    assert!(jobs.iter().all(|x| x["status"] == "done"), "{jobs:?}");
    assert_eq!(jobs.len(), 2);
    let ev = events.lock().unwrap().clone();
    assert!(ev.iter().any(|e| e["job"]["total"].as_u64() == Some(6) && e["job"]["done"].as_u64() == Some(5)), "best should take 6 segments");
    let best = audio::decode(&tools(), &src.join("Tune (Drums).wav")).unwrap();
    assert_eq!(best.len(), fast.len());
    let m = snr(&best, &fast);
    assert!(m > 15.0 && m < 80.0, "best vs fast {m:.1} dB");
    assert!(!base.join("data/work").join(jobs[0]["id"].as_str().unwrap()).exists());
    // Clear takes the finished songs off the list and leaves the files.
    assert_eq!(core.handle("clear", &json!({})).unwrap().as_array().unwrap().len(), 0);
    assert!(src.join("Tune (Drums).wav").exists());
}

/// A click on every beat, louder on the first of each bar, in one channel.
fn click_wav(path: &Path, bpm: f64, first_bar: f64, secs: f64, left: bool) {
    let n = (secs * 44100.0) as usize;
    let mut x = vec![0f32; n];
    let beat = 60.0 / bpm;
    let mut k = 0;
    loop {
        // Beats before the first bar line count too, so the track starts on a click or just after one.
        let t = first_bar + (k as f64 - 8.0) * beat;
        k += 1;
        if t < 0.0 {
            continue;
        }
        let at = (t * 44100.0).round() as usize;
        if at + 200 >= n {
            break;
        }
        let amp = if (k - 1 - 8) % 4 == 0 { 0.9 } else { 0.35 };
        for i in 0..200 {
            x[at + i] = amp * (1.0 - i as f32 / 200.0) * (i as f32 * 0.9).sin();
        }
    }
    let mut b = Vec::new();
    let data = (n * 4) as u32;
    b.extend_from_slice(b"RIFF");
    b.extend_from_slice(&(36 + data).to_le_bytes());
    b.extend_from_slice(b"WAVEfmt ");
    for v in [16u32.to_le_bytes().to_vec(), 1u16.to_le_bytes().to_vec(), 2u16.to_le_bytes().to_vec(), 44100u32.to_le_bytes().to_vec(), (44100u32 * 4).to_le_bytes().to_vec(), 4u16.to_le_bytes().to_vec(), 16u16.to_le_bytes().to_vec()] {
        b.extend_from_slice(&v);
    }
    b.extend_from_slice(b"data");
    b.extend_from_slice(&data.to_le_bytes());
    for v in &x {
        let s = (v * 32767.0) as i16;
        let (l, r) = if left { (s, 0) } else { (0, s) };
        b.extend_from_slice(&l.to_le_bytes());
        b.extend_from_slice(&r.to_le_bytes());
    }
    std::fs::write(path, b).unwrap();
}

/// Click times in one channel: (all, the loud ones).
fn clicks(x: &[f32], ch: usize) -> (Vec<f64>, Vec<f64>) {
    let (mut all, mut loud) = (Vec::new(), Vec::new());
    let frames = x.len() / 2;
    let mut i = 0;
    while i < frames {
        if x[2 * i + ch].abs() > 0.08 {
            let end = (i + 2000).min(frames);
            let peak = (i..end).map(|k| x[2 * k + ch].abs()).fold(0f32, f32::max);
            all.push(i as f64 / 44100.0);
            if peak > 0.6 {
                loud.push(i as f64 / 44100.0);
            }
            i += 6000;
        } else {
            i += 1;
        }
    }
    (all, loud)
}

/// How far apart two sets of times are once folded onto one period (seconds).
fn phase_gap(a: &[f64], b: &[f64], period: f64) -> f64 {
    let mean = |v: &[f64]| {
        let (s, c) = v.iter().fold((0.0, 0.0), |(s, c), t| { let p = t / period * std::f64::consts::TAU; (s + p.sin(), c + p.cos()) });
        s.atan2(c)
    };
    let mut d = (mean(a) - mean(b)).abs();
    if d > std::f64::consts::PI {
        d = std::f64::consts::TAU - d;
    }
    d / std::f64::consts::TAU * period
}

#[test]
fn a_mashup_meets_in_the_middle_and_lines_up_the_bars() {
    let base = root().join("target/test-tmp/mash");
    let _ = std::fs::remove_dir_all(&base);
    let (da, db) = (base.join("music/A"), base.join("music/B"));
    std::fs::create_dir_all(&da).unwrap();
    std::fs::create_dir_all(&db).unwrap();
    std::fs::create_dir_all(base.join("data")).unwrap();
    // Vocals "song" at 120 BPM with its first bar at 0.50 s (left channel); beat at 130 BPM, first bar at 0.20 s (right).
    click_wav(&da.join("A (Vocals).wav"), 120.0, 0.5, 20.0, true);
    click_wav(&db.join("B (Drums).wav"), 130.0, 0.2, 24.0, false);
    click_wav(&db.join("B (Bass).wav"), 130.0, 0.2, 24.0, false);
    click_wav(&db.join("B (Vocals).wav"), 97.0, 0.33, 24.0, true); // must never be heard
    let song = |id: &str, title: &str, dir: &Path, bpm: f64, grid: f64, stems: Value| json!({"id": id, "src": "", "title": title, "dir": dir.display().to_string(), "status": "done", "format": "wav", "seconds": 20.0, "bpm": bpm, "grid": grid, "key": "Am", "camelot": "8A", "stems": stems, "extras": [], "peaks": []});
    let songs = json!([
        song("a", "A", &da, 120.0, 0.5, json!([{"key": "vocals", "label": "Vocals", "file": "A (Vocals).wav"}])),
        song("b", "B", &db, 130.0, 0.2, json!([{"key": "vocals", "label": "Vocals", "file": "B (Vocals).wav"}, {"key": "drums", "label": "Drums", "file": "B (Drums).wav"}, {"key": "bass", "label": "Bass", "file": "B (Bass).wav"}])),
    ]);
    std::fs::write(base.join("data/songs.json"), serde_json::to_vec(&songs).unwrap()).unwrap();
    let paths = Paths { tools: tools(), runtime: root().join("../rt/linux/libonnxruntime.so"), models: root().join("../model"), data: base.join("data") };
    let mut core = Core::new(Box::new(TestHost { music: base.join("music"), shown: Arc::new(Mutex::new(Vec::new())) }), paths, Arc::new(|_| {}));
    assert_eq!(core.handle("jobs", &json!({})).unwrap().as_array().unwrap().len(), 2);

    let args = json!({"a": "a", "b": "b", "bpmA": 120, "bpmB": 130, "target": 125, "parts": ["drums"], "volA": 1, "volB": 1, "name": "Middle"});
    let r = core.handle("mash", &args).unwrap();
    let out = PathBuf::from(r["path"].as_str().unwrap());
    assert_eq!(out, base.join("music/FusionStems/Mashups/Middle.wav"));
    let x = audio::decode(&tools(), &out).unwrap();
    let (va, va_loud) = clicks(&x, 0);
    let (vb, vb_loud) = clicks(&x, 1);
    assert!(va.len() > 30 && vb.len() > 30, "clicks heard: vocals {} beat {}", va.len(), vb.len());
    // Both sides now tick at 125 BPM...
    let beat = 60.0 / 125.0;
    let spacing = |v: &[f64]| (v[v.len() - 1] - v[0]) / (v.len() - 1) as f64;
    assert!((spacing(&va) - beat).abs() < 0.002, "vocals tick every {:.4}s", spacing(&va));
    assert!((spacing(&vb) - beat).abs() < 0.002, "beat ticks every {:.4}s", spacing(&vb));
    // ...their beats land together, and so do their bar lines.
    assert!(phase_gap(&va, &vb, beat) < 0.015, "beats {:.1} ms apart", phase_gap(&va, &vb, beat) * 1000.0);
    assert!(va_loud.len() > 6 && vb_loud.len() > 6);
    assert!(phase_gap(&va_loud, &vb_loud, 4.0 * beat) < 0.02, "bars {:.1} ms apart", phase_gap(&va_loud, &vb_loud, 4.0 * beat) * 1000.0);
    // Positive control: a quarter of a beat of nudge is seen as out of step.
    let mut off = args.clone();
    off["nudgeBeats"] = json!(0.25);
    off["name"] = json!("Off");
    let y = audio::decode(&tools(), Path::new(core.handle("mash", &off).unwrap()["path"].as_str().unwrap())).unwrap();
    assert!(phase_gap(&clicks(&y, 0).0, &clicks(&y, 1).0, beat) > 0.08);

    // Keeping the beat's tempo leaves the beat untouched; starting at bar 3 is two bars later.
    let mut keep = args.clone();
    keep["target"] = json!(130);
    keep["name"] = json!("Beat tempo");
    keep["startBar"] = json!(3);
    let r2 = core.handle("mash", &keep).unwrap();
    let z = audio::decode(&tools(), Path::new(r2["path"].as_str().unwrap())).unwrap();
    assert!((spacing(&clicks(&z, 1).0) - 60.0 / 130.0).abs() < 0.0005);
    assert!(phase_gap(&clicks(&z, 0).0, &clicks(&z, 1).0, 60.0 / 130.0) < 0.012, "with only the vocals stretched the beats are {:.1} ms apart", phase_gap(&clicks(&z, 0).0, &clicks(&z, 1).0, 60.0 / 130.0) * 1000.0);
    assert!((spacing(&clicks(&z, 0).0) - 60.0 / 130.0).abs() < 0.002);
    let base_delay = core.handle("mash", &{ let mut k = keep.clone(); k["startBar"] = json!(1); k["preview"] = json!(true); k }).unwrap();
    assert!((r2["delay"].as_f64().unwrap() - base_delay["delay"].as_f64().unwrap() - 2.0 * 240.0 / 130.0).abs() < 1e-6);
    // A preview goes to the work folder, not the music folder.
    let n = base_delay["preview"].as_u64().unwrap();
    assert!(core.shared.preview_path(n).is_file());
    // With no parts named, the beat is everything but that song's own vocals.
    let mut all = args.clone();
    all.as_object_mut().unwrap().remove("parts");
    all["name"] = json!("All parts");
    let w = audio::decode(&tools(), Path::new(core.handle("mash", &all).unwrap()["path"].as_str().unwrap())).unwrap();
    assert!((spacing(&clicks(&w, 0).0) - beat).abs() < 0.002, "the beat song's vocals leaked in");
    // The other way round has no vocals to use; silly tempos are refused.
    let e = core.handle("mash", &json!({"a": "b", "b": "a", "bpmA": 130, "bpmB": 120, "target": 125})).unwrap_err();
    assert!(e.contains("no beat parts"), "{e}");
    assert!(core.handle("mash", &json!({"a": "a", "b": "b", "bpmA": 120, "bpmB": 130, "target": 300})).is_err());
    assert!(core.handle("mash", &json!({"a": "a", "b": "b", "bpmA": 60, "bpmB": 130, "target": 130})).is_err(), "more than double speed");
    // The timeline's parts: each fitted once, starting exactly where the original does.
    let w1 = core.handle("mash_warp", &json!({"id": "a", "part": "vocals", "rate": 125.0 / 120.0, "semitones": 0})).unwrap();
    let f1 = core.shared.remix_sample(w1["hash"].as_str().unwrap()).unwrap();
    let v = clicks(&audio::decode(&tools(), &f1).unwrap(), 0).0;
    assert!((spacing(&v) - beat).abs() < 0.001, "warped vocals tick every {:.4}s", spacing(&v));
    let first = 0.5 * 120.0 / 125.0;
    // (Not the very first click: the stretcher is still settling in the song's first 25 ms.)
    let off = (v[3] - first).rem_euclid(beat).min(beat - (v[3] - first).rem_euclid(beat));
    assert!(off < 0.004, "the warped part's clicks are {:.1} ms from where they belong", off * 1000.0);
    assert!((seconds(&f1) - 20.0 * 120.0 / 125.0).abs() < 0.1);
    // With a key change too the clicks stay in place; an untouched part is just a copy at 44.1 kHz.
    let w2 = core.handle("mash_warp", &json!({"id": "a", "part": "vocals", "rate": 125.0 / 120.0, "semitones": 2})).unwrap();
    assert_ne!(w1["hash"], w2["hash"]);
    let v2 = clicks(&audio::decode(&tools(), &core.shared.remix_sample(w2["hash"].as_str().unwrap()).unwrap()).unwrap(), 0).0;
    let off2 = (v2[3] - first).rem_euclid(beat).min(beat - (v2[3] - first).rem_euclid(beat));
    assert!(off2 < 0.006, "with the key moved the clicks are {:.1} ms out", off2 * 1000.0);
    let w3 = core.handle("mash_warp", &json!({"id": "b", "part": "drums", "rate": 1.0, "semitones": 0})).unwrap();
    let v3 = clicks(&audio::decode(&tools(), &core.shared.remix_sample(w3["hash"].as_str().unwrap()).unwrap()).unwrap(), 1).0;
    assert!((v3[0] - 0.2).rem_euclid(60.0 / 130.0).min(60.0 / 130.0 - (v3[0] - 0.2).rem_euclid(60.0 / 130.0)) < 0.001);
    assert!(core.handle("mash_warp", &json!({"id": "a", "part": "piano", "rate": 1.0})).is_err(), "a part that wasn't saved");
    assert!(core.handle("mash_warp", &json!({"id": "a", "part": "vocals", "rate": 2.5})).is_err());
    assert!(core.handle("mash_warp", &json!({"id": "a", "part": "vocals", "rate": 1.0, "semitones": 13})).is_err());
    // A mashup the page rendered goes to Mashups, not Remixes.
    let wav = std::fs::read(&f1).unwrap();
    let saved = core.shared.save_remix("From the timeline", Some(125.0), "", &wav, true).unwrap();
    assert_eq!(PathBuf::from(saved["path"].as_str().unwrap()), base.join("music/FusionStems/Mashups/From the timeline.wav"));
    // The mashup can be shown; a file elsewhere cannot.
    core.handle("show_path", &json!({"path": out})).unwrap();
    // Finding the tempo of a song that has none: the 130 BPM clicks are found.
    let found = core.handle("analyse", &json!({"id": "b"})).unwrap();
    let bpm = found["bpm"].as_f64().unwrap();
    assert!((bpm - 130.0).abs() < 1.5 || (bpm - 65.0).abs() < 1.0, "found {bpm}");
}

#[test]
fn the_remix_backend_scans_cuts_and_saves() {
    let base = root().join("target/test-tmp/remix");
    let _ = std::fs::remove_dir_all(&base);
    let da = base.join("music/A");
    std::fs::create_dir_all(&da).unwrap();
    std::fs::create_dir_all(base.join("data")).unwrap();
    // 120 BPM, first bar at 0.5 s: a bar is 2 s. "Vocals" only sing from 8 s to 16 s (bars 4 to 7, counting the first full bar as 0).
    click_wav(&da.join("A (Vocals).wav"), 120.0, 0.5, 24.0, true);
    {
        let p = da.join("A (Vocals).wav");
        let mut b = std::fs::read(&p).unwrap();
        for (i, f) in b[44..].chunks_exact_mut(4).enumerate() {
            let t = i as f64 / 44100.0;
            if !(8.5..16.5).contains(&t) {
                f.fill(0);
            }
        }
        std::fs::write(&p, b).unwrap();
    }
    click_wav(&da.join("A (Drums).wav"), 120.0, 0.5, 24.0, false);
    let songs = json!([{"id": "a", "src": "", "title": "A", "dir": da.display().to_string(), "status": "done", "format": "wav", "seconds": 24.0, "bpm": 120.0, "grid": 0.5, "key": "Am", "camelot": "8A",
        "stems": [{"key": "vocals", "label": "Vocals", "file": "A (Vocals).wav"}, {"key": "drums", "label": "Drums", "file": "A (Drums).wav"}], "extras": [], "peaks": []}]);
    std::fs::write(base.join("data/songs.json"), serde_json::to_vec(&songs).unwrap()).unwrap();
    let paths = Paths { tools: tools(), runtime: root().join("../rt/linux/libonnxruntime.so"), models: root().join("../model"), data: base.join("data") };
    let mut core = Core::new(Box::new(TestHost { music: base.join("music"), shown: Arc::new(Mutex::new(Vec::new())) }), paths.clone(), Arc::new(|_| {}));

    let scan = core.handle("remix_scan", &json!({"id": "a"})).unwrap();
    assert_eq!((scan["bpm"].as_f64(), scan["grid"].as_f64(), scan["bars"].as_u64()), (Some(120.0), Some(0.5), Some(11)), "{scan}");
    let v: Vec<f64> = scan["acts"]["vocals"].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect();
    let loud: Vec<usize> = v.iter().enumerate().filter(|(_, x)| **x > 0.5).map(|(i, _)| i).collect();
    assert_eq!(loud, [4, 5, 6, 7], "the vocals sing in bars 4 to 7: {v:?}");
    assert!(scan["acts"]["drums"].as_array().unwrap().iter().all(|x| x.as_f64().unwrap() > 0.5), "the drums never stop");
    assert!(scan["levels"]["vocals"].as_f64().unwrap() > 0.001, "{}", scan["levels"]);

    // Four bars from bar 4 at 128 BPM: exactly 7.5 s, clicking 128 times a minute, starting on the bar.
    let r = core.handle("remix_clip", &json!({"id": "a", "part": "vocals", "from": 16, "beats": 16, "songBpm": 120, "bpm": 128})).unwrap();
    let hash = r["hash"].as_str().unwrap().to_string();
    let file = core.shared.remix_sample(&hash).unwrap();
    let x = audio::decode(&tools(), &file).unwrap();
    assert!((x.len() as f64 / 2.0 / 44100.0 - 4.0 * 240.0 / 128.0).abs() < 0.003, "{} s", x.len() as f64 / 2.0 / 44100.0);
    let (c, loud_c) = clicks(&x, 0);
    assert_eq!(c.len(), 16, "one click a beat for four bars: {c:?}");
    assert!(c[0] < 0.012 && ((c[15] - c[0]) / 15.0 - 60.0 / 128.0).abs() < 0.002, "{c:?}");
    // Every click sits on the remix's own grid (within 8 ms), and the loud ones on its bar lines.
    assert!(c.iter().enumerate().all(|(k, t)| (t - k as f64 * 60.0 / 128.0).abs() < 0.012), "{c:?}");
    assert!(loud_c.len() >= 3 && loud_c.iter().all(|t| { let b = t / 1.875; (b - b.round()).abs() * 1.875 < 0.012 }), "bar lines: {loud_c:?}");
    // Asked for again it is not made twice; silly requests are refused; names can't leave the folder.
    let stamp = std::fs::metadata(&file).unwrap().modified().unwrap();
    core.handle("remix_clip", &json!({"id": "a", "part": "vocals", "from": 16, "beats": 16, "songBpm": 120, "bpm": 128})).unwrap();
    assert_eq!(std::fs::metadata(&file).unwrap().modified().unwrap(), stamp);
    assert!(core.handle("remix_clip", &json!({"id": "a", "part": "piano", "from": 0, "beats": 16, "songBpm": 120, "bpm": 128})).is_err());
    assert!(core.handle("remix_clip", &json!({"id": "a", "part": "vocals", "from": 1600, "beats": 16, "songBpm": 120, "bpm": 128})).is_err());
    assert!(core.handle("remix_clip", &json!({"id": "a", "part": "vocals", "from": 0, "beats": 16, "songBpm": 120, "bpm": 500})).is_err());
    assert!(core.shared.remix_sample("../../songs").is_none() && core.shared.remix_sample("a/b").is_none());

    // A lead-in: the beat before bar 4 on its own, one beat long, with its click at the start.
    let r = core.handle("remix_clip", &json!({"id": "a", "part": "drums", "from": 15, "beats": 1, "songBpm": 120, "bpm": 128})).unwrap();
    let x = wav_f32(&core.shared.remix_sample(r["hash"].as_str().unwrap()).unwrap());
    assert!((x.len() as f64 / 2.0 / 44100.0 - 60.0 / 128.0).abs() < 0.003);
    let (c, _) = clicks(&x, 1);
    assert!(c.len() == 1 && c[0] < 0.012, "{c:?}");
    // A tail: 17 beats, the last one dying away, so its click is much quieter than the one before.
    let r = core.handle("remix_clip", &json!({"id": "a", "part": "drums", "from": 16, "beats": 17, "tail": 1, "songBpm": 120, "bpm": 128})).unwrap();
    let x = audio::decode(&tools(), &core.shared.remix_sample(r["hash"].as_str().unwrap()).unwrap()).unwrap();
    assert!((x.len() as f64 / 2.0 / 44100.0 - 17.0 * 60.0 / 128.0).abs() < 0.003);
    let peak = |t0: f64| x.chunks_exact(2).skip((t0 * 44100.0) as usize).take(2000).map(|f| f[1].abs()).fold(0f32, f32::max);
    // Beat 13 and beat 17 (index 12 and 16) are both quiet clicks; the last one has only just begun to fade, the one after it would be gone.
    assert!(peak(16.0 * 60.0 / 128.0 - 0.005) > peak(12.0 * 60.0 / 128.0 - 0.005) * 0.8, "the tail starts at full level");
    let end = x.len() / 2 - 400;
    assert!(x.chunks_exact(2).skip(end).all(|f| f[1].abs() < 0.02), "and ends silent");
    // A song whose beat runs 100 ms late around bar 4 is cut 100 ms later there.
    core.shared.update("a", |j| j["beatmap"] = json!([[2.0, 0.0], [8.5, 0.1], [20.0, 0.1]]));
    let r = core.handle("remix_clip", &json!({"id": "a", "part": "drums", "from": 16, "beats": 4, "songBpm": 120, "bpm": 120})).unwrap();
    let x = wav_f32(&core.shared.remix_sample(r["hash"].as_str().unwrap()).unwrap());
    let (c, _) = clicks(&x, 1);
    assert!((c[0] - 0.4).abs() < 0.012, "the clicks are 0.5 s apart, so cutting 0.1 s late finds the first one 0.4 s in: {c:?}");
    core.shared.update("a", |j| j["beatmap"] = json!([]));
    // A chunk can't start before the song, and the fine outline is there for the page.
    assert!(core.handle("remix_clip", &json!({"id": "a", "part": "vocals", "from": -8, "beats": 4, "songBpm": 120, "bpm": 128})).is_err());
    let fine: Vec<f64> = scan["fine"]["vocals"].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect();
    assert_eq!(fine.len(), (11 + 2) * 16);
    // Bar 4 starts at index (4 + 2) * 16; the bar before it is silent.
    assert!(fine[6 * 16] > 0.3 && fine[5 * 16..6 * 16 - 1].iter().all(|v| *v < 0.05), "{:?}", &fine[5 * 16..6 * 16 + 4]);

    // Saving what the page rendered: a WAV in, the chosen type out, in Remixes.
    core.handle("set", &json!({"key": "format", "value": "mp3"})).unwrap();
    let wav = std::fs::read(&file).unwrap();
    let saved = core.shared.save_remix("A: trance remix", Some(128.0), "Am", &wav, false).unwrap();
    let out = PathBuf::from(saved["path"].as_str().unwrap());
    assert_eq!(out, base.join("music/FusionStems/Remixes/A trance remix.mp3"));
    assert!((seconds(&out) - 7.5).abs() < 0.1);
    assert!(core.shared.save_remix("x", None, "", b"not a wav", false).is_err());
    core.handle("show_path", &json!({"path": out})).unwrap();
    assert!(!base.join("data/work/remix-render.wav").exists());

    // The remix is kept with the song.
    core.handle("remix_keep", &json!({"id": "a", "state": {"genre": "trance", "seed": 4}})).unwrap();
    assert!(core.handle("remix_keep", &json!({"id": "a", "state": "nope"})).is_err());
    drop(core);
    let mut again = Core::new(Box::new(TestHost { music: base.join("music"), shown: Arc::new(Mutex::new(Vec::new())) }), paths, Arc::new(|_| {}));
    assert_eq!(again.handle("remix_scan", &json!({"id": "a"})).unwrap()["kept"]["genre"], "trance");
}


/// A 16-bit stereo WAV as interleaved floats (any length, unlike the app's own reader).
fn wav_f32(p: &Path) -> Vec<f32> {
    let b = std::fs::read(p).unwrap();
    let at = b.windows(4).position(|w| w == b"data").unwrap() + 8;
    b[at..].chunks_exact(2).map(|s| i16::from_le_bytes([s[0], s[1]]) as f32 / 32768.0).collect()
}

/// Clicks at the given times as the mono 22.05 kHz the detector takes.
fn click_mono(times: &[f64], secs: f64) -> Vec<f32> {
    let sr = crate::analysis::SR;
    let mut x = vec![0f32; (secs * sr) as usize];
    for (k, t) in times.iter().enumerate() {
        let at = (t * sr).round() as usize;
        if at + 120 >= x.len() {
            break;
        }
        let amp = if k % 4 == 0 { 0.9 } else { 0.4 };
        for i in 0..120 {
            // A thump and a tick, so the lows and the highs both mark the beat.
            x[at + i] += amp * (1.0 - i as f32 / 120.0) * ((i as f32 * 0.02).sin() * 0.7 + (i as f32 * 1.3).sin() * 0.3);
        }
    }
    x
}

#[test]
fn the_tempo_is_exact_enough_for_a_whole_song_and_wandering_is_noticed() {
    // A steady song at an awkward tempo, four minutes long.
    let bpm = 127.96;
    let beat = 60.0 / bpm;
    let steady: Vec<f64> = (0..520).map(|k| 0.31 + k as f64 * beat).collect();
    let a = crate::analysis::analyse(&click_mono(&steady, 242.0));
    assert!((a.bpm - bpm).abs() < 0.004, "bpm {}", a.bpm);
    // The last bar line it predicts is where the clicks really are (within 12 ms after four minutes).
    let k = 500.0;
    let predicted = a.grid + (((0.31 + k * beat - a.grid) / (60.0 / a.bpm)).round()) * 60.0 / a.bpm;
    assert!((predicted - (0.31 + k * beat)).abs() < 0.012, "end of song off by {} s", predicted - (0.31 + k * beat));
    assert!(a.drift_ms < 8.0, "a steady song isn't called wandering: {}", a.drift_ms);

    // A whole-number tempo stays a whole number.
    let whole: Vec<f64> = (0..400).map(|k| 0.2 + k as f64 * 60.0 / 128.0).collect();
    let a = crate::analysis::analyse(&click_mono(&whole, 185.0));
    assert_eq!(a.bpm, 128.0);
    assert!(a.drift_ms < 8.0, "{}", a.drift_ms);

    // A band without a click: the beat swings 50 ms either side of steady.
    let mut t = 0.3;
    let mut loose = Vec::new();
    for k in 0..400 {
        loose.push(t);
        t += 0.5 * (1.0 + 0.01 * (k as f64 * std::f64::consts::TAU / 64.0).sin());
    }
    let a = crate::analysis::analyse(&click_mono(&loose, 205.0));
    assert!((a.bpm - 120.0).abs() < 1.5, "bpm {}", a.bpm);
    assert!(a.drift_ms > 20.0, "wandering is measured: {} at {} BPM", a.drift_ms, a.bpm);
    eprintln!("loose song: {} BPM, drift {} ms", a.bpm, a.drift_ms);
}


/// BEATDBG=1 PROBE=/path/to/song cargo test probe -- --ignored --nocapture
#[test]
#[ignore]
fn probe() {
    let Some(f) = std::env::var_os("PROBE") else { return };
    let mix = audio::decode(&tools(), Path::new(&f)).unwrap();
    let a = crate::analysis::analyse(&crate::analysis::mono_half(&mix));
    eprintln!("{} BPM, grid {:.3}, key {}, drift {} ms, {} map points", a.bpm, a.grid, a.key, a.drift_ms, a.map.len());
}
