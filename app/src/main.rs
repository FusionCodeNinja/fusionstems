//! FusionStems for Windows: split a song into vocals, drums, bass and the
//! rest with Demucs (through ONNX Runtime), then audition and remix the
//! parts. ffmpeg (tools folder) reads and writes the audio files.

#![cfg_attr(windows, windows_subsystem = "windows")]
#![cfg_attr(not(windows), allow(dead_code))]

mod analysis;
mod audio;
mod core;
mod engine;
mod look;
#[cfg(windows)]
mod native;
#[cfg(windows)]
mod shell;
#[cfg(windows)]
mod wv2loader;

/// The page's files, compiled into the exe.
pub fn web_file(path: &str) -> Option<(&'static [u8], &'static str)> {
    Some(match path {
        "index.html" => (include_bytes!("../web/index.html"), "text/html; charset=utf-8"),
        "app.css" => (include_bytes!("../web/app.css"), "text/css"),
        "app.js" => (include_bytes!("../web/app.js"), "text/javascript"),
        "remix.js" => (include_bytes!("../web/remix.js"), "text/javascript"),
        "mash.js" => (include_bytes!("../web/mash.js"), "text/javascript"),
        "harmonic.js" => (include_bytes!("../web/harmonic.js"), "text/javascript"),
        "fit.js" => (include_bytes!("../web/fit.js"), "text/javascript"),
        "fb-dsp.js" => (include_bytes!("../web/fb-dsp.js"), "text/javascript"),
        "fb-sounds.js" => (include_bytes!("../web/fb-sounds.js"), "text/javascript"),
        "fb-synth.js" => (include_bytes!("../web/fb-synth.js"), "text/javascript"),
        "fb-engine.js" => (include_bytes!("../web/fb-engine.js"), "text/javascript"),
        "fb-music.js" => (include_bytes!("../web/fb-music.js"), "text/javascript"),
        "fb-starters.js" => (include_bytes!("../web/fb-starters.js"), "text/javascript"),
        "theme.js" => (include_bytes!("../web/theme.js"), "text/javascript"),
        "theme.css" => (include_bytes!("../web/theme.css"), "text/css"),
        "inter.woff2" => (include_bytes!("../web/inter.woff2"), "font/woff2"),
        "Inter-OFL.txt" => (include_bytes!("../web/Inter-OFL.txt"), "text/plain; charset=utf-8"),
        _ => return None,
    })
}

#[cfg(windows)]
fn main() {
    if let Err(e) = shell::run() {
        native::fatal(&e);
    }
}

#[cfg(not(windows))]
fn main() {
    // Linux: the same engine from the command line, for checking it against
    // the original Demucs (model/compare.py).
    //   fusionstems <libonnxruntime.so> <model.onnx> <4|6> <mix.f32> <out prefix>
    let a: Vec<String> = std::env::args().collect();
    if a.len() < 6 {
        eprintln!("usage: fusionstems <libonnxruntime.so> <model.onnx> <4|6> <mix.f32> <out prefix>");
        std::process::exit(2);
    }
    engine::init_runtime(std::path::Path::new(&a[1])).unwrap();
    let mut m = engine::Model::load(std::path::Path::new(&a[2]), a[3] == "6", false, 0).unwrap();
    let raw = std::fs::read(&a[4]).unwrap();
    let mix: Vec<f32> = raw.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    let mut outs: Vec<Vec<u8>> = vec![Vec::new(); m.sources.len()];
    let t = std::time::Instant::now();
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let overlap: f32 = a.get(6).and_then(|x| x.parse().ok()).unwrap_or(0.25);
    m.separate(&mix, overlap, &cancel, |d, n| eprintln!("segment {d}/{n} {:.1}s", t.elapsed().as_secs_f32()), |s, b| {
        for x in b {
            outs[s].extend_from_slice(&x.to_le_bytes());
        }
        Ok(())
    })
    .unwrap();
    for (s, o) in m.sources.iter().zip(&outs) {
        std::fs::write(format!("{}.{s}.f32", a[5]), o).unwrap();
    }
}

#[cfg(test)]
mod tests;
