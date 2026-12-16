// The audio engine: the mixer graph (channel strips, reverb, delay, glue,
// limiter), the step scheduler for playback, the sidechain "pump", previews
// and offline rendering for exports. Playback and export share the same code,
// so an export sounds exactly like what you hear.
"use strict";

FB.Engine = class {
  constructor(getProject) {
    this.getProject = getProject;
    this.ctx = null;
    this.drumBufs = new Map();   // key -> AudioBuffer
    this.samples = new Map();    // hash -> AudioBuffer (decoded)
    this.sampleBufs = new Map(); // derived (start/reverse) buffers
    this.mix = null;
    this.tr = null;
    this.timer = null;
    this.onEnd = null;
    this.metronome = false;
    this.SR = 48000;
  }

  async ensure() {
    if (!this.ctx) {
      try { this.ctx = new AudioContext({ latencyHint: "interactive", sampleRate: 48000 }); }
      catch (e) { this.ctx = new AudioContext({ latencyHint: "interactive" }); }
    }
    if (this.ctx.state !== "running") { try { await this.ctx.resume(); } catch (e) {} }
    return this.ctx;
  }

  // ---------- sounds ----------

  drumKey(pad, bpm) {
    const d = FB.sounds.byId[pad.sound];
    return pad.sound + "|" + JSON.stringify(pad.params || {}) + (d && d.tempo ? "|" + bpm : "");
  }

  drumBuffer(ch, bpm) {
    const key = this.drumKey(ch, bpm);
    let b = this.drumBufs.get(key);
    if (b) return b;
    const chans = FB.sounds.render(ch.sound, ch.params, bpm, this.SR);
    if (!chans) return null;
    b = new AudioBuffer({ numberOfChannels: 2, length: chans[0].length, sampleRate: this.SR });
    b.copyToChannel(chans[0], 0);
    b.copyToChannel(chans[1] || chans[0], 1);
    if (this.drumBufs.size > 400) this.drumBufs.clear();
    this.drumBufs.set(key, b);
    return b;
  }

  async loadSample(hash) {
    if (this.samples.has(hash)) return this.samples.get(hash);
    const r = await fetch("sample/" + hash);
    if (!r.ok) throw new Error("That sample is missing.");
    const ab = await r.arrayBuffer();
    const ctx = await this.ensure().catch(() => null) || new OfflineAudioContext(2, 1, 48000);
    const b = await ctx.decodeAudioData(ab);
    this.samples.set(hash, b);
    return b;
  }

  sampleBuffer(ch) {
    const src = this.samples.get(ch.sample && ch.sample.hash);
    if (!src) return null;
    const p = ch.params || {};
    const start = Math.max(0, Math.min(0.95, p.start || 0)), rev = !!p.reverse;
    if (!start && !rev) return src;
    const key = ch.sample.hash + "|" + start + "|" + rev;
    let b = this.sampleBufs.get(key);
    if (b) return b;
    const s0 = Math.floor(src.length * start), n = src.length - s0;
    b = new AudioBuffer({ numberOfChannels: src.numberOfChannels, length: Math.max(1, n), sampleRate: src.sampleRate });
    for (let c = 0; c < src.numberOfChannels; c++) {
      const d = src.getChannelData(c).slice(s0);
      if (rev) d.reverse();
      b.copyToChannel(d, c);
    }
    this.sampleBufs.set(key, b);
    return b;
  }

  // Renders every drum the project uses ahead of time (so the first hit isn't late).
  async prepare(project) {
    for (const t of project.tracks) {
      if (t.kind === "drums") for (const pd of t.pads) { this.drumBuffer(pd, project.bpm); await new Promise((r) => setTimeout(r, 0)); }
      if (t.kind === "sample" && t.sample) { try { await this.loadSample(t.sample.hash); t._missing = false; } catch (e) { t._missing = true; } }
    }
  }

  // ---------- the mixer graph ----------

  static shaperCurve(d) {
    const k = 1 + d * 14, n = 2048, c = new Float32Array(n), t = Math.tanh(k);
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(k * x) / t; }
    return c;
  }

  static reverbIR(ctx, secs = 2.4) {
    const sr = ctx.sampleRate, n = Math.floor(sr * secs), b = ctx.createBuffer(2, n, sr);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c), r = FB.dsp.rng(101 + c);
      let lp = 0;
      for (let i = 0; i < n; i++) {
        const t = i / sr, k = Math.min(0.9, 0.15 + t * 0.35);
        lp = lp * k + (r() * 2 - 1) * (1 - k);
        d[i] = lp * Math.exp(-t / (secs / 6.5)) * (t < 0.01 ? t / 0.01 : 1);
      }
    }
    return b;
  }

  static filterHz(v) {
    // One bipolar knob: below 0 closes a low-pass, above 0 opens a high-pass.
    return { lp: v < 0 ? 20000 * Math.pow(0.006, -v) : 20000, hp: v > 0 ? 20 * Math.pow(100, v) : 10 };
  }

  buildMix(ctx, project, dest, live) {
    const m = { ctx, chans: new Map(), pads: new Map(), live, choke: new Map() };
    const bus = (m.bus = ctx.createGain());
    // Reverb (dark-ish hall) and a dotted-eighth delay as shared sends.
    m.revIn = ctx.createGain();
    const revHp = ctx.createBiquadFilter(); revHp.type = "highpass"; revHp.frequency.value = 250;
    const conv = ctx.createConvolver(); conv.buffer = (this._ir && this._ir.ctx === ctx && this._ir.b) || FB.Engine.reverbIR(ctx);
    this._ir = { ctx, b: conv.buffer };
    m.revOut = ctx.createGain(); m.revOut.gain.value = 0.7;
    m.revIn.connect(revHp); revHp.connect(conv); conv.connect(m.revOut); m.revOut.connect(bus);
    m.dlyIn = ctx.createGain();
    m.dly = ctx.createDelay(2); m.dly.delayTime.value = (60 / project.bpm / 4) * 3;
    const fb = ctx.createGain(); fb.gain.value = 0.38;
    const dlp = ctx.createBiquadFilter(); dlp.type = "lowpass"; dlp.frequency.value = 4500;
    const dhp = ctx.createBiquadFilter(); dhp.type = "highpass"; dhp.frequency.value = 300;
    m.dlyOut = ctx.createGain(); m.dlyOut.gain.value = 0.6;
    m.dlyIn.connect(dhp); dhp.connect(m.dly); m.dly.connect(dlp); dlp.connect(fb); fb.connect(m.dly); dlp.connect(m.dlyOut); m.dlyOut.connect(bus);
    // Master: glue compressor -> volume -> limiter -> soft ceiling -> meter.
    m.glue = ctx.createDynamicsCompressor();
    m.vol = ctx.createGain();
    m.lim = ctx.createDynamicsCompressor();
    m.lim.threshold.value = -3; m.lim.knee.value = 0; m.lim.ratio.value = 20; m.lim.attack.value = 0.002; m.lim.release.value = 0.12;
    m.clip = ctx.createWaveShaper();
    const cc = new Float32Array(4096);
    for (let i = 0; i < cc.length; i++) {
      const x = (i / (cc.length - 1)) * 2 - 1, a = Math.abs(x);
      cc[i] = Math.sign(x) * (a < 0.85 ? a : 0.85 + 0.13 * Math.tanh((a - 0.85) / 0.13));
    }
    m.clip.curve = cc; m.clip.oversample = "4x";
    m.out = ctx.createGain();
    bus.connect(m.glue); m.glue.connect(m.vol); m.vol.connect(m.lim); m.lim.connect(m.clip); m.clip.connect(m.out);
    if (live) {
      m.meter = ctx.createAnalyser(); m.meter.fftSize = 2048;
      m.meterR = ctx.createAnalyser(); m.meterR.fftSize = 2048;
      const sp = ctx.createChannelSplitter(2);
      m.out.connect(sp); sp.connect(m.meter, 0); sp.connect(m.meterR, 1);
    }
    m.out.connect(dest);
    this.applyMaster(m, project);
    for (const t of project.tracks) this.ensureTrack(m, t, project);
    this.applySolo(m, project);
    return m;
  }

  ensureTrack(m, tr, project) {
    let c = m.chans.get(tr.id);
    if (c) return c;
    const ctx = m.ctx;
    c = { st: {} };
    c.in = ctx.createGain();
    c.shaper = ctx.createWaveShaper(); c.shaper.oversample = "2x";
    c.lp = ctx.createBiquadFilter(); c.lp.type = "lowpass"; c.lp.Q.value = 0.9;
    c.hp = ctx.createBiquadFilter(); c.hp.type = "highpass"; c.hp.Q.value = 0.9;
    c.pump = ctx.createGain();
    c.vol = ctx.createGain();
    c.mute = ctx.createGain();
    c.pan = ctx.createStereoPanner();
    c.rev = ctx.createGain();
    c.dly = ctx.createGain();
    c.in.connect(c.shaper); c.shaper.connect(c.lp); c.lp.connect(c.hp); c.hp.connect(c.pump); c.pump.connect(c.vol);
    c.vol.connect(c.mute); c.mute.connect(c.pan); c.pan.connect(m.bus);
    c.pan.connect(c.rev); c.rev.connect(m.revIn);
    c.pan.connect(c.dly); c.dly.connect(m.dlyIn);
    if (m.live) { c.meter = ctx.createAnalyser(); c.meter.fftSize = 512; c.pan.connect(c.meter); }
    m.chans.set(tr.id, c);
    this.applyTrack(m, tr, project, true);
    return c;
  }

  // A drum pad: its own level and pan, into its track.
  ensurePad(m, tr, pad, project) {
    let d = m.pads.get(pad.id);
    if (d) return d;
    const c = this.ensureTrack(m, tr, project);
    d = { g: m.ctx.createGain(), pan: m.ctx.createStereoPanner(), mute: m.ctx.createGain() };
    d.g.connect(d.mute); d.mute.connect(d.pan); d.pan.connect(c.in);
    m.pads.set(pad.id, d);
    this.applyPad(m, tr, pad, true);
    return d;
  }

  applyPad(m, tr, pad, now) {
    const d = m.pads.get(pad.id);
    if (!d) return;
    const t = m.ctx.currentTime, set = (prm, v) => (now ? (prm.value = v) : prm.setTargetAtTime(v, t, 0.015));
    set(d.g.gain, Math.pow(pad.mix.vol, 2) * 1.25);
    set(d.pan.pan, pad.mix.pan || 0);
    const solo = (tr.pads || []).some((x) => x.mix.solo);
    set(d.mute.gain, pad.mix.mute || (solo && !pad.mix.solo) ? 0 : 1);
  }

  applyTrack(m, tr, project, now) {
    const c = m.chans.get(tr.id);
    if (!c) return;
    const x = tr.mix, t = m.ctx.currentTime, set = (prm, v) => (now ? (prm.value = v) : prm.setTargetAtTime(v, t, 0.015));
    const pre = tr.kind === "synth" ? ((FB.synth.P[tr.synth.preset] || {}).drive || 0) : 0;
    const d = Math.min(1, pre + (x.drive || 0));
    const key = d.toFixed(3);
    if (c._drive !== key) { c.shaper.curve = d > 0.001 ? FB.Engine.shaperCurve(d) : null; c._drive = key; }
    const f = FB.Engine.filterHz(x.filter || 0);
    set(c.lp.frequency, f.lp); set(c.hp.frequency, f.hp);
    set(c.vol.gain, Math.pow(x.vol, 2) * 1.25);
    set(c.pan.pan, x.pan || 0);
    set(c.rev.gain, (x.rev || 0) * 0.9);
    set(c.dly.gain, (x.dly || 0) * 0.8);
  }

  applySolo(m, project) {
    const solo = project.tracks.some((c) => c.mix.solo);
    for (const tr of project.tracks) {
      const c = m.chans.get(tr.id);
      if (c) c.mute.gain.setTargetAtTime(tr.mix.mute || (solo && !tr.mix.solo) ? 0 : 1, m.ctx.currentTime, 0.005);
    }
  }

  applyMaster(m, project) {
    const g = project.master.glue || 0;
    m.glue.threshold.value = g > 0 ? -4 - 16 * g : 0;
    m.glue.ratio.value = g > 0 ? 1.5 + 2.5 * g : 1;
    m.glue.knee.value = 10; m.glue.attack.value = 0.012; m.glue.release.value = 0.18;
    m.vol.gain.value = Math.pow(project.master.vol, 2) * 1.25;
    m.dly.delayTime.setTargetAtTime((60 / project.bpm / 4) * 3, m.ctx.currentTime, 0.05);
  }

  // Live edits from the knobs: what = "master" | "solo" | "track" | "pad".
  update(what, tr, pad) {
    const p = this.getProject();
    for (const m of [this.mix, this.idle]) {
      if (!m) continue;
      if (what === "master") this.applyMaster(m, p);
      else if (what === "solo") this.applySolo(m, p);
      else if (what === "pad" && tr && pad) { this.ensurePad(m, tr, pad, p); for (const x of tr.pads) if (m.pads.has(x.id)) this.applyPad(m, tr, x, false); }
      else if (tr) { this.ensureTrack(m, tr, p); this.applyTrack(m, tr, p, false); }
    }
  }

  // ---------- events ----------

  static arrEnd(project) {
    let e = 0;
    for (const c of project.arr.clips) e = Math.max(e, c.b + c.n);
    return e * 16;
  }

  static index(project) {
    if (project._ix && project._ix.rev === FB.rev) return project._ix;
    const clips = new Map(project.clips.map((c) => [c.id, c]));
    const tracks = new Map(project.tracks.map((t) => [t.id, t]));
    const pads = new Map();
    for (const t of project.tracks) if (t.pads) for (const d of t.pads) pads.set(d.id, { t, d });
    const byTrack = new Map(project.tracks.map((t) => [t.id, []]));
    for (const a of project.arr.clips) if (byTrack.has(a.t)) byTrack.get(a.t).push(a);
    const notes = new Map();
    for (const c of project.clips) {
      const by = Array.from({ length: c.len }, () => []);
      const put = (n, pad) => { const s = Math.floor(n.s); if (s >= 0 && s < c.len) by[s].push({ n, pad }); };
      if (Array.isArray(c.notes)) for (const n of c.notes) put(n, null);
      else for (const id in c.notes || {}) for (const n of c.notes[id]) put(n, id);
      notes.set(c.id, by);
    }
    const ix = { rev: FB.rev, clips, tracks, pads, byTrack, notes };
    Object.defineProperty(project, "_ix", { value: ix, writable: true, configurable: true, enumerable: false });
    return ix;
  }

  // What a track plays at a moment. st: {arr: follow the arrangement, launched: {tid: {c, start, prev}}}.
  // A launched entry's c is a clip id, null (stopped) or "arr" (back to the arrangement).
  static source(ix, st, tid, step, abs) {
    let L = st.launched && st.launched[tid];
    while (L && abs < L.start) L = L.prev;
    if (L && L.c !== "arr") {
      if (L.c == null) return null;
      const clip = ix.clips.get(L.c);
      if (!clip) return null;
      const local = abs - L.start;
      if (!clip.loop && local >= clip.len) return null;
      return { clip, local: local % clip.len, left: Infinity };
    }
    if (!st.arr) return null;
    for (const a of ix.byTrack.get(tid) || []) {
      const cs = a.b * 16, ce = cs + a.n * 16;
      if (step < cs || step >= ce) continue;
      const clip = ix.clips.get(a.c);
      if (!clip) continue;
      const local = step - cs;
      if (!clip.loop && local >= clip.len) continue;
      return { clip, local: local % clip.len, left: ce - step };
    }
    return null;
  }

  // Everything that starts inside one 16th step: [{t, pad, off (steps), vel, midi|null, dur (steps)|null}]
  static stepEvents(project, st, step, abs = step) {
    const ix = FB.Engine.index(project), out = [];
    for (const tr of project.tracks) {
      const src = FB.Engine.source(ix, st, tr.id, step, abs);
      if (!src) continue;
      const { clip, local, left } = src;
      if (clip.steps) for (const pid in clip.steps) {
        const v = clip.steps[pid][local];
        if (v > 0) out.push({ t: tr.id, pad: pid, off: 0, vel: v, midi: null, dur: null });
      }
      for (const e of ix.notes.get(clip.id)[local] || []) {
        // A sample may be allowed to ring a little past the end of its place (params.over, in steps).
        out.push({ t: tr.id, pad: e.pad, off: e.n.s - local, vel: e.n.v == null ? 0.8 : e.n.v, midi: e.n.n, dur: Math.min(e.n.l, left - (e.n.s - local) + ((tr.params && tr.params.over) || 0)) });
      }
    }
    return out;
  }

  static swing(project, pos) {
    const sw = project.swing || 0;
    if (!sw) return 0;
    const ph = ((pos % 2) + 2) % 2;
    return sw * 0.5 * (ph <= 1 ? ph : 2 - ph);
  }

  // Schedules one step's events into a graph at `time` (the start of that step).
  scheduleStep(m, project, st, step, abs, time) {
    const sd = 60 / project.bpm / 4;
    const evs = FB.Engine.stepEvents(project, st, step, abs);
    if (!evs.length) return;
    evs.sort((a, b) => a.off - b.off);
    const ix = FB.Engine.index(project);
    const solo = project.tracks.some((c) => c.mix.solo);
    for (const e of evs) {
      const tr = ix.tracks.get(e.t);
      if (!tr) continue;
      if (!m.live && (tr.mix.mute || (solo && !tr.mix.solo))) continue;
      const pad = e.pad ? (ix.pads.get(e.pad) || {}).d : null;
      if (tr.kind === "drums" && !pad) continue;
      if (!m.live && pad && (pad.mix.mute || (tr.pads.some((x) => x.mix.solo) && !pad.mix.solo))) continue;
      const t = time + e.off * sd + FB.Engine.swing(project, abs + e.off) * sd;
      this.trigger(m, project, tr, pad, t, e.midi, e.vel, e.dur == null ? null : e.dur * sd);
    }
  }

  // Starting part-way through the arrangement: long samples already under way are joined where they would be.
  catchUp(m, project, st, step, time) {
    const ix = FB.Engine.index(project), sd = 60 / project.bpm / 4;
    const solo = project.tracks.some((c) => c.mix.solo);
    for (const tr of project.tracks) {
      if (tr.kind !== "sample" || !(tr.params && tr.params.cut)) continue;
      if (!m.live && (tr.mix.mute || (solo && !tr.mix.solo))) continue;
      const src = FB.Engine.source(ix, st, tr.id, step, 0);
      if (!src || !Array.isArray(src.clip.notes)) continue;
      for (const n of src.clip.notes) {
        if (!(n.s < src.local && n.s + n.l > src.local)) continue;
        const left = Math.min(n.s + n.l - src.local, src.left + ((tr.params && tr.params.over) || 0));
        this.trigger(m, project, tr, null, time, n.n, n.v == null ? 0.8 : n.v, left * sd, (src.local - n.s) * sd);
      }
    }
  }

  trigger(m, project, tr, pad, t, midi, vel, durSecs, skip = 0) {
    const ctx = m.ctx;
    const c = this.ensureTrack(m, tr, project);
    let pumpSource = false;
    if (tr.kind === "synth") {
      FB.synth.note(ctx, c.in, t, durSecs == null ? (60 / project.bpm / 4) * 0.9 : durSecs, midi == null ? 60 : midi, vel, tr.synth, c.st);
    } else {
      const b = tr.kind === "drums" ? (pad ? this.drumBuffer(pad, project.bpm) : null) : this.sampleBuffer(tr);
      if (!b) return;
      const src = ctx.createBufferSource();
      src.buffer = b;
      let rate = 1;
      if (midi != null) rate *= Math.pow(2, (midi - 60) / 12);
      if (tr.kind === "sample") {
        rate *= Math.pow(2, ((tr.params && tr.params.tune) || 0) / 12);
        // Warp (re-pitch): the sample plays at the speed that makes it exactly N bars at this tempo.
        if (tr.params && tr.params.fit > 0) rate *= b.duration / (tr.params.fit * 4 * 60 / project.bpm);
      }
      src.playbackRate.value = rate;
      const g = ctx.createGain();
      const lvl = Math.pow(Math.max(0.02, Math.min(1, vel)), 1.25) * (tr.kind === "sample" ? (tr.params.gain != null ? tr.params.gain : 1) : 1);
      g.gain.value = lvl;
      src.connect(g);
      g.connect(pad ? this.ensurePad(m, tr, pad, project).g : c.in);
      if (skip > 0) { g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(lvl, t + 0.01); }
      src.start(t, skip > 0 ? skip : 0);
      if (tr.kind === "sample" && durSecs != null && tr.params.cut) {
        g.gain.setValueAtTime(lvl, t + durSecs);
        g.gain.linearRampToValueAtTime(0, t + durSecs + 0.01);
        src.stop(t + durSecs + 0.02);
      }
      // Choke groups (per track): an open hat is cut by the next hat.
      const def = pad ? FB.sounds.byId[pad.sound] : null;
      if (def && def.choke) {
        const key = tr.id + ":" + def.choke, prev = m.choke.get(key);
        if (prev && prev.t < t) { try { prev.g.gain.setTargetAtTime(0, t, 0.004); prev.src.stop(t + 0.05); } catch (e) {} }
        m.choke.set(key, { src, g, t });
      }
      pumpSource = !!(pad && pad.mix.sc && !pad.mix.mute && !tr.mix.mute);
    }
    // Sidechain: the kick pad ducks every track that has Pump turned up.
    if (pumpSource && !m.noPump) {
      const beat = 60 / project.bpm;
      for (const o of project.tracks) {
        if (!o.mix.pump || o.id === tr.id) continue;
        const oc = this.ensureTrack(m, o, project);
        const depth = Math.min(0.97, o.mix.pump);
        const rel = beat * 0.42 * (o.mix.pumpRel || 1);
        oc.pump.gain.setTargetAtTime(1 - depth, t, 0.0025);
        oc.pump.gain.setTargetAtTime(1, t + 0.025, rel / 3.2);
      }
    }
  }

  // ---------- transport ----------

  get playing() { return !!this.tr; }

  // Starts the transport. opt: {from (arrangement step), arr (bool), launched, loop [a,b] steps|null}
  async play(opt = {}) {
    this.stop();
    const ctx = await this.ensure();
    const project = this.getProject();
    if (this.idle) { this.mix = this.idle; this.idle = null; }
    else this.mix = this.buildMix(ctx, project, ctx.destination, true);
    this.tr = { step: opt.from || 0, abs: 0, time: ctx.currentTime + 0.08, marks: [], loop: opt.loop || null, arr: opt.arr !== false, launched: opt.launched || {} };
    if (this.tr.arr && this.tr.step > 0) this.catchUp(this.mix, project, this.tr, this.tr.step, this.tr.time);
    this.timer = setInterval(() => this.tick(), 20);
    this.tick();
  }

  // The next quantized start (in absolute steps) for a launch.
  nextStart() {
    const tr = this.tr, q = this.getProject().quant;
    if (!tr) return 0;
    const pos = Math.ceil(this.absPosition() || 0);
    if (!q) return Math.max(tr.abs, pos);
    return Math.max(tr.abs, Math.ceil(pos / q) * q);
  }

  // map: {trackId: clipId | null (stop) | "arr" (back to the arrangement)}. Starts the transport if needed.
  async launch(map, from = 0) {
    if (!this.tr) {
      const launched = {};
      for (const tid in map) launched[tid] = { c: map[tid], start: 0, prev: null };
      await this.play({ from, launched, arr: true, loop: this.loopSteps || null });
      return;
    }
    const at = this.nextStart();
    for (const tid in map) {
      let cur = this.tr.launched[tid] || null;
      while (cur && cur.start >= at) cur = cur.prev; // drop launches that never started
      if (cur) cur = { c: cur.c, start: cur.start, prev: null };
      this.tr.launched[tid] = { c: map[tid], start: at, prev: cur };
    }
  }

  tick() {
    const tr = this.tr, m = this.mix;
    if (!tr || !m) return;
    const p = this.getProject();
    const ctx = this.ctx, sd = 60 / p.bpm / 4;
    while (tr.time < ctx.currentTime + 0.13) {
      if (tr.loop && tr.step >= tr.loop[1]) tr.step = tr.loop[0];
      this.scheduleStep(m, p, tr, tr.step, tr.abs, tr.time);
      if (this.metronome && tr.abs % 4 === 0) this.click(m, tr.time, tr.abs % 16 === 0);
      tr.marks.push([tr.time, tr.step, sd, tr.abs]);
      tr.step++; tr.abs++;
      tr.time += sd;
    }
    while (tr.marks.length > 2 && tr.marks[1][0] < ctx.currentTime - 0.5) tr.marks.shift();
  }

  click(m, t, accent) {
    const o = m.ctx.createOscillator(), g = m.ctx.createGain();
    o.frequency.value = accent ? 1760 : 1320;
    g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    o.connect(g); g.connect(m.out); o.start(t); o.stop(t + 0.06);
  }

  mark() {
    const tr = this.tr;
    if (!tr || !this.ctx) return null;
    const now = this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0);
    let k = null;
    for (const mk of tr.marks) { if (mk[0] <= now) k = mk; else break; }
    if (!k) return null;
    return { k, f: Math.min(1, (now - k[0]) / k[2]) };
  }

  // Arrangement playhead (steps, fractional) and the absolute session clock.
  position() { const x = this.mark(); return x ? x.k[1] + x.f : this.tr ? this.tr.step : null; }
  absPosition() { const x = this.mark(); return x ? x.k[3] + x.f : this.tr ? 0 : null; }

  // For the Session view: per track, what's audible now and what's waiting to start.
  sessionState() {
    const out = {};
    const tr = this.tr;
    if (!tr) return out;
    const abs = this.absPosition() || 0;
    const ix = FB.Engine.index(this.getProject());
    for (const tid in tr.launched) {
      let L = tr.launched[tid], queued;
      if (L && abs < L.start) { queued = L.c === null ? "stop" : L.c; while (L && abs < L.start) L = L.prev; }
      let playing = L && L.c && L.c !== "arr" ? L.c : null, prog = 0;
      if (playing) {
        const c = ix.clips.get(playing);
        if (!c || (!c.loop && abs - L.start >= c.len)) playing = null;
        else prog = ((abs - L.start) % c.len) / c.len;
      }
      out[tid] = { playing, queued, prog, arr: !L || L.c === "arr", stopped: !!(L && L.c === null) };
    }
    return out;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const m = this.mix;
    this.tr = null;
    this.mix = null;
    if (m) {
      const t = m.ctx.currentTime;
      m.out.gain.setTargetAtTime(0, t, 0.01);
      setTimeout(() => { try { m.out.disconnect(); } catch (e) {} }, 120);
    }
  }

  setLoop(loop) { this.loopSteps = loop; if (this.tr) this.tr.loop = loop; }

  // A graph for previews while stopped (the next play picks it up).
  idleMix() {
    if (this.mix) return this.mix;
    if (!this.idle) this.idle = this.buildMix(this.ctx, this.getProject(), this.ctx.destination, true);
    return this.idle;
  }

  // Plays one note/hit on a track now (clip editor clicks).
  async preview(tr, pad = null, midi = null, vel = 0.85, durSecs = null) {
    await this.ensure();
    const m = this.idleMix(), p = this.getProject();
    const isNew = !m.chans.has(tr.id);
    this.ensureTrack(m, tr, p);
    if (isNew) this.applySolo(m, p);
    m.noPump = true;
    this.trigger(m, p, tr, pad, this.ctx.currentTime + 0.01, midi, vel, durSecs);
    m.noPump = false;
  }

  // A held note from the computer keyboard: returns a function that releases it.
  async hold(tr, midi, vel = 0.85) {
    await this.ensure();
    const m = this.idleMix(), p = this.getProject();
    const c = this.ensureTrack(m, tr, p);
    if (tr.kind !== "synth") { await this.preview(tr, tr.kind === "drums" ? tr.pads[((midi - 60) % tr.pads.length + tr.pads.length) % tr.pads.length] : null, tr.kind === "drums" ? null : midi, vel); return () => {}; }
    const vo = FB.synth.note(this.ctx, c.in, this.ctx.currentTime + 0.005, 30, midi, vel, tr.synth, {});
    return () => {
      const t = this.ctx.currentTime, pr = FB.synth.P[tr.synth.preset] || {}, r = ((pr.amp || {}).r || 0.2) * (tr.synth.release || 1);
      vo.amp.gain.cancelScheduledValues(t); vo.amp.gain.setTargetAtTime(0, t, r / 4);
      vo.flt.frequency.cancelScheduledValues(t); vo.flt.frequency.setTargetAtTime(vo.fbase, t, r / 3);
      for (const o of vo.oscs) { try { o.osc.stop(t + r * 1.6 + 0.05); } catch (e) {} }
      if (vo.lfo) try { vo.lfo.stop(t + r * 1.6 + 0.05); } catch (e) {}
    };
  }

  // A sound from the browser that isn't on a track yet.
  async audition(kind, id) {
    await this.ensure();
    const m = this.idleMix(), p = this.getProject();
    const mix = { ...FB.proj.MIX, vol: 0.8 };
    let tr, pad = null;
    if (kind === "drum") { pad = { id: "__audp", sound: id, params: {}, mix: { ...FB.proj.PADMIX } }; tr = { id: "__aud", kind: "drums", pads: [pad], mix }; }
    else if (kind === "sample") { try { await this.loadSample(id); } catch (e) { return; } tr = { id: "__auds", kind: "sample", sample: { hash: id }, params: { gain: 1 }, mix }; }
    else tr = { id: "__aud" + id, kind: "synth", synth: { preset: id }, mix };
    m.chans.delete(tr.id); m.pads.delete("__audp");
    this.ensureTrack(m, tr, p);
    const t = this.ctx.currentTime + 0.01;
    m.noPump = true;
    if (kind === "synth") {
      const pr = FB.synth.P[id];
      const chord = pr && pr.cat === "Basses" ? [36] : pr && pr.cat === "Keys & Pads" ? [57, 60, 64] : [65, 68, 72];
      for (const n of chord) this.trigger(m, p, tr, null, t, n, 0.85, pr && pr.cat === "Keys & Pads" ? 1.2 : 0.35);
    } else this.trigger(m, p, tr, pad, t, null, 0.9, null);
    m.noPump = false;
  }

  // Peak levels for the meters (0..1+).
  levels() {
    const m = this.mix || this.idle;
    if (!m || !m.meter) return null;
    const pk = (a) => {
      const d = a._d || (a._d = new Float32Array(a.fftSize));
      a.getFloatTimeDomainData(d);
      let x = 0;
      for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > x) x = v; }
      return x;
    };
    const ch = {};
    for (const [id, c] of m.chans) if (c.meter) ch[id] = pk(c.meter);
    return { l: pk(m.meter), r: pk(m.meterR), ch };
  }

  // ---------- export ----------

  // Renders the arrangement (or a scene / clip, looped) to audio, exactly as it plays.
  // opt: {what: "arr"|"scene"|"clip", id, loops, range [a,b] steps, sr, onProgress}
  async render(project, opt = {}) {
    const sr = opt.sr || 48000, sd = 60 / project.bpm / 4;
    const what = opt.what || "arr";
    let from = 0, total, st;
    if (what === "arr") {
      total = FB.Engine.arrEnd(project);
      if (opt.range) { from = opt.range[0]; total = opt.range[1]; }
      st = { arr: true, launched: {} };
    } else {
      const launched = {};
      let len = 16;
      if (what === "scene") {
        for (const t of project.tracks) {
          const cid = (project.slots[t.id] || {})[opt.id];
          const c = cid && project.clips.find((x) => x.id === cid);
          if (c) { launched[t.id] = { c: c.id, start: 0, prev: null }; len = Math.max(len, c.len); }
        }
      } else {
        const c = project.clips.find((x) => x.id === opt.id);
        if (c) { launched[c.t] = { c: c.id, start: 0, prev: null }; len = c.len; }
      }
      total = len * (opt.loops || 1);
      st = { arr: false, launched };
    }
    if (total - from <= 0) throw new Error("There's nothing to export yet. Put some clips in the Arrangement first.");
    await this.prepare(project);
    const tail = opt.tail == null ? 3 : opt.tail;
    const secs = (total - from) * sd + tail;
    const ctx = new OfflineAudioContext({ numberOfChannels: 2, length: Math.ceil(secs * sr), sampleRate: sr });
    const m = this.buildMix(ctx, project, ctx.destination, false);
    let next = from;
    const upTo = (s) => {
      for (; next < Math.min(s, total); next++) this.scheduleStep(m, project, st, next, next - from, (next - from) * sd);
    };
    const CH = 64;
    upTo(from + CH * 2);
    for (let s = from + CH; s < total; s += CH) {
      const at = (s - from) * sd;
      ctx.suspend(at).then(() => {
        upTo(s + CH * 2);
        if (opt.onProgress) opt.onProgress((s - from) / (total - from));
        ctx.resume();
      });
    }
    const buf = await ctx.startRendering();
    if (opt.onProgress) opt.onProgress(1);
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    let end = L.length;
    const body = Math.floor((total - from) * sd * sr);
    while (end > body && Math.abs(L[end - 1]) < 1e-4 && Math.abs(R[end - 1]) < 1e-4) end--;
    end = Math.min(L.length, end + Math.floor(sr * 0.05));
    const l = L.slice(0, end), r = R.slice(0, end);
    const fade = Math.min(end, Math.floor(sr * 0.03));
    for (let i = 0; i < fade; i++) { l[end - 1 - i] *= i / fade; r[end - 1 - i] *= i / fade; }
    return { l, r, sr, secs: end / sr };
  }
};

FB.rev = 1;
