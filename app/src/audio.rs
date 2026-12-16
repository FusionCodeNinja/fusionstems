//! ffmpeg in and out: any song to 44.1 kHz stereo floats, and raw stems to
//! WAV, FLAC or MP3 files.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::engine::SR;

/// Longest song taken: half an hour (about 640 MB of samples in memory).
pub const MAX_SECONDS: usize = 1800;

pub const AUDIO_EXT: &[&str] = &["mp3", "wav", "flac", "m4a", "aac", "ogg", "opus", "wma", "aif", "aiff", "alac", "mp4", "webm", "mka"];

pub fn exe(name: &str) -> String {
    if cfg!(windows) { format!("{name}.exe") } else { name.to_string() }
}

pub fn hidden(c: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000);
    }
    c
}

pub fn is_audio(p: &Path) -> bool {
    p.extension().map(|e| AUDIO_EXT.contains(&e.to_string_lossy().to_ascii_lowercase().as_str())).unwrap_or(false)
}

/// The whole song, interleaved stereo at 44.1 kHz.
pub fn decode(tools: &Path, file: &Path) -> Result<Vec<f32>, String> {
    let limit = (MAX_SECONDS + 2).to_string();
    let mut child = hidden(Command::new(tools.join(exe("ffmpeg"))).args(["-hide_banner", "-nostdin", "-loglevel", "error", "-i"]).arg(file).args(["-map", "0:a:0", "-ac", "2", "-ar", "44100", "-t", &limit, "-f", "f32le", "pipe:1"]))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Couldn't start ffmpeg: {e}"))?;
    #[cfg(windows)]
    crate::native::assign_to_job(child.id());
    let mut bytes = Vec::new();
    child.stdout.take().unwrap().read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    let _ = child.wait();
    let frames = bytes.len() / 8;
    if frames < SR / 2 {
        return Err("That file is too short, or isn't audio FusionStems can read.".into());
    }
    if frames > MAX_SECONDS * SR {
        return Err("That file is longer than 30 minutes. FusionStems works on single songs.".into());
    }
    // Float files can carry NaN or huge values; they would break the maths.
    Ok(bytes[..frames * 8].chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).map(|x| if x.is_finite() { x.clamp(-8.0, 8.0) } else { 0.0 }).collect())
}

pub fn ext(fmt: &str) -> Result<&'static str, String> {
    match fmt {
        "wav" => Ok("wav"),
        "flac" => Ok("flac"),
        "mp3" => Ok("mp3"),
        _ => Err("That file type isn't offered.".into()),
    }
}

/// How the files are written: WAV sample size and MP3 bitrate.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Quality {
    pub bits: u32,
    pub kbps: u32,
}

impl Default for Quality {
    fn default() -> Self {
        Quality { bits: 16, kbps: 320 }
    }
}

fn codec(fmt: &str, q: Quality) -> Result<Vec<String>, String> {
    let v: Vec<&str> = match (fmt, q.bits) {
        ("wav", 24) => vec!["-c:a", "pcm_s24le", "-f", "wav"],
        ("wav", 32) => vec!["-c:a", "pcm_f32le", "-f", "wav"],
        ("wav", _) => vec!["-c:a", "pcm_s16le", "-f", "wav"],
        ("flac", 24) | ("flac", 32) => vec!["-c:a", "flac", "-sample_fmt", "s32", "-bits_per_raw_sample", "24", "-f", "flac"],
        ("flac", _) => vec!["-c:a", "flac", "-sample_fmt", "s16", "-f", "flac"],
        ("mp3", _) => {
            let rate = match q.kbps { 192 => "192k", 256 => "256k", _ => "320k" };
            return Ok(["-c:a", "libmp3lame", "-b:a", rate, "-f", "mp3"].iter().map(|x| x.to_string()).collect());
        }
        _ => return Err("That file type isn't offered.".into()),
    };
    Ok(v.into_iter().map(String::from).collect())
}

/// Title, and tempo and key where the file type has a place for them.
fn tags(fmt: &str, title: &str, bpm: Option<f64>, key: &str) -> Vec<String> {
    let mut v = vec!["-metadata".to_string(), format!("title={title}")];
    let (kb, kk) = match fmt { "mp3" => ("TBPM", "TKEY"), "flac" => ("BPM", "INITIALKEY"), _ => return v };
    if let Some(b) = bpm.filter(|b| *b > 0.0) {
        v.extend(["-metadata".to_string(), format!("{kb}={}", b.round())]);
    }
    if !key.is_empty() {
        v.extend(["-metadata".to_string(), format!("{kk}={key}")]);
    }
    v
}

