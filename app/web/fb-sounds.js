// The built-in drum, percussion, FX and vox sounds. Each one is synthesized
// here from scratch (no recorded samples), with four controls every sound
// understands: tune (semitones), decay (x), tone (-1 dark .. +1 bright), drive.
"use strict";

FB.sounds = (() => {
  const D = FB.dsp;
  const TAU = Math.PI * 2;

  // ---------- building blocks ----------

  // A pitched kick: sine body with a pitch sweep, a click and some drive.
  function kick(sr, o) {
    const len = o.len, out = D.buf(sr, len), r = D.rng(o.seed || 7);
    const hp = new D.Biquad(sr).set("hp", 1800, 0.7);
    const lp = new D.Biquad(sr).set("lp", o.lp || 9000, 0.7);
    const lp2 = new D.Biquad(sr).set("lp", o.lp || 9000, 0.7);
    let ph = 0;
    const n = out.length;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const f = o.f1 + (o.f0 - o.f1) * Math.exp(-t / o.pdec) + (o.f2 ? (o.f2 - o.f1) * Math.exp(-t / (o.pdec2 || 0.002)) : 0);
      ph += TAU * f / sr;
      let body = Math.sin(ph);
      if (o.harm) body += o.harm * Math.sin(2 * ph + 0.4);
      // Body envelope: fast attack, a hold, then the decay (and a shaped fade to the end).
      const att = Math.min(1, t / 0.0008);
      let env = t < (o.hold || 0) ? 1 : Math.exp(-(t - (o.hold || 0)) / o.adec);
      env *= Math.pow(1 - t / len, o.endPow || 1.5);
      let x = body * env * att;
      // The click: a tiny burst of high noise and a short high blip.
      const ce = Math.exp(-t / 0.0018);
      x += (hp.p(r() * 2 - 1) * 0.9 + Math.sin(TAU * 3800 * t) * 0.25) * ce * (o.click || 0);
      if (o.punch) x += Math.sin(TAU * 220 * t) * Math.exp(-t / 0.012) * o.punch;
      x = D.sat(x * (o.pre || 1), o.drive || 0);
      if (o.lp) x = lp2.p(lp.p(x));
      out[i] = x;
    }
    D.fades(out, sr, 0.05, 6);
    return out;
  }

  // White noise with an envelope and a filter.
  function noiseHit(sr, o) {
    const out = D.buf(sr, o.len), r = D.rng(o.seed || 3);
    const f1 = new D.Biquad(sr).set(o.ft || "bp", o.f, o.q || 1);
    const f2 = o.hp ? new D.Biquad(sr).set("hp", o.hp, 0.7) : null;
    for (let i = 0; i < out.length; i++) {
      const t = i / sr;
      let env = o.env(t);
      let x = f1.p(r() * 2 - 1);
      if (f2) x = f2.p(x);
      out[i] = x * env;
    }
    return out;
  }

  // Metallic tone made of six square waves at inharmonic ratios (hats, rides, cymbals).
  function metal(sr, o) {
    const ratios = [1, 1.4471, 1.6170, 1.9265, 2.5028, 2.6637];
    const out = D.buf(sr, o.len), r = D.rng(o.seed || 11);
    const bp = new D.Biquad(sr).set("bp", o.bp || 10000, o.bq || 0.8);
    const hp = new D.Biquad(sr).set("hp", o.hp || 7000, 0.7);
    const hp2 = new D.Biquad(sr).set("hp", o.hp || 7000, 0.7);
    const ph = ratios.map(() => r());
    for (let i = 0; i < out.length; i++) {
      const t = i / sr;
      let s = 0;
      for (let k = 0; k < 6; k++) {
        ph[k] += o.f * ratios[k] / sr;
        s += (ph[k] % 1) < 0.5 ? 1 : -1;
      }
      s = s / 6 * (1 - (o.noise || 0.3)) + (r() * 2 - 1) * (o.noise || 0.3);
      out[i] = hp2.p(hp.p(bp.p(s))) * o.env(t);
    }
    return out;
  }

  const ex = (tau) => (t) => Math.exp(-t / tau);
  const ad = (a, tau) => (t) => (t < a ? t / a : Math.exp(-(t - a) / tau));
  const st = (m) => [m, Float32Array.from(m)];

  // Brightness: a gentle shelf either way.
  function tone(chans, sr, amt) {
    if (!amt) return chans;
    return chans.map((c) => {
      const f = new D.Biquad(sr).set("lowshelf", 1500, 0.7, -amt * 9);
      const out = new Float32Array(c.length);
      for (let i = 0; i < c.length; i++) out[i] = f.p(c[i]);
      // lowshelf cut = brighter; lift back overall level
      return out;
    });
  }

  function drive(chans, d) {
    if (!d) return chans;
    for (const c of chans) for (let i = 0; i < c.length; i++) c[i] = D.sat(c[i], d * 6);
    return chans;
  }

  // Vowel formants (F1, F2, F3 in Hz) for the vox sounds.
  const VOWEL = { a: [800, 1150, 2900], e: [530, 1840, 2480], i: [300, 2200, 3000], o: [500, 850, 2500], u: [350, 700, 2400] };

  // A shouted vowel: a buzzy source through three formant filters, gliding between vowels.
  function vox(sr, o) {
    const len = o.len, out = [D.buf(sr, len), D.buf(sr, len)], r = D.rng(o.seed || 21);
    const voices = o.crowd ? 5 : 1;
    for (let v = 0; v < voices; v++) {
      const det = voices > 1 ? (v - (voices - 1) / 2) * 0.012 + (r() - 0.5) * 0.01 : 0;
      const delay = voices > 1 ? Math.floor(r() * sr * 0.025) : 0;
      const pan = voices > 1 ? (v / (voices - 1)) * 2 - 1 : 0;
      const fs = [0, 1, 2].map(() => new D.Biquad(sr));
      const nf = new D.Biquad(sr).set("bp", 2500, 0.8);
      let ph = r();
      for (let i = 0; i < out[0].length - delay; i++) {
        const t = i / sr, x = t / len;
        const f0 = o.f0 * (1 + det) * Math.pow(2, ((o.bend || 0) * Math.max(0, x - 0.6) / 0.4) / 12) * (1 + 0.012 * Math.sin(TAU * 5.5 * t) * Math.min(1, t / 0.12));
        ph += f0 / sr;
        // A glottal-ish pulse: rich in harmonics but not harsh.
        const p = ph % 1;
        const src = (p < 0.6 ? Math.sin(Math.PI * p / 0.6) : 0) * 2 - 0.75;
        const k = Math.min(1, Math.max(0, (t - (o.glideAt || 0)) / (o.glide || 0.0001)));
        const va = VOWEL[o.v1], vb = VOWEL[o.v2 || o.v1];
        if (i % 32 === 0) for (let j = 0; j < 3; j++) fs[j].set("bp", va[j] + (vb[j] - va[j]) * k, [6, 9, 10][j]);
        let y = fs[0].p(src) * 1.0 + fs[1].p(src) * 0.6 + fs[2].p(src) * 0.3;
        // The "h" at the start.
        if (o.h && t < 0.06) y += nf.p(r() * 2 - 1) * (1 - t / 0.06) * 0.6;
        const env = Math.min(1, t / 0.015) * (x < 0.7 ? 1 : Math.pow(1 - (x - 0.7) / 0.3, 1.5));
        const gl = (1 - pan) / 2, gr = (1 + pan) / 2;
        out[0][i + delay] += y * env * Math.sqrt(gl);
        out[1][i + delay] += y * env * Math.sqrt(gr);
      }
    }
    for (const c of out) for (let i = 0; i < c.length; i++) c[i] = D.sat(c[i] * 2, 1.2);
    return out;
  }

  // ---------- the catalogue ----------
  // render(sr, p, bpm) returns [left, right] Float32Arrays.
  const defs = [];
  const add = (id, name, cat, render, extra = {}) => defs.push({ id, name, cat, render, ...extra });
  const semis = (p) => Math.pow(2, (p.tune || 0) / 12);

  // Kicks
  add("kick_club", "Club Kick", "Kicks", (sr, p) => st(kick(sr, { len: 0.42 * p.decay, f0: 170 * semis(p), f1: 50 * semis(p), pdec: 0.035, adec: 0.16 * p.decay, click: 0.35 + p.tone * 0.3, drive: 0.6 + p.drive * 4, punch: 0.15 })));
  add("kick_future", "Future Rave Kick", "Kicks", (sr, p) => st(kick(sr, { len: 0.36 * p.decay, f0: 210 * semis(p), f1: 52 * semis(p), f2: 900, pdec: 0.028, pdec2: 0.0025, adec: 0.13 * p.decay, hold: 0.02, click: 0.55 + p.tone * 0.3, drive: 1.5 + p.drive * 5, punch: 0.3, harm: 0.08 })));
  add("kick_hard", "Hard Kick", "Kicks", (sr, p) => st(kick(sr, { len: 0.62 * p.decay, f0: 320 * semis(p), f1: 54 * semis(p), f2: 1400, pdec: 0.045, pdec2: 0.003, adec: 0.45 * p.decay, hold: 0.06, endPow: 0.8, click: 0.6 + p.tone * 0.3, drive: 6 + p.drive * 10, pre: 1.6, punch: 0.4, harm: 0.25, lp: 4200 + p.tone * 2500 })), { drive: 0.4 });
  add("kick_rumble", "Rumble Kick", "Kicks", (sr, p, bpm) => {
    // A punchy kick with the low "rumble" tail used in hard techno: the kick through a dark, distorted room, ducked under the hit.
    const k = kick(sr, { len: 0.32, f0: 230 * semis(p), f1: 50 * semis(p), pdec: 0.03, adec: 0.12, click: 0.5 + p.tone * 0.2, drive: 2 + p.drive * 4, punch: 0.25 });
    const beat = 60 / bpm, len = beat * 0.98 * Math.min(1.6, p.decay);
    const out = D.buf(sr, len);
    out.set(k.subarray(0, Math.min(k.length, out.length)));
    const [rm] = D.roomTail([Float32Array.from(out)], sr, 1.4, 1, 5);
    const lp = new D.Biquad(sr).set("lp", 160 + p.tone * 60, 1.2), lp2 = new D.Biquad(sr).set("lp", 200, 0.7);
    for (let i = 0; i < out.length; i++) {
      const t = i / sr;
      const duck = Math.min(1, Math.max(0, (t - 0.07) / 0.1));
      const rum = D.sat(lp2.p(lp.p(rm[i])) * 6, 3) * duck * 0.7 * (1 - t / len);
      out[i] = out[i] + rum;
    }
    D.fades(out, sr, 0.05, 8);
    return st(out);
  }, { tempo: true, drive: 0.3 });
  add("kick_808", "808 Boom", "Kicks", (sr, p) => st(kick(sr, { len: 1.3 * p.decay, f0: 120 * semis(p), f1: 46 * semis(p), pdec: 0.06, adec: 0.5 * p.decay, click: 0.15 + p.tone * 0.2, drive: 0.3 + p.drive * 4 })));
  add("kick_bigroom", "Big Room Kick", "Kicks", (sr, p) => st(kick(sr, { len: 0.75 * p.decay, f0: 260 * semis(p), f1: 49 * semis(p), f2: 1100, pdec: 0.05, pdec2: 0.003, adec: 0.3 * p.decay, hold: 0.03, click: 0.5 + p.tone * 0.3, drive: 3 + p.drive * 6, punch: 0.35, harm: 0.12, lp: 6000 + p.tone * 3000 })), { drive: 0.2 });

  // Claps and snares
  add("clap", "Clap", "Claps & Snares", (sr, p) => {
    const len = 0.45 * p.decay;
    const env = (t) => {
      const bursts = [0, 0.009, 0.019, 0.029].map((o, k) => (t >= o ? Math.exp(-(t - o) / (k < 3 ? 0.0035 : 0.075 * p.decay)) * (k < 3 ? 0.85 : 1) : 0));
      return Math.max(...bursts);
    };
    const l = noiseHit(sr, { len, f: 1200 * semis(p) * (1 + p.tone * 0.4), q: 1.1, hp: 500, env, seed: 3 });
    const r = noiseHit(sr, { len, f: 1300 * semis(p) * (1 + p.tone * 0.4), q: 1.1, hp: 500, env, seed: 4 });
    const out = D.roomTail([l, r], sr, 0.5, 0.25, 9);
    return drive(D.normalize(out), p.drive);
  });
  add("clap_big", "Big Clap", "Claps & Snares", (sr, p) => {
    const len = 0.9 * p.decay;
    const env = (t) => Math.max(...[0, 0.011, 0.022, 0.033].map((o, k) => (t >= o ? Math.exp(-(t - o) / (k < 3 ? 0.004 : 0.11 * p.decay)) : 0)));
    const a = noiseHit(sr, { len, f: 1050 * semis(p) * (1 + p.tone * 0.4), q: 0.9, hp: 400, env, seed: 31 });
    const b = noiseHit(sr, { len, f: 2300 * semis(p), q: 1.5, hp: 900, env, seed: 32 });
    const m = a.map((x, i) => x + b[i] * 0.5);
    const out = D.roomTail(D.widen(m, sr, 0.8, 5), sr, 1.2, 0.55, 12);
    return drive(D.normalize(out), p.drive);
  });
  add("snare", "Snare", "Claps & Snares", (sr, p) => {
    const len = 0.35 * p.decay, out = D.buf(sr, len), r = D.rng(41);
    const hp = new D.Biquad(sr).set("hp", 1600 + p.tone * 800, 0.7), bp = new D.Biquad(sr).set("bp", 5000, 0.6);
    let ph1 = 0, ph2 = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / sr, k = semis(p);
      ph1 += TAU * (185 * k + 60 * Math.exp(-t / 0.01)) / sr;
      ph2 += TAU * (330 * k) / sr;
      const body = (Math.sin(ph1) + 0.5 * Math.sin(ph2)) * Math.exp(-t / 0.05);
      const n = (hp.p(r() * 2 - 1) * 0.8 + bp.p(r() * 2 - 1) * 0.5) * Math.exp(-t / (0.11 * p.decay));
      out[i] = body * 0.7 + n;
    }
    return drive(D.normalize(D.roomTail(st(D.fades(out, sr)), sr, 0.4, 0.15, 3)), p.drive);
  });
  add("snare_rave", "Rave Snare", "Claps & Snares", (sr, p) => {
    const len = 0.22 * p.decay, out = D.buf(sr, len), r = D.rng(43);
    const bp = new D.Biquad(sr).set("bp", 3200 * (1 + p.tone * 0.3), 0.9), hp = new D.Biquad(sr).set("hp", 900, 0.7);
    let ph = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / sr;
      ph += TAU * (230 * semis(p) + 120 * Math.exp(-t / 0.006)) / sr;
      out[i] = Math.sin(ph) * Math.exp(-t / 0.03) * 0.8 + hp.p(bp.p(r() * 2 - 1)) * 1.6 * Math.exp(-t / (0.06 * p.decay));
    }
    return drive(D.normalize(st(D.fades(out, sr))), 0.3 + p.drive);
  });
  add("snap", "Snap", "Claps & Snares", (sr, p) => {
    const m = noiseHit(sr, { len: 0.25 * p.decay, f: 2600 * semis(p) * (1 + p.tone * 0.3), q: 1.8, hp: 1200, env: (t) => (t < 0.004 ? t / 0.004 : Math.exp(-(t - 0.004) / (0.02 * p.decay))), seed: 51 });
    return drive(D.normalize(D.roomTail(st(m), sr, 0.6, 0.3, 4)), p.drive);
  });

  // Hats and cymbals
  add("hat_closed", "Closed Hat", "Hats & Cymbals", (sr, p) => drive(D.normalize(st(D.fades(metal(sr, { len: 0.09 * p.decay, f: 410 * semis(p), bp: 10000 + p.tone * 2500, hp: 7000 + p.tone * 1500, noise: 0.35, env: ad(0.0006, 0.022 * p.decay) }), sr)), 0.8), p.drive), { choke: 1 });
  add("hat_open", "Open Hat", "Hats & Cymbals", (sr, p) => drive(D.normalize(st(D.fades(metal(sr, { len: 0.55 * p.decay, f: 410 * semis(p), bp: 9500 + p.tone * 2500, hp: 6500 + p.tone * 1500, noise: 0.35, env: ad(0.002, 0.13 * p.decay) }), sr, 0.5, 30)), 0.8), p.drive), { choke: 1 });
  add("hat_tick", "Tight Tick", "Hats & Cymbals", (sr, p) => D.normalize(st(D.fades(metal(sr, { len: 0.04 * p.decay, f: 520 * semis(p), bp: 12000 + p.tone * 2000, hp: 9000, noise: 0.5, env: ad(0.0003, 0.008 * p.decay) }), sr)), 0.75), { choke: 1 });
  add("shaker", "Shaker", "Hats & Cymbals", (sr, p) => D.normalize(D.widen(noiseHit(sr, { len: 0.14 * p.decay, f: 6500 * semis(p) * (1 + p.tone * 0.3), q: 1.4, hp: 3500, env: (t) => (t < 0.012 ? Math.pow(t / 0.012, 2) : Math.exp(-(t - 0.012) / (0.03 * p.decay))), seed: 61 }), sr, 0.5, 2), 0.7));
  add("ride", "Ride", "Hats & Cymbals", (sr, p) => {
    const m = metal(sr, { len: 1.6 * p.decay, f: 560 * semis(p), bp: 8000 + p.tone * 2000, bq: 0.6, hp: 4500, noise: 0.2, env: ad(0.001, 0.45 * p.decay), seed: 13 });
    const bell = D.buf(sr, 1.6 * p.decay);
    for (let i = 0; i < bell.length; i++) { const t = i / sr; bell[i] = (Math.sin(TAU * 3350 * semis(p) * t) * 0.15 + Math.sin(TAU * 5080 * semis(p) * t) * 0.08) * Math.exp(-t / (0.25 * p.decay)); }
    return D.normalize(D.widen(m.map((x, i) => x + bell[i]), sr, 0.6, 8), 0.7);
  });
  add("crash", "Crash", "Hats & Cymbals", (sr, p) => {
    const len = 2.4 * p.decay;
    const m = metal(sr, { len, f: 470 * semis(p), bp: 7000 + p.tone * 2000, bq: 0.4, hp: 3800, noise: 0.6, env: ad(0.002, 0.6 * p.decay), seed: 17 });
    return D.normalize(D.roomTail(D.widen(D.fades(m, sr, 0.5, 200), sr, 1, 9), sr, 1.5, 0.3, 19), 0.8);
  });

  // Percussion
  add("tom", "Tom", "Percussion", (sr, p) => st(kick(sr, { len: 0.45 * p.decay, f0: 260 * semis(p), f1: 130 * semis(p), pdec: 0.06, adec: 0.14 * p.decay, click: 0.25 + p.tone * 0.2, drive: 0.5 + p.drive * 3 })));
  add("rim", "Rim", "Percussion", (sr, p) => {
    const out = D.buf(sr, 0.08), r = D.rng(71), bp = new D.Biquad(sr).set("bp", 2100 * semis(p), 3);
    for (let i = 0; i < out.length; i++) { const t = i / sr; out[i] = (Math.sin(TAU * 1700 * semis(p) * t) * 0.6 + bp.p(r() * 2 - 1) * 2) * Math.exp(-t / (0.008 * p.decay)); }
    return drive(D.normalize(st(D.fades(out, sr)), 0.8), p.drive);
  });
  add("cowbell", "Cowbell", "Percussion", (sr, p) => {
    const out = D.buf(sr, 0.35 * p.decay), bp = new D.Biquad(sr).set("bp", 2600 * (1 + p.tone * 0.3), 1.2);
    let a = 0, b = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / sr;
      a += 540 * semis(p) / sr; b += 800 * semis(p) / sr;
      const sq = ((a % 1) < 0.5 ? 1 : -1) + ((b % 1) < 0.5 ? 1 : -1);
      out[i] = bp.p(sq) * (t < 0.01 ? Math.exp(-t / 0.004) * 0.6 + 0.4 : 0.4 * Math.exp(-(t - 0.01) / (0.07 * p.decay)));
    }
    return drive(D.normalize(st(D.fades(out, sr)), 0.7), p.drive);
  });
  add("perc_blip", "Perc Blip", "Percussion", (sr, p) => {
    const out = D.buf(sr, 0.18 * p.decay);
    let ph = 0, mp = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / sr, f = 720 * semis(p);
      mp += TAU * f * 1.48 / sr;
      ph += TAU * f / sr + Math.sin(mp) * 2.2 * Math.exp(-t / 0.02) * TAU * f / sr;
      out[i] = Math.sin(ph) * Math.exp(-t / (0.045 * p.decay));
    }
    return drive(D.normalize(D.roomTail(st(D.fades(out, sr)), sr, 0.5, 0.25, 6), 0.7), p.drive);
  });
  add("conga", "Conga", "Percussion", (sr, p) => {
    const out = D.buf(sr, 0.3 * p.decay), r = D.rng(81), bp = new D.Biquad(sr).set("bp", 1800, 1);
    let ph = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / sr;
      ph += TAU * (320 * semis(p) + 90 * Math.exp(-t / 0.008)) / sr;
      out[i] = Math.sin(ph) * Math.exp(-t / (0.07 * p.decay)) + bp.p(r() * 2 - 1) * Math.exp(-t / 0.004) * 0.6;
    }
    return drive(D.normalize(st(D.fades(out, sr)), 0.8), p.drive);
  });
  add("zap", "Laser Zap", "Percussion", (sr, p) => {
    const out = D.buf(sr, 0.22 * p.decay);
    let ph = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / sr;
      ph += TAU * (120 + 3200 * semis(p) * Math.exp(-t / (0.025 * p.decay))) / sr;
      out[i] = Math.sin(ph + 0.6 * Math.sin(ph * 2)) * Math.exp(-t / (0.06 * p.decay));
    }
    return drive(D.normalize(st(D.fades(out, sr)), 0.6), 0.2 + p.drive);
  });

  // FX: risers and fills stretch to the song's tempo.
  add("riser", "Noise Riser (8 bars)", "FX", (sr, p, bpm) => riser(sr, p, bpm, 8), { tempo: true });
  add("riser4", "Noise Riser (4 bars)", "FX", (sr, p, bpm) => riser(sr, p, bpm, 4), { tempo: true });
  add("uplifter", "Pitch Riser (4 bars)", "FX", (sr, p, bpm) => {
    const len = 4 * 4 * 60 / bpm, out = [D.buf(sr, len), D.buf(sr, len)];
    const ph = [0, 0, 0, 0, 0, 0], det = [-0.03, -0.012, 0, 0.012, 0.03, 0.005];
    const lp = [new D.Biquad(sr), new D.Biquad(sr)];
    for (let i = 0; i < out[0].length; i++) {
      const t = i / sr, x = t / len;
      const f = 110 * semis(p) * Math.pow(2, x * 3);
      if (i % 64 === 0) for (const l of lp) l.set("lp", 400 + 9000 * x * x, 1.5);
      let L = 0, R = 0;
      for (let k = 0; k < 6; k++) { ph[k] += f * (1 + det[k]) / sr; const s = (ph[k] % 1) * 2 - 1; if (k % 2) L += s; else R += s; }
      const env = Math.pow(x, 1.6) * (x > 0.97 ? (1 - x) / 0.03 : 1);
      out[0][i] = lp[0].p(L / 3) * env; out[1][i] = lp[1].p(R / 3) * env;
    }
    return drive(D.normalize(out, 0.75), p.drive);
  }, { tempo: true });
  add("downlifter", "Downlifter (2 bars)", "FX", (sr, p, bpm) => {
    const len = 2 * 4 * 60 / bpm, out = [D.buf(sr, len), D.buf(sr, len)], r = D.rng(91);
    const f = [new D.Biquad(sr), new D.Biquad(sr)];
    for (let i = 0; i < out[0].length; i++) {
      const t = i / sr, x = t / len;
      if (i % 64 === 0) for (const b of f) b.set("bp", 9000 * Math.pow(0.02, x) * (1 + p.tone * 0.3) + 150, 1.6);
      const env = Math.pow(1 - x, 2) * Math.min(1, t / 0.005);
      out[0][i] = f[0].p(r() * 2 - 1) * env; out[1][i] = f[1].p(r() * 2 - 1) * env;
    }
    return D.normalize(out, 0.8);
  }, { tempo: true });
  add("impact", "Impact", "FX", (sr, p) => {
    const len = 3.5 * p.decay, boom = kick(sr, { len, f0: 140 * semis(p), f1: 38 * semis(p), pdec: 0.12, adec: 0.9 * p.decay, click: 0.6, drive: 2 + p.drive * 4, endPow: 2 });
    const r = D.rng(93), hp = new D.Biquad(sr).set("hp", 400, 0.7), n = D.buf(sr, len);
    for (let i = 0; i < n.length; i++) { const t = i / sr; n[i] = hp.p(r() * 2 - 1) * Math.exp(-t / (0.5 * p.decay)) * (0.5 + p.tone * 0.3); }
    const wide = D.roomTail(D.widen(n, sr, 1, 3), sr, 3, 0.6, 23);
    return D.normalize([boom.map((x, i) => x + wide[0][i]), boom.map((x, i) => x + wide[1][i])], 0.9);
  });
  add("subdrop", "Sub Drop", "FX", (sr, p) => st(kick(sr, { len: 2.2 * p.decay, f0: 90 * semis(p), f1: 28 * semis(p), pdec: 0.6 * p.decay, adec: 1.2 * p.decay, click: 0, drive: 0.5 + p.drive * 3 })));
  add("rev_cymbal", "Reverse Cymbal (1 bar)", "FX", (sr, p, bpm) => {
    const len = 4 * 60 / bpm;
    const m = metal(sr, { len, f: 470 * semis(p), bp: 7000 + p.tone * 2000, bq: 0.4, hp: 3800, noise: 0.6, env: ad(0.002, len / 3), seed: 27 });
    m.reverse();
    D.fades(m, sr, 2, 1);
    return D.normalize(D.widen(m, sr, 0.9, 4), 0.75);
  }, { tempo: true });
  add("sweep", "White Noise Sweep", "FX", (sr, p, bpm) => {
    const len = 2 * 4 * 60 / bpm, out = [D.buf(sr, len), D.buf(sr, len)], r = D.rng(97);
    const f = [new D.Biquad(sr), new D.Biquad(sr)];
    for (let i = 0; i < out[0].length; i++) {
      const t = i / sr, x = t / len;
      const c = x < 0.5 ? 200 * Math.pow(60, x * 2) : 12000 * Math.pow(1 / 60, (x - 0.5) * 2);
      if (i % 64 === 0) { f[0].set("bp", c * (1 + p.tone * 0.2), 2); f[1].set("bp", c * 1.07, 2); }
      const env = Math.sin(Math.PI * x);
      out[0][i] = f[0].p(r() * 2 - 1) * env; out[1][i] = f[1].p(r() * 2 - 1) * env;
    }
    return D.normalize(out, 0.7);
  }, { tempo: true });

  // Vox chants (synthesized voices, not recordings).
  add("vox_hey", "Vox \"Hey\"", "Vox", (sr, p) => D.normalize(D.roomTail(vox(sr, { len: 0.38 * p.decay, f0: 230 * semis(p), v1: "e", v2: "i", glideAt: 0.12, glide: 0.12, h: true, bend: -3, crowd: true, seed: 31 }), sr, 0.8, 0.25, 31), 0.85));
  add("vox_oh", "Vox \"Oh\"", "Vox", (sr, p) => D.normalize(D.roomTail(vox(sr, { len: 0.5 * p.decay, f0: 220 * semis(p), v1: "o", bend: -2, crowd: true, seed: 33 }), sr, 0.8, 0.25, 33), 0.85));
  add("vox_ah", "Vox \"Ah\"", "Vox", (sr, p) => D.normalize(D.roomTail(vox(sr, { len: 0.45 * p.decay, f0: 262 * semis(p), v1: "a", bend: -1, crowd: false, seed: 35 }), sr, 0.8, 0.3, 35), 0.85));
  add("vox_yeah", "Vox \"Yeah\"", "Vox", (sr, p) => D.normalize(D.roomTail(vox(sr, { len: 0.55 * p.decay, f0: 210 * semis(p), v1: "i", v2: "a", glideAt: 0.03, glide: 0.15, bend: -4, crowd: true, seed: 37 }), sr, 0.8, 0.25, 37), 0.85));

  function riser(sr, p, bpm, bars) {
    const len = bars * 4 * 60 / bpm, out = [D.buf(sr, len), D.buf(sr, len)], r = D.rng(89);
    const f = [new D.Biquad(sr), new D.Biquad(sr)], hp = [new D.Biquad(sr).set("hp", 150, 0.7), new D.Biquad(sr).set("hp", 150, 0.7)];
    for (let i = 0; i < out[0].length; i++) {
      const t = i / sr, x = t / len;
      if (i % 64 === 0) { const c = 250 * Math.pow(48, x) * (1 + p.tone * 0.3); f[0].set("bp", c, 1.8); f[1].set("bp", c * 1.05, 1.8); }
      const env = Math.pow(x, 2.2) * (x > 0.985 ? (1 - x) / 0.015 : 1);
      out[0][i] = hp[0].p(f[0].p(r() * 2 - 1)) * env; out[1][i] = hp[1].p(f[1].p(r() * 2 - 1)) * env;
    }
    return drive(D.normalize(out, 0.8), p.drive);
  }

  const byId = Object.fromEntries(defs.map((d) => [d.id, d]));
  const CATS = ["Kicks", "Claps & Snares", "Hats & Cymbals", "Percussion", "FX", "Vox"];

  // Renders one sound with its controls. Tempo-synced sounds need the BPM.
  function render(id, params, bpm, sr) {
    const d = byId[id];
    if (!d) return null;
    const p = { tune: 0, decay: 1, tone: 0, drive: d.drive || 0, ...(params || {}) };
    let out = d.render(sr, p, bpm || 128);
    if (p.tone && !["kick_club", "kick_future", "kick_hard", "kick_rumble", "kick_808", "kick_bigroom"].includes(id)) out = tone(out, sr, p.tone * 0.5);
    // Keep levels even across the kit: kicks loudest, cymbals and FX lower.
    const lvl = { "Kicks": 0.95, "Claps & Snares": 0.8, "Hats & Cymbals": 0.6, "Percussion": 0.7, "FX": 0.7, "Vox": 0.75 }[d.cat] || 0.8;
    D.normalize(out, lvl);
    return out;
  }

  return { defs, byId, CATS, render, VOWEL };
})();
