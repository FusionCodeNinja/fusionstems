"use strict";
// Harmonic matching and cue points for FusionStems: which split songs go
// together by key and tempo, how far the vocals have to be pitched to sit on
// a beat, and where a song's sections change (the drums come in, drop out,
// come back), read from its separate parts.
// Keys are Camelot codes ("8A"): the number is the place on the wheel, A is
// minor and B is major. Pure functions: tested in node.
(() => {
  const CAM_MAJOR = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1]; // tonic (C=0) -> number of the major key
  const NOTES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
  const parse = (c) => { const m = /^(\d{1,2})([AB])$/.exec(c || ""); return m && +m[1] >= 1 && +m[1] <= 12 ? [+m[1], m[2]] : null; };
  const toKey = (c) => { const p = parse(c); if (!p) return null; const t = CAM_MAJOR.indexOf(p[0]); return p[1] === "B" ? [t, false] : [(t + 9) % 12, true]; };
  const fromKey = (t, minor) => (minor ? `${CAM_MAJOR[(t + 3) % 12]}A` : `${CAM_MAJOR[t % 12]}B`);
  const shift = (c, semis) => { const k = toKey(c); return k ? fromKey((((k[0] + Math.round(semis)) % 12) + 12) % 12, k[1]) : c || ""; };
  const name = (c) => { const k = toKey(c); return k ? `${NOTES[k[0]]} ${k[1] ? "minor" : "major"}` : ""; };

  // How two keys sit together. score 0 (clash) to 10 (same key).
  const relation = (a, b) => {
    const x = parse(a), y = parse(b);
    if (!x || !y) return { id: "unknown", score: 0, label: "Key not known" };
    const up = (((y[0] - x[0]) % 12) + 12) % 12; // steps clockwise from a to b
    const same = x[1] === y[1];
    if (up === 0 && same) return { id: "same", score: 10, label: "Same key" };
    if (up === 0) return { id: "relative", score: 9, label: x[1] === "A" ? "Relative major" : "Relative minor" };
    if (same && up === 1) return { id: "up1", score: 9, label: "One step up the wheel" };
    if (same && up === 11) return { id: "down1", score: 9, label: "One step down the wheel" };
    // Diagonal: 8A with 9B, 8B with 7A. They share six of seven notes.
    if (!same && ((x[1] === "A" && up === 1) || (x[1] === "B" && up === 11))) return { id: "diagonal", score: 7, label: "Diagonal on the wheel" };
    if (same && up === 2) return { id: "boost", score: 6, label: "Two steps up the wheel" };
    if (same && up === 7) return { id: "semitone", score: 5, label: "A semitone up" };
    if (same && up === 10) return { id: "down2", score: 4, label: "Two steps down the wheel" };
    return { id: "clash", score: 0, label: "Keys clash" };
  };

  // The smallest pitch change of song b (in semitones, at most `max` either
  // way) that makes it sit well with song a. Zero when it already does.
  const bestShift = (a, b, max = 3) => {
    let best = { semis: 0, rel: relation(a, b) };
    if (best.rel.score >= 9 || !parse(a) || !parse(b)) return best;
    for (let n = 1; n <= max; n++) {
      for (const s of [n, -n]) {
        const r = relation(a, shift(b, s));
        // Each semitone costs a little: a small shift that fits beats a big one that fits better.
        if (r.score - n * 0.75 > best.rel.score - Math.abs(best.semis) * 0.75) best = { semis: s, rel: r };
      }
    }
    return best;
  };

  // How two tempos meet in a mashup. Half and double time count: a 70 BPM
  // vocal sits on a 140 BPM beat. `apart` is how far apart they are in
  // percent, `each` how far each song moves when they meet in the middle.
  const tempoMeet = (bpmVocals, bpmBeat) => {
    const a = Number(bpmVocals), b = Number(bpmBeat);
    if (!(a > 0 && b > 0)) return null;
    let f = 1;
    for (const k of [0.5, 2]) if (Math.abs(Math.log((a * k) / b)) < Math.abs(Math.log((a * f) / b))) f = k;
    const ae = a * f, target = Math.sqrt(ae * b);
    return { f, target, apart: Math.abs(b / ae - 1) * 100, each: Math.abs(target / ae - 1) * 100 };
  };

  // Partners for a mashup with `base`, best first.
  //   role "vocals": base gives the vocals, the others give the beat.
  //   role "beat": base gives the beat, the others give the vocals.
  // The vocals are what gets pitched, so `semis` is always the move of the vocals.
  // opts: { maxApart: percent the tempos may differ (default 16), maxShift: semitones (default 2) }
  const partners = (base, all, role, opts = {}) => {
    const maxApart = opts.maxApart ?? 16, maxShift = opts.maxShift ?? 2;
    const out = [];
    if (!base || !parse(base.camelot) || !(base.bpm > 0)) return out;
    for (const t of all) {
      if (!t || t.id === base.id || !(t.bpm > 0) || !parse(t.camelot)) continue;
      const voc = role === "vocals" ? base : t, beat = role === "vocals" ? t : base;
      const tm = tempoMeet(voc.bpm, beat.bpm);
      if (!tm || tm.apart > maxApart) continue;
      const asIs = relation(beat.camelot, voc.camelot);
      const sh = maxShift > 0 ? bestShift(beat.camelot, voc.camelot, maxShift) : { semis: 0, rel: asIs };
      // Two songs playing at once need keys that share their notes: same, relative, neighbour or diagonal.
      if (sh.rel.score < 7) continue;
      // Key matters most, then how little either song has to be bent to fit.
      let score = sh.rel.score * 10 - Math.abs(sh.semis) * 9 - tm.each * 2.4 - (tm.f !== 1 ? 6 : 0);
      if (base.energy && t.energy) score -= Math.abs(base.energy - t.energy) * 1.2;
      out.push({ t, tempo: tm, semis: sh.semis, rel: sh.rel, asIs, vocalsKey: shift(voc.camelot, sh.semis), score: Math.round(score * 10) / 10 });
    }
    out.sort((p, q) => q.score - p.score || (p.t.title || "").localeCompare(q.t.title || ""));
    return out;
  };

  // The keys that go with a key, for the wheel.
  const friends = (c) => {
    const p = parse(c);
    if (!p) return [];
    const n = (d) => ((((p[0] - 1 + d) % 12) + 12) % 12) + 1;
    const other = p[1] === "A" ? "B" : "A";
    return [
      { key: `${p[0]}${p[1]}`, rel: "same" },
      { key: `${p[0]}${other}`, rel: "relative" },
      { key: `${n(1)}${p[1]}`, rel: "up1" },
      { key: `${n(-1)}${p[1]}`, rel: "down1" },
      { key: `${n(p[1] === "A" ? 1 : -1)}${other}`, rel: "diagonal" },
    ];
  };

  // How loud a part is in each bar: one number per bar, bar 0 starting at `grid` seconds.
  const barLevels = (samples, sr, bar, grid = 0, stride = 4) => {
    const out = [];
    if (!samples || !(bar > 0) || !(sr > 0)) return out;
    const n = samples.length;
    for (let b = 0; ; b++) {
      const a = Math.max(0, Math.round((grid + b * bar) * sr)), e = Math.min(n, Math.round((grid + (b + 1) * bar) * sr));
      if (a >= n) break;
      if (e - a < (bar * sr) / 2) break;                   // a last sliver of a bar is not a bar
      let s = 0, c = 0;
      for (let i = a; i < e; i += stride) { s += samples[i] * samples[i]; c++; }
      out.push(c ? Math.sqrt(s / c) : 0);
    }
    return out;
  };

  // Which bars a part plays in, from its bar levels. A single quiet bar inside
  // playing, or a single loud bar inside silence, is smoothed away.
  const playing = (levels) => {
    const n = levels.length;
    const sorted = Float64Array.from(levels).sort();
    const top = sorted[Math.floor(n * 0.9)] || 0;
    const on = levels.map((v) => top > 0.002 && v > top * 0.2);
    for (let i = 1; i + 1 < n; i++) if (on[i] !== on[i - 1] && on[i] !== on[i + 1]) on[i] = on[i - 1];
    return on;
  };

  // Cue points from a song's separate parts: up to eight bars worth jumping to.
  //   acts: { drums: [level per bar], bass: [...], vocals: [...], other: [...] }
  //   bar: seconds in a bar, grid: where bar 1 starts.
  // Start, Drums in, Bass in, Vocals in, Breakdown (the drums stop for two
  // bars or more and come back), Drop (they come back), Outro (they stop for good).
  const stemCues = (acts, bar, grid = 0) => {
    const cues = [];
    const keys = Object.keys(acts || {}).filter((k) => Array.isArray(acts[k]) && acts[k].length);
    if (!keys.length || !(bar > 0)) return cues;
    const n = Math.max(...keys.map((k) => acts[k].length));
    if (n < 4) return cues;
    const on = {};
    for (const k of keys) { on[k] = playing(acts[k]); while (on[k].length < n) on[k].push(false); }
    const any = (b) => keys.some((k) => on[k][b]);
    const add = (b, kind, label) => { if (b >= 0 && b < n && !cues.some((c) => c.bar === b)) cues.push({ bar: b, t: Math.round((grid + b * bar) * 1000) / 1000, kind, label }); };
    const first = (arr) => arr.indexOf(true);
    let start = -1;
    for (let b = 0; b < n; b++) if (any(b)) { start = b; break; }
    if (start < 0) return cues;
    add(start, "start", "Start");
    // The part that carries the beat: the drums, or the bass, or whatever is not the vocals.
    const lead = on.drums && on.drums.includes(true) ? "drums" : on.bass && on.bass.includes(true) ? "bass" : keys.find((k) => k !== "vocals" && on[k].includes(true));
    const what = lead === "drums" ? "Drums" : lead === "bass" ? "Bass" : "Beat";
    if (lead) {
      const d = on[lead], d0 = first(d);
      let last = d.lastIndexOf(true);
      if (d0 > start + 1) add(d0, "in", `${what} in`);
      // Gaps of two bars or more inside the playing.
      let nb = 0;
      for (let b = d0 + 1; b <= last && nb < 2; b++) {
        if (d[b] || !d[b - 1]) continue;
        let e = b; while (e <= last && !d[e]) e++;
        if (e - b >= 2 && b - d0 >= 4) { add(b, "break", "Breakdown"); add(e, "drop", "Drop"); nb++; }
        b = e;
      }
      // The outro: the beat stops while something else carries on for two bars or more.
      let end = n - 1; while (end > last && !any(end)) end--;
      if (end - last >= 2) add(last + 1, "outro", "Outro");
    }
    if (on.bass && lead !== "bass") { const b0 = first(on.bass); if (b0 > start + 1 && !cues.some((c) => Math.abs(c.bar - b0) < 2)) add(b0, "bass", "Bass in"); }
    if (on.vocals) { const v0 = first(on.vocals); if (v0 > start) add(v0, "vocal", "Vocals in"); }
    cues.sort((p, q) => p.bar - q.bar);
    for (const kind of ["break", "drop"]) {
      const same = cues.filter((c) => c.kind === kind);
      if (same.length > 1) same.forEach((c, i) => { c.label = `${c.label} ${i + 1}`; });
    }
    return cues.slice(0, 8);
  };

  const api = { parse, toKey, fromKey, shift, name, relation, bestShift, tempoMeet, partners, friends, barLevels, playing, stemCues };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else window.Harmonic = api;
})();