pub struct Tags<'a> {
    pub title: &'a str,
    pub bpm: Option<f64>,
    pub key: &'a str,
}

/// What ffmpeg complained about, in words that say what to do. `what` is
/// the job that failed ("save the mix").
fn why(stderr: &[u8], what: &str, out: &Path) -> String {
    let text = String::from_utf8_lossy(stderr).to_lowercase();
    let folder = out.parent().map(|p| p.display().to_string()).unwrap_or_default();
    if text.contains("no space left") || text.contains("not enough space") || text.contains("disk full") {
        format!("Couldn't {what}: the disk is full. Free some room and try again.")
    } else if text.contains("permission denied") || text.contains("access is denied") {
        format!("Couldn't {what}: Windows wouldn't let the file be written. The folder {folder} may be read-only, or a file of that name is open in another program.")
    } else if text.contains("no such file or directory") {
        format!("Couldn't {what}: one of the song's files, or the folder {folder}, has been moved or deleted.")
    } else if text.contains("invalid data found") || text.contains("could not find codec parameters") || text.contains("error while decoding") {
        format!("Couldn't {what}: one of the song's files is damaged. Split the song again.")
    } else if text.contains("cannot allocate memory") || text.contains("out of memory") {
        format!("Couldn't {what}: the PC ran out of memory. Close other programs and try again.")
    } else {
        let last = text.lines().map(|l| l.trim()).filter(|l| !l.is_empty()).last().unwrap_or("").chars().take(160).collect::<String>();
        if last.is_empty() { format!("Couldn't {what}. Try again; if it keeps happening, restart FusionStems.") } else { format!("Couldn't {what}. The audio tool said: {last}") }
    }
}

/// Runs a prepared ffmpeg command that writes `part`, then moves it to `out`.
fn run_to(c: &mut Command, part: &Path, out: &Path, what: &str) -> Result<(), String> {
    let child = hidden(c).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(|e| format!("Couldn't start ffmpeg: {e}"))?;
    #[cfg(windows)]
    crate::native::assign_to_job(child.id());
    let o = child.wait_with_output().map_err(|e| format!("Couldn't {what}: {e}"))?;
    if !o.status.success() || std::fs::metadata(part).map(|m| m.len() < 64).unwrap_or(true) {
        let _ = std::fs::remove_file(part);
        return Err(why(&o.stderr, what, out));
    }
    let _ = std::fs::remove_file(out);
    std::fs::rename(part, out).map_err(|e| format!("Couldn't {what}: {} couldn't be written ({e}). It may be open in another program.", out.display()))
}

fn part_of(out: &Path) -> PathBuf {
    let mut s = out.as_os_str().to_os_string();
    s.push(".part");
    PathBuf::from(s)
}

/// The sum of one or more raw stems (f32 stereo files of equal length) as a
/// finished audio file.
/// `gain` scales the sum (0.5 averages two passes of the same part).
pub fn encode(tools: &Path, raws: &[PathBuf], gain: f32, out: &Path, fmt: &str, q: Quality, t: &Tags) -> Result<(), String> {
    let part = part_of(out);
    let mut child = hidden(Command::new(tools.join(exe("ffmpeg"))).args(["-hide_banner", "-loglevel", "error", "-y", "-f", "f32le", "-ar", "44100", "-ac", "2", "-i", "pipe:0"]).args(tags(fmt, t.title, t.bpm, t.key)).args(codec(fmt, q)?).arg(&part))
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Couldn't start ffmpeg: {e}"))?;
    #[cfg(windows)]
    crate::native::assign_to_job(child.id());
    let mut files = Vec::new();
    for r in raws {
        files.push(std::fs::File::open(r).map_err(|e| e.to_string())?);
    }
    let mut stdin = child.stdin.take().unwrap();
    let mut bufs = vec![vec![0u8; 1 << 16]; files.len()];
    let mut fed = true;
    'feed: loop {
        let mut n = usize::MAX;
        for (f, b) in files.iter_mut().zip(bufs.iter_mut()) {
            let mut got = 0;
            while got < b.len() {
                match f.read(&mut b[got..]) {
                    Ok(0) => break,
                    Ok(k) => got += k,
                    Err(e) => return Err(e.to_string()),
                }
            }
            n = n.min(got / 4 * 4);
        }
        if n == 0 || n == usize::MAX {
            break;
        }
        if files.len() > 1 || gain != 1.0 {
            let (first, rest) = bufs.split_first_mut().unwrap();
            for i in (0..n).step_by(4) {
                let mut x = f32::from_le_bytes([first[i], first[i + 1], first[i + 2], first[i + 3]]);
                for b in rest.iter() {
                    x += f32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
                }
                first[i..i + 4].copy_from_slice(&(x * gain).to_le_bytes());
            }
        }
        if stdin.write_all(&bufs[0][..n]).is_err() {
            fed = false;
            break 'feed;
        }
    }
    drop(stdin);
    let o = child.wait_with_output().map_err(|e| format!("Couldn't save {}: {e}", out.display()))?;
    if !(o.status.success() && fed) || std::fs::metadata(&part).map(|m| m.len() < 64).unwrap_or(true) {
        let _ = std::fs::remove_file(&part);
        return Err(why(&o.stderr, &format!("save {}", out.file_name().unwrap_or_default().to_string_lossy()), out));
    }
    let _ = std::fs::remove_file(out);
    std::fs::rename(&part, out).map_err(|e| format!("Couldn't save {}: {e}", out.display()))
}

