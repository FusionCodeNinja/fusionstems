//! Track analysis: tempo (BPM), beat grid, musical key (and its Camelot
//! code), energy, a suggested gain, and a three-band colour waveform.
//! Audio comes from ffmpeg as mono 22.05 kHz floats. No Windows code here.


use rustfft::num_complex::Complex;
use rustfft::FftPlanner;

pub const SR: f64 = 22050.0;

#[derive(Debug, Clone, PartialEq)]
pub struct Analysis {
    pub bpm: f64,
    /// Seconds to the first downbeat (beat 1 of a bar).
    pub grid: f64,
    pub key: String,
    pub camelot: String,
    pub key_conf: f64,
    pub energy: u8,
    pub gain_db: f64,
    pub duration: f64,
    /// How far the real beats stray from a steady grid, in milliseconds
    /// (what nine tenths of the song stays within). Small for music made
    /// on a computer, large for a band playing without a click.
    pub drift_ms: f64,
    /// The beat followed through the song: (seconds in, seconds the beat is
    /// late there against the steady grid). Empty for a short song.
    pub map: Vec<(f64, f64)>,
}

fn hann(n: usize) -> Vec<f32> {
    (0..n).map(|i| (0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / n as f64).cos()) as f32).collect()
}

/// Magnitude spectra, frame by frame.
fn stft(x: &[f32], win: usize, hop: usize, mut each: impl FnMut(usize, &[f32])) {
    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(win);
    let w = hann(win);
    let mut buf = vec![Complex::new(0.0, 0.0); win];
    let mut mag = vec![0f32; win / 2];
    let frames = if x.len() > win { (x.len() - win) / hop + 1 } else { 0 };
    for f in 0..frames {
        let s = f * hop;
        for i in 0..win {
            buf[i] = Complex::new(x[s + i] * w[i], 0.0);
        }
        fft.process(&mut buf);
        for i in 0..win / 2 {
            mag[i] = buf[i].norm();
        }
        each(f, &mag);
    }
}

const ONSET_WIN: usize = 1024;
const ONSET_HOP: usize = 128;

/// Onset strength (all bands) and kick strength (lows), one value per hop.
fn onsets(x: &[f32]) -> (Vec<f32>, Vec<f32>) {
    let mut prev = vec![0f32; ONSET_WIN / 2];
    let (mut all, mut low) = (Vec::new(), Vec::new());
    let top = (8000.0 / SR * ONSET_WIN as f64) as usize;
    let lowtop = (150.0 / SR * ONSET_WIN as f64).ceil() as usize;
    stft(x, ONSET_WIN, ONSET_HOP, |_, mag| {
        let (mut a, mut l) = (0f32, 0f32);
        for i in 1..top {
            let v = (1.0 + 100.0 * mag[i]).ln();
            let d = v - prev[i];
            if d > 0.0 {
                a += d;
                if i <= lowtop {
                    l += d;
                }
            }
            prev[i] = v;
        }
        all.push(a);
        low.push(l);
    });
    // Remove the slow trend so only the hits are left.
    let detrend = |v: &mut Vec<f32>| {
        let r = 40usize;
        let mut out = vec![0f32; v.len()];
        let mut acc = 0f32;
        let mut q = std::collections::VecDeque::new();
        for i in 0..v.len() + r {
            if i < v.len() {
                acc += v[i];
                q.push_back(v[i]);
            }
            if q.len() > 2 * r + 1 {
                acc -= q.pop_front().unwrap();
            }
            if i >= r {
                let j = i - r;
                out[j] = (v[j] - acc / q.len() as f32).max(0.0);
            }
        }
        *v = out;
    };
    detrend(&mut all);
    detrend(&mut low);
    (all, low)
}

fn fps() -> f64 {
    SR / ONSET_HOP as f64
}

