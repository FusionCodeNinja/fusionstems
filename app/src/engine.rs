//! The separation engine: Hybrid Transformer Demucs (Meta, MIT licence) run
//! through ONNX Runtime. The network's core is in the .onnx file; the STFT in
//! front of it, the inverse STFT behind it and the split into overlapping
//! segments are done here, the same way Demucs' own apply_model does them, so
//! the output matches the original (tests/compare.py checks that).

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use rustfft::num_complex::Complex32;
use rustfft::{Fft, FftPlanner};

pub const SR: usize = 44100;
const NFFT: usize = 4096;
const HOP: usize = 1024;
/// One segment: 7.8 s, the length the model was trained on.
pub const SEG: usize = 343_980;
const FRAMES: usize = 336; // ceil(SEG / HOP)
const BINS: usize = 2048;
const PAD: usize = HOP / 2 * 3;

pub const FOUR: &[&str] = &["drums", "bass", "other", "vocals"];
pub const SIX: &[&str] = &["drums", "bass", "other", "vocals", "guitar", "piano"];

pub struct Model {
    session: ort::session::Session,
    pub sources: &'static [&'static str],
    pub gpu: bool,
    dsp: Dsp,
}

struct Dsp {
    fwd: Arc<dyn Fft<f32>>,
    inv: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    /// 1 / sum of squared windows at each output sample of a segment
    inv_env: Vec<f32>,
}

fn reflect(i: isize, n: usize) -> usize {
    let n = n as isize;
    let mut i = i;
    if i < 0 {
        i = -i;
    }
    if i >= n {
        i = 2 * (n - 1) - i;
    }
    i as usize
}

impl Dsp {
    fn new() -> Dsp {
        let mut p = FftPlanner::<f32>::new();
        let window: Vec<f32> = (0..NFFT).map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / NFFT as f32).cos()).collect();
        // istft over FRAMES + 4 frames; a segment's samples start NFFT/2 + PAD in.
        let total = NFFT + (FRAMES + 3) * HOP;
        let mut env = vec![0f32; total];
        for t in 0..FRAMES + 4 {
            for (k, w) in window.iter().enumerate() {
                env[t * HOP + k] += w * w;
            }
        }
        let inv_env = (0..SEG).map(|n| 1.0 / env[NFFT / 2 + PAD + n]).collect();
        Dsp { fwd: p.plan_fft_forward(NFFT), inv: p.plan_fft_inverse(NFFT), window, inv_env }
    }

    /// Demucs' `_spec` for one channel of a segment, written into the model's
    /// input layout: mag[(ch*2 + re/im) * BINS * FRAMES + bin * FRAMES + frame].
    fn spec(&self, x: &[f32], ch: usize, mag: &mut [f32]) {
        // First padding (reflect): PAD on the left, enough on the right to
        // reach a whole number of hops. Second (torch.stft center): NFFT/2.
        let le = FRAMES * HOP;
        let inner = PAD + le + PAD; // length after the first padding
        let at = |j: isize| -> f32 {
            // j indexes the twice-padded signal
            let k = reflect(j - (NFFT / 2) as isize, inner) as isize - PAD as isize;
            x[reflect(k, SEG)]
        };
        let norm = 1.0 / (NFFT as f32).sqrt();
        let mut buf = vec![Complex32::new(0.0, 0.0); NFFT];
        let plane = BINS * FRAMES;
        for t in 0..FRAMES {
            let start = ((t + 2) * HOP) as isize;
            for (k, b) in buf.iter_mut().enumerate() {
                *b = Complex32::new(at(start + k as isize) * self.window[k], 0.0);
            }
            self.fwd.process(&mut buf);
            for f in 0..BINS {
                mag[(ch * 2) * plane + f * FRAMES + t] = buf[f].re * norm;
                mag[(ch * 2 + 1) * plane + f * FRAMES + t] = buf[f].im * norm;
            }
        }
    }

    /// Demucs' `_ispec` for one source and channel, added onto `out` (SEG long).
    /// re/im are BINS * FRAMES planes from the model's output.
    fn ispec_add(&self, re: &[f32], im: &[f32], out: &mut [f32], ola: &mut Vec<f32>) {
        let total = NFFT + (FRAMES + 3) * HOP;
        ola.clear();
        ola.resize(total, 0.0);
        let scale = 1.0 / (NFFT as f32).sqrt(); // irfft's 1/N times the sqrt(N) of "normalized"
        let mut buf = vec![Complex32::new(0.0, 0.0); NFFT];
        for t in 0..FRAMES {
            for f in 0..BINS {
                buf[f] = Complex32::new(re[f * FRAMES + t], im[f * FRAMES + t]);
            }
            buf[BINS] = Complex32::new(0.0, 0.0);
            for f in 1..BINS {
                buf[NFFT - f] = buf[f].conj();
            }
            self.inv.process(&mut buf);
            let base = (t + 2) * HOP;
            for k in 0..NFFT {
                ola[base + k] += buf[k].re * scale * self.window[k];
            }
        }
        let off = NFFT / 2 + PAD;
        for n in 0..SEG {
            out[n] += ola[off + n] * self.inv_env[n];
        }
    }
}

