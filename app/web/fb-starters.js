// Projects: tracks (each with one instrument and its own mixer strip), clips
// that belong to a track, scenes (rows of clip slots in the Session view) and
// the Arrangement (clips placed on a timeline). Plus the genre starter songs.
"use strict";

FB.proj = (() => {
  const COLORS = ["#e8734a", "#d9a93a", "#86b85c", "#3eae9c", "#4c98d2", "#8a7fd8", "#c46fc0", "#d65f78", "#9aa3ae", "#c48c58"];
  const MIX = { vol: 0.75, pan: 0, filter: 0, drive: 0, rev: 0, dly: 0, pump: 0, pumpRel: 1, mute: false, solo: false };
  const PADMIX = { vol: 0.8, pan: 0, sc: false, mute: false };

  function blank(name = "New Beat") {
    return {
      app: "FusionBeat", v: 2, name, bpm: 126, swing: 0, key: "F", scale: "minor", genre: "future_rave",
      tracks: [], clips: [], scenes: [], slots: {}, arr: { clips: [], markers: [], loop: [0, 8] },
      master: { vol: 0.7, glue: 0.35 }, quant: 16, next: 1,
    };
  }

  const nid = (p, pre) => pre + p.next++;

  function addTrack(p, spec) {
    const t = { id: nid(p, "t"), name: spec.name, kind: spec.kind, color: spec.color || COLORS[p.tracks.length % COLORS.length], mix: { ...MIX, ...(spec.mix || {}) } };
    if (spec.kind === "drums") { t.pads = []; for (const pd of spec.pads || []) addPad(p, t, pd); }
    if (spec.kind === "synth") t.synth = { preset: spec.preset, cutoff: 1, reso: 1, env: 1, attack: 1, decay: 1, release: 1, detune: 1, glide: 0, oct: 0, ...(spec.synth || {}) };
    if (spec.kind === "sample") { t.sample = spec.sample; t.params = { tune: 0, start: 0, reverse: false, gain: 1, cut: false, fit: 0 }; }
    p.tracks.push(t);
    p.slots[t.id] = {};
    return t;
  }

  function addPad(p, t, spec) {
    const pad = { id: nid(p, "d"), name: spec.name || (FB.sounds.byId[spec.sound] || {}).name || "Pad", sound: spec.sound, params: { tune: 0, decay: 1, tone: 0, ...(spec.params || {}) }, mix: { ...PADMIX, ...(spec.mix || {}) } };
    t.pads.push(pad);
    return pad;
  }

  function addScene(p, name) {
    const s = { id: nid(p, "s"), name: name || "Scene " + (p.scenes.length + 1) };
    p.scenes.push(s);
    return s;
  }

  function addClip(p, t, name, bars = 4, opt = {}) {
    const c = { id: nid(p, "c"), t: t.id, name, color: opt.color || t.color, len: bars * 16, loop: opt.loop !== false };
    if (t.kind === "drums") { c.steps = {}; c.notes = {}; } else c.notes = [];
    p.clips.push(c);
    return c;
  }

  function place(p, c, bar, bars) {
    p.arr.clips.push({ id: nid(p, "a"), c: c.id, t: c.t, b: bar, n: bars });
  }

  const KIT = {
    future_rave: { clap: "clap", perc: "rim", extra: "shaker", vox: ["vox_hey", "vox_oh"] },
    hard_club: { clap: "clap_big", perc: "cowbell", extra: "ride", vox: ["vox_oh", "vox_hey"] },
    hard_techno: { clap: "clap", perc: "rim", extra: "ride", vox: ["vox_yeah", "vox_oh"] },
    electro_house: { clap: "clap_big", perc: "snap", extra: "shaker", vox: ["vox_hey", "vox_yeah"] },
    big_room: { clap: "clap_big", perc: "tom", extra: "ride", vox: ["vox_hey", "vox_oh"] },
    tech_house: { clap: "clap", perc: "conga", extra: "shaker", vox: ["vox_yeah", "vox_ah"] },
  };

  // A full starter song: Session scenes you can launch, and the same parts laid out in the Arrangement.
  function starter(genreId, seed = 1) {
    const G = FB.music.GENRES[genreId] || FB.music.GENRES.future_rave;
    const M = FB.music, rnd = M.rand(seed);
    const p = blank(G.name + " Starter");
    Object.assign(p, { bpm: G.bpm, swing: G.swing, key: G.key, scale: G.scale, genre: genreId });
    const kit = KIT[genreId] || KIT.future_rave;
    const hard = genreId === "hard_club" || genreId === "hard_techno";

    const drums = addTrack(p, {
      name: "Drums", kind: "drums", mix: { vol: 0.8 },
      pads: [
        { name: "Kick", sound: G.kick, mix: { vol: hard || genreId === "big_room" ? 0.78 : 0.92, sc: true } },
        { name: "Clap", sound: kit.clap, mix: { vol: 0.7 } },
        { name: "Hat", sound: "hat_closed", mix: { vol: 0.5, pan: 0.12 } },
        { name: "Open Hat", sound: "hat_open", mix: { vol: 0.5, pan: -0.1 } },
        { name: "Perc", sound: kit.perc, mix: { vol: 0.55, pan: -0.25 } },
        { name: kit.extra === "ride" ? "Ride" : "Shaker", sound: kit.extra, mix: { vol: 0.42, pan: 0.25 } },
      ],
    });
    const bass = addTrack(p, { name: "Bass", kind: "synth", preset: G.bass, mix: { vol: 0.7, pump: hard ? 0.5 : 0.8 } });
    const stab = addTrack(p, { name: genreId === "tech_house" ? "Organ" : "Stabs", kind: "synth", preset: G.stab, mix: { vol: hard ? 0.76 : genreId === "big_room" ? 0.7 : 0.56, pump: 0.6, rev: 0.22, dly: 0.12 } });
    const lead = addTrack(p, { name: "Lead", kind: "synth", preset: G.lead, mix: { vol: hard ? 0.66 : genreId === "big_room" ? 0.62 : 0.48, pump: 0.45, rev: 0.28, dly: 0.18 } });
    const pad = addTrack(p, { name: "Pad", kind: "synth", preset: "pad", mix: { vol: 0.44, pump: 0.5, rev: 0.5 } });
    const vox = addTrack(p, { name: "Vox", kind: "drums", mix: { vol: 0.55, rev: 0.3, dly: 0.25, pump: 0.3 }, pads: kit.vox.map((s) => ({ sound: s })) });
    const fx = addTrack(p, {
      name: "FX", kind: "drums", mix: { vol: 0.6, rev: 0.2 },
      pads: [{ name: "Snare Roll", sound: "snare_rave", mix: { vol: 0.75 } }, { name: "Riser", sound: "riser", mix: { vol: 0.65 } }, { name: "Crash", sound: "crash", mix: { vol: 0.6 } }, { name: "Impact", sound: "impact", mix: { vol: 0.85 } }],
    });
    const [kick, clap, hat, ohat, perc, extra] = drums.pads;
    const [roll, riser, crash, impact] = fx.pads;

    const prog = M.PROGS[genreId][Math.floor(rnd() * M.PROGS[genreId].length)];
    const setDrums = (c, R) => {
      const map = { kick, clap, hat, ohat, perc, ride: extra, shaker: extra };
      for (const role in R) {
        const pd = map[role];
        if (!pd) continue;
        if ((role === "ride" || role === "shaker") && pd.sound !== role) continue;
        if (!R[role].some((v) => v > 0)) continue;
        c.steps[pd.id] = R[role].slice();
      }
    };
    const hits = (c, pd, at, v = 0.9) => { const a = c.steps[pd.id] || (c.steps[pd.id] = Array(c.len).fill(0)); for (const s of at) a[s] = v; };

    const dIntro = addClip(p, drums, "Intro Beat");
    setDrums(dIntro, M.drums(genreId, 4, rnd, "intro"));
    const dMain = addClip(p, drums, "Main Beat");
    setDrums(dMain, M.drums(genreId, 4, rnd, "drop"));
    const dBuild = addClip(p, drums, "Build Beat", 8);
    hits(dBuild, kick, Array.from({ length: 16 }, (_, i) => i * 4));
    dBuild.steps[hat.id] = Array.from({ length: 128 }, (_, i) => (i % 4 === 2 ? 0.5 + (i / 128) * 0.4 : 0));
    const bClip = addClip(p, bass, "Bass");
    bClip.notes = M.bass(genreId, 4, rnd, p.key, p.scale, prog);
    const sClip = addClip(p, stab, genreId === "tech_house" ? "Organ" : "Stabs");
    sClip.notes = M.chords(genreId, 4, rnd, p.key, p.scale, prog, "stab");
    const lClip = addClip(p, lead, "Hook");
    lClip.notes = M.lead(genreId, 4, rnd, p.key, p.scale, prog);
    const pClip = addClip(p, pad, "Break Pad");
    pClip.notes = M.chords(genreId, 4, rnd, p.key, p.scale, prog, "pad");
    const vClip = addClip(p, vox, "Chants");
    hits(vClip, vox.pads[0], [0, 24, 32]);
    hits(vClip, vox.pads[1], [56], 0.8);
    const fBuild = addClip(p, fx, "Build Up", 8);
    fBuild.notes[roll.id] = M.roll(8);
    hits(fBuild, riser, [0]);
    const fHit = addClip(p, fx, "Drop Hit", 1, { loop: false });
    hits(fHit, impact, [0], 1);
    hits(fHit, crash, [0]);

    // Session: one scene per section.
    const S = ["Intro", "Build", "Drop", "Break", "Drop 2"].map((n) => addScene(p, n));
    const slot = (t, s, c) => { p.slots[t.id][s.id] = c.id; };
    slot(drums, S[0], dIntro); slot(bass, S[0], bClip);
    slot(drums, S[1], dBuild); slot(stab, S[1], sClip); slot(fx, S[1], fBuild);
    slot(drums, S[2], dMain); slot(bass, S[2], bClip); slot(stab, S[2], sClip); slot(fx, S[2], fHit); slot(vox, S[2], vClip);
    slot(pad, S[3], pClip); slot(vox, S[3], vClip); slot(lead, S[3], lClip);
    slot(drums, S[4], dMain); slot(bass, S[4], bClip); slot(stab, S[4], sClip); slot(lead, S[4], lClip); slot(fx, S[4], fHit);

    // Arrangement: intro 8, build 8, drop 16, break 8, build 8, drop 16, outro 8 (72 bars).
    place(p, dIntro, 0, 8); place(p, bClip, 4, 4);
    place(p, dBuild, 8, 8); place(p, sClip, 8, 8); place(p, fBuild, 8, 8);
    place(p, fHit, 16, 1); place(p, dMain, 16, 16); place(p, bClip, 16, 16); place(p, sClip, 16, 16); place(p, lClip, 24, 8); place(p, vClip, 16, 16);
    place(p, pClip, 32, 8); place(p, lClip, 36, 4); place(p, vClip, 32, 8);
    place(p, dBuild, 40, 8); place(p, sClip, 40, 8); place(p, fBuild, 40, 8);
    place(p, fHit, 48, 1); place(p, dMain, 48, 16); place(p, bClip, 48, 16); place(p, sClip, 48, 16); place(p, lClip, 48, 16); place(p, vClip, 48, 16);
    place(p, dIntro, 64, 8);
    p.arr.markers = [[0, "Intro"], [8, "Build"], [16, "Drop"], [32, "Break"], [40, "Build"], [48, "Drop"], [64, "Outro"]].map(([b, name]) => ({ b, name }));
    p.arr.loop = [16, 32];
    return p;
  }

  // An empty set: a drum rack, a bass and a stab synth, eight empty scenes.
  function empty(genreId = "future_rave") {
    const G = FB.music.GENRES[genreId] || FB.music.GENRES.future_rave;
    const p = blank("New Beat");
    Object.assign(p, { bpm: G.bpm, swing: G.swing, key: G.key, scale: G.scale, genre: genreId });
    addTrack(p, { name: "Drums", kind: "drums", mix: { vol: 0.8 }, pads: [{ name: "Kick", sound: G.kick, mix: { vol: 0.95, sc: true } }, { name: "Clap", sound: "clap" }, { name: "Hat", sound: "hat_closed", mix: { vol: 0.5 } }, { name: "Open Hat", sound: "hat_open", mix: { vol: 0.5 } }] });
    addTrack(p, { name: "Bass", kind: "synth", preset: G.bass, mix: { vol: 0.7, pump: 0.7 } });
    addTrack(p, { name: "Stabs", kind: "synth", preset: G.stab, mix: { vol: 0.56, pump: 0.6, rev: 0.22 } });
    for (let i = 0; i < 8; i++) addScene(p);
    return p;
  }

  // Fills in anything an older or hand-edited project is missing, and drops what doesn't fit.
  function sanitize(p) {
    if (!p || typeof p !== "object" || p.app !== "FusionBeat") throw new Error("That isn't a FusionBeat project.");
    const q = blank(p.name || "Untitled");
    for (const k of ["name", "bpm", "swing", "key", "scale", "genre", "next", "quant"]) if (p[k] != null) q[k] = p[k];
    q.bpm = Math.max(60, Math.min(200, +q.bpm || 126));
    q.swing = Math.max(0, Math.min(0.6, +q.swing || 0));
    if (!FB.music.NOTES.includes(q.key)) q.key = "F";
    if (!FB.music.SCALES[q.scale]) q.scale = "minor";
    if (![0, 4, 16, 32, 64].includes(q.quant)) q.quant = 16;
    q.master = { vol: 0.7, glue: 0.35, ...(p.master || {}) };
    q.tracks = (p.tracks || []).filter((t) => t && t.id && ["drums", "synth", "sample"].includes(t.kind)).map((t) => ({ ...t, mix: { ...MIX, ...(t.mix || {}) } }));
    for (const t of q.tracks) {
      if (t.kind === "drums") t.pads = (t.pads || []).filter((d) => d && d.id).map((d) => ({ ...d, sound: FB.sounds.byId[d.sound] ? d.sound : "kick_club", params: { tune: 0, decay: 1, tone: 0, ...(d.params || {}) }, mix: { ...PADMIX, ...(d.mix || {}) } }));
      if (t.kind === "synth") { t.synth = { preset: "rave_stab", cutoff: 1, reso: 1, env: 1, attack: 1, decay: 1, release: 1, detune: 1, glide: 0, oct: 0, ...(t.synth || {}) }; if (!FB.synth.P[t.synth.preset]) t.synth.preset = "rave_stab"; }
      if (t.kind === "sample") t.params = { tune: 0, start: 0, reverse: false, gain: 1, cut: false, fit: 0, ...(t.params || {}) };
    }
    const tids = new Map(q.tracks.map((t) => [t.id, t]));
    q.clips = (p.clips || []).filter((c) => c && c.id && tids.has(c.t)).map((c) => {
      const t = tids.get(c.t), len = Math.max(4, Math.min(512, Math.round(+c.len || 16)));
      const out = { id: c.id, t: c.t, name: c.name || "Clip", color: c.color || t.color, len, loop: c.loop !== false };
      const okNote = (n) => n && n.s >= 0 && n.s < len && n.l > 0 && n.n >= 0 && n.n <= 127;
      if (t.kind === "drums") {
        const pads = new Set(t.pads.map((d) => d.id));
        out.steps = {}; out.notes = {};
        for (const id in c.steps || {}) if (pads.has(id) && Array.isArray(c.steps[id])) out.steps[id] = Array.from({ length: len }, (_, i) => +c.steps[id][i] || 0);
        for (const id in c.notes || {}) if (pads.has(id) && Array.isArray(c.notes[id])) out.notes[id] = c.notes[id].filter(okNote);
      } else out.notes = Array.isArray(c.notes) ? c.notes.filter(okNote) : [];
      return out;
    });
    const cids = new Map(q.clips.map((c) => [c.id, c]));
    q.scenes = (p.scenes || []).filter((s) => s && s.id).map((s) => ({ id: s.id, name: s.name || "Scene" }));
    if (!q.scenes.length) for (let i = 0; i < 8; i++) addScene(q);
    const sids = new Set(q.scenes.map((s) => s.id));
    q.slots = {};
    for (const t of q.tracks) {
      q.slots[t.id] = {};
      const src = (p.slots || {})[t.id] || {};
      for (const s in src) if (sids.has(s) && cids.has(src[s]) && cids.get(src[s]).t === t.id) q.slots[t.id][s] = src[s];
    }
    const a = p.arr || {};
    q.arr.clips = (a.clips || []).filter((x) => x && cids.has(x.c) && cids.get(x.c).t === x.t && x.b >= 0 && x.n > 0);
    q.arr.markers = (a.markers || []).filter((m) => m && m.b >= 0 && m.name);
    q.arr.loop = Array.isArray(a.loop) && a.loop[1] > a.loop[0] ? a.loop.slice(0, 2) : [0, 8];
    let mx = 0;
    for (const arr of [q.tracks, q.clips, q.scenes, q.arr.clips, ...q.tracks.map((t) => t.pads || [])]) for (const x of arr) { const n = parseInt(String(x.id).slice(1), 10); if (n > mx) mx = n; }
    q.next = Math.max(q.next || 1, mx + 1);
    return q;
  }

  return { COLORS, MIX, PADMIX, blank, addTrack, addPad, addScene, addClip, place, starter, empty, sanitize, nid };
})();
