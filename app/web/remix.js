"use strict";
// The Remix screen: rebuilds a split song as a club track. The vocals (or the
// song's melody) and any of the song's own parts are the real audio, fitted
// to the new tempo by the app. Drums, bass, chords, lead, pad and effects are
// new, written in the song's key by the pattern writers and played by the
// synths borrowed from FusionBeat Studio (the fb-*.js files).
//
// The "guide" is rules, not a model that invents audio: it reads the tempo,
// the key and where the vocals are, proposes an arrangement, and points out
// choices that usually don't work, each with a one-click fix.
(() => {
  const A = window.__app;
  const { call, toast, fail, h, $, fmt, clamp } = A;
  const M = FB.music;

  // ---------------------------------------------------------------- styles
  // Trance is added to FusionBeat's six: 138 BPM, rolling bass, gated supersaw chords, an arpeggio lead.
  M.GENRES.trance = { name: "Trance", bpm: 138, key: "A", scale: "minor", swing: 0, kick: "kick_club", bass: "rolling_bass", stab: "rave_saw", lead: "rave_pluck" };
  M.PROGS.trance = [[0, 5, 2, 6], [0, 5, 3, 4], [5, 6, 0, 0], [0, 2, 5, 6]];
  const STYLES = ["trance", "electro_house", "future_rave", "big_room", "tech_house", "hard_club", "hard_techno"];
  const KIT = {
    trance: { clap: "clap", perc: "rim", extra: "shaker" }, future_rave: { clap: "clap", perc: "rim", extra: "shaker" },
    hard_club: { clap: "clap_big", perc: "cowbell", extra: "ride" }, hard_techno: { clap: "clap", perc: "rim", extra: "ride" },
    electro_house: { clap: "clap_big", perc: "snap", extra: "shaker" }, big_room: { clap: "clap_big", perc: "tom", extra: "ride" },
    tech_house: { clap: "clap", perc: "conga", extra: "shaker" },
  };
  // Which of FusionBeat's writers each style borrows for its drums and bass.
  const LIKE = { trance: { drums: "big_room", bass: "future_rave" } };

  // The song's shape: name, bars, kind. This is the first layout; sections can be added, removed and resized.
  const DEFAULT = [["Intro", 8, "intro"], ["Build", 8, "build"], ["Drop", 16, "drop"], ["Break", 8, "break"], ["Build", 8, "build"], ["Drop", 16, "drop"], ["Outro", 8, "outro"]];
  const KIND = { intro: "Intro", build: "Build", drop: "Drop", break: "Break", outro: "Outro" };
  const LENGTHS = [4, 8, 16];
  let SECT = DEFAULT.map((x) => [...x]), START = [0], TOTAL = 0;
  // The arrangement's bars are counted again after any change to the sections.
  const count = () => { START = SECT.reduce((a, x) => { a.push(a[a.length - 1] + x[1]); return a; }, [0]); TOTAL = START[SECT.length]; };
  count();
  // What a new section of a kind has switched on (dropNo: which drop it is, from 1).
  const column = (kind, dropNo) => ({ lead_part: kind === "drop" ? 1 : kind === "break" ? 2 : 0, drums: kind === "break" ? 0 : 1, bass: kind === "drop" ? 1 : 0, chords: kind === "build" || kind === "drop" ? 1 : 0,
    lead: kind === "break" || (kind === "drop" && dropNo >= 2) ? 1 : 0, pad: kind === "break" ? 1 : 0, fx: kind === "build" || kind === "drop" ? 1 : 0 });
  const NEW_ROWS = [["drums", "Drums", "drums"], ["bass", "Bass", "bass"], ["chords", "Chords", "guitar"], ["lead", "Lead", "piano"], ["pad", "Pad", "other"], ["fx", "Risers and hits", "vocals"]];
  const ownName = (k) => (k === "other" ? "Song's music" : `Song's ${k}`);
  const PART_LABEL = { vocals: "Vocals", drums: "Drums", bass: "Bass", guitar: "Guitar", piano: "Piano", other: "Other" };

  // ---------------------------------------------------------------- state
  let job = null;      // the song
  let scan = null;     // what the app found in it
  let st = null;       // the remix as it stands (kept with the song)
  let hooks = [];      // ranked 8-bar stretches of the lead part
  let project = null;  // the FusionBeat project built from st
  let engine = null;
  let raf = 0, building = 0, keepTimer = 0, opens = 0, plays = 0, want = false, wantAt = 0;
  // The user wants it playing: true from Play until Stop (or the end), also while sounds load or the track is rebuilt.
  const going = () => want;
  const samples = {};  // "part:from:beats:tail:semitones" -> hash at the current tempo
  let menuFor = -1;    // the section whose menu is open

  // The song's key as the minor key with the same notes (C major is A minor),
  // so every style's minor progressions sit under the vocals.
  const keyOf = (name) => {
    const m = /^([A-G])([#b]?)(m?)$/.exec(name || "");
    if (!m) return null;
    let i = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
    if (!m[3]) i -= 3;
    return M.NOTES[((i % 12) + 12) % 12];
  };
  // The song's tempo counted the way that sits nearest the remix's (a 70 BPM song under a 138 BPM remix is counted as 140).
  const fold = (songBpm, bpm) => {
    let f = 1;
    for (const k of [0.5, 2]) if (Math.abs(Math.log((songBpm * k) / bpm)) < Math.abs(Math.log((songBpm * f) / bpm))) f = k;
    return songBpm * f;
  };
  const stretch = () => st.bpm / st.songBpm;

  // Eight-bar stretches of a part, best first: loud throughout, and starting where the part comes in.
  const rank = (act) => {
    const out = [];
    for (let s = 0; s + 8 <= act.length; s++) {
      let sum = 0, quiet = 0;
      for (let k = 0; k < 8; k++) { sum += act[s + k]; if (act[s + k] < 0.2) quiet++; }
      const rise = act[s] - (s > 0 ? act[s - 1] : 0);
      out.push({ bar: s, score: sum / 8 + 0.2 * Math.max(0, rise) - 0.08 * quiet });
    }
    out.sort((a, b) => b.score - a.score);
    const picked = [];
    for (const c of out) if (picked.every((p) => Math.abs(p.bar - c.bar) >= 6)) picked.push(c);
    return picked.slice(0, 8);
  };

  const gridFor = (sect) => {
    const g = { lead_part: [], drums: [], bass: [], chords: [], lead: [], pad: [], fx: [] };
    let drops = 0;
    for (const x of sect) { const c = column(x[2], x[2] === "drop" ? ++drops : drops); for (const k in g) g[k].push(c[k]); }
    return g;
  };
  const defaults = (genre) => {
    const G = M.GENRES[genre];
    const sect = DEFAULT.map((x) => [...x]);
    return {
      v: 1, genre, bpm: G.bpm, prog: 0, seed: { drums: 11, bass: 21, chords: 31, lead: 41 }, hookAt: 0, sect,
      grid: gridFor(sect),
      vol: { lead_part: 1, drums: 1, bass: 1, chords: 1, lead: 1, pad: 1, fx: 1 },
    };
  };
  // A kept remix's sections, if they make sense; every row is made as long as the sections.
  const adopt = () => {
    const ok = Array.isArray(st.sect) && st.sect.length >= 2 && st.sect.length <= 16 && st.sect.every((x) => Array.isArray(x) && KIND[x[2]] && LENGTHS.includes(x[1]));
    if (!ok) st.sect = DEFAULT.map((x) => [...x]);
    st.sect = st.sect.map((x) => [KIND[x[2]], x[1], x[2]]);
    SECT = st.sect; count();
    for (const k in st.grid) { const g = Array.isArray(st.grid[k]) ? st.grid[k] : []; st.grid[k] = SECT.map((_, i) => Number(g[i]) || 0); }
  };

  // ---------------------------------------------------------------- the project
  // FusionBeat's own model. Built the same way every time, so the same remix always sounds the same.
  const build = () => {
    const P = FB.proj, G = M.GENRES[st.genre], kit = KIT[st.genre] || KIT.future_rave, like = LIKE[st.genre] || {};
    const p = P.blank(`${job.title} (${G.name} remix)`);
    Object.assign(p, { bpm: st.bpm, swing: G.swing, key: st.key, scale: "minor", genre: st.genre });
    const hard = st.genre === "hard_club" || st.genre === "hard_techno";
    const vol = (k, base) => base * clamp(st.vol[k] == null ? 1 : st.vol[k], 0, 1.5);
    const each = (key, fn) => { const g = st.grid[key] || []; SECT.forEach((s, i) => { if (g[i]) fn(i, s, g[i]); }); };
    const place = (c, i, bars) => P.place(p, c, START[i], bars == null ? SECT[i][1] : bars);

    // The song's own audio: one sampler per chunk.
    // `tail` beats of the chunk ring on past the end of a section, dying away, so a word isn't chopped on the bar line.
    const sampler = (name, hash, mix, tail = 0) => {
      const t = P.addTrack(p, { name, kind: "sample", sample: { hash, name }, mix });
      t.params.cut = true; t.params.over = tail * 4;
      const c = P.addClip(p, t, name, 8);
      c.notes = [{ s: 0, l: 128 + tail * 4, n: 60, v: 1 }];
      return c;
    };
    // A lead-in: the beat or two the singer comes in before the bar line, played at the end of the bar before.
    const leadIn = (name, hash, mix, beats) => {
      const t = P.addTrack(p, { name, kind: "sample", sample: { hash, name }, mix });
      t.params.cut = true;
      const c = P.addClip(p, t, name, 1, { loop: false });
      c.notes = [{ s: 16 - beats * 4, l: beats * 4, n: 60, v: 1 }];
      return c;
    };
    const lp = st.leadPart;
    const hookHash = sampleOf(lp, st.hook * 4, 33, 1), verseHash = st.verse == null ? null : sampleOf(lp, st.verse * 4, 33, 1);
    const voc = { vol: vol("lead_part", 0.82), rev: 0.22, dly: 0.14, pump: 0.25 };
    const cHook = hookHash ? sampler(`${PART_LABEL[lp]} hook`, hookHash, voc, 1) : null;
    const cVerse = verseHash ? sampler(`${PART_LABEL[lp]} verse`, verseHash, voc, 1) : null;
    const ins = {};
    for (const [which, bar] of [["hook", st.hook], ["verse", st.verse]]) {
      const n = bar == null ? 0 : leadBeats(bar), hash = n ? sampleOf(lp, bar * 4 - n, n, 0) : null;
      if (hash) ins[which] = leadIn(`${PART_LABEL[lp]} ${which} lead-in`, hash, voc, n);
    }
    each("lead_part", (i, s, v) => {
      const verse = v === 2 && cVerse, c = verse ? cVerse : cHook;
      if (!c) return;
      place(c, i);
      // Only where the part comes in from nothing: over the end of another sung section it would be two voices at once.
      const li = ins[verse ? "verse" : "hook"];
      if (li && i > 0 && !(st.grid.lead_part || [])[i - 1]) P.place(p, li, START[i] - 1, 1);
    });
    for (const part of st.own) {
      const hash = sampleOf(part, st.hook * 4, 32, 0);
      if (!hash) continue;
      const c = sampler(ownName(part), hash, { vol: vol(`own_${part}`, 0.6), pump: part === "drums" ? 0 : 0.4 });
      each(`own_${part}`, (i) => place(c, i));
    }

    const drums = P.addTrack(p, { name: "Drums", kind: "drums", mix: { vol: vol("drums", 0.8) }, pads: [
      { name: "Kick", sound: G.kick, mix: { vol: hard || st.genre === "big_room" ? 0.78 : 0.92, sc: true } },
      { name: "Clap", sound: kit.clap, mix: { vol: 0.7 } }, { name: "Hat", sound: "hat_closed", mix: { vol: 0.5, pan: 0.12 } },
      { name: "Open Hat", sound: "hat_open", mix: { vol: 0.5, pan: -0.1 } }, { name: "Perc", sound: kit.perc, mix: { vol: 0.55, pan: -0.25 } },
      { name: kit.extra === "ride" ? "Ride" : "Shaker", sound: kit.extra, mix: { vol: 0.42, pan: 0.25 } }] });
    const bass = P.addTrack(p, { name: "Bass", kind: "synth", preset: G.bass, mix: { vol: vol("bass", 0.7), pump: hard ? 0.5 : 0.8 } });
    const stab = P.addTrack(p, { name: "Chords", kind: "synth", preset: G.stab, mix: { vol: vol("chords", hard ? 0.7 : 0.5), pump: 0.6, rev: 0.24, dly: 0.12 } });
    const lead = P.addTrack(p, { name: "Lead", kind: "synth", preset: G.lead, mix: { vol: vol("lead", hard ? 0.6 : 0.44), pump: 0.45, rev: 0.28, dly: 0.2 } });
    const pad = P.addTrack(p, { name: "Pad", kind: "synth", preset: "pad", mix: { vol: vol("pad", 0.42), pump: 0.5, rev: 0.5 } });
    const fx = P.addTrack(p, { name: "FX", kind: "drums", mix: { vol: vol("fx", 0.6), rev: 0.2 }, pads: [
      { name: "Snare Roll", sound: "snare_rave", mix: { vol: 0.75 } }, { name: "Riser", sound: "riser", mix: { vol: 0.65 } },
      { name: "Crash", sound: "crash", mix: { vol: 0.6 } }, { name: "Impact", sound: "impact", mix: { vol: 0.85 } }] });
    const [kick, clap, hat, ohat, perc, extra] = drums.pads;
    const [roll, riser, crash, impact] = fx.pads;
    const progs = M.PROGS[st.genre] || M.PROGS.future_rave;
    const prog = progs[st.prog % progs.length];
    const setDrums = (c, R) => {
      const map = { kick, clap, hat, ohat, perc, ride: extra, shaker: extra };
      for (const role in R) {
        const pd = map[role];
        if (!pd || ((role === "ride" || role === "shaker") && pd.sound !== role) || !R[role].some((v) => v > 0)) continue;
        c.steps[pd.id] = R[role].slice();
      }
    };
    const hits = (c, pd, at, v = 0.9) => { const a = c.steps[pd.id] || (c.steps[pd.id] = Array(c.len).fill(0)); for (const s of at) a[s] = v; };
    const dg = like.drums || st.genre, bg = like.bass || st.genre;

    const dR = M.rand(st.seed.drums);
    const dIntro = P.addClip(p, drums, "Intro beat"); setDrums(dIntro, M.drums(dg, 4, dR, "intro"));
    const dMain = P.addClip(p, drums, "Main beat"); setDrums(dMain, M.drums(dg, 4, dR, "drop"));
    const dBreak = P.addClip(p, drums, "Break beat"); setDrums(dBreak, M.drums(dg, 4, dR, "break"));
    const dBuild = P.addClip(p, drums, "Build beat", 8);
    hits(dBuild, kick, Array.from({ length: 16 }, (_, i) => i * 4));
    dBuild.steps[hat.id] = Array.from({ length: 128 }, (_, i) => (i % 4 === 2 ? 0.5 + (i / 128) * 0.4 : 0));
    each("drums", (i, s) => { const c = s[2] === "drop" ? dMain : s[2] === "build" ? dBuild : s[2] === "break" ? dBreak : dIntro; place(c, i); });

    const bClip = P.addClip(p, bass, "Bass");
    bClip.notes = M.bass(bg, 4, M.rand(st.seed.bass), p.key, p.scale, prog);
    each("bass", (i) => place(bClip, i));

    const sClip = P.addClip(p, stab, "Chords");
    if (st.genre === "trance") {
      // Gated supersaw: the chord chopped on every off-beat eighth.
      const cR = M.rand(st.seed.chords), type = cR() < 0.5 ? "triad" : "seventh", gate = cR() < 0.5 ? [2, 6, 10, 14] : [0, 3, 6, 10, 12];
      for (let b = 0; b < 4; b++) for (const s of gate) for (const n of M.voice(M.chord(prog[b % prog.length], p.key, p.scale, 4, type), 66)) sClip.notes.push({ s: b * 16 + s, l: 1.7, n, v: 0.85 });
    } else sClip.notes = M.chords(st.genre, 4, M.rand(st.seed.chords), p.key, p.scale, prog, "stab");
    each("chords", (i) => place(sClip, i));

    const lClip = P.addClip(p, lead, "Lead");
    if (st.genre === "trance") {
      // An arpeggio through each bar's chord, up and back.
      const lR = M.rand(st.seed.lead), shape = [[0, 1, 2, 3, 2, 1], [0, 2, 1, 3, 2, 1], [3, 2, 1, 0, 1, 2]][Math.floor(lR() * 3)];
      for (let b = 0; b < 4; b++) {
        const ch = M.chord(prog[b % prog.length], p.key, p.scale, 5, "triad"); ch.push(ch[0] + 12);
        for (let s = 0; s < 16; s++) lClip.notes.push({ s: b * 16 + s, l: 0.8, n: ch[shape[s % shape.length]], v: s % 4 === 0 ? 0.9 : 0.7 });
      }
    } else lClip.notes = M.lead(st.genre, 4, M.rand(st.seed.lead), p.key, p.scale, prog);
    each("lead", (i) => place(lClip, i));

    const pClip = P.addClip(p, pad, "Pad");
    pClip.notes = M.chords(st.genre, 4, M.rand(st.seed.chords + 1), p.key, p.scale, prog, "pad");
    each("pad", (i) => place(pClip, i));

    const fBuild = P.addClip(p, fx, "Build up", 8); fBuild.notes[roll.id] = M.roll(8); hits(fBuild, riser, [0]);
    const fHit = P.addClip(p, fx, "Hit", 1, { loop: false }); hits(fHit, impact, [0], 1); hits(fHit, crash, [0]);
    const fCrash = P.addClip(p, fx, "Crash", 1, { loop: false }); hits(fCrash, crash, [0]);
    each("fx", (i, s) => (s[2] === "build" ? place(fBuild, i) : place(s[2] === "drop" ? fHit : fCrash, i, 1)));

    p.arr.markers = SECT.map((s, i) => ({ b: START[i], name: s[0] }));
    return p;
  };

  // ---------------------------------------------------------------- the guide
  const rows = () => [["lead_part", `${PART_LABEL[st.leadPart]}`, st.leadPart], ...st.own.map((k) => [`own_${k}`, ownName(k), k]), ...NEW_ROWS];
  const has = (key, i) => !!(st.grid[key] && st.grid[key][i]);
  const sectName = (i) => (SECT.filter((s) => s[0] === SECT[i][0]).length > 1 ? `${SECT[i][0]} ${SECT.slice(0, i + 1).filter((s) => s[0] === SECT[i][0]).length}` : SECT[i][0]);
  const barTime = (bar) => fmt(scan.grid + bar * 240 / st.songBpm);

  const found = () => {
    const out = [];
    const r = stretch();
    out.push(`The song is ${Math.round(scan.songBpm0 * 10) / 10} BPM${st.songBpm !== scan.songBpm0 ? `, counted here as ${Math.round(st.songBpm * 10) / 10}` : ""}, in ${scan.key || "an unknown key"}${scan.camelot ? ` (${scan.camelot})` : ""}.`);
    out.push(`This remix is ${M.GENRES[st.genre].name} at ${st.bpm} BPM, so the song's audio plays ${Math.abs(r - 1) < 0.005 ? "at its own speed" : `${Math.abs((r - 1) * 100).toFixed(0)}% ${r > 1 ? "faster" : "slower"}`}, at its own pitch.`);
    out.push(`The new bass, chords and lead are written in ${st.key} minor${scan.key && !/m$/.test(scan.key) ? `, which has the same notes as the song's ${scan.key} major` : ""}.`);
    out.push(st.leadPart === "vocals" ? `The strongest 8 bars of vocals start at ${barTime(st.hook)}. They are the hook.` : `There are no real vocals in this song, so its ${PART_LABEL[st.leadPart].toLowerCase()} part carries the remix. The strongest 8 bars start at ${barTime(st.hook)}.`);
    if (st.verse != null) out.push(`A second stretch at ${barTime(st.verse)} is used as the verse.`);
    const li = leadBeats(st.hook);
    if (li) out.push(`The hook's first word starts ${li === 1 ? "a beat" : `${li} beats`} before the bar. That lead-in is kept wherever the ${PART_LABEL[st.leadPart].toLowerCase()} come in.`);
    if (scan.drift > 25) out.push(`The song's tempo is not steady (its beat strays about ${Math.round(scan.drift)} ms from an even count), so its audio may not sit exactly on the new drums all the way through a section.`);
    out.push(`${TOTAL} bars: ${fmt(TOTAL * 240 / st.bpm)} long.`);
    return out;
  };

  // What usually doesn't work, each with what to do about it.
  const tips = () => {
    const out = [];
    const tip = (kind, text, label, run) => out.push({ kind, text, label, run });
    const set = (key, i, v) => () => { st.grid[key][i] = v; changed(); };
    const r = stretch();
    if (r > 1.25 || r < 0.8) {
      const better = clamp(Math.round(st.songBpm * (r > 1 ? 1.15 : 0.9)), 60, 200);
      tip("warn", `The song is being ${r > 1 ? "sped up" : "slowed down"} a lot (${Math.abs((r - 1) * 100).toFixed(0)}%). The vocals will sound rushed or dragged.`, `Set the tempo to ${better} BPM`, () => { st.bpm = better; retime(); });
    } else if (r > 1.12 || r < 0.9) tip("tip", `The song is ${r > 1 ? "sped up" : "slowed down"} ${Math.abs((r - 1) * 100).toFixed(0)}%. That usually still sounds natural, but listen to the vocals.`);
    const sh = shift();
    if (sh) tip(Math.abs(sh) > 3 ? "warn" : "tip", `The key is not the song's own, so the vocals and the song's parts are moved ${Math.abs(sh)} semitone${Math.abs(sh) === 1 ? "" : "s"} ${sh > 0 ? "up" : "down"} to match.${Math.abs(sh) > 3 ? " That far sounds unnatural." : ""}`, `Go back to the song's key (${keyOf(scan.key)} minor)`, () => { st.key = keyOf(scan.key); changed(); });
    if (midLine(st.hook)) {
      const better = [st.hook - 1, st.hook + 1, st.hook - 2, st.hook + 2].find((b) => b >= 0 && b + 8 <= scan.bars && !midLine(b) && (scan.acts[st.leadPart] || [])[b] > 0.2);
      tip("tip", "The hook starts in the middle of a sung line, so its first word is cut. Drag the Hook box on the strip above the grid to where a line begins.", better == null ? null : `Start the hook ${Math.abs(better - st.hook) === 1 ? "one bar" : "two bars"} ${better < st.hook ? "earlier" : "later"}`, better == null ? null : () => setHook(better));
    }
    if (!scan.key) tip("warn", "The song's key couldn't be found, so the new parts are in A minor. If they clash with the vocals, try other keys in the Key box.");
    SECT.forEach((s, i) => {
      const n = sectName(i);
      if (s[2] === "drop") {
        if (!has("drums", i)) tip("warn", `${n} has no drums. A drop needs its kick.`, "Add the drums", set("drums", i, 1));
        if (!has("bass", i)) tip("warn", `${n} has no bass, so it will feel thin.`, "Add the bass", set("bass", i, 1));
        if (has("lead_part", i) && has("lead", i) && st.leadPart === "vocals" && i === SECT.findIndex((x) => x[2] === "drop")) tip("tip", `In ${n} the lead synth and the vocals play together and can fight for attention.`, "Leave the lead for the second drop", set("lead", i, 0));
        if (!has("lead_part", i) && !has("lead", i) && !has("chords", i)) tip("tip", `${n} is only drums and bass. Give it a hook.`, "Add the hook", set("lead_part", i, 1));
        if (has("pad", i) && has("chords", i)) tip("tip", `${n} has the pad and the chords together, which muddies a drop.`, "Take the pad out", set("pad", i, 0));
      }
      if (s[2] === "break") {
        if (has("drums", i) && has("bass", i)) tip("tip", `${n} still has the bass and the beat. A breakdown lands harder when they drop out.`, "Take the bass out", set("bass", i, 0));
        if (!has("lead_part", i) && !has("pad", i) && !has("lead", i)) tip("tip", `${n} is empty.`, "Add the pad", set("pad", i, 1));
      }
      if (s[2] === "build" && !has("fx", i)) tip("tip", `${n} has no riser, so the drop won't be announced.`, "Add the riser", set("fx", i, 1));
      for (const k of st.own) if (k === "drums" && has("own_drums", i) && has("drums", i)) tip("warn", `In ${n} the song's own drums play over the new drums. Two kicks rarely line up cleanly.`, "Take the song's drums out", set("own_drums", i, 0));
      for (const k of st.own) if (k === "bass" && has("own_bass", i) && has("bass", i)) tip("warn", `In ${n} the song's own bass plays with the new bass. They will clash.`, "Take the song's bass out", set("own_bass", i, 0));
    });
    if (!SECT.some((s, i) => has("lead_part", i))) tip("warn", `The song's ${PART_LABEL[st.leadPart].toLowerCase()} aren't used anywhere, so nothing of the song is left in the remix.`, "Put the hook in the drops", () => { SECT.forEach((x, i) => { if (x[2] === "drop") st.grid.lead_part[i] = 1; }); if (!SECT.some((x) => x[2] === "drop")) st.grid.lead_part[0] = 1; changed(); });
    const last = SECT.length - 1;
    if (!has("drums", 0) && !has("drums", last)) tip("tip", "The first and last sections have no beat. DJs need a few bars of drums at each end to mix in and out.", "Add drums to both", () => { st.grid.drums[0] = 1; st.grid.drums[last] = 1; changed(); });
    if (!SECT.some((x) => x[2] === "drop")) tip("warn", "There is no drop. A club track is built around one.", "Add a drop", () => addSection(Math.max(0, SECT.length - 2), "drop"));
    if (!out.some((t) => t.kind === "warn")) out.unshift({ kind: "good", text: out.length ? "Nothing here will break the track. The rest is taste." : "This arrangement follows the usual shape of the style. Change anything you like." });
    return out;
  };

  // ---------------------------------------------------------------- drawing
  const paintGuide = () => {
    $("rxFound").replaceChildren(...found().map((t) => h("li", { text: t })));
    $("rxTips").replaceChildren(...tips().map((t) => h("li", { class: t.kind }, [h("span", { text: t.text }), t.label ? h("button", { type: "button", class: "btn small", text: t.label, onclick: t.run }) : null])));
    $("rxNextHook").disabled = hooks.length < 2;
  };
  const cellText = (key, v) => (key !== "lead_part" ? "On" : v === 2 ? "Verse" : "Hook");
  // Each section is as wide as it is long, so the grid reads as a timeline.
  const widths = () => {
    const wrap = $("rxGrid").parentElement, small = wrap.clientWidth < 700;
    const name = small ? 96 : 118, vol = small ? 54 : 76, gap = 3;
    const room = Math.max(SECT.length * 44, wrap.clientWidth - name - vol - gap * (SECT.length + 3) - 2);
    return { name, vol, cols: SECT.map((x) => Math.max(40, Math.floor((room * x[1]) / TOTAL))) };
  };
  // A small outline of what a lead cell plays.
  const mini = (bar, bars) => {
    const f = (scan.fine || {})[st.leadPart];
    if (!f || bar == null) return null;
    const cv = h("canvas", { class: "rxmini", width: "160", height: "28" });
    const g = cv.getContext("2d"), n = Math.min(bars, 8) * 16, reps = bars / Math.min(bars, 8);
    g.fillStyle = "rgba(0,0,0,.38)";
    for (let x = 0; x < 160; x++) { const k = Math.floor(((x / 160) * reps) % 1 * n), v = f[(bar + 2) * 16 + k] || 0; const y = Math.max(0.5, Math.sqrt(v) * 12); g.fillRect(x, 14 - y, 1, y * 2); }
    return cv;
  };
  const paintGrid = () => {
    const head = h("tr", {}, [h("th"), h("th"), ...SECT.map((s, i) => h("th", { "data-s": i }, [h("button", { type: "button", class: "sec", title: `Play from ${sectName(i)}. Right-click to change this section.`, onclick: () => playFrom(i), oncontextmenu: (e) => { e.preventDefault(); sectionMenu(i, e.currentTarget); } }, [h("span", { text: s[0] }), h("small", { text: `${s[1]} bars` })]),
      h("button", { type: "button", class: "more", title: `Change ${sectName(i)}: its length, its kind, copy it, remove it or add a section after it`, "aria-label": `Change ${sectName(i)}`, text: "Edit", onclick: (e) => sectionMenu(i, e.currentTarget) })]))]);
    const body = [];
    rows().forEach(([key, label, colour], n) => {
      if (key === "drums") body.push(h("tr", { class: "sep" }, [h("td", { colspan: SECT.length + 2 })]));
      body.push(h("tr", { style: `--c: var(--st-${colour})`, "data-row": key }, [
        h("th", { title: label }, [h("i"), h("span", { text: label })]),
        h("td", { class: "vol" }, [h("input", { type: "range", min: "0", max: "150", value: String(Math.round((st.vol[key] == null ? 1 : st.vol[key]) * 100)), title: `${label} volume. Double-click to reset.`, "aria-label": `${label} volume`,
          onchange: (e) => { st.vol[key] = Number(e.target.value) / 100; changed(); }, ondblclick: () => { st.vol[key] = 1; changed(); } })]),
        ...SECT.map((s, i) => {
          const v = (st.grid[key] || [])[i] || 0;
          return h("td", { class: "cell" }, [h("button", { type: "button", "aria-pressed": String(!!v), "aria-label": `${label} in ${sectName(i)}: ${v ? cellText(key, v) : "off"}`,
            onclick: () => { const g = st.grid[key] || (st.grid[key] = SECT.map(() => 0)); g[i] = key === "lead_part" && st.verse != null ? (v + 1) % 3 : v ? 0 : 1; changed(); } }, [key === "lead_part" && v ? mini(v === 2 && st.verse != null ? st.verse : st.hook, s[1]) : null, h("span", { text: cellText(key, v || 1) })])]);
        }),
      ]));
    });
    const w = widths();
    $("rxGrid").style.width = `${w.name + w.vol + w.cols.reduce((a, b) => a + b, 0) + 3 * (SECT.length + 3)}px`;
    $("rxGrid").replaceChildren(h("colgroup", {}, [h("col", { style: `width:${w.name}px` }), h("col", { style: `width:${w.vol}px` }), ...w.cols.map((c) => h("col", { style: `width:${c}px` }))]), h("thead", {}, [head]), h("tbody", {}, body));
    paintRuler(); paintStrip();
  };
  // Where a bar is across the grid, in pixels from the left of the scrolling area, and back.
  const boxes = () => [...$("rxGrid").querySelectorAll("thead th[data-s]")].map((th) => { const r = th.getBoundingClientRect(), o = $("rxGrid").getBoundingClientRect(); return [r.left - o.left, r.width]; });
  const barX = (bar, bx = boxes()) => { let i = START.findIndex((b, k) => k < SECT.length && bar < START[k + 1]); if (i < 0) i = SECT.length - 1; return bx[i] ? bx[i][0] + ((bar - START[i]) / SECT[i][1]) * bx[i][1] : 0; };
  const xBar = (x, bx = boxes()) => { for (let i = 0; i < bx.length; i++) if (x < bx[i][0] + bx[i][1] + 3 || i === bx.length - 1) return clamp(START[i] + ((x - bx[i][0]) / bx[i][1]) * SECT[i][1], START[i], START[i + 1] - 0.001); return 0; };
  function paintRuler() {
    const cv = $("rxRuler"), W = $("rxGrid").offsetWidth, d = window.devicePixelRatio || 1;
    cv.width = Math.round(W * d); cv.height = Math.round(20 * d); cv.style.width = `${W}px`;
    const g = cv.getContext("2d"); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, W, 20);
    const bx = boxes(); if (!bx.length) return;
    const ink = A.css("--muted"), line = A.css("--line");
    g.font = "11px Inter, sans-serif";
    const every = bx[0][1] / SECT[0][1] >= 26 ? 1 : bx[0][1] / SECT[0][1] >= 13 ? 2 : 4;
    for (let b = 0; b < TOTAL; b++) {
      const x = Math.round(barX(b, bx)), major = b % every === 0;
      g.fillStyle = line; g.fillRect(x, major ? 8 : 14, 1, major ? 12 : 6);
      if (major) { g.fillStyle = ink; g.fillText(String(b + 1), x + 3, 10); }
    }
  }
  const paintPlayhead = (bar) => { const ph = $("rxPlayhead"); ph.hidden = bar == null; if (bar != null) ph.style.transform = `translateX(${barX(bar)}px)`; };

  // ---------------------------------------------------------------- the hook strip
  // The whole of the lead part with the hook and the verse marked on it. Drag a box to choose other bars.
  let sdrag = null;
  const stripGeo = () => { const cv = $("rxStrip"), W = cv.clientWidth || 600; return { cv, W, per: W / Math.max(8, scan.bars) }; };
  function paintStrip() {
    if (!scan || !st) return;
    const { cv, W, per } = stripGeo(), H = 54, d = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(W * d)) { cv.width = Math.round(W * d); cv.height = Math.round(H * d); }
    const g = cv.getContext("2d"); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, W, H);
    const f = (scan.fine || {})[st.leadPart] || [];
    const col = A.css(`--st-${st.leadPart}`) || A.css("--accent");
    g.fillStyle = A.css("--line");
    for (let b = 0; b <= scan.bars; b += 8) g.fillRect(Math.round(b * per), 0, 1, H);
    g.fillStyle = col; g.globalAlpha = 0.8;
    for (let x = 0; x < W; x++) {
      const a = Math.floor((x / per) * 16) + 32, b = Math.max(a + 1, Math.floor(((x + 1) / per) * 16) + 32);
      let m = 0; for (let k = a; k < b && k < f.length; k++) if (f[k] > m) m = f[k];
      const y = Math.max(0.5, Math.sqrt(m) * (H / 2 - 9)); g.fillRect(x, H / 2 + 4 - y, 1, y * 2);
    }
    g.globalAlpha = 1;
    // The guide's own picks.
    g.fillStyle = A.css("--muted"); for (const k of hooks) g.fillRect(Math.round(k.bar * per), 0, 2, 5);
    const box = (bar, label, strong) => {
      if (bar == null) return;
      const x = bar * per, w = 8 * per;
      g.globalAlpha = strong ? 0.28 : 0.14; g.fillStyle = A.css("--ink"); g.fillRect(x, 0, w, H); g.globalAlpha = 1;
      g.strokeStyle = strong ? A.css("--playhead") : A.css("--ink"); g.lineWidth = strong ? 2 : 1; g.strokeRect(x + 1, 1, w - 2, H - 2);
      g.fillStyle = A.css("--ink"); g.font = "700 11px Inter, sans-serif"; g.fillText(label, x + 5, 13);
    };
    box(sdrag && sdrag.what === "verse" ? sdrag.bar : st.verse, "Verse", false);
    box(sdrag && sdrag.what === "hook" ? sdrag.bar : st.hook, "Hook", true);
  }
  const verseFor = () => { const v = hooks.find((x) => Math.abs(x.bar - st.hook) >= 8 && x.score >= hooks[0].score * 0.4); return v ? v.bar : null; };
  function setHook(bar, verse) {
    st.hook = clamp(Math.round(bar), 0, Math.max(0, scan.bars - 8)); st.hookOwn = true;
    if (verse !== undefined) { st.verse = verse; st.verseOwn = verse != null; }
    else if (!st.verseOwn || (st.verse != null && Math.abs(st.verse - st.hook) < 8)) { st.verse = verseFor(); st.verseOwn = false; }
    if (st.verse == null) st.grid.lead_part = st.grid.lead_part.map((x) => (x === 2 ? 1 : x));
    changed();
  }
  $("rxStrip").addEventListener("pointerdown", (e) => {
    if (!scan || !st || e.button !== 0) return;
    const { per } = stripGeo(), bar = (e.clientX - e.currentTarget.getBoundingClientRect().left) / per;
    const inside = (b) => b != null && bar >= b && bar < b + 8;
    const what = inside(st.hook) ? "hook" : inside(st.verse) ? "verse" : null;
    if (!what) return;
    sdrag = { what, from: bar, start: what === "hook" ? st.hook : st.verse, bar: what === "hook" ? st.hook : st.verse, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  });
  $("rxStrip").addEventListener("pointermove", (e) => {
    const { per } = stripGeo(), bar = (e.clientX - e.currentTarget.getBoundingClientRect().left) / per;
    if (!sdrag) { const on = (b) => b != null && bar >= b && bar < b + 8; e.currentTarget.style.cursor = st && (on(st.hook) || on(st.verse)) ? "grab" : "default"; return; }
    const nb = clamp(Math.round(sdrag.start + bar - sdrag.from), 0, Math.max(0, scan.bars - 8));
    if (nb !== sdrag.bar) { sdrag.bar = nb; sdrag.moved = true; paintStrip(); $("rxStripSay").textContent = `${sdrag.what === "hook" ? "Hook" : "Verse"}: 8 bars from ${barTime(nb)}`; }
  });
  const stripUp = () => {
    if (!sdrag) return;
    const d = sdrag; sdrag = null;
    $("rxStripSay").textContent = "";
    if (!d.moved) { paintStrip(); return; }
    if (d.what === "hook") setHook(d.bar); else setHook(st.hook, d.bar);
  };
  $("rxStrip").addEventListener("pointerup", stripUp);
  $("rxStrip").addEventListener("pointercancel", stripUp);
  $("rxStrip").addEventListener("dblclick", (e) => { if (!scan || !st) return; const { per } = stripGeo(); setHook(Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left) / per)); });

  // ---------------------------------------------------------------- lead-ins
  // How many beats before a bar line the singing starts (0: it starts on the bar, or is already under way).
  const sixteenths = (bar) => { const f = (scan && scan.fine || {})[st.leadPart]; if (!f) return 0; let n = 0; for (let k = (bar + 2) * 16 - 1; k >= 0 && n < 12 && f[k] >= 0.08; k--) n++; return n; };
  const leadBeats = (bar) => { const n = bar == null ? 0 : sixteenths(bar); return n > 0 && n <= 8 && bar * 4 - Math.ceil(n / 4) >= -Math.floor(scan.grid * st.songBpm / 60) ? Math.ceil(n / 4) : 0; };
  // The line is already being sung when the bar starts, from more than two beats back.
  const midLine = (bar) => sixteenths(bar) > 8;

  // ---------------------------------------------------------------- sections
  function closeMenu() { $("rxMenu").hidden = true; menuFor = -1; }
  const fitGrid = () => { SECT = st.sect; count(); for (const k in st.grid) st.grid[k] = SECT.map((_, i) => Number(st.grid[k][i]) || 0); };
  const edited = (say) => { fitGrid(); closeMenu(); if (say) toast(say); changed(); };
  function addSection(after, kind) {
    if (SECT.length >= 16) { toast("Sixteen sections is the most a remix can have.", true); return; }
    const dropNo = SECT.slice(0, after + 1).filter((x) => x[2] === "drop").length + 1, c = column(kind, dropNo);
    st.sect.splice(after + 1, 0, [KIND[kind], kind === "drop" ? 16 : 8, kind]);
    for (const k in st.grid) st.grid[k].splice(after + 1, 0, c[k] == null ? 0 : c[k]);
    if (st.verse == null) st.grid.lead_part = st.grid.lead_part.map((x) => (x === 2 ? 1 : x));
    edited(`${KIND[kind]} added.`);
  }
  function sectionMenu(i, anchor) {
    if (menuFor === i) { closeMenu(); return; }
    const s = SECT[i], items = [];
    const add = (text, run, off, on) => items.push(h("button", { type: "button", role: "menuitem", text, disabled: off ? "" : null, "aria-checked": on ? "true" : null, onclick: run }));
    const head = (text) => items.push(h("span", { class: "mh", text }));
    add("Play from here", () => { closeMenu(); playFrom(i); });
    head("Length");
    for (const n of LENGTHS) add(`${n} bars`, () => { s[1] = n; edited(); }, false, s[1] === n);
    head("Kind");
    for (const k in KIND) add(KIND[k], () => { const dropNo = SECT.slice(0, i).filter((x) => x[2] === "drop").length + 1, c = column(k, dropNo); s[2] = k; s[0] = KIND[k]; for (const row in c) if (st.grid[row]) st.grid[row][i] = c[row]; if (st.verse == null) st.grid.lead_part = st.grid.lead_part.map((x) => (x === 2 ? 1 : x)); edited(); }, false, s[2] === k);
    head("Section");
    add("Copy it", () => { if (SECT.length >= 16) { toast("Sixteen sections is the most a remix can have.", true); return; } st.sect.splice(i + 1, 0, [...s]); for (const k in st.grid) st.grid[k].splice(i + 1, 0, st.grid[k][i]); edited(); });
    add("Move it earlier", () => { for (const a of [st.sect, ...Object.values(st.grid)]) { const x = a[i]; a[i] = a[i - 1]; a[i - 1] = x; } edited(); }, i === 0);
    add("Move it later", () => { for (const a of [st.sect, ...Object.values(st.grid)]) { const x = a[i]; a[i] = a[i + 1]; a[i + 1] = x; } edited(); }, i === SECT.length - 1);
    add("Remove it", () => { st.sect.splice(i, 1); for (const k in st.grid) st.grid[k].splice(i, 1); edited(); }, SECT.length <= 2);
    head("Add after it");
    for (const k in KIND) add(KIND[k], () => addSection(i, k));
    const m = $("rxMenu"), host = m.parentElement.getBoundingClientRect(), r = anchor.getBoundingClientRect();
    m.replaceChildren(...items);
    m.hidden = false; menuFor = i;
    m.style.left = `${clamp(r.left - host.left, 0, Math.max(0, host.width - m.offsetWidth - 2))}px`;
    m.style.top = `${clamp(r.bottom - host.top + 2, 0, Math.max(0, host.height - m.offsetHeight - 2))}px`;
  }
  document.addEventListener("pointerdown", (e) => { if (!$("rxMenu").hidden && !e.target.closest("#rxMenu, #rxGrid thead .more")) closeMenu(); });
  const paintHead = () => {
    $("rxStyle").value = st.genre;
    $("rxBpm").value = String(st.bpm);
    $("rxKey").value = st.key;
    $("rxTime").textContent = `${fmt(posSecs())} / ${fmt(TOTAL * 240 / st.bpm)}`;
  };
  const paint = () => { paintHead(); paintGrid(); paintGuide(); };

  // ---------------------------------------------------------------- playing
  const posSecs = () => { const s = engine && engine.playing ? engine.position() : null; return s == null ? 0 : (s / 16) * 240 / st.bpm; };
  const frame = () => {
    if (!engine || !engine.playing) return;
    const step = engine.position() || 0;
    if (step >= TOTAL * 16 && !engine.tr.loop) { stop(); return; }
    const bar = step / 16;
    const i = Math.max(0, START.findIndex((b, k) => k < SECT.length && bar >= b && bar < START[k + 1]));
    for (const th of $("rxGrid").querySelectorAll("thead th[data-s]")) th.classList.toggle("now", Number(th.dataset.s) === i);
    paintPlayhead(bar);
    if ($("rxLoop").getAttribute("aria-pressed") === "true" && (!engine.tr.loop || engine.tr.loop[0] !== START[i] * 16)) engine.setLoop([START[i] * 16, START[i + 1] * 16]);
    $("rxTime").textContent = `${fmt(posSecs())} / ${fmt(TOTAL * 240 / st.bpm)}`;
    raf = requestAnimationFrame(frame);
  };
  function stop() { want = false; halt(); }
  function halt() {
    plays++;
    if (engine) engine.stop();
    cancelAnimationFrame(raf);
    $("rxPlay").textContent = "Play";
    for (const th of $("rxGrid").querySelectorAll("thead th.now")) th.classList.remove("now");
    paintPlayhead(null);
    if (st) $("rxTime").textContent = `0:00 / ${fmt(TOTAL * 240 / st.bpm)}`;
  }
  // From the start of section i, or from any bar inside it.
  async function playFrom(i, bar = START[i]) {
    if (!project || $("rxPlay").disabled) return;
    halt();
    const my = opens, mine = ++plays, was = project;
    want = true; wantAt = i;
    $("rxPlay").textContent = "Stop";
    await engine.prepare(project);
    // Stopped or closed while the sounds were loading: nothing starts playing behind the user's back.
    // Rebuilt meanwhile: the rebuild starts it itself.
    if (mine !== plays || my !== opens || was !== project || !want || $("remix").hidden) return;
    const loop = $("rxLoop").getAttribute("aria-pressed") === "true" ? [START[i] * 16, START[i + 1] * 16] : null;
    await engine.play({ arr: true, from: Math.round(bar) * 16, loop });
    if (mine !== plays) { engine.stop(); return; }
    raf = requestAnimationFrame(frame);
  }
  $("rxRuler").addEventListener("pointerdown", (e) => {
    if (!st || e.button !== 0) return;
    const bar = Math.floor(xBar(e.clientX - $("rxGrid").getBoundingClientRect().left));
    const i = Math.max(0, START.findIndex((b, k) => k < SECT.length && bar >= b && bar < START[k + 1]));
    playFrom(i, bar);
  });
  let lastW = 0;
  new ResizeObserver(() => { const w = $("rxGrid").parentElement.clientWidth; if (w === lastW) return; lastW = w; if (st && !$("remix").hidden && $("rxGrid").firstChild) paintGrid(); }).observe($("rxGrid").parentElement);
  const nowSection = () => { const step = engine && engine.playing ? engine.position() || 0 : 0; return Math.max(0, START.findIndex((b, k) => k < SECT.length && step / 16 >= b && step / 16 < START[k + 1])); };

  // ---------------------------------------------------------------- changes
  // The chunks of the song the remix uses, cut and fitted to the tempo by the app.
  // How far the song's own parts must move to sit in the chosen key (0 when the key is the song's own).
  const shift = () => {
    const own = keyOf(scan && scan.key);
    if (!own || !st) return 0;
    let d = (M.NOTES.indexOf(st.key) - M.NOTES.indexOf(own) + 12) % 12;
    if (d > 6) d -= 12;
    return d;
  };
  const sampleOf = (part, from, beats, tail) => samples[`${part}:${from}:${beats}:${tail}:${part === "drums" ? 0 : shift()}`];
  const chunks = async () => {
    // The lead part's 8 bars carry one more beat that dies away; each may have a lead-in of its own.
    const want = [];
    for (const bar of [st.hook, st.verse]) {
      if (bar == null) continue;
      want.push([st.leadPart, bar * 4, 33, 1]);
      const n = leadBeats(bar);
      if (n) want.push([st.leadPart, bar * 4 - n, n, 0]);
    }
    for (const k of st.own) want.push([k, st.hook * 4, 32, 0]);
    for (const [part, from, beats, tail] of want) {
      // Drums have no key; everything else follows the Key box.
      const semitones = part === "drums" ? 0 : shift();
      const key = `${part}:${from}:${beats}:${tail}:${semitones}`;
      if (samples[key]) continue;
      const r = await call("remix_clip", { id: job.id, part, from, beats, tail, songBpm: st.songBpm, bpm: st.bpm, semitones });
      samples[key] = r.hash;
    }
  };
  // After any change: rebuild, repaint, keep, and carry on playing from the same section.
  async function changed() {
    const token = ++building;
    const was = going() ? (engine.playing ? nowSection() : wantAt) : null;
    $("rxResult").hidden = true;
    paint();
    try {
      $("rxStatus").textContent = "Fitting the song to the tempo…";
      await chunks();
      if (token !== building) return;
      project = build();
      await engine.prepare(project);
      if (token !== building) return;
      $("rxStatus").textContent = "";
      $("rxPlay").disabled = $("rxSave").disabled = false;
      // Carry on only if it is still playing: Stop pressed during the rebuild stays stopped.
      if (was != null && going()) playFrom(was);
    } catch (e) { if (token === building) { $("rxStatus").textContent = ""; stop(); fail(e); } }
    keepSoon();
  }
  // Kept with the song a moment after the last change (and at once on the way out).
  const keepNow = () => { clearTimeout(keepTimer); if (job && st) call("remix_keep", { id: job.id, state: st }).catch(() => {}); };
  function keepSoon() { clearTimeout(keepTimer); keepTimer = setTimeout(keepNow, 600); }
  // A new tempo (or style) changes how the song's bars are counted, so it is listened to again.
  async function retime() {
    const eff = fold(scan.songBpm0, st.bpm);
    for (const k in samples) delete samples[k];
    if (Math.abs(eff - st.songBpm) > 0.01) {
      st.songBpm = eff;
      // The bars are counted differently now, so hand-picked bars no longer mean the same place.
      st.hookOwn = false; st.verseOwn = false;
      const my = opens;
      await listen(false);
      if (my !== opens) return;
    }
    changed();
  }
  const pickHooks = (keep) => {
    hooks = rank(scan.acts[st.leadPart] || []);
    if (!hooks.length) throw new Error("That song is too short to remix. It needs at least 8 bars.");
    const fits = (b) => Number.isInteger(b) && b >= 0 && b + 8 <= scan.bars;
    if (!keep || !(st.hookOwn ? fits(st.hook) : hooks.some((x) => x.bar === st.hook))) { st.hookAt = 0; st.hook = hooks[0].bar; st.hookOwn = false; }
    if (!(keep && st.verseOwn && fits(st.verse))) { st.verse = verseFor(); st.verseOwn = false; }
    if (st.verse == null) st.grid.lead_part = st.grid.lead_part.map((x) => (x === 2 ? 1 : x));
  };
  async function listen(keep) {
    const my = opens;
    const r = await call("remix_scan", { id: job.id, bpm: st.songBpm });
    if (my !== opens) return;
    scan = { ...scan, ...r, songBpm0: scan.songBpm0 };
    pickHooks(keep);
  }

  // ---------------------------------------------------------------- open and close
  async function open(id) {
    const j = A.jobs().find((x) => x.id === id && x.status === "done");
    if (!j) return;
    if (!j.stems.length) { toast("That song has no separate parts saved, so there is nothing to remix. Split it again with its parts ticked.", true, 8000); return; }
    // One page at a time: the Mashup (or an earlier Remix) is put away first.
    if (!$("mash").hidden && window.Mash) window.Mash.close(true);
    if (job) close(true);
    const my = ++opens;
    A.pauseMixer();
    job = j; st = null; scan = null; project = null; hooks = [];
    closeMenu();
    for (const k in samples) delete samples[k];
    if (!engine) engine = new FB.Engine(() => project);
    engine.samples.clear(); engine.sampleBufs.clear();
    $("list").closest(".songs").hidden = true; $("mixer").hidden = true; $("empty").hidden = true;
    $("remix").hidden = false;
    $("rxTitle").textContent = `Remix: ${j.title}`;
    $("rxPlay").disabled = $("rxSave").disabled = true;
    $("rxBusy").hidden = false; $("rxResult").hidden = true;
    $("rxFound").replaceChildren(); $("rxTips").replaceChildren(); $("rxGrid").replaceChildren();
    try {
      const first = await call("remix_scan", { id });
      if (my !== opens) return;
      scan = { ...first, songBpm0: first.bpm };
      const kept = first.kept && first.kept.v === 1 && M.GENRES[first.kept.genre] ? first.kept : null;
      st = kept || defaults("trance");
      adopt();
      st.key = (kept && M.NOTES.includes(kept.key) && kept.key) || keyOf(scan.key) || "A";
      // The vocals if the song has any worth the name; otherwise its melody.
      const loud = (k) => (scan.levels[k] || 0) > 0.012;
      const partKeys = scan.parts.map((x) => x.key);
      st.leadPart = partKeys.includes("vocals") && loud("vocals") ? "vocals" : ["other", "guitar", "piano", "bass", "drums", "vocals"].find((k) => partKeys.includes(k));
      st.own = partKeys.filter((k) => k !== st.leadPart && k !== "vocals");
      for (const k of st.own) { if (!st.grid[`own_${k}`]) st.grid[`own_${k}`] = SECT.map(() => 0); if (st.vol[`own_${k}`] == null) st.vol[`own_${k}`] = 1; }
      st.songBpm = fold(scan.songBpm0, st.bpm);
      if (Math.abs(st.songBpm - scan.bpm) > 0.01) await listen(!!kept); else pickHooks(!!kept);
      if (my !== opens) return;
      $("rxName").value = (kept && kept.name) || `${j.title} (${M.GENRES[st.genre].name} remix)`.slice(0, 90);
      $("rxBusy").hidden = true;
      await changed();
      if (my === opens) window.__rxReady = true;
    } catch (e) { if (my !== opens) return; $("rxBusy").hidden = true; fail(e); close(); }
  }
  // quiet: another page is opening straight away, so the song list and mixer stay as they are.
  function close(quiet) {
    try { stop(); } catch (e) {}
    keepNow();
    building++; opens++;
    $("remix").hidden = true;
    job = null; st = null; project = null;
    closeMenu();
    // The pieces of the song the remix was holding are let go.
    for (const k in samples) delete samples[k];
    if (engine) { engine.samples.clear(); engine.sampleBufs.clear(); }
    window.__rxReady = false;
    if (quiet === true) return;
    A.render();
    const id = A.openId();
    if (id && A.jobs().some((x) => x.id === id)) $("mixer").hidden = false;
  }

  // ---------------------------------------------------------------- controls
  $("rxStyle").replaceChildren(...STYLES.map((g) => h("option", { value: g, text: `${M.GENRES[g].name} (${M.GENRES[g].bpm} BPM)` })));
  $("rxKey").replaceChildren(...M.NOTES.map((n) => h("option", { value: n, text: `${n} minor` })));
  $("rxBack").addEventListener("click", () => close());
  $("rxStyle").addEventListener("change", (e) => {
    const name = $("rxName").value, old = `(${M.GENRES[st.genre].name} remix)`;
    st.genre = e.target.value; st.bpm = M.GENRES[st.genre].bpm; st.prog = 0;
    if (name.includes(old)) $("rxName").value = name.replace(old, `(${M.GENRES[st.genre].name} remix)`);
    retime().catch(fail);
  });
  // The tempo is taken a moment after typing stops, not only when the box is
  // left: leaving it by clicking a suggestion would redraw the suggestions
  // under the pointer and swallow that click.
  let bpmTimer = 0;
  const takeBpm = (strict) => {
    clearTimeout(bpmTimer);
    if (!st) return;
    const v = Math.round(Number($("rxBpm").value));
    if (v === st.bpm) return;
    if (!(v >= 60 && v <= 200)) { if (strict) { $("rxBpm").value = String(st.bpm); toast("The tempo can be from 60 to 200 BPM.", true); } return; }
    st.bpm = v; retime().catch(fail);
  };
  $("rxBpm").addEventListener("input", () => { clearTimeout(bpmTimer); bpmTimer = setTimeout(() => takeBpm(false), 700); });
  $("rxBpm").addEventListener("change", () => takeBpm(true));
  $("rxKey").addEventListener("change", (e) => { st.key = e.target.value; changed(); });
  $("rxName").addEventListener("input", (e) => { if (st) { st.name = e.target.value.trim(); keepSoon(); } });
  $("rxPlay").addEventListener("click", () => (going() ? stop() : playFrom(0)));
  $("rxLoop").addEventListener("click", () => {
    const on = $("rxLoop").getAttribute("aria-pressed") !== "true";
    $("rxLoop").setAttribute("aria-pressed", String(on));
    if (engine && engine.playing) { const i = nowSection(); engine.setLoop(on ? [START[i] * 16, START[i + 1] * 16] : null); }
  });
  document.querySelector(".rxideas").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-idea]");
    if (!b || !st) return;
    const k = b.dataset.idea;
    if (k === "hook") {
      st.hookAt = (st.hookAt + 1) % hooks.length; st.hook = hooks[st.hookAt].bar; st.hookOwn = false;
      st.verse = verseFor(); st.verseOwn = false;
      toast(`The hook now starts at ${barTime(st.hook)}.`);
    } else if (k === "reset") {
      const d = defaults(st.genre);
      Object.assign(st, { sect: d.sect, grid: { ...st.grid, ...d.grid }, vol: Object.fromEntries(Object.keys(st.vol).map((x) => [x, 1])), seed: d.seed, prog: 0 });
      SECT = st.sect; count();
      for (const o of st.own) st.grid[`own_${o}`] = SECT.map(() => 0);
      if (st.verse == null) st.grid.lead_part = st.grid.lead_part.map((x) => (x === 2 ? 1 : x));
    } else {
      st.seed[k] = (st.seed[k] || 1) + 1;
      if (k === "chords") st.prog = (st.prog + 1) % (M.PROGS[st.genre] || M.PROGS.future_rave).length;
    }
    changed();
  });
  $("rxSave").addEventListener("click", async () => {
    if (!project) return;
    const name = $("rxName").value.trim() || `${job.title} remix`;
    stop();
    $("rxSave").disabled = $("rxPlay").disabled = true;
    $("rxResult").hidden = true;
    try {
      const r = await engine.render(project, { sr: 48000, onProgress: (f) => { $("rxStatus").textContent = `Making the remix… ${Math.round(f * 100)}%`; } });
      $("rxStatus").textContent = "Saving…";
      const res = await fetch(`remix-out?name=${encodeURIComponent(name)}&bpm=${st.bpm}&key=${encodeURIComponent(`${st.key}m`)}`, { method: "POST", body: FB.dsp.wav([r.l, r.r], r.sr, 24) });
      const out = await res.json();
      if (!res.ok) throw new Error(out);
      $("rxResult").replaceChildren(h("span", { text: `Saved ${out.name} (${fmt(r.secs)}) in the Remixes folder. ` }), h("button", { type: "button", text: "Show the file", onclick: () => call("show_path", { path: out.path }).catch(fail) }));
      $("rxResult").hidden = false;
      window.__rxSaved = { ...out, secs: r.secs };
    } catch (e) { if (job) fail(e); } finally { $("rxStatus").textContent = ""; $("rxSave").disabled = $("rxPlay").disabled = false; }
  });
  $("remixBtn").addEventListener("click", () => {
    const done = A.jobs().filter((j) => j.status === "done" && j.stems.length);
    if (!done.length) { toast("Split a song first. The Remix is built from a song's parts.", true); return; }
    open((done.find((j) => j.id === A.openId()) || done[0]).id);
  });
  document.addEventListener("keydown", (e) => {
    if ($("remix").hidden || document.querySelector("dialog[open]") || e.ctrlKey || e.altKey) return;
    if (e.target.closest("input, select, button")) { if (e.key === "Escape") e.target.blur(); return; }
    if (e.key === "Escape") closeMenu();
    if (e.code === "Space" && !$("rxPlay").disabled) { e.preventDefault(); going() ? stop() : playFrom(0); }
  });

  // Four bars of a style's main beat at any tempo, as audio (with a second of ring-out after it).
  // The mixer's New beat uses it to stand in for a song's own drums.
  async function beatLoop(genre, seed, bpm, sr) {
    const P = FB.proj, G = M.GENRES[genre] || M.GENRES.trance, kit = KIT[genre] || KIT.future_rave, like = LIKE[genre] || {};
    const p = P.blank("New beat");
    Object.assign(p, { bpm, swing: G.swing, key: "A", scale: "minor", genre });
    const hard = genre === "hard_club" || genre === "hard_techno";
    const drums = P.addTrack(p, { name: "Drums", kind: "drums", mix: { vol: 0.8 }, pads: [
      { name: "Kick", sound: G.kick, mix: { vol: hard || genre === "big_room" ? 0.78 : 0.92 } },
      { name: "Clap", sound: kit.clap, mix: { vol: 0.7 } }, { name: "Hat", sound: "hat_closed", mix: { vol: 0.5, pan: 0.12 } },
      { name: "Open Hat", sound: "hat_open", mix: { vol: 0.5, pan: -0.1 } }, { name: "Perc", sound: kit.perc, mix: { vol: 0.55, pan: -0.25 } },
      { name: kit.extra === "ride" ? "Ride" : "Shaker", sound: kit.extra, mix: { vol: 0.42, pan: 0.25 } }] });
    const [kick, clap, hat, ohat, perc, extra] = drums.pads;
    const map = { kick, clap, hat, ohat, perc, ride: extra, shaker: extra };
    const c = P.addClip(p, drums, "Main beat");
    const R = M.drums(like.drums || genre, 4, M.rand(seed), "drop");
    for (const role in R) {
      const pd = map[role];
      if (!pd || ((role === "ride" || role === "shaker") && pd.sound !== role) || !R[role].some((v) => v > 0)) continue;
      c.steps[pd.id] = R[role].slice();
    }
    P.place(p, c, 0, 4);
    return new FB.Engine(() => p).render(p, { sr, tail: 1 });
  }
  window.Remix = { open, close, beatLoop, styles: () => STYLES.map((g) => [g, M.GENRES[g].name]) };
  // For the test suite.
  window.__rx = { shift, state: () => st, scan: () => scan, project: () => project, engine: () => engine, tips, found, hooks: () => hooks, samples, rank, keyOf, fold, leadBeats, midLine, setHook, barX, get SECT() { return SECT; }, get START() { return START; }, get TOTAL() { return TOTAL; } };
})();