/// Load ONNX Runtime once per process from the app's own folder.
pub fn init_runtime(lib: &Path) -> Result<(), String> {
    static ONCE: std::sync::OnceLock<Result<(), String>> = std::sync::OnceLock::new();
    ONCE.get_or_init(|| {
        if !lib.is_file() {
            return Err(format!("{} is missing. Put the FusionStems folder back together and try again.", lib.display()));
        }
        ort::init_from(lib).map_err(|e| e.to_string())?.commit();
        Ok(())
    })
    .clone()
}

/// How many segments a song of `frames` takes at this overlap.
pub fn segment_count(frames: usize, overlap: f32) -> usize {
    let stride = ((1.0 - overlap.clamp(0.05, 0.5)) * SEG as f32) as usize;
    frames.div_ceil(stride).max(1)
}

impl Model {
    /// `gpu`: try the graphics card (DirectML, Windows). On any failure the
    /// caller falls back to `gpu = false`.
    pub fn load(path: &Path, six: bool, gpu: bool, threads: usize) -> Result<Model, String> {
        use ort::session::builder::GraphOptimizationLevel;
        if !path.is_file() {
            return Err(format!("{} is missing. Put the FusionStems folder back together and try again.", path.display()));
        }
        let e = |e: ort::Error| e.to_string();
        let mut b = ort::session::Session::builder().map_err(e)?.with_optimization_level(GraphOptimizationLevel::Level3).map_err(|e| e.to_string())?;
        if gpu {
            #[cfg(windows)]
            {
                use ort::execution_providers::{DirectMLExecutionProvider, ExecutionProvider};
                b = b.with_memory_pattern(false).map_err(|e| e.to_string())?.with_parallel_execution(false).map_err(|e| e.to_string())?;
                DirectMLExecutionProvider::default().register(&mut b).map_err(|e| e.to_string())?;
            }
            #[cfg(not(windows))]
            return Err("The graphics card is only used on Windows.".into());
        } else {
            // No arena: ONNX Runtime's arena keeps every size it ever handed
            // out, which took a 4-segment clip past 2.8 GB.
            use ort::execution_providers::{CPUExecutionProvider, ExecutionProvider};
            CPUExecutionProvider::default().with_arena_allocator(false).register(&mut b).map_err(|e| e.to_string())?;
            // 0 leaves it to ONNX Runtime, which uses one thread per real core.
            if threads > 0 {
                b = b.with_intra_threads(threads).map_err(|e| e.to_string())?;
            }
        }
        let session = b.commit_from_file(path).map_err(|e| e.to_string())?;
        Ok(Model { session, sources: if six { SIX } else { FOUR }, gpu, dsp: Dsp::new() })
    }

    /// One padded segment in (2 x SEG planar), every source out
    /// (sources x 2 x SEG planar).
    fn segment(&mut self, seg: &[f32], out: &mut Vec<f32>) -> Result<(), String> {
        use ort::value::Tensor;
        let s = self.sources.len();
        let mut mag = vec![0f32; 4 * BINS * FRAMES];
        for ch in 0..2 {
            self.dsp.spec(&seg[ch * SEG..(ch + 1) * SEG], ch, &mut mag);
        }
        let mix = Tensor::from_array(([1usize, 2, SEG], seg.to_vec())).map_err(|e| e.to_string())?;
        let mag = Tensor::from_array(([1usize, 4, BINS, FRAMES], mag)).map_err(|e| e.to_string())?;
        let res = self.session.run(ort::inputs!["mix" => mix, "mag" => mag]).map_err(|e| e.to_string())?;
        let (_, spec) = res["spec"].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
        let (_, wave) = res["wave"].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
        if spec.len() != s * 4 * BINS * FRAMES || wave.len() != s * 2 * SEG {
            return Err("The model file doesn't match this version of FusionStems.".into());
        }
        out.clear();
        out.extend_from_slice(wave);
        let plane = BINS * FRAMES;
        let mut ola = Vec::new();
        for src in 0..s {
            for ch in 0..2 {
                let base = (src * 4 + ch * 2) * plane;
                let o = (src * 2 + ch) * SEG;
                self.dsp.ispec_add(&spec[base..base + plane], &spec[base + plane..base + 2 * plane], &mut out[o..o + SEG], &mut ola);
            }
        }
        Ok(())
    }