/// Tidying a file on its way out: taking hiss off, and making it louder.
#[derive(Clone, Copy, Debug, Default)]
pub struct Finish {
    /// 0 off, 1 light, 2 strong.
    pub hiss: u8,
    /// Extra loudness in dB, 0 to 12. Peaks that would go over are held
    /// back by a limiter, so louder never means chopped.
    pub louder: f64,
}

impl Finish {
    /// The ffmpeg filters, each with a leading comma (empty when there is nothing to do).
    pub fn filters(&self) -> String {
        let mut f = String::new();
        match self.hiss {
            1 => f.push_str(",afftdn=nr=10:nf=-45"),
            2 => f.push_str(",afftdn=nr=20:nf=-38"),
            _ => {}
        }
        let up = self.louder.clamp(0.0, 12.0);
        if up > 0.05 {
            f.push_str(&format!(",volume={up:.1}dB,alimiter=limit=0.85:level=false:attack=5:release=80"));
        }
        f
    }
}

/// How a saved mix differs from just adding the parts up.
#[derive(Clone, Debug)]
pub struct MixOpts {
    /// (file, volume 0 to 2, pan -1 left to 1 right)
    pub inputs: Vec<(PathBuf, f64, f64)>,
    /// Speed, 0.5 to 1.5, pitch kept.
    pub tempo: f64,
    /// Key change in semitones, -12 to 12, speed kept.
    pub semitones: f64,
    /// Only this stretch of the song, in seconds.
    pub range: Option<(f64, f64)>,
    pub finish: Finish,
}

