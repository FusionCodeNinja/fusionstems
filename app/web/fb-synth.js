// The synth instruments: one subtractive engine (stacked, detuned oscillators
// -> filter with its own envelope -> amp envelope) and the presets that make
// the future rave stabs, supersaws, hoovers, acid lines, basses and pads.
"use strict";

FB.synth = (() => {
  // osc: {type, oct, semi, voices, detune (cents spread), gain, width (0..1 stereo)}
  // filter: {type, f (Hz), q, env (Hz added at peak), a, d, s (0..1 of env), r, key (follow 0..1)}
  // amp: {a, d, s, r}; mono + glide for basses and acid; pitch: {from (semitones), time}
  // lfo: {rate (Hz), depth (cents)} vibrato; drive 0..1 (channel shaper); formant: vowels for the vox.
  const P = {
    rave_stab: {
      name: "Future Rave Stab", cat: "Leads & Stabs",
      osc: [{ type: "sawtooth", voices: 7, detune: 34, gain: 1, width: 1 }, { type: "sawtooth", oct: -1, voices: 3, detune: 14, gain: 0.55, width: 0.4 }, { type: "square", oct: 1, voices: 2, detune: 8, gain: 0.18, width: 0.8 }],
      filter: { type: "lowpass", f: 1400, q: 3.5, env: 7500, a: 0.001, d: 0.2, s: 0.18, r: 0.12, key: 0.4 },
      amp: { a: 0.002, d: 0.3, s: 0.5, r: 0.16 }, drive: 0.35, pitch: { from: 0.35, time: 0.03 },
    },
    rave_saw: {
      name: "Supersaw Lead", cat: "Leads & Stabs",
      osc: [{ type: "sawtooth", voices: 9, detune: 40, gain: 1, width: 1 }, { type: "sawtooth", oct: -1, voices: 1, gain: 0.35 }],
      filter: { type: "lowpass", f: 5500, q: 1.2, env: 4000, a: 0.005, d: 0.4, s: 0.5, r: 0.3, key: 0.3 },
      amp: { a: 0.006, d: 0.4, s: 0.85, r: 0.3 }, drive: 0.15, lfo: { rate: 5.2, depth: 6, delay: 0.25 },
    },
    rave_pluck: {
      name: "Rave Pluck", cat: "Leads & Stabs",
      osc: [{ type: "sawtooth", voices: 5, detune: 22, gain: 1, width: 0.9 }, { type: "square", oct: 1, voices: 1, gain: 0.25 }],
      filter: { type: "lowpass", f: 600, q: 4, env: 8000, a: 0.001, d: 0.12, s: 0.0, r: 0.1, key: 0.5 },
      amp: { a: 0.001, d: 0.22, s: 0.0, r: 0.12 }, drive: 0.2,
    },
    hoover: {
      name: "Rave Hoover", cat: "Leads & Stabs",
      osc: [{ type: "sawtooth", voices: 5, detune: 55, gain: 1, width: 1 }, { type: "pulse", oct: -1, voices: 2, detune: 20, gain: 0.7, width: 0.6 }],
      filter: { type: "lowpass", f: 3200, q: 1.5, env: 2500, a: 0.02, d: 0.3, s: 0.6, r: 0.25, key: 0.2 },
      amp: { a: 0.01, d: 0.3, s: 0.9, r: 0.22 }, drive: 0.45, pitch: { from: -5, time: 0.11 }, lfo: { rate: 4.5, depth: 18, delay: 0.1 }, release_bend: -3,
    },
    screech: {
      name: "Hard Screech", cat: "Leads & Stabs",
      osc: [{ type: "sawtooth", voices: 6, detune: 30, gain: 1, width: 1 }, { type: "square", oct: 1, voices: 2, detune: 15, gain: 0.5, width: 0.7 }],
      filter: { type: "bandpass", f: 1800, q: 2.5, env: 3500, a: 0.005, d: 0.18, s: 0.4, r: 0.12, key: 0.5 },
      amp: { a: 0.003, d: 0.2, s: 0.8, r: 0.12 }, drive: 0.8, pitch: { from: 2, time: 0.05 }, lfo: { rate: 7, depth: 25, delay: 0.05 },
    },
    bell: {
      name: "Bell Lead", cat: "Leads & Stabs",
      osc: [{ type: "sine", voices: 1, gain: 1 }, { type: "triangle", oct: 1, semi: 7, voices: 1, gain: 0.35 }, { type: "sine", oct: 2, voices: 2, detune: 9, gain: 0.25, width: 0.6 }],
      filter: { type: "lowpass", f: 9000, q: 0.7, env: 0, a: 0.001, d: 0.3, s: 1, r: 0.3 },
      amp: { a: 0.001, d: 0.6, s: 0.15, r: 0.4 }, drive: 0.05,
    },
    organ: {
      name: "House Organ", cat: "Keys & Pads",
      osc: [{ type: "organ", voices: 1, gain: 1 }, { type: "organ", oct: 0, voices: 2, detune: 7, gain: 0.4, width: 0.7 }],
      filter: { type: "lowpass", f: 5000, q: 0.8, env: 2000, a: 0.001, d: 0.15, s: 0.3, r: 0.1, key: 0.3 },
      amp: { a: 0.002, d: 0.35, s: 0.35, r: 0.12 }, drive: 0.25,
    },
    pad: {
      name: "Wide Pad", cat: "Keys & Pads",
      osc: [{ type: "sawtooth", voices: 7, detune: 26, gain: 1, width: 1 }, { type: "triangle", oct: 1, voices: 2, detune: 10, gain: 0.3, width: 1 }],
      filter: { type: "lowpass", f: 1500, q: 1, env: 900, a: 0.6, d: 1, s: 0.6, r: 1.2, key: 0.3 },
      amp: { a: 0.5, d: 0.8, s: 0.85, r: 1.4 }, drive: 0.05, lfo: { rate: 0.3, depth: 5 },
    },
    rave_vox: {
      name: "Rave Vox", cat: "Keys & Pads",
      osc: [{ type: "sawtooth", voices: 5, detune: 18, gain: 1, width: 1 }],
      formant: "a",
      filter: { type: "lowpass", f: 6000, q: 0.7, env: 0, a: 0.01, d: 0.3, s: 1, r: 0.2 },
      amp: { a: 0.03, d: 0.3, s: 0.9, r: 0.25 }, drive: 0.25, lfo: { rate: 5.5, depth: 12, delay: 0.15 },
    },
    rolling_bass: {
      name: "Rolling Bass", cat: "Basses",
      osc: [{ type: "sawtooth", voices: 2, detune: 10, gain: 0.9, width: 0.2 }, { type: "sine", oct: -1, voices: 1, gain: 0.8 }],
      filter: { type: "lowpass", f: 280, q: 3, env: 2400, a: 0.001, d: 0.085, s: 0.05, r: 0.05, key: 0.5 },
      amp: { a: 0.002, d: 0.14, s: 0.55, r: 0.05 }, drive: 0.35,
    },
    offbeat_bass: {
      name: "Offbeat Bass", cat: "Basses",
      osc: [{ type: "sawtooth", voices: 3, detune: 14, gain: 1, width: 0.3 }, { type: "square", oct: -1, voices: 1, gain: 0.6 }],
      filter: { type: "lowpass", f: 380, q: 4, env: 3000, a: 0.001, d: 0.11, s: 0.08, r: 0.06, key: 0.5 },
      amp: { a: 0.002, d: 0.2, s: 0.45, r: 0.06 }, drive: 0.45,
    },
    acid: {
      name: "Acid Line", cat: "Basses",
      osc: [{ type: "sawtooth", voices: 1, gain: 1 }],
      filter: { type: "lowpass", f: 320, q: 16, env: 3800, a: 0.001, d: 0.16, s: 0.0, r: 0.04, key: 0.4 },
      amp: { a: 0.002, d: 0.3, s: 0.8, r: 0.04 }, drive: 0.55, mono: true, glide: 0.06,
    },
    reese: {
      name: "Reese Bass", cat: "Basses",
      osc: [{ type: "sawtooth", voices: 2, detune: 26, gain: 1, width: 0.6 }, { type: "sawtooth", oct: -1, voices: 2, detune: 14, gain: 0.6, width: 0.3 }],
      filter: { type: "lowpass", f: 700, q: 2, env: 900, a: 0.01, d: 0.3, s: 0.6, r: 0.12, key: 0.3 },
      amp: { a: 0.006, d: 0.3, s: 0.95, r: 0.1 }, drive: 0.55, mono: true, glide: 0.04,
    },
    growl: {
      name: "Electro Growl", cat: "Basses",
      osc: [{ type: "sawtooth", voices: 3, detune: 20, gain: 1, width: 0.4 }, { type: "square", oct: -1, voices: 1, gain: 0.7 }],
      filter: { type: "bandpass", f: 500, q: 4, env: 1500, a: 0.001, d: 0.15, s: 0.3, r: 0.06, key: 0.4 },
      amp: { a: 0.002, d: 0.2, s: 0.8, r: 0.06 }, drive: 0.85, lfo: { rate: 8, depth: 12 }, mono: true, glide: 0.03,
    },
    hard_bass: {
      name: "Hard Bass", cat: "Basses",
      osc: [{ type: "square", voices: 2, detune: 8, gain: 1, width: 0.2 }, { type: "sine", oct: -1, voices: 1, gain: 0.8 }],
      filter: { type: "lowpass", f: 500, q: 2, env: 2500, a: 0.001, d: 0.1, s: 0.3, r: 0.05, key: 0.4 },
      amp: { a: 0.002, d: 0.16, s: 0.7, r: 0.05 }, drive: 0.9,
    },
    sub: {
      name: "Sub Bass", cat: "Basses",
      osc: [{ type: "sine", voices: 1, gain: 1 }, { type: "triangle", voices: 1, gain: 0.15 }],
      filter: { type: "lowpass", f: 400, q: 0.7, env: 0, a: 0.001, d: 0.1, s: 1, r: 0.06 },
      amp: { a: 0.004, d: 0.2, s: 1, r: 0.07 }, drive: 0.1, mono: true, glide: 0.03,
    },
  };
  const CATS = ["Leads & Stabs", "Keys & Pads", "Basses"];

  // The controls the channel panel shows for a synth; values are relative (1 = the preset).
  const CONTROLS = [
    { k: "cutoff", label: "Cutoff", min: 0.1, max: 4, def: 1, log: true },
    { k: "reso", label: "Reso", min: 0.2, max: 3, def: 1, log: true },
    { k: "env", label: "Env amt", min: 0, max: 3, def: 1 },
    { k: "attack", label: "Attack", min: 0.1, max: 20, def: 1, log: true },
    { k: "decay", label: "Decay", min: 0.2, max: 5, def: 1, log: true },
    { k: "release", label: "Release", min: 0.2, max: 6, def: 1, log: true },
    { k: "detune", label: "Detune", min: 0, max: 3, def: 1 },
    { k: "glide", label: "Glide", min: 0, max: 0.4, def: 0, fmt: (v) => (v * 1000).toFixed(0) + " ms" },
    { k: "oct", label: "Octave", min: -2, max: 2, def: 0, step: 1, fmt: (v) => (v > 0 ? "+" : "") + v },
  ];

  const waves = new WeakMap();
  function periodic(ctx, type) {
    let m = waves.get(ctx);
    if (!m) waves.set(ctx, (m = {}));
    if (m[type]) return m[type];
    const n = 64, re = new Float32Array(n), im = new Float32Array(n);
    if (type === "organ") {
      // Drawbar-style: 8', 4', 2 2/3', 2' and a little 1 3/5'
      const h = { 1: 1, 2: 0.7, 3: 0.55, 4: 0.45, 5: 0.12, 6: 0.25, 8: 0.15 };
      for (const k in h) im[k] = h[k];
    } else {
      // 25% pulse
      for (let k = 1; k < n; k++) im[k] = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * 0.25) * 1.4;
    }
    m[type] = ctx.createPeriodicWave(re, im);
    return m[type];
  }

  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

  // One note. `out` is the channel input. Returns a voice handle (for mono glide and stopping).
  // ch: {preset, cutoff, reso, env, attack, decay, release, detune, glide, oct}; st: per-channel state ({last})
  function note(ctx, out, t, dur, midi, vel, ch, st) {
    const pr = P[ch.preset] || P.rave_stab;
    const c = { cutoff: 1, reso: 1, env: 1, attack: 1, decay: 1, release: 1, detune: 1, glide: 0, oct: 0, ...ch };
    midi += 12 * Math.round(c.oct);
    const f = mtof(midi);
    const A = { a: pr.amp.a * c.attack, d: pr.amp.d * c.decay, s: pr.amp.s, r: pr.amp.r * c.release };
    const F = pr.filter;
    const v = 0.35 + 0.65 * Math.pow(Math.max(0.05, Math.min(1, vel)), 1.3);
    const glide = Math.max(pr.glide || 0, c.glide || 0);
    const end = t + Math.max(0.01, dur);

    // Mono instruments: a new note while the last still sounds slides that same voice (303-style).
    if (pr.mono && st.last && st.last.end > t - 0.002 && st.last.ctx === ctx) {
      const vo = st.last;
      for (const o of vo.oscs) {
        o.osc.frequency.cancelScheduledValues(t);
        o.osc.frequency.setTargetAtTime(f * o.mult, t, Math.max(0.005, glide) / 3);
      }
      vo.amp.gain.cancelScheduledValues(t);
      vo.amp.gain.setTargetAtTime(vo.level * A.s, t, 0.01);
      vo.amp.gain.setTargetAtTime(0, end, A.r / 4);
      vo.flt.frequency.cancelScheduledValues(t);
      const base = Math.min(18000, vo.fbase);
      vo.flt.frequency.setTargetAtTime(Math.min(18000, base + F.env * c.env * v * 0.6), t, 0.004);
      vo.flt.frequency.setTargetAtTime(base + F.env * c.env * F.s * v, t + 0.01, (F.d * c.decay) / 3);
      vo.flt.frequency.setTargetAtTime(base, end, (F.r * c.release) / 3);
      const stopAt = end + A.r * c.release * 1.6 + 0.05;
      // A later stop() replaces the earlier one, so the voice lives on.
      for (const o of vo.oscs) { try { o.osc.stop(stopAt); } catch (e) {} }
      if (vo.lfo) try { vo.lfo.stop(stopAt); } catch (e) {}
      vo.end = end;
      return vo;
    }

    const amp = ctx.createGain();
    amp.gain.value = 0;
    const flt = ctx.createBiquadFilter();
    flt.type = F.type;
    flt.Q.value = F.q * c.reso;
    const keyf = Math.pow(f / 261.6, F.key || 0);
    const fbase = Math.min(18000, F.f * c.cutoff * keyf);
    const fpeak = Math.min(18000, fbase + F.env * c.env * v * keyf);
    flt.frequency.setValueAtTime(fbase, t);
    flt.frequency.linearRampToValueAtTime(fpeak, t + F.a * c.attack + 0.001);
    flt.frequency.setTargetAtTime(fbase + (fpeak - fbase) * F.s, t + F.a * c.attack + 0.001, (F.d * c.decay) / 3);
    flt.frequency.setTargetAtTime(fbase, end, (F.r * c.release) / 3);

    // Formant voice: parallel vowel filters instead of one filter.
    let head = flt;
    if (pr.formant) {
      const sum = ctx.createGain();
      sum.gain.value = 2.2;
      const vw = FB.sounds.VOWEL[c.vowel || pr.formant] || FB.sounds.VOWEL.a;
      const fin = ctx.createGain();
      vw.forEach((hz, i) => {
        const b = ctx.createBiquadFilter();
        b.type = "bandpass"; b.frequency.value = hz; b.Q.value = [7, 10, 12][i];
        const g = ctx.createGain(); g.gain.value = [1, 0.6, 0.35][i];
        fin.connect(b); b.connect(g); g.connect(sum);
      });
      sum.connect(flt);
      head = fin;
    }
    flt.connect(amp);
    amp.connect(out);

    const level = v * 0.32;
    amp.gain.setValueAtTime(0, t);
    amp.gain.linearRampToValueAtTime(level, t + A.a + 0.0015);
    amp.gain.setTargetAtTime(level * A.s, t + A.a + 0.0015, A.d / 3);
    amp.gain.setTargetAtTime(0, end, A.r / 4);
    const stopAt = end + A.r * 1.6 + 0.05;

    // Slide in from the last note (mono) even if it already ended.
    const from = pr.mono && glide > 0 && st.lastMidi != null && st.lastEnd > t - 0.03 ? mtof(st.lastMidi) : null;

    const oscs = [];
    let lfo = null, lfoGain = null;
    if (pr.lfo) {
      lfo = ctx.createOscillator();
      lfo.frequency.value = pr.lfo.rate;
      lfoGain = ctx.createGain();
      lfoGain.gain.setValueAtTime(0, t);
      lfoGain.gain.linearRampToValueAtTime(pr.lfo.depth, t + (pr.lfo.delay || 0) + 0.2);
      lfo.connect(lfoGain);
      lfo.start(t);
      lfo.stop(stopAt);
    }
    const seedPhase = (k) => ((Math.sin(midi * 12.9898 + k * 78.233 + t * 3.1) * 43758.5453) % 1 + 1) % 1;
    let k = 0;
    for (const o of pr.osc) {
      const n = o.voices || 1;
      const mult = Math.pow(2, (o.oct || 0) + (o.semi || 0) / 12);
      const g = ctx.createGain();
      g.gain.value = (o.gain || 1) / Math.sqrt(n);
      let panL = null, panR = null;
      if (n > 1 && (o.width || 0) > 0) {
        panL = ctx.createStereoPanner(); panL.pan.value = -o.width;
        panR = ctx.createStereoPanner(); panR.pan.value = o.width;
        panL.connect(g); panR.connect(g);
      }
      g.connect(head);
      for (let i = 0; i < n; i++) {
        const osc = ctx.createOscillator();
        if (o.type === "organ" || o.type === "pulse") osc.setPeriodicWave(periodic(ctx, o.type));
        else osc.type = o.type;
        const spread = n > 1 ? (i / (n - 1)) * 2 - 1 : 0;
        // Uneven spread sounds bigger than an even one.
        osc.detune.value = (o.detune || 0) * c.detune * spread * (1 + 0.15 * Math.sin(i * 2.3));
        const fr = f * mult;
        if (from) {
          osc.frequency.setValueAtTime(from * mult, t);
          osc.frequency.setTargetAtTime(fr, t, glide / 3);
        } else if (pr.pitch) {
          osc.frequency.setValueAtTime(fr * Math.pow(2, pr.pitch.from / 12), t);
          osc.frequency.exponentialRampToValueAtTime(fr, t + pr.pitch.time);
        } else {
          osc.frequency.setValueAtTime(fr, t);
        }
        if (pr.release_bend) osc.frequency.setTargetAtTime(fr * Math.pow(2, pr.release_bend / 12), end, 0.08);
        if (lfoGain) lfoGain.connect(osc.detune);
        osc.connect(panL ? (i % 2 ? panR : panL) : g);
        // Start each voice at a different point in its cycle (sounds like random phase).
        const off = seedPhase(k++) / fr;
        osc.start(Math.max(0, t - off));
        osc.stop(stopAt);
        oscs.push({ osc, mult });
      }
    }
    const vo = { ctx, amp, flt, fbase, oscs, lfo, end, level };
    st.last = vo;
    st.lastMidi = midi;
    st.lastEnd = end;
    return vo;
  }

  // Cuts every sounding voice of a channel (transport stop).
  function silence(st, t) {
    if (st.last) {
      try { st.last.amp.gain.cancelScheduledValues(t); st.last.amp.gain.setTargetAtTime(0, t, 0.01); } catch (e) {}
    }
    st.last = null; st.lastMidi = null; st.lastEnd = 0;
  }

  return { P, CATS, CONTROLS, note, silence, mtof };
})();
