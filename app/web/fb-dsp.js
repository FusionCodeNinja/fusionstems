// Small DSP toolkit for building the drum and FX sounds sample by sample,
// plus WAV encoding for exports. Everything is deterministic (seeded noise),
// so a sound renders the same way every time and in every export.
"use strict";
window.FB = window.FB || {};

FB.dsp = (() => {
  // Mulberry32: fast seeded random numbers.
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  class Biquad {
    constructor(sr) { this.sr = sr; this.x1 = this.x2 = this.y1 = this.y2 = 0; this.set("lp", 1000, 0.707); }
    set(type, f, q, gainDb = 0) {
      const sr = this.sr;
      f = Math.max(10, Math.min(f, sr * 0.45));
      const w = 2 * Math.PI * f / sr, cs = Math.cos(w), sn = Math.sin(w), al = sn / (2 * Math.max(q, 0.05)), A = Math.pow(10, gainDb / 40);
      let b0, b1, b2, a0, a1, a2;
      switch (type) {
        case "hp": b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = b0; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al; break;
        case "bp": b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al; break;
        case "peak": b0 = 1 + al * A; b1 = -2 * cs; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cs; a2 = 1 - al / A; break;
        case "lowshelf": {
          const s2 = 2 * Math.sqrt(A) * al;
          b0 = A * ((A + 1) - (A - 1) * cs + s2); b1 = 2 * A * ((A - 1) - (A + 1) * cs); b2 = A * ((A + 1) - (A - 1) * cs - s2);
          a0 = (A + 1) + (A - 1) * cs + s2; a1 = -2 * ((A - 1) + (A + 1) * cs); a2 = (A + 1) + (A - 1) * cs - s2; break;
        }
        default: b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = b0; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al;
      }
      this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
      return this;
    }
    p(x) {
      const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
      this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
      return y;
    }
  }

  // One buffer (or a stereo pair) of the right length.
  const buf = (sr, secs) => new Float32Array(Math.max(1, Math.ceil(sr * secs)));

  function peak(...chans) {
    let m = 0;
    for (const c of chans) for (let i = 0; i < c.length; i++) { const v = Math.abs(c[i]); if (v > m) m = v; }
    return m;
  }

  // Scales every channel so the loudest sample sits at `to`.
  function normalize(chans, to = 0.9) {
    const m = peak(...chans);
    if (m < 1e-9) return chans;
    const g = to / m;
    for (const c of chans) for (let i = 0; i < c.length; i++) c[i] *= g;
    return chans;
  }

  // Short fades so nothing clicks at the start or end.
  function fades(c, sr, inMs = 0.5, outMs = 4) {
    const a = Math.min(c.length, Math.floor(sr * inMs / 1000)), b = Math.min(c.length, Math.floor(sr * outMs / 1000));
    for (let i = 0; i < a; i++) c[i] *= i / a;
    for (let i = 0; i < b; i++) c[c.length - 1 - i] *= i / b;
    return c;
  }

  const sat = (x, d) => (d <= 0 ? x : Math.tanh(x * (1 + d)) / Math.tanh(1 + d));

  // A tiny stereo smear (two short decorrelated delays) for width on noisy sounds.
  function widen(mono, sr, amt, seed) {
    const r = rng(seed), l = new Float32Array(mono.length), rr = new Float32Array(mono.length);
    const dl = Math.floor(sr * (0.004 + r() * 0.006)), dr = Math.floor(sr * (0.007 + r() * 0.008));
    for (let i = 0; i < mono.length; i++) {
      const a = i >= dl ? mono[i - dl] : 0, b = i >= dr ? mono[i - dr] : 0;
      l[i] = mono[i] * (1 - amt * 0.3) + a * amt * 0.5;
      rr[i] = mono[i] * (1 - amt * 0.3) + b * amt * 0.5;
    }
    return [l, rr];
  }

  // Simple Schroeder-style reverb tail used inside some sounds (claps, impacts).
  function roomTail(chans, sr, secs, mix, seed) {
    const r = rng(seed);
    return chans.map((c, ci) => {
      const out = new Float32Array(c.length);
      const combs = [0.0297, 0.0371, 0.0411, 0.0437].map((d) => ({ d: Math.floor(sr * (d + ci * 0.0011 + r() * 0.0007)), b: null, i: 0, f: Math.pow(0.001, (d) / secs), lp: 0 }));
      for (const cb of combs) cb.b = new Float32Array(cb.d);
      const aps = [0.005, 0.0017].map((d) => ({ d: Math.floor(sr * d), b: null, i: 0 }));
      for (const a of aps) a.b = new Float32Array(a.d);
      for (let n = 0; n < c.length; n++) {
        const x = c[n];
        let s = 0;
        for (const cb of combs) {
          const y = cb.b[cb.i];
          cb.lp = y * 0.6 + cb.lp * 0.4;
          cb.b[cb.i] = x + cb.lp * cb.f;
          cb.i = (cb.i + 1) % cb.d;
          s += y;
        }
        s *= 0.25;
        for (const a of aps) {
          const y = a.b[a.i];
          const v = s + y * -0.5;
          a.b[a.i] = v;
          a.i = (a.i + 1) % a.d;
          s = y + v * 0.5;
        }
        out[n] = x * (1 - mix * 0.5) + s * mix;
      }
      return out;
    });
  }

  // WAV file bytes from planar float channels. 16-bit gets TPDF dither.
  function wav(chans, sr, bits = 16) {
    const n = chans[0].length, nc = chans.length, bps = bits / 8;
    const data = n * nc * bps;
    const ab = new ArrayBuffer(44 + data), v = new DataView(ab);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, "RIFF"); v.setUint32(4, 36 + data, true); str(8, "WAVE"); str(12, "fmt ");
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true); v.setUint32(24, sr, true);
    v.setUint32(28, sr * nc * bps, true); v.setUint16(32, nc * bps, true); v.setUint16(34, bits, true);
    str(36, "data"); v.setUint32(40, data, true);
    let o = 44;
    const r = rng(1234);
    if (bits === 16) {
      for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) {
        const d = (r() - r()) / 32768;
        let x = Math.round((chans[c][i] + d) * 32767);
        x = x > 32767 ? 32767 : x < -32768 ? -32768 : x;
        v.setInt16(o, x, true); o += 2;
      }
    } else {
      for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) {
        let x = Math.round(chans[c][i] * 8388607);
        x = x > 8388607 ? 8388607 : x < -8388608 ? -8388608 : x;
        v.setUint8(o, x & 255); v.setUint8(o + 1, (x >> 8) & 255); v.setUint8(o + 2, (x >> 16) & 255); o += 3;
      }
    }
    return new Uint8Array(ab);
  }

  return { rng, Biquad, buf, peak, normalize, fades, sat, widen, roomTail, wav };
})();