/// Finished part files mixed into one file.
/// Returns how many dB the mix had to be turned down to stay under the
/// ceiling (0 when it fitted as it was).
pub fn mix(tools: &Path, o: &MixOpts, out: &Path, fmt: &str, q: Quality, t: &Tags) -> Result<f64, String> {
    let live: Vec<&(PathBuf, f64, f64)> = o.inputs.iter().filter(|(_, g, _)| *g > 0.0005).collect();
    if live.is_empty() {
        return Err("Every part is muted, so there's nothing to save.".into());
    }
    let part = part_of(out);
    let mut c = Command::new(tools.join(exe("ffmpeg")));
    c.args(["-hide_banner", "-nostdin", "-loglevel", "error", "-y"]);
    let mut graph = String::new();
    for (i, (p, g, pan)) in live.iter().enumerate() {
        c.arg("-i").arg(p);
        // The same balance law as the mixer: the far side fades, the near side stays.
        let pan = pan.clamp(-1.0, 1.0);
        let (l, r) = ((1.0 - pan).min(1.0), (1.0 + pan).min(1.0));
        graph.push_str(&format!("[{i}:a]aformat=channel_layouts=stereo,volume={:.4},pan=stereo|c0={l:.4}*c0|c1={r:.4}*c1[v{i}];", g.clamp(0.0, 2.0)));
    }
    for i in 0..live.len() {
        graph.push_str(&format!("[v{i}]"));
    }
    graph.push_str(&format!("amix=inputs={}:normalize=0:duration=longest", live.len()));
    if let Some((a, b)) = o.range.filter(|(a, b)| b - a >= 0.2 && *a >= 0.0) {
        graph.push_str(&format!(",atrim=start={a:.4}:end={b:.4},asetpts=PTS-STARTPTS"));
    }
    let semi = o.semitones.clamp(-12.0, 12.0);
    if semi.abs() > 0.001 {
        // Play faster or slower to move the pitch, then stretch time back.
        let r = 2f64.powf(semi / 12.0);
        graph.push_str(&format!(",asetrate={:.3},aresample=44100,atempo={:.6}", 44100.0 * r, 1.0 / r));
    }
    let tempo = o.tempo.clamp(0.5, 1.5);
    if (tempo - 1.0).abs() > 0.001 {
        graph.push_str(&format!(",atempo={tempo:.6}"));
    }
    let hiss = Finish { hiss: o.finish.hiss, louder: 0.0 }.filters();
    graph.push_str(&hiss);
    // First the mix is only measured. Parts turned up, or added without the
    // one that was cancelling them, can go over full level, and a file can't
    // hold that: it would be chopped flat. So a mix that is too loud is
    // turned down as a whole by just enough.
    let mut probe = Command::new(tools.join(exe("ffmpeg")));
    probe.args(["-hide_banner", "-nostdin", "-loglevel", "info", "-y"]);
    for (p, _, _) in live.iter() {
        probe.arg("-i").arg(p);
    }
    probe.args(["-filter_complex", &format!("{graph},astats=measure_perchannel=none:measure_overall=Peak_level[m]"), "-map", "[m]", "-f", "null", "-"]);
    let child = hidden(&mut probe).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(|e| format!("Couldn't start ffmpeg: {e}"))?;
    #[cfg(windows)]
    crate::native::assign_to_job(child.id());
    let seen = child.wait_with_output().map_err(|e| format!("Couldn't save the mix: {e}"))?;
    if !seen.status.success() {
        return Err(why(&seen.stderr, "save the mix", out));
    }
    let peak = String::from_utf8_lossy(&seen.stderr).lines().filter_map(|l| l.split("Peak level dB:").nth(1).and_then(|v| v.trim().parse::<f64>().ok())).last();
    let down = match peak {
        Some(p) if p > -0.1 => ((p + 0.3) * 10.0).ceil() / 10.0,
        _ => 0.0,
    };
    if down > 0.0 {
        graph.push_str(&format!(",volume={:.2}dB", -down));
    }
    // Louder comes last, after the mix has been brought under the ceiling, so the limiter only has the asked-for extra to hold.
    graph.push_str(&Finish { hiss: 0, louder: o.finish.louder }.filters());
    graph.push_str("[m]");
    c.args(["-filter_complex", &graph, "-map", "[m]", "-ar", "44100"]).args(tags(fmt, t.title, t.bpm.map(|b| b * tempo), t.key)).args(codec(fmt, q)?).arg(&part);
    run_to(&mut c, &part, out, "save the mix")?;
    Ok(down)
}

/// ffmpeg's atempo swallows the first 1024 samples it is given, so what
/// comes out is early. This is by how much (seconds of output) after an
/// optional key change and an optional tempo change, as the filters here
/// chain them. Measured: -23 ms / rate across 0.6x to 1.9x.
pub fn stretch_early(rate: f64, semitones: f64) -> f64 {
    const LOST: f64 = 1024.0 / 44100.0;
    let mut early = 0.0;
    if semitones.abs() > 0.001 {
        early = LOST * 2f64.powf(semitones / 12.0);
    }
    if (rate - 1.0).abs() > 0.0005 {
        early = (early + LOST) / rate;
    }
    early
}

/// A mashup: one song's vocals over another song's beat, both moved to the
/// same tempo.
#[derive(Clone, Debug)]
pub struct MashOpts {
    pub vocals: PathBuf,
    /// The beat's part files, added together.
    pub beat: Vec<PathBuf>,
    /// Speed factors (new tempo / old tempo), pitch kept.
    pub vocal_rate: f64,
    pub beat_rate: f64,
    /// Key change for the vocals, in semitones.
    pub semitones: f64,
    /// Seconds before the (already stretched) vocals come in; negative cuts their start off.
    pub delay: f64,
    pub vocal_vol: f64,
    pub beat_vol: f64,
}

