"use strict";
// The Mashup screen: one song's vocals over another song's beat, laid out on
// a timeline. Each part is a lane with its waveform; the pieces on a lane can
// be dragged, trimmed, split and removed, and they snap to the beat's bars.
//
// Each part is fitted to the shared tempo once by the app (mash_warp) and then
// played here. Moving, cutting and volume changes need no new files, so they
// are heard straight away. Saving renders the very same graph offline, so the
// file is what was heard.
//
// Positions are kept in beats and in seconds of the original song, so a
// change of tempo keeps every piece where it was musically.
(() => {
  const A = window.__app;
  const { call, toast, fail, h, $, fmt, clamp, css } = A;
  const SR = 44100;
  const HEAD = 168;           // width of a lane's controls
  const DUCK = 0.74;          // the beat under the vocals: about 2.5 dB down
  const FADE = 0.008;         // every piece fades in and out, so cuts never click
  const LABEL = { vocals: "Vocals", drums: "Drums", bass: "Bass", guitar: "Guitar", piano: "Piano", other: "Other", instrumental: "Instrumental" };
  const hasVocals = (j) => j.status === "done" && j.stems.some((s) => s.key === "vocals");
  const beatKeys = (j) => { const p = j.stems.filter((s) => s.key !== "vocals").map((s) => s.key); return p.length ? p : (j.extras || []).some((x) => x.label === "Instrumental") ? ["instrumental"] : []; };
  const hasBeat = (j) => j.status === "done" && beatKeys(j).length > 0;
  const job = (id) => A.jobs().find((j) => j.id === id);
  const r1 = (v) => Math.round(v * 10) / 10;
  const r2 = (v) => Math.round(v * 100) / 100;
  const pct = (r) => (Math.abs(r - 1) < 0.0005 ? "unchanged" : `${Math.abs((r - 1) * 100).toFixed(1)}% ${r > 1 ? "faster" : "slower"}`);
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

  // ---------------------------------------------------------------- state
  let st = null;        // { a, b, bpmA, bpmB, mode, semis, snap, duck, clips, vol, mute, solo, name }
  let lanes = [];       // { key, side, part, label, rate, semis, state, buf, info, canvas }
  let view = { t0: 0, pps: 20 };
  let pos = 0;          // the playhead, seconds
  let loop = null;      // [start, end] seconds, or null
  let loopOn = false;
  let sel = null;       // id of the selected piece
  let nextId = 1;
  let undo = [], redo = [];
  let token = 0;        // bumps when the songs or the tempo change, so late answers are dropped
  let live = null;      // { ctx, nodes, started, from }
  let actx = null;
  let drag = null;
  let picking = false;  // waiting for a click that says where bar 1 is
  let cueList = [];     // cue points of what is on the timeline now: { bar, t, kind, label }
  const H = window.Harmonic;
  const CUE = { start: "--ink", in: "--st-drums", drop: "--st-drums", break: "--muted", bass: "--st-bass", vocal: "--st-vocals", outro: "--ink" };
  const cache = new Map();  // hash -> { buf, info }

  // ---------------------------------------------------------------- tempo and grid
  // What each side has to do. A song at half or double the other's tempo is counted in the other's time.
  const plan = () => {
    if (!st) return null;
    const a = Number(st.bpmA), b = Number(st.bpmB);
    if (!(a >= 40 && a <= 240 && b >= 40 && b <= 240)) return null;
    let f = 1;
    for (const k of [0.5, 2]) if (Math.abs(Math.log((a * k) / b)) < Math.abs(Math.log((a * f) / b))) f = k;
    const ae = a * f;
    const target = st.mode === "vocals" ? ae : st.mode === "beat" ? b : Math.sqrt(ae * b);
    const ra = target / ae, rb = target / b;
    const gridA = (job(st.a) || {}).grid || 0, gridB = st.gridB != null ? st.gridB : (job(st.b) || {}).grid || 0;
    return { a, b, f, ae, target, ra, rb, beat: 60 / target, g0: gridB / rb, gridA, gridB };
  };
  const lane = (key) => lanes.find((l) => l.key === key);
  const rateOf = (key, p) => (key === "vocals" ? p.ra : p.rb);
  // A piece on the timeline, in seconds.
  const span = (c, p = plan()) => { const start = p.g0 + c.at * p.beat; return { start, end: start + (c.out - c.in) / rateOf(c.lane, p) }; };
  // How long a piece takes to come in and to die away, in seconds. Never more than half of it each.
  const fades = (c, len) => [clamp(c.fi || 0, FADE, Math.max(FADE, len / 2)), clamp(c.fo || 0, FADE, Math.max(FADE, len / 2))];
  const total = (p = plan()) => (p && st.clips.length ? Math.max(...st.clips.map((c) => span(c, p).end)) : 0);
  // The point of a piece that snaps to the grid, in seconds of its own song:
  // for vocals the first sound in the piece, for the beat one of its bar lines.
  const anchorSrc = (c, p = plan()) => {
    if (c.lane !== "vocals") return p.gridB;
    const info = (lane("vocals") || {}).info;
    const hit = info && info.phrases.find((ph) => ph[0] >= c.in - 0.03 && ph[0] < c.out - 0.05);
    return hit ? Math.max(hit[0], c.in) : c.in;
  };
  const anchorBeats = (c, p = plan()) => c.at + ((anchorSrc(c, p) - c.in) / rateOf(c.lane, p)) / p.beat;
  // "bar 3, beat 1" for a position in beats from bar 1.
  const where = (ab, p = plan()) => {
    const near = Math.round(ab), off = (ab - near) * p.beat * 1000;
    if (near < 0) return "before bar 1";
    const txt = `bar ${Math.floor(near / 4) + 1}, beat ${(near % 4) + 1}`;
    return Math.abs(off) < 4 ? txt : `${txt} ${off > 0 ? "+" : "-"}${Math.round(Math.abs(off))} ms`;
  };
  const unit = () => (st.snap === "bar" ? 4 : st.snap === "beat" ? 1 : 0);

  // ---------------------------------------------------------------- reading a part
  // Its outline for drawing, where it has sound, and how loud it is.
  const study = (buf, rate) => {
    const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
    const hop = 110, n = Math.floor(L.length / hop);
    const pk = new Float32Array(n), blocks = Math.floor(n / 8), en = new Float32Array(blocks);
    for (let i = 0; i < n; i++) {
      let m = 0, e = 0;
      for (let k = i * hop, end = k + hop; k < end; k++) {
        const a = Math.abs(L[k]), b = Math.abs(R[k]);
        if (a > m) m = a; if (b > m) m = b;
        const v = (L[k] + R[k]) * 0.5; e += v * v;
      }
      pk[i] = m;
      if ((i >> 3) < blocks) en[i >> 3] += e;
    }
    for (let i = 0; i < blocks; i++) en[i] = Math.sqrt(en[i] / (hop * 8));
    const mip = (src, f) => { const o = new Float32Array(Math.ceil(src.length / f)); for (let i = 0; i < src.length; i++) { const j = (i / f) | 0; if (src[i] > o[j]) o[j] = src[i]; } return o; };
    const pk8 = mip(pk, 8), pk64 = mip(pk8, 8);
    const sorted = Float32Array.from(en).sort();
    const ref = sorted[Math.floor(sorted.length * 0.95)] || 0;
    const phrases = [];
    let loud = 0;
    if (ref > 0.004) {
      const open = ref * 0.25, shut = ref * 0.1, bs = (hop * 8) / SR;
      let from = -1, quiet = 0, sum = 0, cnt = 0;
      const end = (i) => { if (i - from >= 5) phrases.push([from, i]); from = -1; };
      for (let i = 0; i < blocks; i++) {
        if (from < 0) { if (en[i] > open) { from = i; quiet = 0; } }
        else if (en[i] < shut) { if (++quiet >= 18) end(i - quiet + 1); }
        else quiet = 0;
        if (en[i] > open) { sum += en[i] * en[i]; cnt++; }
      }
      if (from >= 0) end(blocks - quiet);
      // A real singer's breath between two lines is often too short, or too
      // full of echo, to count as silence. So a long stretch is also cut
      // where the voice dips well down for a sixth of a second or more.
      const dip = ref * 0.2;
      for (let k = 0; k < phrases.length; k++) {
        const [a, b] = phrases[k];
        if (b - a < 300) continue;                       // under 6 seconds: one line
        let best = null, run = 0;
        for (let i = a + 100; i < b - 100; i++) {         // not within 2 seconds of either end
          if (en[i] < dip) run++;
          else { if (run >= 8 && (!best || run > best[1])) best = [i - run, run]; run = 0; }
        }
        if (!best) continue;
        phrases.splice(k, 1, [a, best[0] + 2], [best[0] + best[1], b]);
        k--;                                              // look at the first half again
      }
      loud = cnt ? Math.sqrt(sum / cnt) : 0;
      // Seconds of the original song; each start is walked back to where the sound really begins.
      for (const ph of phrases) {
        let i = ph[0] * 8;
        const floor = open * 1.6;
        for (let back = 0; back < 32 && i > 0 && pk[i - 1] > floor; back++) i--;
        ph[0] = (i * hop / SR) * rate; ph[1] = ph[1] * bs * rate;
      }
    }
    return { pk, pk8, pk64, pkRate: SR / hop, phrases, loud, secs: buf.duration * rate };
  };

  // ---------------------------------------------------------------- loading
  const status = (text) => { $("mxStatus").textContent = text || ""; };
  const ready = () => lanes.length > 0 && lanes.every((l) => l.state === "ready");
  const paintBusy = () => {
    const left = lanes.filter((l) => l.state === "wait").length;
    const p = plan();
    status(left && p ? `Fitting the parts to ${r1(p.target)} BPM… ${lanes.length - left} of ${lanes.length} ready` : "");
    $("mxPlay").disabled = $("mxSave").disabled = !ready();
  };
  // Fit every part to the tempo (and the vocals to the key). Parts already made are reused.
  async function load() {
    const my = ++token;
    stop();
    const p = plan();
    if (!p) { for (const l of lanes) { l.state = "idle"; l.buf = null; l.info = null; } paintAll(); status("Type each song's tempo to carry on."); $("mxPlay").disabled = $("mxSave").disabled = true; return; }
    const want = lanes.map((l) => ({ l, rate: rateOf(l.key, p), semis: l.key === "vocals" ? st.semis : 0 }));
    for (const w of want) { w.l.state = "wait"; w.l.buf = null; w.l.info = null; }
    paintAll(); paintBusy();
    await Promise.all(want.map(async (w) => {
      try {
        const r = await call("mash_warp", { id: w.l.side === "a" ? st.a : st.b, part: w.l.part, rate: w.rate, semitones: w.semis });
        let hit = cache.get(r.hash);
        if (!hit) {
          const res = await fetch(`sample/${r.hash}`);
          if (!res.ok) throw new Error("That part couldn't be read back. Try again.");
          const buf = await ctx().decodeAudioData(await res.arrayBuffer());
          hit = { buf, info: study(buf, w.rate) };
          if (my === token) cache.set(r.hash, hit);
        }
        if (my !== token) return;
        Object.assign(w.l, { buf: hit.buf, info: hit.info, rate: w.rate, state: "ready", hash: r.hash });
      } catch (e) { if (my !== token) return; w.l.state = "error"; w.l.error = e.message; fail(e); }
      if (my === token) { paintBusy(); paintLane(w.l); }
    }));
    if (my !== token) return;
    // Only what is on screen now is kept in memory.
    const keep = new Set(lanes.map((l) => l.hash));
    for (const k of [...cache.keys()]) if (!keep.has(k)) cache.delete(k);
    // Pieces can't run past the end of their part.
    for (const c of st.clips) { const l = lane(c.lane); if (l && l.info) { c.out = Math.min(c.out, l.info.secs); c.in = Math.min(c.in, Math.max(0, c.out - 0.05)); } }
    if (st.fresh) { levels(); st.fresh = false; }
    fit(false);
    paintAll(); paintGuide(); keepSoon();
    window.__mxReady = ready();
  }
  // Starting volumes: the vocals a little over the beat, whatever the two songs' own levels.
  function levels() {
    const v = lane("vocals"), beats = lanes.filter((l) => l.key !== "vocals" && l.info);
    if (!v || !v.info || !v.info.loud || !beats.length) return;
    const beatLoud = Math.sqrt(beats.reduce((s, l) => s + l.info.loud * l.info.loud, 0)) * 0.85;
    if (!beatLoud) return;
    st.vol.vocals = clamp(Math.round(((beatLoud * 1.15) / v.info.loud) * 20) / 20, 0.5, 1.5);
    for (const l of beats) st.vol[l.key] = 0.85;
  }

  // ---------------------------------------------------------------- sound
  const ctx = () => { if (!actx) actx = new AudioContext({ sampleRate: SR }); return actx; };
  // The ceiling: untouched up to about 70% of full level, then eased so a loud mashup never clips.
  const CURVE = (() => {
    const n = 8193, c = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = ((i / (n - 1)) * 2 - 1) * 2, a = Math.abs(x); c[i] = Math.sign(x) * (a <= 0.7 ? a : 0.7 + 0.3 * Math.tanh((a - 0.7) / 0.3)); }
    return c;
  })();
  const gainOf = (key) => { const any = Object.values(st.solo).some(Boolean); return (any ? (st.solo[key] ? 1 : 0) : (st.mute[key] ? 0 : 1)) * (st.vol[key] == null ? 1 : st.vol[key]); };
  // When the vocals are singing, on the timeline: merged [start, end] pairs.
  const singing = (p) => {
    const v = lane("vocals"), out = [];
    if (!v || !v.info) return out;
    for (const c of st.clips.filter((c) => c.lane === "vocals")) {
      const s0 = span(c, p).start;
      for (const [a, b] of v.info.phrases) { const x = Math.max(a, c.in), y = Math.min(b, c.out); if (y > x) out.push([s0 + (x - c.in) / p.ra, s0 + (y - c.in) / p.ra]); }
    }
    out.sort((a, b) => a[0] - b[0]);
    const m = [];
    for (const r of out) { if (m.length && r[0] - m[m.length - 1][1] < 0.6) m[m.length - 1][1] = Math.max(m[m.length - 1][1], r[1]); else m.push([...r]); }
    return m;
  };
  // Everything from `from` seconds onward, wired into `c` (the speakers' context or an offline one).
  function wire(c, from, when) {
    const p = plan();
    const half = c.createGain(); half.gain.value = 0.5;
    const shaper = c.createWaveShaper(); shaper.curve = CURVE;
    half.connect(shaper); shaper.connect(c.destination);
    const beatBus = c.createGain(); beatBus.connect(half);
    const nodes = { lanes: {}, srcs: [], beatBus };
    for (const l of lanes) { const g = c.createGain(); g.gain.value = gainOf(l.key); g.connect(l.key === "vocals" ? half : beatBus); nodes.lanes[l.key] = g; }
    for (const cl of st.clips) {
      const l = lane(cl.lane);
      if (!l || !l.buf) continue;
      const { start, end } = span(cl, p);
      if (end <= from + 0.001) continue;
      const skip = Math.max(0, from - start);
      const t = when + Math.max(0, start - from), len = end - start - skip;
      const src = c.createBufferSource(); src.buffer = l.buf;
      const g = c.createGain();
      // The piece's own fades, picked up part-way if playing starts inside one.
      const whole = end - start, [fi, fo] = fades(cl, whole);
      const level = (x) => Math.min(1, x / fi, (whole - x) / fo);
      g.gain.setValueAtTime(Math.max(0, level(skip)), t);
      if (skip < fi) g.gain.linearRampToValueAtTime(level(fi), t + fi - skip);
      const os = whole - fo - skip;
      if (os > 0) g.gain.setValueAtTime(1, t + Math.max(os, fi - skip));
      g.gain.linearRampToValueAtTime(0, t + len);
      src.connect(g); g.connect(nodes.lanes[cl.lane]);
      src.start(t, cl.in / l.rate + skip, len);
      nodes.srcs.push(src);
    }
    if (st.duck) {
      const on = singing(p);
      beatBus.gain.setValueAtTime(on.some(([a, b]) => from >= a && from < b) ? DUCK : 1, when);
      for (const [a, b] of on) {
        if (a > from) beatBus.gain.setTargetAtTime(DUCK, when + Math.max(0, a - 0.04 - from), 0.03);
        if (b > from) beatBus.gain.setTargetAtTime(1, when + (b - from), 0.1);
      }
    }
    return nodes;
  }
  const now = () => (live ? Math.max(0, live.from + (live.ctx.currentTime - live.started)) : pos);
  function play(from = pos) {
    if (!ready()) return;
    halt();
    const c = ctx();
    c.resume();
    const started = c.currentTime + 0.06;
    live = { ctx: c, from, started, nodes: wire(c, from, started) };
    $("mxPlay").textContent = "Pause";
    requestAnimationFrame(tick);
  }
  function halt() {
    if (!live) return;
    for (const s of live.nodes.srcs) { try { s.stop(); s.disconnect(); } catch (_) { /* already ended */ } }
    live.nodes.beatBus.disconnect();
    for (const g of Object.values(live.nodes.lanes)) g.disconnect();
    live = null;
  }
  function stop() { if (live) pos = Math.min(now(), total()); halt(); $("mxPlay").textContent = "Play"; paintHead(); }
  // After an edit: carry on from the same place with the change in.
  const refresh = () => { if (live) play(now()); };
  function tick() {
    if (!live) return;
    const t = now(), end = total();
    if (loopOn && loop && t >= loop[1]) { play(loop[0]); return; }
    if (t >= end + 0.05) { halt(); pos = 0; $("mxPlay").textContent = "Play"; paintHead(); return; }
    const w = width() / view.pps;
    if (!drag && (t > view.t0 + w || t < view.t0)) { view.t0 = clamp(t - w * 0.05, 0, Math.max(0, extent() - w)); paintAll(); }
    paintHead();
    requestAnimationFrame(tick);
  }
  async function render() {
    const p = plan(), secs = total(p);
    if (!(secs > 0.5)) throw new Error("There is nothing on the timeline to save.");
    if (secs > 1800) throw new Error("That mashup is longer than 30 minutes. Trim it first.");
    const off = new OfflineAudioContext(2, Math.ceil((secs + 0.05) * SR), SR);
    wire(off, 0, 0);
    return off.startRendering();
  }

  // ---------------------------------------------------------------- drawing
  const width = () => Math.max(100, $("mxLanes").clientWidth - HEAD);
  const extent = () => { const p = plan(); return p ? Math.max(total(p), ...lanes.map((l) => (l.info ? l.info.secs / l.rate : 0))) + p.beat * 8 : 60; };
  const X = (t) => (t - view.t0) * view.pps;
  const T = (x) => view.t0 + x / view.pps;
  const size = (cv, hgt) => {
    const d = window.devicePixelRatio || 1, w = width();
    if (cv.width !== Math.round(w * d) || cv.height !== Math.round(hgt * d)) { cv.width = Math.round(w * d); cv.height = Math.round(hgt * d); cv.style.width = `${w}px`; cv.style.height = `${hgt}px`; }
    const g = cv.getContext("2d"); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, w, hgt);
    return [g, w];
  };
  // Bar and beat lines across a canvas.
  function grid(g, w, hgt, p, labels) {
    const barPx = p.beat * 4 * view.pps;
    let every = 1; while (barPx * every < (labels ? 46 : 7)) every *= 2;
    const first = Math.floor((view.t0 - p.g0) / (p.beat * 4));
    const line = css("--line"), ink = css("--muted");
    for (let b = Math.max(0, first); ; b++) {
      const x = X(p.g0 + b * 4 * p.beat);
      if (x > w) break;
      if (barPx >= 36) { g.fillStyle = line; g.globalAlpha = 0.5; for (let k = 1; k < 4; k++) g.fillRect(Math.round(X(p.g0 + (b * 4 + k) * p.beat)), labels ? hgt - 5 : 0, 1, labels ? 5 : hgt); g.globalAlpha = 1; }
      if (b % every) continue;
      g.fillStyle = line; g.fillRect(Math.round(x), labels ? hgt - 11 : 0, 1, labels ? 11 : hgt);
      if (labels) { g.fillStyle = ink; g.font = "11px Inter, sans-serif"; g.fillText(String(b + 1), Math.round(x) + 4, 12); }
    }
  }
  function paintRuler() {
    const [g, w] = size($("mxRuler"), 26);
    const p = plan();
    if (!p) return;
    if (loop) { g.fillStyle = css("--sel") || css("--accent"); g.globalAlpha = loopOn ? 0.45 : 0.2; g.fillRect(X(loop[0]), 0, Math.max(2, (loop[1] - loop[0]) * view.pps), 26); g.globalAlpha = 1; }
    grid(g, w, 26, p, true);
    // Cue points: a line and its number.
    cueList.forEach((c, i) => {
      const x = Math.round(X(c.t));
      if (x < 0 || x > w) return;
      g.fillStyle = css(CUE[c.kind] || "--ink") || css("--ink");
      g.fillRect(x, 13, 2, 13); g.fillRect(x, 14, 12, 12);
      g.fillStyle = css("--ground"); g.font = "700 10px Inter, sans-serif"; g.fillText(String(i + 1), x + 3.5, 23.5);
    });
  }
  // ---------------------------------------------------------------- cue points
  // How loud each lane is in every bar of the timeline, from the pieces on it now.
  function barActs(p) {
    const bar = p.beat * 4, n = Math.max(0, Math.ceil((total(p) - p.g0) / bar - 0.01)), out = {};
    for (const l of lanes) {
      if (!l.info || st.mute[l.key]) continue;
      const a = new Array(n).fill(0), pk = l.info.pk8, rate = l.info.pkRate / 8;
      for (const c of st.clips) {
        if (c.lane !== l.key) continue;
        const s = span(c, p);
        for (let b = Math.max(0, Math.floor((s.start - p.g0) / bar)); b < n; b++) {
          const t0 = Math.max(s.start, p.g0 + b * bar), t1 = Math.min(s.end, p.g0 + (b + 1) * bar);
          if (t1 <= t0) { if (p.g0 + b * bar >= s.end) break; continue; }
          const i0 = Math.max(0, Math.floor(((t0 - s.start) + c.in / l.rate) * rate)), i1 = Math.min(pk.length, Math.ceil(((t1 - s.start) + c.in / l.rate) * rate));
          let sum = 0;
          for (let i = i0; i < i1; i++) sum += pk[i];
          a[b] = Math.max(a[b], (i1 > i0 ? sum / (i1 - i0) : 0) * ((t1 - t0) / bar));
        }
      }
      out[l.key === "instrumental" ? "other" : l.key] = a;
    }
    return out;
  }
  function paintCues() {
    const p = plan(), box = $("mxCues");
    cueList = p && ready() ? H.stemCues(barActs(p), p.beat * 4, p.g0) : [];
    box.replaceChildren(...(cueList.length > 1 ? [h("span", { class: "hint", text: "Jump to" }), ...cueList.map((c, i) => h("button", { type: "button", class: "cue", "data-kind": c.kind, style: `--c: var(${CUE[c.kind] || "--ink"})`, title: `${c.label}: bar ${c.bar + 1} (${i + 1})`, onclick: (e) => { e.currentTarget.blur(); seek(c.t); } }, [h("i"), h("span", { text: `${i + 1} ${c.label}` }), h("small", { text: `bar ${c.bar + 1}` })]))] : []));
    box.hidden = cueList.length < 2;
    paintRuler();
  }
  function wave(g, l, c, x0, x1, top, hgt, p) {
    const info = l.info, s0 = span(c, p).start;
    const perPx = info.pkRate / view.pps;
    const arr = perPx >= 96 ? info.pk64 : perPx >= 12 ? info.pk8 : info.pk, f = arr === info.pk64 ? 64 : arr === info.pk8 ? 8 : 1;
    const mid = top + hgt / 2, amp = hgt / 2 - 2;
    g.beginPath();
    for (let x = Math.floor(x0); x < x1; x++) {
      const a = ((T(x) - s0) + c.in / l.rate) * info.pkRate / f, b = a + perPx / f;
      let m = 0;
      for (let i = Math.max(0, Math.floor(a)), e = Math.min(arr.length, Math.max(Math.floor(a) + 1, Math.ceil(b))); i < e; i++) if (arr[i] > m) m = arr[i];
      const y = Math.max(0.5, Math.pow(m, 0.75) * amp);
      g.rect(x, mid - y, 1, y * 2);
    }
    g.fill();
  }
  function paintLane(l) {
    if (!l.canvas) return;
    const hgt = l.key === "vocals" ? 92 : 62;
    const [g, w] = size(l.canvas, hgt);
    const p = plan();
    if (!p) return;
    const col = css(`--st-${l.key === "instrumental" ? "other" : l.key}`) || css("--accent");
    grid(g, w, hgt, p, false);
    if (l.state !== "ready") {
      g.fillStyle = css("--muted"); g.font = "12.5px Inter, sans-serif";
      g.fillText(l.state === "error" ? `Couldn't get this part ready: ${l.error || ""}` : l.state === "wait" ? `Fitting to ${r1(p.target)} BPM…` : "", 10, hgt / 2 + 4);
      return;
    }
    const dim = gainOf(l.key) === 0 ? 0.35 : 1;
    for (const c of st.clips.filter((c) => c.lane === l.key)) {
      const { start, end } = span(c, p);
      const x0 = X(start), x1 = X(end);
      if (x1 < 0 || x0 > w) continue;
      const a = Math.max(0, x0), b = Math.min(w, x1);
      g.globalAlpha = 0.16 * dim; g.fillStyle = col; g.fillRect(a, 1, b - a, hgt - 2);
      if (l.key === "vocals") {
        // Brighter where there is singing, so the gaps show.
        g.globalAlpha = 0.16 * dim;
        for (const [s, e] of l.info.phrases) { const xs = X(start + (Math.max(s, c.in) - c.in) / l.rate), xe = X(start + (Math.min(e, c.out) - c.in) / l.rate); if (xe > xs && xe > 0 && xs < w) g.fillRect(Math.max(a, xs), 1, Math.min(b, xe) - Math.max(a, xs), hgt - 2); }
      }
      g.globalAlpha = dim; g.fillStyle = col;
      wave(g, l, c, a, b, 1, hgt - 2, p);
      g.globalAlpha = 1;
      const on = c.id === sel;
      g.strokeStyle = on ? css("--ink") : col; g.lineWidth = on ? 2 : 1;
      g.strokeRect(x0 + (on ? 1 : 0.5), on ? 1 : 0.5, Math.max(1, x1 - x0 - (on ? 2 : 1)), hgt - (on ? 2 : 1));
      // The fades: a slope at each end, and a small square to drag.
      {
        const [fi, fo] = fades(c, end - start), a1 = x0 + fi * view.pps, b1 = x1 - fo * view.pps;
        g.strokeStyle = css("--ink"); g.lineWidth = 1; g.globalAlpha = 0.75;
        g.beginPath();
        if ((c.fi || 0) > FADE) { g.moveTo(x0, hgt - 1); g.lineTo(a1, 1); }
        if ((c.fo || 0) > FADE) { g.moveTo(b1, 1); g.lineTo(x1, hgt - 1); }
        g.stroke(); g.globalAlpha = 1;
        if (x1 - x0 > 44) { g.fillStyle = css("--ink"); g.fillRect(Math.round(a1) + 1, 2, 7, 7); g.fillRect(Math.round(b1) - 8, 2, 7, 7); }
      }
      if (l.key === "vocals") {
        // The flag: the first sound of this piece, the point that snaps.
        const fx = Math.round(X(start + (anchorSrc(c, p) - c.in) / l.rate));
        if (fx >= 0 && fx <= w) { g.fillStyle = css("--playhead"); g.fillRect(fx, 1, 1, hgt - 2); g.beginPath(); g.moveTo(fx, 1); g.lineTo(fx + 8, 1); g.lineTo(fx, 9); g.fill(); }
      }
    }
  }
  function paintHead() {
    const t = now(), p = plan();
    const x = X(t), w = width();
    const hd = $("mxHead");
    hd.hidden = !(x >= 0 && x <= w);
    hd.style.transform = `translateX(${HEAD + x}px)`;
    const ab = p ? (t - p.g0) / p.beat : 0;
    $("mxTime").textContent = p ? `${ab < 0 ? "Bar 1" : `Bar ${Math.floor(ab / 4) + 1}.${(Math.floor(ab) % 4) + 1}`} · ${fmt(t)} / ${fmt(total(p))}` : "0:00";
  }
  function paintScroll() {
    const ext = extent(), w = width() / view.pps;
    const th = $("mxThumb");
    // The whole mashup in small, under the window that shows where you are.
    const cv = $("mxOver"), d = window.devicePixelRatio || 1, W = width(), H = 26;
    if (cv.width !== Math.round(W * d)) { cv.width = Math.round(W * d); cv.height = Math.round(H * d); cv.style.width = `${W}px`; cv.style.height = `${H}px`; }
    const g = cv.getContext("2d"); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, W, H);
    const p = plan();
    if (p && lanes.length) {
      const rowH = (H - 4) / lanes.length;
      lanes.forEach((l, i) => {
        g.fillStyle = css(`--st-${l.key === "instrumental" ? "other" : l.key}`) || css("--accent");
        g.globalAlpha = gainOf(l.key) === 0 ? 0.3 : 0.85;
        for (const c of st.clips) if (c.lane === l.key) { const s = span(c, p); g.fillRect((s.start / ext) * W, 2 + i * rowH, Math.max(1, ((s.end - s.start) / ext) * W), Math.max(1, rowH - 1)); }
      });
      g.globalAlpha = 1; g.fillStyle = css("--playhead"); g.fillRect(Math.round((now() / ext) * W), 0, 1, H);
    }
    th.style.left = `${(view.t0 / ext) * 100}%`;
    th.style.width = `${clamp(w / ext, 0.02, 1) * 100}%`;
  }
  function paintAll() { paintRuler(); for (const l of lanes) paintLane(l); paintHead(); paintScroll(); paintTools(); }
  function paintTools() {
    const c = st && st.clips.find((c) => c.id === sel);
    $("mxDelete").disabled = $("mxDup").disabled = !c;
    $("mxSplit").disabled = !st || !splittable().length;
    $("mxPhrases").disabled = !st || !lane("vocals") || !lane("vocals").info || lane("vocals").info.phrases.length < 2;
    $("mxUndo").disabled = !undo.length; $("mxRedo").disabled = !redo.length;
    $("mxLoop").setAttribute("aria-pressed", String(loopOn && !!loop));
    for (const b of $("mxSnap").children) b.setAttribute("aria-checked", String(st && st.snap === b.dataset.v));
    for (const b of $("mxTempo").children) b.setAttribute("aria-checked", String(st && st.mode === b.dataset.v));
    $("mxDuck").checked = !!(st && st.duck);
  }
  // Show the whole mashup.
  function fit(paint = true) { view.pps = clamp(width() / extent(), 0.5, 800); view.t0 = 0; if (paint) paintAll(); }
  function zoom(f, atX = width() / 2) {
    const t = T(atX);
    view.pps = clamp(view.pps * f, Math.min(width() / extent(), 800), 800);
    view.t0 = clamp(t - atX / view.pps, 0, Math.max(0, extent() - width() / view.pps));
    paintAll();
  }

  // ---------------------------------------------------------------- the guide
  const keyShift = (from, to) => {
    const n = (c) => { const m = /^(\d+)[AB]$/.exec(c || ""); return m ? Number(m[1]) : null; };
    const a = n(from), b = n(to);
    if (a == null || b == null) return null;
    let d = (((b - a) * 7) % 12 + 12) % 12;
    if (d > 6) d -= 12;
    return d;
  };
  const firstVocal = () => st.clips.filter((c) => c.lane === "vocals").sort((a, b) => a.at - b.at)[0];
  function found() {
    const p = plan(), out = [];
    if (!p) return ["Type each song's tempo to carry on."];
    out.push(`Both play at ${r1(p.target)} BPM. Vocals: ${r1(p.ae)} to ${r1(p.target)} (${pct(p.ra)}). Beat: ${r1(p.b)} to ${r1(p.target)} (${pct(p.rb)}).${p.f !== 1 ? ` The vocals' song is counted in ${p.f === 2 ? "double" : "half"} time to match.` : ""}`);
    const ja = job(st.a), jb = job(st.b);
    if (ja && jb && ja.key && jb.key) out.push(`Vocals are in ${ja.key}, the beat is in ${jb.key}.${st.semis ? ` The vocals are moved ${plural(Math.abs(st.semis), "semitone")} ${st.semis > 0 ? "up" : "down"}.` : ""}`);
    const v = lane("vocals"), c = firstVocal();
    if (v && v.info && c) out.push(v.info.phrases.length ? `The first word is at ${where(anchorBeats(c, p), p)}. The yellow flag marks it.` : "No singing was found in the vocals, so pieces snap by their left edge.");
    const d = lane("drums");
    if (d && d.info && d.info.phrases.length) { const ab = (d.info.phrases[0][0] / p.rb - p.g0) / p.beat; if (ab > 7) out.push(`The beat's drums come in at bar ${Math.round(ab / 4) + 1}.`); }
    return out;
  }
  function tips() {
    const p = plan(), out = [];
    if (!p) return out;
    const worst = Math.max(Math.abs(p.ra - 1), Math.abs(p.rb - 1));
    if (worst > 0.25) out.push({ id: "tempo", kind: "warn", text: "These tempos are very far apart. It will sound stretched; another pair of songs will work better." });
    else if (worst > 0.08) {
      const mid = Math.abs(Math.sqrt(p.ae * p.b) / p.ae - 1);
      out.push({ id: "tempo", kind: "warn", text: `One song is being moved ${(worst * 100).toFixed(0)}%. Past about 8% the stretch starts to be heard.`, fix: st.mode !== "middle" && mid <= 0.08 ? ["Meet in the middle", () => { st.mode = "middle"; replan(); }] : null });
    }
    const ja = job(st.a), jb = job(st.b);
    const d = ja && jb ? keyShift(ja.camelot, jb.camelot) : null;
    if (p.f !== 1) {
      const by = p.f === 2 ? 4 : 2, all = (n) => () => edit(() => { for (const c of st.clips.filter((c) => c.lane === "vocals")) { c.at += n; tidy(c); } });
      out.push({ id: "half", text: `The vocals' song is counted in ${p.f === 2 ? "double" : "half"} time to match the beat, so its lines can start ${p.f === 2 ? "a bar" : "half a bar"} away from where they should. If they sound out of place, move them.`, fix: [`${p.f === 2 ? "One bar" : "Half a bar"} later`, all(by)], fix2: [`${p.f === 2 ? "One bar" : "Half a bar"} earlier`, all(-by)] });
    }
    for (const [j, side] of [[ja, "vocals"], [jb, "beat"]]) {
      if (!j || !(j.drift > 25)) continue;
      const canCut = side === "vocals" && lane("vocals") && lane("vocals").info && lane("vocals").info.phrases.length > 1 && st.clips.filter((c) => c.lane === "vocals").length === 1;
      out.push({ id: `drift-${side}`, kind: "warn", text: `The tempo of "${j.title}" is not steady: its beat strays about ${Math.round(j.drift)} ms from an even count. ${side === "vocals" ? (Array.isArray(j.beatmap) && j.beatmap.length > 2 ? "The vocals will slip off the beat as the song goes on. Cutting them into phrases lets each line be put where the beat really was." : "The vocals will slip off the beat as the song goes on. Cut them into phrases and place each line by ear.") : "The bar lines will not stay on its kicks all the way through. A beat made on a computer will work better."}`, fix: canCut ? [Array.isArray(j.beatmap) && j.beatmap.length > 2 ? "Cut into phrases and keep each on the beat" : "Split the vocals into phrases", () => phrases(Array.isArray(j.beatmap) && j.beatmap.length > 2)] : null });
    }
    // Another song on the list that would suit these vocals better.
    {
      const score = (j) => {
        const b = Number(j.bpm), a = p.a;
        if (!(b > 0)) return null;
        let f = 1; for (const k of [0.5, 2]) if (Math.abs(Math.log((a * k) / b)) < Math.abs(Math.log((a * f) / b))) f = k;
        const move = Math.abs(Math.sqrt(a * f * b) / (a * f) - 1), ks = keyShift(ja && ja.camelot, j.camelot);
        return { move, ks, cost: move * 100 + (ks == null ? 3 : Math.abs(ks) * 2.5) };
      };
      const cur = jb && jb.bpm ? score({ bpm: p.b, camelot: jb.camelot }) : null;
      const best = A.jobs().filter((j) => hasBeat(j) && j.id !== st.a && j.id !== st.b).map((j) => ({ j, s: score(j) })).filter((x) => x.s && x.s.move <= 0.08 && x.s.ks != null && Math.abs(x.s.ks) <= 1).sort((x, y) => x.s.cost - y.s.cost)[0];
      if (best && cur && best.s.cost < cur.cost - 4) out.push({ id: "better", text: `"${best.j.title}" would suit these vocals better as the beat: ${best.s.ks === 0 ? "the same key" : `${plural(Math.abs(best.s.ks), "semitone")} apart`} and a ${(best.s.move * 100).toFixed(0)}% tempo change.`, fix: ["Use it as the beat", () => { $("mxB").value = best.j.id; pair().catch(fail); }] });
    }
    // Keys that share their notes go together without being the same key.
    const relNow = d != null ? H.relation(jb.camelot, H.shift(ja.camelot, st.semis)) : null;
    const near = d != null ? H.bestShift(jb.camelot, ja.camelot, 3) : null;
    const moveTo = (n) => () => { st.semis = n; $("mxSemi").value = String(n); replan(); };
    if (d != null) {
      if (d === st.semis) out.push({ id: "key", kind: "good", text: d === 0 ? "The keys fit as they are." : "The vocals are in the beat's key now." });
      else if (relNow.score >= 9) out.push({ id: "key", kind: "good", text: `The keys go together${st.semis ? " now" : " as they are"}: ${relNow.id === "relative" ? "one is the relative of the other" : "they are neighbours on the key wheel"}, so they share their notes.` });
      else if (near.rel.score >= 9 && near.semis !== st.semis && Math.abs(near.semis) < Math.abs(d)) out.push({ id: "key", text: `The vocals' key clashes with the beat's. ${plural(Math.abs(near.semis), "semitone")} ${near.semis > 0 ? "up" : "down"} puts them in a key that goes with it.`, fix: [`Move the vocals ${plural(Math.abs(near.semis), "semitone")} ${near.semis > 0 ? "up" : "down"}`, moveTo(near.semis)] });
      else if (Math.abs(d) <= 3) out.push({ id: "key", text: `The vocals are ${plural(Math.abs(d), "semitone")} away from the beat's key, so notes will clash.`, fix: [`Move the vocals ${plural(Math.abs(d), "semitone")} ${d > 0 ? "up" : "down"}`, () => { st.semis = d; $("mxSemi").value = String(d); replan(); }] });
      else out.push({ id: "key", kind: "warn", text: `These keys are far apart (${plural(Math.abs(d), "semitone")}). Moving vocals that far sounds unnatural, so a different pair of songs will fit better.`, fix: [`Move them anyway (${d > 0 ? "up" : "down"} ${Math.abs(d)})`, () => { st.semis = d; $("mxSemi").value = String(d); replan(); }] });
    }
    const v = lane("vocals"), c = firstVocal();
    if (v && v.info && v.info.phrases.length && c) {
      const ab = anchorBeats(c, p), off = Math.abs(ab - Math.round(ab)) * p.beat;
      const bar = Math.max(0, Math.round(ab / 4));
      if (off > 0.035 || Math.round(ab) % 4 !== 0) out.push({ id: "first", text: `The first word lands at ${where(ab, p)}, not on the start of a bar.`, fix: [`Put the first word on bar ${bar + 1}`, () => land(c, bar * 4)] });
      else out.push({ id: "first", kind: "good", text: `The first word lands on the first beat of bar ${bar + 1}.` });
      const dr = lane("drums");
      if (dr && dr.info && dr.info.phrases.length) {
        const db = Math.round(((dr.info.phrases[0][0] / p.rb - p.g0) / p.beat) / 4) * 4;
        if (db >= 8 && ab < db - 0.5) out.push({ id: "drums", text: `The vocals start before the drums come in (bar ${db / 4 + 1}).`, fix: [`Start the vocals at bar ${db / 4 + 1}`, () => land(c, db)] });
      }
    }
    // A breakdown in the beat: the bar it comes back in on is the strongest place for a first line.
    {
      const drop = cueList.find((q) => q.kind === "drop");
      if (drop && v && v.info && v.info.phrases.length && c && Math.abs(anchorBeats(c, p) - drop.bar * 4) > 0.5) out.push({ id: "drop", text: `The beat stops and comes back in at bar ${drop.bar + 1}. A first line that lands there hits hardest.`, fix: [`Put the first word on bar ${drop.bar + 1}`, () => land(c, drop.bar * 4)] });
    }
    const beatEnd = Math.max(0, ...st.clips.filter((c) => c.lane !== "vocals").map((c) => span(c, p).end));
    const over = st.clips.filter((c) => c.lane === "vocals" && span(c, p).end > beatEnd + 1);
    if (beatEnd && over.length) out.push({ id: "tail", text: "The vocals carry on after the beat has ended.", fix: ["Cut the vocals off where the beat ends", () => edit(() => { for (const c of over) { const s = span(c, p); if (s.start >= beatEnd) st.clips.splice(st.clips.indexOf(c), 1); else c.out = c.in + (beatEnd - s.start) * p.ra; } })] });
    if (!st.duck && v && v.info && v.info.phrases.length) out.push({ id: "duck", text: "The beat can drop a little while the vocals sing, so the words stand out.", fix: ["Turn that on", () => { st.duck = true; refresh(); paintTools(); paintGuide(); keepSoon(); }] });
    return out;
  }
  function paintGuide() {
    if (!st) return;
    paintCues();
    $("mxFound").replaceChildren(...found().map((t) => h("li", { text: t })));
    const list = tips();
    $("mxTips").replaceChildren(...(list.length ? list.map((t) => h("li", { class: t.kind || "", "data-tip": t.id }, [h("span", { text: t.text }), t.fix && h("button", { type: "button", class: "btn small", text: t.fix[0], onclick: t.fix[1] }), t.fix2 && h("button", { type: "button", class: "btn small", text: t.fix2[0], onclick: t.fix2[1] })])) : [h("li", { class: "good" }, [h("span", { text: "Nothing stands out. Press Play and trust your ears." })])]));
    const ja = job(st.a), jb = job(st.b);
    $("mxKeyA").textContent = ja && ja.key ? `${ja.key}${ja.camelot ? ` (${ja.camelot})` : ""}` : "";
    $("mxKeyB").textContent = jb && jb.key ? `${jb.key}${jb.camelot ? ` (${jb.camelot})` : ""}` : "";
  }
  // Move a vocal piece (and nothing else) so its first sound falls on a beat counted from bar 1.
  function land(c, beats) { edit(() => { c.at += beats - anchorBeats(c); tidy(c); }); }

  // ---------------------------------------------------------------- editing
  const snapshot = () => JSON.stringify({ clips: st.clips, sel, gridB: st.gridB == null ? null : st.gridB });
  function edit(fn) {
    const before = snapshot();
    fn();
    if (snapshot() === before) return;
    undo.push(before); if (undo.length > 100) undo.shift();
    redo = [];
    changed();
  }
  function changed() { if (sel && !st.clips.some((c) => c.id === sel)) sel = null; refresh(); paintAll(); paintGuide(); keepSoon(); }
  function back(from, to) {
    if (!from.length) return;
    to.push(snapshot());
    const s = JSON.parse(from.pop());
    st.clips = s.clips; sel = s.sel; st.gridB = s.gridB == null ? null : s.gridB;
    changed();
  }
  // A piece can't start before the timeline does: what would stick out is trimmed off.
  function tidy(c) {
    const p = plan(), s = span(c, p).start;
    if (s < 0) { c.in += -s * rateOf(c.lane, p); c.at += -s / p.beat; }
    if (c.out - c.in < 0.05) st.clips.splice(st.clips.indexOf(c), 1);
  }
  const splittable = () => {
    const p = plan(); if (!p) return [];
    const t = now();
    const under = st.clips.filter((c) => { const s = span(c, p); return t > s.start + 0.03 && t < s.end - 0.03; });
    const one = under.find((c) => c.id === sel);
    return one ? [one] : sel ? [] : under;
  };
  function split(at, only) {
    const p = plan(), t = at == null ? now() : at, list = only ? [only] : splittable();
    if (!list.length) { toast("Put the playhead inside a piece first: click on the bar numbers, then Split."); return; }
    edit(() => {
      for (const c of list) {
        const cut = c.in + (t - span(c, p).start) * rateOf(c.lane, p);
        if (cut - c.in < 0.05 || c.out - cut < 0.05) continue;
        const right = { id: nextId++, lane: c.lane, in: cut, out: c.out, at: c.at + (t - span(c, p).start) / p.beat, fo: c.fo || 0 };
        c.out = cut; c.fo = 0;
        st.clips.push(right);
        if (c.id === sel) sel = right.id;
      }
    });
  }
  function remove() { const c = st.clips.find((c) => c.id === sel); if (c) edit(() => { st.clips.splice(st.clips.indexOf(c), 1); sel = null; }); }
  function duplicate() {
    const c = st.clips.find((c) => c.id === sel), p = plan();
    if (!c) return;
    edit(() => { const s = span(c, p); const d = { ...c, id: nextId++, at: c.at + (s.end - s.start) / p.beat }; st.clips.push(d); sel = d.id; });
  }
  // How late the beat is at a moment of a song (seconds), from the beat the app followed through it.
  const lateAt = (j, t) => {
    const m = j && Array.isArray(j.beatmap) ? j.beatmap : [];
    if (!m.length) return 0;
    if (t <= m[0][0]) return m[0][1];
    for (let i = 1; i < m.length; i++) if (t <= m[i][0]) return m[i - 1][1] + ((t - m[i - 1][0]) / Math.max(1e-9, m[i][0] - m[i - 1][0])) * (m[i][1] - m[i - 1][1]);
    return m[m.length - 1][1];
  };
  // The vocals cut at their silences, so each line is its own piece. With
  // `follow`, each piece is also put where the song's beat really was when
  // it was sung, so a song that speeds up and slows down stays on the grid.
  function phrases(follow) {
    const v = lane("vocals");
    if (!v || !v.info) return;
    const p = plan(), ja = job(st.a);
    edit(() => {
      const next = [];
      for (const c of st.clips) {
        if (c.lane !== "vocals") { next.push(c); continue; }
        const groups = [];
        for (const [a, b] of v.info.phrases) {
          const x = Math.max(c.in, a - 0.04), y = Math.min(c.out, b + 0.1);
          if (y - x < 0.1) continue;
          // Two stretches only stay one piece when there is no real gap between them.
          if (groups.length && x - groups[groups.length - 1][1] < 0.01) groups[groups.length - 1][1] = y; else groups.push([x, y]);
        }
        if (!groups.length) { next.push(c); continue; }
        for (const [x, y] of groups) next.push({ id: nextId++, lane: "vocals", in: x, out: y, at: c.at + ((x - c.in - (follow === true ? lateAt(ja, x) : 0)) / p.ra) / p.beat });
      }
      st.clips = next; sel = null;
    });
    if (follow === true) toast(`The vocals are now ${plural(st.clips.filter((c) => c.lane === "vocals").length, "piece")}, each moved to where the song's beat really was. Listen through and nudge any line that still sits off.`, false, 9000);
    else toast(`The vocals are now ${plural(st.clips.filter((c) => c.lane === "vocals").length, "piece")}. Drag each one where it fits; the gaps were silence.`);
  }
  function nudge(dir, fine) {
    const c = st.clips.find((c) => c.id === sel), p = plan();
    if (!c) { seek(pos + dir * p.beat * 4); return; }
    const u = unit();
    edit(() => { c.at += fine || !u ? dir * 0.01 / p.beat : dir * u; tidy(c); });
  }
  function seek(t) { pos = clamp(t, 0, Math.max(0, total())); if (live) play(pos); else paintHead(); paintTools(); }

  // ---------------------------------------------------------------- bar 1
  // Where the hit nearest to a moment really starts, from the drums (or whatever the beat has).
  function hitNear(t, p) {
    const l = lane("drums") || lanes.find((x) => x.key !== "vocals" && x.info);
    if (!l || !l.info) return t;
    const c = st.clips.find((c) => c.lane === l.key && span(c, p).start <= t + 0.08 && span(c, p).end >= t - 0.08);
    if (!c) return t;
    const s0 = span(c, p).start, pk = l.info.pk, rate = l.info.pkRate;
    const at = (x) => Math.round(((x - s0) + c.in / l.rate) * rate);
    const a = Math.max(1, at(t - 0.08)), b = Math.min(pk.length - 1, at(t + 0.08));
    let top = 0, ti = -1;
    for (let i = a; i <= b; i++) if (pk[i] > top) { top = pk[i]; ti = i; }
    if (ti < 0 || top < 0.02) return t;
    // Back from the loudest point to where the hit begins.
    let i = ti;
    while (i > a && pk[i - 1] > top * 0.1) i--;
    return s0 + (i / rate - c.in / l.rate);
  }
  // The bar lines are moved so one falls on `t`. Nothing that is heard moves.
  function bar1(t, exact) {
    const p = plan();
    picking = false; $("mxBar1").setAttribute("aria-pressed", "false");
    if (!p) return;
    const at = Math.max(0, exact ? t : hitNear(t, p)), bar = p.beat * 4;
    const g0 = at - Math.floor(at / bar) * bar, shift = (g0 - p.g0) / p.beat;
    edit(() => { st.gridB = g0 * p.rb; for (const c of st.clips) c.at -= shift; });
    status("");
    toast(`The bar lines now start from that hit. Bar ${Math.floor(at / bar) + 1} begins there.`);
  }

  // ---------------------------------------------------------------- right-click menu
  function closeMenu() { $("mxMenu").hidden = true; }
  function menu(l, e) {
    e.preventDefault();
    const p = plan();
    if (!p || l.state !== "ready") return;
    const r = l.canvas.getBoundingClientRect(), x = e.clientX - r.left, t = T(x);
    const f = hit(l, x), c = f && f.c;
    if (c) { sel = c.id; paintAll(); }
    const u = e.altKey ? 0 : unit();
    const cutAt = u ? p.g0 + Math.round((t - p.g0) / p.beat) * p.beat : t;
    const items = [];
    const add = (text, run, off) => items.push(h("button", { type: "button", role: "menuitem", text, disabled: off ? "" : null, onclick: () => { closeMenu(); run(); } }));
    if (c) {
      const s = span(c, p), inside = (v) => v > s.start + 0.05 && v < s.end - 0.05;
      add(inside(cutAt) ? `Split at ${where((cutAt - p.g0) / p.beat, p)}` : "Split here", () => split(inside(cutAt) ? cutAt : t, c), !inside(t));
      add("Duplicate", duplicate);
      add("Delete", remove);
      if (c.lane === "vocals" && lane("vocals").info.phrases.length) { const ab = anchorBeats(c, p), bar = Math.max(0, Math.round(ab / 4)); add(`Put its first word on bar ${bar + 1}`, () => land(c, bar * 4)); }
      if (c.lane === "vocals" && lane("vocals").info.phrases.length) for (const q of cueList.filter((q) => q.kind === "in" || q.kind === "drop").slice(0, 3)) add(`Put its first word on the ${q.label.toLowerCase()} (bar ${q.bar + 1})`, () => land(c, q.bar * 4));
      add("Fade in over one beat", () => edit(() => { c.fi = Math.min(p.beat, (s.end - s.start) / 2); }));
      add("Fade out over one beat", () => edit(() => { c.fo = Math.min(p.beat, (s.end - s.start) / 2); }));
      add("Remove its fades", () => edit(() => { c.fi = 0; c.fo = 0; }), !((c.fi || 0) > FADE || (c.fo || 0) > FADE));
    }
    add("Play from here", () => play(Math.max(0, t)));
    if (l.key !== "vocals") add("Bar 1 starts at this hit", () => bar1(t, e.altKey));
    const m = $("mxMenu"), box = $("mxLanes").getBoundingClientRect();
    m.replaceChildren(...items);
    m.hidden = false;
    m.style.left = `${clamp(e.clientX - box.left, 0, box.width - m.offsetWidth - 2)}px`;
    m.style.top = `${clamp(e.clientY - box.top, 0, Math.max(0, box.height - m.offsetHeight - 2))}px`;
  }
  document.addEventListener("pointerdown", (e) => { if (!$("mxMenu").hidden && !e.target.closest("#mxMenu")) closeMenu(); });

  // ---------------------------------------------------------------- pointer
  const hit = (l, x, y = 99) => {
    const p = plan();
    const list = st.clips.filter((c) => c.lane === l.key).reverse();
    for (const c of list) {
      const s = span(c, p); const a = X(s.start), b = X(s.end);
      if (x < a || x > b) continue;
      if (b - a > 44 && y <= 12) {
        const [fi, fo] = fades(c, s.end - s.start), a1 = a + fi * view.pps, b1 = b - fo * view.pps;
        if (x >= a1 - 1 && x <= a1 + 10) return { c, edge: "fi" };
        if (x >= b1 - 10 && x <= b1 + 1) return { c, edge: "fo" };
      }
      return { c, edge: b - a > 24 ? (x - a < 7 ? "l" : b - x < 7 ? "r" : null) : null };
    }
    return null;
  };
  const tipAt = (text, x, y) => { const t = $("mxTip"); t.textContent = text; t.hidden = !text; if (text) { t.style.left = `${clamp(x + 14, 0, $("mxLanes").clientWidth - 240)}px`; t.style.top = `${y}px`; } };
  function lanePointer(l, e) {
    if (e.button !== 0 || !plan() || l.state !== "ready") return;
    closeMenu();
    const r = l.canvas.getBoundingClientRect(), x = e.clientX - r.left;
    if (picking) { bar1(T(x), e.altKey); return; }
    const found = hit(l, x, e.clientY - r.top);
    if (!found) { sel = null; seek(T(x)); paintAll(); return; }
    const { c, edge } = found;
    sel = c.id;
    drag = { c, edge, x0: e.clientX, before: snapshot(), orig: { ...c }, moved: false, top: l.canvas.offsetTop };
    l.canvas.setPointerCapture(e.pointerId);
    paintAll();
  }
  function laneMove(l, e) {
    const r = l.canvas.getBoundingClientRect(), x = e.clientX - r.left;
    if (!drag) {
      if (picking) { l.canvas.style.cursor = "crosshair"; return; }
      const f = l.state === "ready" && plan() ? hit(l, x, e.clientY - r.top) : null;
      l.canvas.style.cursor = f ? (f.edge === "fi" || f.edge === "fo" ? "pointer" : f.edge ? "ew-resize" : "grab") : "default";
      l.canvas.title = f && (f.edge === "fi" || f.edge === "fo") ? "Drag to make this piece fade " + (f.edge === "fi" ? "in" : "out") : "";
      return;
    }
    const p = plan(), c = drag.c, o = drag.orig, rate = rateOf(c.lane, p);
    const dx = e.clientX - drag.x0;
    if (!drag.moved && Math.abs(dx) < 3) return;
    drag.moved = true;
    const u = e.altKey ? 0 : unit();
    const db = dx / view.pps / p.beat;
    if (drag.edge === "fi" || drag.edge === "fo") {
      // A fade handle: how long the piece takes to come in, or to die away.
      const s = span(o, p), len = s.end - s.start;
      let v = drag.edge === "fi" ? (o.fi || 0) + dx / view.pps : (o.fo || 0) - dx / view.pps;
      if (u) v = Math.round(v / (p.beat / 2)) * (p.beat / 2);
      v = clamp(v, 0, len / 2);
      if (drag.edge === "fi") c.fi = v; else c.fo = v;
      tipAt(v < 0.012 ? `No fade ${drag.edge === "fi" ? "in" : "out"}` : `Fades ${drag.edge === "fi" ? "in" : "out"} over ${v < 1 ? `${Math.round(v * 1000)} ms` : `${r1(v)} s`} (${r2(v / p.beat)} beats)`, x + HEAD, drag.top - 4);
    } else if (!drag.edge) {
      c.at = o.at + db;
      if (u) { const ab = anchorBeats(c, p); c.at += Math.round(ab / u) * u - ab; }
      l.canvas.style.cursor = "grabbing";
      tipAt(c.lane === "vocals" ? `${(lane("vocals").info.phrases.length ? "First word at " : "Starts at ")}${where(anchorBeats(c, p), p)}` : `Moved ${r1(c.at - o.at)} beats`, x + HEAD, drag.top - 4);
    } else if (drag.edge === "l") {
      // The left edge: the sound stays where it is, more or less of its start is kept.
      let nb = o.at + db;
      if (u) nb = Math.round(nb / u) * u;
      const nin = clamp(o.in + (nb - o.at) * p.beat * rate, 0, o.out - 0.1);
      c.in = nin; c.at = o.at + ((nin - o.in) / rate) / p.beat;
      tipAt(`Starts at ${where(c.at, p)}`, x + HEAD, drag.top - 4);
    } else {
      const lim = l.info ? l.info.secs : o.out;
      let eb = o.at + ((o.out - o.in) / rate) / p.beat + db;
      if (u) eb = Math.round(eb / u) * u;
      c.out = clamp(o.in + (eb - o.at) * p.beat * rate, o.in + 0.1, lim);
      tipAt(`Ends at ${where(c.at + ((c.out - c.in) / rate) / p.beat, p)}`, x + HEAD, drag.top - 4);
    }
    paintLane(l);
  }
  function laneUp(l) {
    if (!drag) return;
    const d = drag; drag = null;
    tipAt("");
    l.canvas.style.cursor = "default";
    if (!d.moved) { paintTools(); return; }
    tidy(d.c);
    if (snapshot() !== d.before) { undo.push(d.before); if (undo.length > 100) undo.shift(); redo = []; }
    changed();
  }
  // The ruler: click to put the playhead there, drag to choose a stretch to repeat.
  let rdrag = null;
  const snapT = (t, e) => { const p = plan(), u = e.altKey ? 0 : unit(); if (!u) return Math.max(0, t); return Math.max(0, p.g0 + Math.round((t - p.g0) / p.beat / u) * u * p.beat); };
  $("mxRuler").addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !plan()) return;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    if (picking) { bar1(T(x), e.altKey); return; }
    rdrag = { x, t: T(x), moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  });
  $("mxRuler").addEventListener("pointermove", (e) => {
    if (!rdrag) return;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    if (!rdrag.moved && Math.abs(x - rdrag.x) < 4) return;
    rdrag.moved = true;
    const a = snapT(Math.min(rdrag.t, T(x)), e), b = snapT(Math.max(rdrag.t, T(x)), e);
    loop = b - a > 0.05 ? [a, b] : null; loopOn = !!loop;
    paintRuler(); paintTools();
  });
  $("mxRuler").addEventListener("pointerup", () => {
    if (!rdrag) return;
    const d = rdrag; rdrag = null;
    if (!d.moved) seek(d.t); else if (loop) { toast("That stretch now repeats. Press L or Loop to switch it off."); if (live) play(loop[0]); }
  });
  $("mxLanes").addEventListener("wheel", (e) => {
    if (!st || !plan()) return;
    e.preventDefault();
    const x = e.clientX - $("mxRuler").getBoundingClientRect().left;
    if (e.ctrlKey) zoom(e.deltaY < 0 ? 1.25 : 0.8, clamp(x, 0, width()));
    else { view.t0 = clamp(view.t0 + ((e.deltaX || e.deltaY) / view.pps) * 1.2, 0, Math.max(0, extent() - width() / view.pps)); paintAll(); }
  }, { passive: false });
  {
    let sd = null;
    $("mxThumb").addEventListener("pointerdown", (e) => { sd = { x: e.clientX, t0: view.t0 }; e.currentTarget.setPointerCapture(e.pointerId); });
    $("mxThumb").addEventListener("pointermove", (e) => { if (!sd) return; view.t0 = clamp(sd.t0 + ((e.clientX - sd.x) / width()) * extent(), 0, Math.max(0, extent() - width() / view.pps)); paintAll(); });
    $("mxThumb").addEventListener("pointerup", () => { sd = null; });
    // A click on the small view jumps there.
    $("mxOver").addEventListener("pointerdown", (e) => {
      if (!st || !plan()) return;
      const w = width() / view.pps, t = ((e.clientX - e.currentTarget.getBoundingClientRect().left) / width()) * extent();
      view.t0 = clamp(t - w / 2, 0, Math.max(0, extent() - w)); paintAll();
    });
  }
  new ResizeObserver(() => { if (st && !$("mash").hidden) paintAll(); }).observe($("mxLanes"));

  // ---------------------------------------------------------------- lanes
  function buildLanes() {
    const jb = job(st.b);
    lanes = [{ key: "vocals", side: "a", part: "vocals" }, ...beatKeys(jb).map((k) => ({ key: k, side: "b", part: k }))].map((l) => ({ ...l, label: LABEL[l.key] || l.key, state: "idle", buf: null, info: null, rate: 1 }));
    const rows = lanes.map((l) => {
      l.canvas = h("canvas", { class: "mxwave", "data-lane": l.key });
      l.canvas.addEventListener("pointerdown", (e) => lanePointer(l, e));
      l.canvas.addEventListener("pointermove", (e) => laneMove(l, e));
      l.canvas.addEventListener("pointerup", () => laneUp(l));
      l.canvas.addEventListener("pointercancel", () => laneUp(l));
      l.canvas.addEventListener("contextmenu", (e) => menu(l, e));
      const tg = (what, text, title) => h("button", { type: "button", class: "tg", "data-t": what, "aria-pressed": String(!!st[what][l.key]), title, text, onclick: (e) => { st[what][l.key] = !st[what][l.key]; e.currentTarget.setAttribute("aria-pressed", String(st[what][l.key])); gains(); } });
      return h("div", { class: `mxrow${l.key === "vocals" ? " voc" : ""}`, style: `--c: var(--st-${l.key === "instrumental" ? "other" : l.key})` }, [
        h("div", { class: "mxlhead" }, [
          h("span", { class: "mxname" }, [h("i"), h("b", { text: l.label }), h("small", { text: l.side === "a" ? "from the vocals' song" : "from the beat's song" })]),
          h("span", { class: "mxctl" }, [tg("mute", "M", `Mute the ${l.label.toLowerCase()}`), tg("solo", "S", `Hear only the ${l.label.toLowerCase()}`),
            h("input", { type: "range", min: "0", max: "150", value: String(Math.round((st.vol[l.key] == null ? 1 : st.vol[l.key]) * 100)), "aria-label": `${l.label} volume`, title: "Volume. Double-click to reset.",
              oninput: (e) => { st.vol[l.key] = Number(e.target.value) / 100; gains(); }, ondblclick: (e) => { e.target.value = "100"; st.vol[l.key] = 1; gains(); } })]),
        ]),
        l.canvas,
      ]);
    });
    $("mxRows").replaceChildren(...rows);
  }
  function gains() {
    if (live) for (const l of lanes) live.nodes.lanes[l.key].gain.setTargetAtTime(gainOf(l.key), live.ctx.currentTime, 0.015);
    for (const l of lanes) paintLane(l);
    paintCues();
    keepSoon();
  }
  const paintVols = () => { for (const l of lanes) { const r = l.canvas.parentElement.querySelector("input[type=range]"); r.value = String(Math.round((st.vol[l.key] == null ? 1 : st.vol[l.key]) * 100)); } };

  // ---------------------------------------------------------------- keeping it
  const keyOf = () => `fsmash:${st.a}:${st.b}`;
  let keepTimer = 0;
  const keepNow = () => { clearTimeout(keepTimer); if (!st) return; try { localStorage.setItem(keyOf(), JSON.stringify({ v: 1, ...st, name: $("mxName").value })); } catch (_) { /* no room: it just isn't remembered */ } };
  const keepSoon = () => { clearTimeout(keepTimer); keepTimer = setTimeout(keepNow, 600); };
  const kept = (a, b) => { try { const k = JSON.parse(localStorage.getItem(`fsmash:${a}:${b}`) || "null"); return k && k.v === 1 && Array.isArray(k.clips) ? k : null; } catch (_) { return null; } };

  // The first layout: every beat part from its start, the vocals so their bar lines fall on the beat's.
  function layout() {
    const p = plan(), ja = job(st.a), jb = job(st.b);
    if (!p) { st.clips = []; return; }
    const lo = -p.gridB * p.b / 60;
    const mod = (((-p.gridA * p.ae / 60 - lo) % 4) + 4) % 4;
    st.clips = [{ id: nextId++, lane: "vocals", in: 0, out: ja.seconds || 600, at: lo + (4 - mod < 0.01 ? 0 : mod) },
      ...beatKeys(jb).map((k) => ({ id: nextId++, lane: k, in: 0, out: jb.seconds || 600, at: lo }))];
  }
  async function pair(fromKept = true, semis = 0) {
    const my = ++token;
    stop();
    const a = $("mxA").value, b = $("mxB").value;
    undo = []; redo = []; sel = null; loop = null; loopOn = false; pos = 0; picking = false;
    $("mxBar1").setAttribute("aria-pressed", "false"); closeMenu();
    $("mxResult").hidden = true;
    window.__mxReady = false;
    for (const id of [a, b]) {
      const j = job(id);
      if (j && !(j.bpm > 0)) { status("Finding the tempo and key…"); try { Object.assign(j, await call("analyse", { id })); } catch (e) { toast(`${e.message} Type its tempo yourself.`, true, 8000); } if (my !== token) return; }
    }
    const ja = job(a), jb = job(b), k = fromKept ? kept(a, b) : null;
    st = k ? { ...k, a, b, fresh: false } : { a, b, bpmA: ja.bpm ? r2(ja.bpm) : "", bpmB: jb.bpm ? r2(jb.bpm) : "", gridB: null, mode: "middle", semis: clamp(Math.round(semis) || 0, -12, 12), snap: "bar", duck: false, clips: [], vol: {}, mute: {}, solo: {}, fresh: true };
    st.solo = {};
    $("mxBpmA").value = String(st.bpmA); $("mxBpmB").value = String(st.bpmB); $("mxSemi").value = String(st.semis);
    $("mxName").value = (k && k.name) || `${ja.title} vocals x ${jb.title}`.slice(0, 90);
    buildLanes();
    if (!k) layout(); else { st.clips = st.clips.filter((c) => lane(c.lane)); nextId = Math.max(nextId, ...st.clips.map((c) => c.id + 1)); if (!st.clips.length) layout(); }
    paintGuide(); fit(false); paintAll();
    await load();
    paintVols();
  }
  // The tempo, a tempo box or the key changed: the parts are fitted again, the pieces stay on their beats.
  function replan() { if (!st.clips.length) layout(); paintTools(); paintGuide(); load().catch(fail); keepSoon(); }

  // ---------------------------------------------------------------- open and close
  // pre: { a, b, semis } opens with that pair (from Songs that fit).
  function open(pre) {
    pre = pre && pre.a && pre.b ? pre : null;
    const va = A.jobs().filter(hasVocals), vb = A.jobs().filter(hasBeat);
    if (!va.length || !vb.length || (va.length === 1 && vb.length === 1 && va[0].id === vb[0].id)) {
      toast("A mashup needs two split songs: one with its vocals saved and another with its beat (drums, bass, other or an instrumental).", true, 9000);
      return;
    }
    // One page at a time: the Remix is put away first.
    if (!$("remix").hidden && window.Remix) window.Remix.close(true);
    A.pauseMixer();
    const opt = (j) => h("option", { value: j.id, text: `${j.title}${j.bpm ? `  (${Math.round(j.bpm)} BPM${j.camelot ? `, ${j.key} ${j.camelot}` : ""})` : ""}` });
    $("mxA").replaceChildren(...va.map(opt));
    $("mxB").replaceChildren(...vb.map(opt));
    const openId = A.openId();
    if (openId && va.some((j) => j.id === openId)) $("mxA").value = openId;
    const other = vb.find((j) => j.id !== $("mxA").value);
    if (other) $("mxB").value = other.id;
    if (pre && va.some((j) => j.id === pre.a) && vb.some((j) => j.id === pre.b)) { $("mxA").value = pre.a; $("mxB").value = pre.b; }
    $("mash").hidden = false;
    $("mixer").hidden = true;
    // A pair chosen in Songs that fit starts fresh, with the key move it was chosen for.
    if (pre) { keepNow(); try { localStorage.removeItem(`fsmash:${$("mxA").value}:${$("mxB").value}`); } catch (_) { /* nothing kept */ } }
    pair(!pre, pre ? pre.semis : 0).catch(fail);
  }
  const openWith = (a, b, semis) => open({ a, b, semis });
  // quiet: another page is opening straight away, so the song list and mixer stay as they are.
  function close(quiet) {
    try { stop(); } catch (e) {}
    keepNow(); token++;
    $("mash").hidden = true;
    closeMenu();
    st = null; lanes = []; cache.clear(); cueList = [];
    $("mxCues").hidden = true;
    window.__mxReady = false;
    if (quiet === true) return;
    A.render();
    const id = A.openId();
    if (id && A.jobs().some((x) => x.id === id)) $("mixer").hidden = false;
  }

  // ---------------------------------------------------------------- controls
  $("mashBtn").addEventListener("click", open);
  $("mxBack").addEventListener("click", () => close());
  $("mxA").addEventListener("change", () => { if ($("mxA").value === $("mxB").value) toast("Pick two different songs.", true); pair().catch(fail); });
  $("mxB").addEventListener("change", () => { if ($("mxA").value === $("mxB").value) toast("Pick two different songs.", true); pair().catch(fail); });
  // Typed numbers are taken a moment after typing stops.
  let typeTimer = 0;
  const typed = () => {
    clearTimeout(typeTimer);
    if (!st) return;
    const a = Number($("mxBpmA").value), b = Number($("mxBpmB").value), s = clamp(Math.round(Number($("mxSemi").value) || 0), -12, 12);
    if (a === Number(st.bpmA) && b === Number(st.bpmB) && s === st.semis) return;
    st.bpmA = a; st.bpmB = b; st.semis = s;
    replan();
  };
  for (const id of ["mxBpmA", "mxBpmB", "mxSemi"]) { $(id).addEventListener("input", () => { clearTimeout(typeTimer); typeTimer = setTimeout(typed, 700); }); $(id).addEventListener("change", typed); }
  $("mxTempo").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b && st && st.mode !== b.dataset.v) { st.mode = b.dataset.v; replan(); } });
  $("mxSnap").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b && st) { st.snap = b.dataset.v; paintTools(); keepSoon(); } });
  $("mxPlay").addEventListener("click", () => (live ? stop() : play()));
  $("mxLoop").addEventListener("click", () => { if (!loop) { toast("Choose the stretch first: drag across the bar numbers above the waveforms."); return; } loopOn = !loopOn; paintRuler(); paintTools(); });
  $("mxZoomIn").addEventListener("click", () => zoom(1.6));
  $("mxZoomOut").addEventListener("click", () => zoom(1 / 1.6));
  $("mxFit").addEventListener("click", () => fit());
  $("mxSplit").addEventListener("click", () => split());
  $("mxBar1").addEventListener("click", () => {
    if (!st || !plan()) return;
    picking = !picking;
    $("mxBar1").setAttribute("aria-pressed", String(picking));
    status(picking ? "Click the first kick of any bar on the drums. The bar lines will start from it. Hold Alt to use the exact spot you click." : "");
  });
  $("mxDelete").addEventListener("click", remove);
  $("mxDup").addEventListener("click", duplicate);
  $("mxPhrases").addEventListener("click", () => phrases(false));
  $("mxUndo").addEventListener("click", () => back(undo, redo));
  $("mxRedo").addEventListener("click", () => back(redo, undo));
  $("mxDuck").addEventListener("change", (e) => { if (st) { st.duck = e.target.checked; refresh(); paintGuide(); keepSoon(); } });
  $("mxReset").addEventListener("click", () => { if (!st) return; try { localStorage.removeItem(keyOf()); } catch (_) { /* nothing kept */ } pair(false).catch(fail); });
  $("mxName").addEventListener("input", keepSoon);
  $("mxSave").addEventListener("click", save);
  async function save() {
    if (!ready() || $("mxSave").disabled) return;
    const p = plan(), name = $("mxName").value.trim() || "Mashup";
    stop();
    $("mxSave").disabled = $("mxPlay").disabled = true;
    $("mxResult").hidden = true;
    try {
      status("Making the mashup…");
      const buf = await render();
      status("Saving…");
      const res = await fetch(`remix-out?kind=mashup&name=${encodeURIComponent(name)}&bpm=${r1(p.target)}&key=`, { method: "POST", body: FB.dsp.wav([buf.getChannelData(0), buf.getChannelData(1)], SR, 24) });
      const out = await res.json();
      if (!res.ok) throw new Error(out);
      $("mxResult").replaceChildren(h("span", { text: `Saved ${out.name} (${fmt(buf.duration)}) in the Mashups folder. ` }), h("button", { type: "button", text: "Show the file", onclick: () => call("show_path", { path: out.path }).catch(fail) }));
      $("mxResult").hidden = false;
      window.__mxSaved = { ...out, secs: buf.duration };
    } catch (e) { if (st) fail(e); } finally { status(""); paintBusy(); }
  }
  document.addEventListener("keydown", (e) => {
    if ($("mash").hidden || !st || document.querySelector("dialog[open]") || (window.Look.isOpen && window.Look.isOpen())) return;
    const typing = e.target.closest("input[type=text], input[type=number], select");
    const k = e.key.toLowerCase();
    if (e.ctrlKey && !e.altKey) {
      if (k === "z") { e.preventDefault(); e.shiftKey ? back(redo, undo) : back(undo, redo); }
      else if (k === "y") { e.preventDefault(); back(redo, undo); }
      else if (k === "s") { e.preventDefault(); save(); }
      else if (k === "d") { e.preventDefault(); duplicate(); }
      return;
    }
    if (typing) { if (e.key === "Escape") e.target.blur(); return; }
    if (!plan()) return;
    if (e.code === "Space") { if (e.target.closest("button")) return; e.preventDefault(); live ? stop() : play(); }
    else if (k === "s") split();
    else if (k === "b") $("mxBar1").click();
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); remove(); }
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") { if (e.target.closest("input[type=range]")) return; e.preventDefault(); nudge(e.key === "ArrowLeft" ? -1 : 1, e.shiftKey); }
    else if (e.key === "Home") { e.preventDefault(); seek(0); view.t0 = 0; paintAll(); }
    else if (k === "l") $("mxLoop").click();
    else if (/^Digit[1-8]$/.test(e.code) && !e.shiftKey && !e.altKey) { const q = cueList[Number(e.code.slice(5)) - 1]; if (q) seek(q.t); }
    else if (k === "g") { st.snap = { bar: "beat", beat: "off", off: "bar" }[st.snap]; paintTools(); toast(`Snap: ${{ bar: "bars", beat: "beats", off: "off" }[st.snap]}`); }
    else if (e.key === "+" || e.key === "=") zoom(1.6);
    else if (e.key === "-") zoom(1 / 1.6);
    else if (e.key === "Escape") { if (picking) $("mxBar1").click(); closeMenu(); sel = null; paintAll(); }
  });

  window.Mash = { open, close, openWith, hasVocals, hasBeat };
  // For the test suite.
  window.__mx = { lateAt, fades, hitNear, picking: () => picking, state: () => st, lanes: () => lanes, plan, span, anchorBeats, anchorSrc, where, view: () => view, X, T, HEAD, now, render, tips, found, total, keyShift, sel: () => sel, playing: () => !!live, loop: () => (loopOn ? loop : null), singing: () => singing(plan()), undo: () => undo.length, cues: () => cueList, pos: () => pos };
})();