/// How strongly the onsets line up with a beat period (in frames): onsets
/// folded onto one beat and the sharpest phase taken. Returns (score, phase).
fn comb(env: &[f32], period: f64) -> (f64, f64) {
    const BINS: usize = 96;
    let mut h = [0f64; BINS];
    for (i, &v) in env.iter().enumerate() {
        if v <= 0.0 {
            continue;
        }
        let ph = (i as f64 / period).fract();
        h[((ph * BINS as f64) as usize).min(BINS - 1)] += v as f64;
    }
    let total: f64 = h.iter().sum::<f64>().max(1e-9);
    // Peak over a small window, so a hit split across two bins still counts.
    let mut best = (0.0, 0usize);
    for b in 0..BINS {
        let s = h[(b + BINS - 1) % BINS] * 0.5 + h[b] + h[(b + 1) % BINS] * 0.5;
        if s > best.0 {
            best = (s, b);
        }
    }
    // Centre of mass of the peak for a finer phase.
    let (l, c, r) = (h[(best.1 + BINS - 1) % BINS], h[best.1], h[(best.1 + 1) % BINS]);
    let off = if l + c + r > 0.0 { (r - l) / (l + c + r) } else { 0.0 };
    let phase = ((best.1 as f64 + 0.5 + off) / BINS as f64).rem_euclid(1.0);
    (best.0 / total, phase * period)
}

/// (bpm, seconds of the first beat, frames per beat). The phase comes from
/// the kicks (`low`) when they're clear, else from all onsets: hats and
/// claps between the beats would otherwise pull the grid off the kick.
fn tempo(env: &[f32], low: &[f32]) -> (f64, f64, f64) {
    let fps = fps();
    // Coarse: autocorrelation over 60..200 BPM.
    let n = env.len();
    let mean = env.iter().map(|v| *v as f64).sum::<f64>() / n.max(1) as f64;
    let e: Vec<f64> = env.iter().map(|v| *v as f64 - mean).collect();
    let acf = |lag: usize| -> f64 {
        if lag >= n {
            return 0.0;
        }
        let mut s = 0.0;
        for i in 0..n - lag {
            s += e[i] * e[i + lag];
        }
        s / (n - lag) as f64
    };
    let (lo, hi) = ((60.0 * fps / 200.0) as usize, (60.0 * fps / 60.0) as usize + 1);
    let acfs: Vec<f64> = (0..=hi * 2 + 2).map(|l| if l >= lo / 2 { acf(l) } else { 0.0 }).collect();
    let mut best = (f64::MIN, 0usize);
    for lag in lo..=hi {
        // A beat period also lines up at two and four beats.
        let s = acfs[lag] + 0.5 * acfs[lag * 2] + 0.25 * acfs.get(lag * 4).copied().unwrap_or(0.0);
        let bpm = 60.0 * fps / lag as f64;
        let prior = (-0.5 * ((bpm / 128.0).log2() / 0.9).powi(2)).exp();
        if s * prior > best.0 {
            best = (s * prior, lag);
        }
    }
    let mut bpm = 60.0 * fps / best.1 as f64;
    // DJ range: fold into 78..180.
    while bpm < 78.0 {
        bpm *= 2.0;
    }
    while bpm >= 180.0 {
        bpm /= 2.0;
    }
    // Fine: the sharpest comb within +-3 %, in 0.01 BPM steps, then 0.001.
    let fine = |centre: f64, span: f64, step: f64| -> f64 {
        let mut b = (f64::MIN, centre);
        let mut t = centre - span;
        while t <= centre + span {
            let (s, _) = comb(env, 60.0 * fps / t);
            if s > b.0 {
                b = (s, t);
            }
            t += step;
        }
        b.1
    };
    bpm = fine(bpm, bpm * 0.03, 0.01);
    bpm = fine(bpm, 0.02, 0.001);
    // Most dance music sits on whole numbers; take it if it fits as well.
    let r = bpm.round();
    if (bpm - r).abs() < 0.06 && comb(env, 60.0 * fps / r).0 >= comb(env, 60.0 * fps / bpm).0 * 0.995 {
        bpm = r;
    }
    let period = 60.0 * fps / bpm;
    (bpm, first_beat(env, low, bpm), period)
}

/// Seconds of the first beat at a given tempo.
fn first_beat(env: &[f32], low: &[f32], bpm: f64) -> f64 {
    let period = 60.0 * fps() / bpm;
    let (ks, kphase) = comb(low, period);
    let (_, aphase) = comb(env, period);
    let phase = if ks > 0.12 { kphase } else { aphase };
    // Frame f's onset is the change into the frame centred at f*hop + win/2.
    // +15 ms: measured lag of the flux peak behind the start of a kick (100-140 BPM tests).
    ((phase * ONSET_HOP as f64 + ONSET_WIN as f64 / 2.0 - ONSET_HOP as f64 / 2.0) / SR + 0.015).rem_euclid(60.0 / bpm)
}