pub fn mashup(tools: &Path, o: &MashOpts, out: &Path, fmt: &str, q: Quality, t: &Tags) -> Result<(), String> {
    if o.beat.is_empty() {
        return Err("The beat has no parts to play.".into());
    }
    if !(0.5..=2.0).contains(&o.vocal_rate) || !(0.5..=2.0).contains(&o.beat_rate) {
        return Err("Those two tempos are too far apart to meet.".into());
    }
    let part = part_of(out);
    let mut c = Command::new(tools.join(exe("ffmpeg")));
    c.args(["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-i"]).arg(&o.vocals);
    for b in &o.beat {
        c.arg("-i").arg(b);
    }
    let mut g = String::from("[0:a]aformat=channel_layouts=stereo,aresample=44100");
    let semi = o.semitones.clamp(-12.0, 12.0);
    if semi.abs() > 0.001 {
        let r = 2f64.powf(semi / 12.0);
        g.push_str(&format!(",asetrate={:.3},aresample=44100,atempo={:.6}", 44100.0 * r, 1.0 / r));
    }
    if (o.vocal_rate - 1.0).abs() > 0.0005 {
        g.push_str(&format!(",atempo={:.6}", o.vocal_rate));
    }
    // Each side comes out of the stretcher a little early, by different amounts.
    let delay = o.delay + stretch_early(o.vocal_rate, semi) - stretch_early(o.beat_rate, 0.0);
    if delay > 0.0005 {
        g.push_str(&format!(",adelay={}:all=1", (delay * 1000.0).round() as u64));
    } else if delay < -0.0005 {
        g.push_str(&format!(",atrim=start={:.4},asetpts=PTS-STARTPTS", -delay));
    }
    g.push_str(&format!(",volume={:.4}[v];", o.vocal_vol.clamp(0.0, 2.0)));
    for i in 0..o.beat.len() {
        g.push_str(&format!("[{}:a]aformat=channel_layouts=stereo,aresample=44100[b{i}];", i + 1));
    }
    for i in 0..o.beat.len() {
        g.push_str(&format!("[b{i}]"));
    }
    g.push_str(&format!("amix=inputs={}:normalize=0:duration=longest", o.beat.len()));
    if (o.beat_rate - 1.0).abs() > 0.0005 {
        g.push_str(&format!(",atempo={:.6}", o.beat_rate));
    }
    g.push_str(&format!(",volume={:.4}[b];[v][b]amix=inputs=2:normalize=0:duration=longest[m]", o.beat_vol.clamp(0.0, 2.0)));
    c.args(["-filter_complex", &g, "-map", "[m]", "-ar", "44100"]).args(tags(fmt, t.title, t.bpm, t.key)).args(codec(fmt, q)?).arg(&part);
    run_to(&mut c, &part, out, "make the mashup")
}

/// One part as mono at a low rate, for measuring where it is loud.
pub fn decode_mono(tools: &Path, file: &Path, rate: u32) -> Result<Vec<f32>, String> {
    let r = rate.to_string();
    let limit = (MAX_SECONDS + 2).to_string();
    let mut child = hidden(Command::new(tools.join(exe("ffmpeg"))).args(["-hide_banner", "-nostdin", "-loglevel", "error", "-i"]).arg(file).args(["-map", "0:a:0", "-ac", "1", "-ar", &r, "-t", &limit, "-f", "f32le", "pipe:1"]))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Couldn't start ffmpeg: {e}"))?;
    #[cfg(windows)]
    crate::native::assign_to_job(child.id());
    let mut bytes = Vec::new();
    child.stdout.take().unwrap().read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    let _ = child.wait();
    Ok(bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).map(|x| if x.is_finite() { x } else { 0.0 }).collect())
}