    /// Separate a whole song. `mix` is interleaved stereo at 44.1 kHz.
    /// `sink(source, block)` receives each source's finished audio in order
    /// (interleaved stereo); `progress(done, total)` counts segments.
    /// `overlap` is how much neighbouring segments share (0.25 is Demucs' own).
    pub fn separate(
        &mut self,
        mix: &[f32],
        overlap: f32,
        cancel: &AtomicBool,
        mut progress: impl FnMut(usize, usize),
        mut sink: impl FnMut(usize, &[f32]) -> Result<(), String>,
    ) -> Result<(), String> {
        let len = mix.len() / 2;
        if len == 0 {
            return Err("That file has no audio in it.".into());
        }
        let s = self.sources.len();
        // Demucs normalises by the mono mix's mean and standard deviation.
        let (mut sum, mut sq) = (0f64, 0f64);
        for f in mix.chunks_exact(2) {
            let m = (f[0] as f64 + f[1] as f64) * 0.5;
            sum += m;
            sq += m * m;
        }
        let mean = sum / len as f64;
        let var = if len > 1 { (sq - len as f64 * mean * mean) / (len as f64 - 1.0) } else { 0.0 };
        let std = var.max(0.0).sqrt();
        if std < 1e-7 {
            // Silence: every stem is silence too.
            let zero = vec![0f32; 2 * len.min(SR)];
            for src in 0..s {
                let mut left = len;
                while left > 0 {
                    let n = left.min(SR);
                    sink(src, &zero[..2 * n])?;
                    left -= n;
                }
            }
            return Ok(());
        }
        let (mean, std) = (mean as f32, std as f32);

        let weight: Vec<f32> = {
            let half = SEG / 2;
            let max = (SEG - half) as f32;
            (0..SEG).map(|i| if i < half { (i + 1) as f32 } else { (SEG - i) as f32 } / max).collect()
        };
        // Demucs' own default is a quarter; less is faster, with shorter blends.
        let stride = ((1.0 - overlap.clamp(0.05, 0.5)) * SEG as f32) as usize;
        let offsets: Vec<usize> = (0..len).step_by(stride).collect();
        // acc holds the window [offset, offset + SEG) of every source, planar.
        let mut acc = vec![0f32; s * 2 * SEG];
        let mut sumw = vec![0f32; SEG];
        let mut seg = vec![0f32; 2 * SEG];
        let mut out = Vec::new();
        let mut block = Vec::new();
        for (i, &o) in offsets.iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                return Err("Stopped.".into());
            }
            progress(i, offsets.len());
            let chunk = (len - o).min(SEG);
            let delta = SEG - chunk;
            let start = o as isize - (delta / 2) as isize;
            for n in 0..SEG {
                let j = start + n as isize;
                let (l, r) = if j >= 0 && (j as usize) < len { (mix[2 * j as usize], mix[2 * j as usize + 1]) } else { (mean, mean) };
                seg[n] = (l - mean) / std;
                seg[SEG + n] = (r - mean) / std;
            }
            self.segment(&seg, &mut out)?;
            for src in 0..s {
                for ch in 0..2 {
                    let a = &mut acc[(src * 2 + ch) * SEG..(src * 2 + ch + 1) * SEG];
                    let c = &out[(src * 2 + ch) * SEG + delta / 2..];
                    for n in 0..chunk {
                        a[n] += weight[n] * c[n];
                    }
                }
            }
            for n in 0..chunk {
                sumw[n] += weight[n];
            }
            // Everything before the next segment's start is final.
            let last = i + 1 == offsets.len();
            let done = if last { chunk } else { stride };
            for src in 0..s {
                block.clear();
                block.reserve(2 * done);
                let (l, r) = (&acc[src * 2 * SEG..], &acc[(src * 2 + 1) * SEG..]);
                for n in 0..done {
                    block.push(l[n] / sumw[n] * std + mean);
                    block.push(r[n] / sumw[n] * std + mean);
                }
                sink(src, &block)?;
            }
            if !last {
                for p in 0..s * 2 {
                    let a = &mut acc[p * SEG..(p + 1) * SEG];
                    a.copy_within(stride.., 0);
                    a[SEG - stride..].fill(0.0);
                }
                sumw.copy_within(stride.., 0);
                sumw[SEG - stride..].fill(0.0);
            }
        }
        progress(offsets.len(), offsets.len());
        Ok(())
    }
}