/// Where the beat really is through the song, against the steady grid:
/// (seconds into the song, seconds the beat is late (+) or early (-)), one
/// entry per stretch of about ten seconds that has a clear beat. The
/// lateness is followed from stretch to stretch, so it can grow past half a
/// beat without wrapping round.
pub fn beat_map(env: &[f32], low: &[f32], period: f64) -> Vec<(f64, f64)> {
    let fps = fps();
    let (ks, kphase) = comb(low, period);
    let (_, aphase) = comb(env, period);
    let (src, phase) = if ks > 0.12 { (low, kphase) } else { (env, aphase) };
    let win = (8.0 * fps) as usize;
    let hop = win / 2;
    if src.len() < win * 2 {
        return Vec::new();
    }
    let sums: Vec<f64> = (0..(src.len() - win) / hop + 1).map(|w| src[w * hop..w * hop + win].iter().map(|v| *v as f64).sum()).collect();
    let mut sorted = sums.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let median = sorted[sorted.len() / 2];
    let mut out = Vec::new();
    let mut last = 0.0f64;
    for (w, sum) in sums.iter().enumerate() {
        if *sum < median * 0.3 || *sum <= 0.0 {
            continue;
        }
        let s = w * hop;
        // The tempo just here may be a little off the song's average (a band
        // pushing into a chorus), so the sharpest beat within 2.4 % is taken
        // and the beat nearest the middle of the stretch is the one measured.
        let mut best = (0.0f64, 0.0f64, period);
        for k in -12i32..=12 {
            let local = period * (1.0 + k as f64 * 0.002);
            let (score, p) = comb(&src[s..s + win], local);
            // The song's own tempo wins a near tie, so a steady song stays steady.
            let score = score * if k == 0 { 1.03 } else { 1.0 };
            if score > best.0 {
                best = (score, p, local);
            }
        }
        let (score, p, local) = best;
        if score < 0.1 {
            continue;
        }
        let mid = win as f64 / 2.0;
        let at = s as f64 + p + ((mid - p) / local).round() * local;
        // Lateness against the grid, taken as the value nearest the last one.
        // A stretch where the hits fall between the beats (an off-beat bass,
        // a break with only hats) reads as half a beat out: that is the
        // music, not the tempo, so half beats are folded away too. What
        // still jumps by more than a real player could in four seconds is
        // left out.
        let half = period / 2.0;
        let mut d = (at - phase).rem_euclid(half);
        d += ((last - d) / half).round() * half;
        if (d - last).abs() > 0.11 * fps && !out.is_empty() {
            continue;
        }
        last = d;
        out.push((at / fps, d / fps));
    }
    out
}

fn drift_ms(map: &[(f64, f64)]) -> f64 {
    if map.len() < 3 {
        return 0.0;
    }
    let mut d: Vec<f64> = map.iter().map(|m| m.1.abs()).collect();
    d.sort_by(|a, b| a.partial_cmp(b).unwrap());
    (d[(d.len() * 9 / 10).min(d.len() - 1)] * 1000.0 * 10.0).round() / 10.0
}

/// Short-time chroma (12 bins, normalised), one per `hop` samples.
fn chroma_frames(x: &[f32], win: usize, hop: usize) -> Vec<[f32; 12]> {
    let bins: Vec<Option<usize>> = (0..win / 2)
        .map(|i| {
            let f = i as f64 * SR / win as f64;
            if !(60.0..=2100.0).contains(&f) {
                return None;
            }
            Some(((69.0 + 12.0 * (f / 440.0).log2()).round() as i64).rem_euclid(12) as usize)
        })
        .collect();
    let mut out = Vec::new();
    stft(x, win, hop, |_, mag| {
        let mut c = [0f32; 12];
        for (i, b) in bins.iter().enumerate() {
            if let Some(pc) = b {
                c[*pc] += mag[i].sqrt();
            }
        }
        let n = c.iter().map(|v| v * v).sum::<f32>().sqrt().max(1e-9);
        for v in c.iter_mut() {
            *v /= n;
        }
        out.push(c);
    });
    out
}