/// A stretch of a part, brought to a new tempo (pitch kept) and optionally a
/// new key, cut to exactly `out_secs` so it loops on the bar.
/// `fade` is how long the end takes to die away (seconds of the result): a
/// few hundredths for a clean cut, or a whole beat so a word that runs over
/// the bar line isn't chopped.
pub fn cut_warp(tools: &Path, file: &Path, start: f64, dur: f64, rate: f64, semitones: f64, out_secs: f64, fade: f64, out: &Path) -> Result<(), String> {
    if !(0.5..=2.0).contains(&rate) {
        return Err("That tempo is too far from the song's own.".into());
    }
    let part = part_of(out);
    // The stretcher settles over its first few hundredths of a second, which
    // would pull the chunk early. So it starts half a second before the bar
    // and that lead-in is cut off afterwards.
    let pre = start.clamp(0.0, 0.5);
    let mut g = String::from("aformat=channel_layouts=stereo,aresample=44100");
    let semi = semitones.clamp(-12.0, 12.0);
    if semi.abs() > 0.001 {
        let r = 2f64.powf(semi / 12.0);
        g.push_str(&format!(",asetrate={:.3},aresample=44100,atempo={:.6}", 44100.0 * r, 1.0 / r));
    }
    if (rate - 1.0).abs() > 0.0005 {
        g.push_str(&format!(",atempo={rate:.6}"));
    }
    // ...and the stretcher's own earliness is put back.
    let lead = pre / rate - stretch_early(rate, semi);
    if lead > 0.0002 {
        g.push_str(&format!(",atrim=start={lead:.5},asetpts=PTS-STARTPTS"));
    } else if lead < -0.0002 {
        g.push_str(&format!(",adelay={:.2}:all=1", -lead * 1000.0));
    }
    let fade = fade.clamp(0.03, out_secs.max(0.03));
    g.push_str(&format!(",apad,atrim=end={out_secs:.5},afade=t=in:d=0.002,afade=t=out:st={:.5}:d={fade:.5}", (out_secs - fade).max(0.0)));
    let mut c = Command::new(tools.join(exe("ffmpeg")));
    c.args(["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-ss", &format!("{:.5}", (start - pre).max(0.0)), "-t", &format!("{:.5}", dur + pre + 0.5), "-i"]).arg(file).args(["-af", &g, "-ar", "44100", "-c:a", "pcm_s16le", "-f", "wav"]).arg(&part);
    run_to(&mut c, &part, out, "fit that piece of the song to the tempo")
}

/// A whole part brought to a new tempo (pitch kept) and optionally a new key,
/// as a 44.1 kHz WAV that starts exactly where the original does: the
/// stretcher's earliness is put back, to the sample. The Mashup timeline plays
/// these, and saves from the same files, so what is heard is what is saved.
pub fn warp_whole(tools: &Path, file: &Path, rate: f64, semitones: f64, out: &Path) -> Result<(), String> {
    if !(0.5..=2.0).contains(&rate) {
        return Err("Those two tempos are too far apart to meet.".into());
    }
    let part = part_of(out);
    let mut g = String::from("aformat=channel_layouts=stereo,aresample=44100");
    let semi = semitones.clamp(-12.0, 12.0);
    if semi.abs() > 0.001 {
        let r = 2f64.powf(semi / 12.0);
        g.push_str(&format!(",asetrate={:.3},aresample=44100,atempo={:.6}", 44100.0 * r, 1.0 / r));
    }
    if (rate - 1.0).abs() > 0.0005 {
        g.push_str(&format!(",atempo={rate:.6}"));
    }
    let early = (stretch_early(rate, semi) * 44100.0).round() as u64;
    if early > 0 {
        g.push_str(&format!(",adelay={early}S:all=1"));
    }
    let limit = (MAX_SECONDS + 2).to_string();
    let mut c = Command::new(tools.join(exe("ffmpeg")));
    c.args(["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-t", &limit, "-i"]).arg(file).args(["-map", "0:a:0", "-af", &g, "-ar", "44100", "-c:a", "pcm_s16le", "-f", "wav"]).arg(&part);
    run_to(&mut c, &part, out, "fit that part to the tempo")
}

/// A finished WAV as the chosen file type.
pub fn transcode(tools: &Path, input: &Path, out: &Path, fmt: &str, q: Quality, t: &Tags, finish: Finish) -> Result<(), String> {
    let part = part_of(out);
    let mut c = Command::new(tools.join(exe("ffmpeg")));
    c.args(["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-i"]).arg(input);
    let af = finish.filters();
    if !af.is_empty() {
        c.args(["-af", &af[1..]]);
    }
    c.args(["-ar", "44100"]).args(tags(fmt, t.title, t.bpm, t.key)).args(codec(fmt, q)?).arg(&part);
    run_to(&mut c, &part, out, "save the file")
}

/// A name Windows accepts as a file or folder.
pub fn safe_name(s: &str) -> String {
    let mut t: String = s.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { ' ' } else { c }).collect();
    t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut t: String = t.chars().take(90).collect();
    while t.ends_with('.') || t.ends_with(' ') {
        t.pop();
    }
    let upper = t.to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&upper.as_str()) || ((upper.starts_with("COM") || upper.starts_with("LPT")) && upper.len() == 4);
    if t.is_empty() || reserved {
        t = format!("Song {t}").trim().to_string();
    }
    t
}