/// Which of the four beats is "1": chords usually change on it, and the
/// kick often lands hardest there.
fn downbeat(x: &[f32], low: &[f32], first: f64, beat: f64) -> usize {
    const WIN: usize = 4096;
    const HOP: usize = 1024;
    let ch = chroma_frames(x, WIN, HOP);
    let frame_at = |t: f64| ((t * SR - WIN as f64 / 2.0) / HOP as f64).round();
    let avg = |a: f64, b: f64| -> Option<[f32; 12]> {
        let (fa, fb) = (frame_at(a).max(0.0) as usize, frame_at(b).max(0.0) as usize);
        if fb <= fa || fb > ch.len() {
            return None;
        }
        let mut c = [0f32; 12];
        for f in &ch[fa..fb] {
            for k in 0..12 {
                c[k] += f[k];
            }
        }
        Some(c)
    };
    let cos = |a: &[f32; 12], b: &[f32; 12]| -> f32 {
        let d: f32 = (0..12).map(|k| a[k] * b[k]).sum();
        let na = a.iter().map(|v| v * v).sum::<f32>().sqrt();
        let nb = b.iter().map(|v| v * v).sum::<f32>().sqrt();
        d / (na * nb).max(1e-9)
    };
    let (mut change, mut kick) = ([0f64; 4], [0f64; 4]);
    let lfps = fps();
    let mut k = 0usize;
    loop {
        let t = first + k as f64 * beat;
        if t + beat >= x.len() as f64 / SR {
            break;
        }
        if t - beat > 0.0 {
            if let (Some(before), Some(after)) = (avg(t - beat, t), avg(t, t + beat)) {
                change[k % 4] += (1.0 - cos(&before, &after)) as f64;
            }
        }
        let i = ((t * SR - ONSET_WIN as f64 / 2.0 + ONSET_HOP as f64 / 2.0) / ONSET_HOP as f64).round() as isize;
        let mut m = 0f32;
        for d in -2..=2isize {
            if let Some(v) = low.get((i + d).max(0) as usize) {
                m = m.max(*v);
            }
        }
        kick[k % 4] += m as f64;
        k += 1;
    }
    let _ = lfps;
    let norm = |v: [f64; 4]| -> [f64; 4] {
        let mx = v.iter().cloned().fold(1e-9, f64::max);
        let mn = v.iter().cloned().fold(f64::MAX, f64::min);
        let span = (mx - mn).max(1e-9);
        [(v[0] - mn) / span, (v[1] - mn) / span, (v[2] - mn) / span, (v[3] - mn) / span]
    };
    let (c, kk) = (norm(change), norm(kick));
    (0..4).max_by(|a, b| (c[*a] + 0.5 * kk[*a]).partial_cmp(&(c[*b] + 0.5 * kk[*b])).unwrap()).unwrap()
}

const NOTES: [&str; 12] = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
// Camelot numbers for major keys by tonic (C=8B ...); minor keys use the relative major's number.
const CAMELOT_MAJOR: [u8; 12] = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];

pub fn camelot(tonic: usize, minor: bool) -> String {
    if minor {
        format!("{}A", CAMELOT_MAJOR[(tonic + 3) % 12])
    } else {
        format!("{}B", CAMELOT_MAJOR[tonic % 12])
    }
}

pub fn key_name(tonic: usize, minor: bool) -> String {
    format!("{}{}", NOTES[tonic % 12], if minor { "m" } else { "" })
}

/// (tonic 0=C, minor, confidence 0..1)
fn key(x: &[f32]) -> (usize, bool, f64) {
    const WIN: usize = 8192;
    let mut chroma = [0f64; 12];
    let bass_top = (260.0 / SR * WIN as f64) as usize;
    let bins: Vec<Option<usize>> = (0..WIN / 2)
        .map(|i| {
            let f = i as f64 * SR / WIN as f64;
            if !(60.0..=2100.0).contains(&f) {
                return None;
            }
            let midi = 69.0 + 12.0 * (f / 440.0).log2();
            Some((midi.round() as i64).rem_euclid(12) as usize)
        })
        .collect();
    stft(x, WIN, WIN / 2, |_, mag| {
        let mut c = [0f64; 12];
        for (i, b) in bins.iter().enumerate() {
            // Only spectral peaks: a low note's skirt spills into its neighbours.
            if i == 0 || i + 1 >= mag.len() || mag[i] < mag[i - 1] || mag[i] < mag[i + 1] {
                continue;
            }
            if let Some(pc) = b {
                // Bass notes count double: they usually spell the root.
                let w = if i <= bass_top { 2.0 } else { 1.0 };
                c[*pc] += w * (mag[i] as f64).sqrt();
            }
        }
        let tot: f64 = c.iter().sum();
        if tot > 1e-6 {
            for k in 0..12 {
                chroma[k] += c[k] / tot * tot.sqrt();
            }
        }
    });
    // Temperley (Kostka-Payne) key profiles: they weigh the third clearly,
    // which is what tells A minor from A major.
    let maj = [5.0, 2.0, 3.5, 2.0, 4.5, 4.0, 2.0, 4.5, 2.0, 3.5, 1.5, 4.0];
    let min = [5.0, 2.0, 3.5, 4.5, 2.0, 4.0, 2.0, 4.5, 3.5, 2.0, 1.5, 4.0];
    let corr = |p: &[f64; 12], rot: usize| -> f64 {
        let pm = p.iter().sum::<f64>() / 12.0;
        let cm = chroma.iter().sum::<f64>() / 12.0;
        let (mut num, mut a, mut b) = (0.0, 0.0, 0.0);
        for i in 0..12 {
            let x = chroma[(i + rot) % 12] - cm;
            let y = p[i] - pm;
            num += x * y;
            a += x * x;
            b += y * y;
        }
        num / (a * b).sqrt().max(1e-12)
    };
    let mut scores: Vec<(f64, usize, bool)> = Vec::new();
    for r in 0..12 {
        scores.push((corr(&maj, r), r, false));
        scores.push((corr(&min, r), r, true));
    }
    scores.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap());
    if std::env::var_os("KEYDBG").is_some() {
        let tot: f64 = chroma.iter().sum();
        eprintln!("CHROMA {:?}", chroma.iter().enumerate().map(|(i, c)| format!("{}={:.2}", NOTES[i], c / tot)).collect::<Vec<_>>());
        eprintln!("TOP {:?}", scores.iter().take(4).map(|(s, r, m)| format!("{}:{:.3}", key_name(*r, *m), s)).collect::<Vec<_>>());
    }
    let conf = ((scores[0].0 - scores[1].0) * 5.0).clamp(0.0, 1.0);
    (scores[0].1, scores[0].2, conf)
}

/// Three-band waveform: per column [low, mid, high] loudness 0..255.
pub fn analyse(x: &[f32]) -> Analysis {
    let duration = x.len() as f64 / SR;
    let (env, low) = onsets(x);
    let (mut bpm, mut first, period) = tempo(&env, &low);
    // The tempo above is good to about a hundredth of a BPM, which over a
    // whole song still slides the last bars off the beat. So the beat is
    // followed through the song and a straight line put through it: its
    // slope corrects the tempo, its start corrects the first beat, and what
    // is left over is how much the song itself wanders.
    let mut map = beat_map(&env, &low, period);
    if std::env::var_os("BEATDBG").is_some() {
        eprintln!("RAW BPM {bpm} MAP {:?}", map.iter().map(|m| format!("{:.0}:{:.0}", m.0, m.1 * 1000.0)).collect::<Vec<_>>());
    }
    if map.len() >= 4 {
        let n = map.len() as f64;
        let (mt, md) = (map.iter().map(|m| m.0).sum::<f64>() / n, map.iter().map(|m| m.1).sum::<f64>() / n);
        let var: f64 = map.iter().map(|m| (m.0 - mt).powi(2)).sum();
        let slope = if var > 0.0 { map.iter().map(|m| (m.0 - mt) * (m.1 - md)).sum::<f64>() / var } else { 0.0 };
        // How sure the slope is: a short song gives only a few points, and
        // their scatter alone can tilt the line.
        let resid: f64 = map.iter().map(|m| (m.1 - md - slope * (m.0 - mt)).powi(2)).sum::<f64>() / (n - 2.0).max(1.0);
        let se = if var > 0.0 { (resid / var).sqrt() } else { f64::MAX };
        if slope.abs() < 0.015 && se.is_finite() {
            // Most music made on a computer sits on a whole number: if the
            // line allows it, that is the tempo. Otherwise the line's own
            // tempo, but only when the slope is clearly more than scatter.
            let whole = (bpm / (1.0 + slope)).round();
            let better = if (bpm / whole - 1.0 - slope).abs() <= 2.5 * se + 2e-5 {
                whole
            } else if slope.abs() > 2.5 * se {
                bpm / (1.0 + slope)
            } else {
                bpm
            };
            if (better / bpm - 1.0).abs() > 0.0008 {
                // A real change of tempo: the beat is followed again at the new one.
                bpm = better;
                first = first_beat(&env, &low, bpm);
                map = beat_map(&env, &low, 60.0 * fps() / bpm);
                let mean = map.iter().map(|m| m.1).sum::<f64>() / map.len().max(1) as f64;
                for m in map.iter_mut() {
                    m.1 -= mean;
                }
                first = (first + mean).rem_euclid(60.0 / bpm);
            } else {
                // The line is re-drawn for the tempo actually kept.
                let kept = bpm / better - 1.0;
                let off = md - kept * mt;
                for m in map.iter_mut() {
                    m.1 -= off + kept * m.0;
                }
                bpm = better;
                first = (first + off).rem_euclid(60.0 / bpm);
            }
        }
    }
    if std::env::var_os("BEATDBG").is_some() {
        eprintln!("BPM {bpm} first {first:.4} MAP {:?}", map.iter().map(|m| format!("{:.0}:{:.0}", m.0, m.1 * 1000.0)).collect::<Vec<_>>());
    }
    let beat = 60.0 / bpm;
    let drift = drift_ms(&map);
    let db = downbeat(x, &low, first, beat);
    let grid = (first + db as f64 * beat).rem_euclid(4.0 * beat);
    let (tonic, minor, key_conf) = key(x);
    // Loudness and energy.
    let rms = (x.iter().map(|v| (*v as f64) * (*v as f64)).sum::<f64>() / x.len() as f64).sqrt();
    let rms_db = 20.0 * rms.max(1e-9).log10();
    let mean_env = env.iter().map(|v| *v as f64).sum::<f64>() / env.len().max(1) as f64;
    let hits = env.iter().filter(|v| (**v as f64) > mean_env * 2.0).count() as f64 / duration.max(1.0);
    let loud = ((rms_db + 24.0) / 14.0).clamp(0.0, 1.0);
    let dens = (hits / 8.0).clamp(0.0, 1.0);
    let tempo_f = ((bpm - 80.0) / 90.0).clamp(0.0, 1.0);
    let energy = (1.0 + 9.0 * (0.5 * loud + 0.3 * dens + 0.2 * tempo_f)).round().clamp(1.0, 10.0) as u8;
    Analysis {
        bpm: (bpm * 1000.0).round() / 1000.0,
        grid,
        key: key_name(tonic, minor),
        camelot: camelot(tonic, minor),
        key_conf,
        energy,
        gain_db: ((-13.0 - rms_db) * 10.0).round() / 10.0,
        duration,
        drift_ms: drift,
        map: map.iter().map(|m| ((m.0 * 100.0).round() / 100.0, (m.1 * 1000.0).round() / 1000.0)).collect(),
    }
}

/// How well two Camelot keys mix: 0 clash .. 3 same key (the page has the same rule).
#[allow(dead_code)]

/// A song at 44.1 kHz stereo as the mono 22.05 kHz the detector wants.
pub fn mono_half(mix: &[f32]) -> Vec<f32> {
    mix.chunks_exact(4).map(|f| (f[0] + f[1] + f[2] + f[3]) * 0.25).collect()
}

/// How late the beat is at `t` seconds into a song, from its followed beat (0 when there is none).
pub fn late_at(map: &[(f64, f64)], t: f64) -> f64 {
    if map.is_empty() {
        return 0.0;
    }
    if t <= map[0].0 {
        return map[0].1;
    }
    for w in map.windows(2) {
        if t <= w[1].0 {
            let f = (t - w[0].0) / (w[1].0 - w[0].0).max(1e-9);
            return w[0].1 + f * (w[1].1 - w[0].1);
        }
    }
    map[map.len() - 1].1
}
