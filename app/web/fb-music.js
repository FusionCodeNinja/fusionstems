// Keys, scales and chords, plus the idea generators: drum grooves, basslines,
// chord progressions and lead hooks in the style of each genre.
"use strict";

FB.music = (() => {
  const NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const SCALES = {
    minor: { name: "Minor", iv: [0, 2, 3, 5, 7, 8, 10] },
    major: { name: "Major", iv: [0, 2, 4, 5, 7, 9, 11] },
    harmonic: { name: "Harmonic minor", iv: [0, 2, 3, 5, 7, 8, 11] },
    phrygian: { name: "Phrygian", iv: [0, 1, 3, 5, 7, 8, 10] },
    dorian: { name: "Dorian", iv: [0, 2, 3, 5, 7, 9, 10] },
  };
  const name = (m) => NOTES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  const keyIdx = (k) => Math.max(0, NOTES.indexOf(k));

  function inScale(m, key, scale) {
    const iv = (SCALES[scale] || SCALES.minor).iv;
    return iv.includes((((m - keyIdx(key)) % 12) + 12) % 12);
  }
  // The scale note at degree d (0 = root) in a given octave (C4 = 60 is octave 4).
  function degree(d, key, scale, oct) {
    const iv = (SCALES[scale] || SCALES.minor).iv;
    const o = Math.floor(d / 7), k = ((d % 7) + 7) % 7;
    return 12 * (oct + 1) + keyIdx(key) + iv[k] + 12 * o;
  }
  // Nearest in-scale note (for "snap to scale").
  function snap(m, key, scale) {
    for (let d = 0; d < 7; d++) {
      if (inScale(m - d, key, scale)) return m - d;
      if (inScale(m + d, key, scale)) return m + d;
    }
    return m;
  }
  // A chord built in the scale from a degree: triad, 7th, sus2 or power.
  function chord(d, key, scale, oct, type = "triad") {
    const steps = { triad: [0, 2, 4], seventh: [0, 2, 4, 6], sus2: [0, 1, 4], power: [0, 4, 7], add9: [0, 2, 4, 8] }[type] || [0, 2, 4];
    return steps.map((s) => (type === "power" && s === 7 ? degree(d, key, scale, oct) + 12 : degree(d + s, key, scale, oct)));
  }
  // Keeps a chord close to a target pitch range so progressions don't jump around.
  function voice(notes, center = 65) {
    return notes.map((n) => {
      while (n < center - 7) n += 12;
      while (n > center + 7) n -= 12;
      return n;
    }).sort((a, b) => a - b);
  }

  // Minor-key progressions (scale degrees, one chord per bar). Future rave leans on i-VI-III-VII.
  const PROGS = {
    future_rave: [[0, 5, 2, 6], [0, 5, 3, 4], [0, 3, 5, 4], [5, 3, 0, 4], [0, 6, 5, 6]],
    hard_club: [[0, 0, 5, 6], [0, 3, 0, 4], [0, 5, 0, 6]],
    hard_techno: [[0, 0, 0, 0], [0, 0, 5, 5], [0, 1, 0, 1]],
    electro_house: [[0, 5, 2, 6], [0, 3, 4, 3], [5, 6, 0, 0]],
    big_room: [[0, 5, 2, 6], [5, 3, 0, 4], [0, 3, 5, 6]],
    tech_house: [[0, 0, 3, 3], [0, 6, 5, 6], [0, 3, 0, 4]],
  };

  const GENRES = {
    future_rave: { name: "Future Rave", bpm: 126, key: "F", scale: "minor", swing: 0, kick: "kick_future", bass: "rolling_bass", stab: "rave_stab", lead: "rave_saw" },
    hard_club: { name: "Hard Club", bpm: 145, key: "A", scale: "minor", swing: 0, kick: "kick_hard", bass: "hard_bass", stab: "hoover", lead: "screech" },
    hard_techno: { name: "Hard Techno", bpm: 150, key: "D", scale: "phrygian", swing: 0, kick: "kick_rumble", bass: "acid", stab: "hoover", lead: "acid" },
    electro_house: { name: "Electro House", bpm: 128, key: "G", scale: "minor", swing: 0.08, kick: "kick_club", bass: "growl", stab: "rave_pluck", lead: "rave_saw" },
    big_room: { name: "Big Room", bpm: 128, key: "E", scale: "minor", swing: 0, kick: "kick_bigroom", bass: "offbeat_bass", stab: "rave_saw", lead: "rave_pluck" },
    tech_house: { name: "Tech House", bpm: 125, key: "C", scale: "minor", swing: 0.18, kick: "kick_club", bass: "offbeat_bass", stab: "organ", lead: "organ" },
  };

  // ---------- drums ----------
  // Returns {role: velocity array} for `bars` bars. Roles: kick, clap, hat, ohat, perc, ride, shaker.
  function drums(genre, bars, rnd, part = "drop") {
    const n = bars * 16, z = () => new Array(n).fill(0);
    const R = { kick: z(), clap: z(), hat: z(), ohat: z(), perc: z(), ride: z(), shaker: z() };
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    const hatStyles = {
      // 16 steps: velocities for closed hats (0 = none)
      sixteenths: [0.55, 0.3, 0.75, 0.3, 0.55, 0.3, 0.75, 0.35, 0.55, 0.3, 0.75, 0.3, 0.55, 0.3, 0.8, 0.4],
      offbeat8: [0, 0, 0.8, 0, 0, 0, 0.8, 0, 0, 0, 0.8, 0, 0, 0, 0.8, 0],
      groove: [0.4, 0, 0.8, 0.35, 0.4, 0, 0.8, 0, 0.4, 0, 0.8, 0.35, 0.4, 0.3, 0.8, 0],
      gallop: [0.5, 0, 0.8, 0.5, 0.5, 0, 0.8, 0.5, 0.5, 0, 0.8, 0.5, 0.5, 0, 0.8, 0.5],
    };
    const g = genre;
    const hat = g === "future_rave" ? pick(["sixteenths", "groove"]) : g === "tech_house" ? pick(["groove", "gallop"]) : g === "hard_techno" ? pick(["sixteenths", "gallop"]) : pick(["offbeat8", "sixteenths", "groove"]);
    for (let b = 0; b < bars; b++) {
      const o = b * 16, last = b === bars - 1;
      for (let s = 0; s < 16; s++) {
        const i = o + s;
        if (s % 4 === 0) R.kick[i] = s === 0 ? 1 : 0.92;
        if (s === 4 || s === 12) R.clap[i] = 0.95;
        if (s % 4 === 2) R.ohat[i] = g === "hard_techno" ? 0.6 : 0.75;
        R.hat[i] = hatStyles[hat][s] * (0.9 + rnd() * 0.15);
      }
      if (g === "tech_house" || g === "future_rave") {
        // Shaker and a syncopated perc for groove.
        for (let s = 0; s < 16; s++) if (s % 2 === 1) R.shaker[o + s] = 0.45 + rnd() * 0.2;
        for (const s of pick([[3, 11], [7, 14], [3, 10, 14], [6, 11]])) R.perc[o + s] = 0.7;
      }
      if (g === "hard_techno" || g === "hard_club") {
        for (let s = 2; s < 16; s += 4) R.ride[o + s] = 0.55;
        if (rnd() < 0.5) R.perc[o + pick([7, 15, 11])] = 0.65;
      }
      if (g === "big_room" || g === "electro_house") {
        if (last && rnd() < 0.6) { R.clap[o + 14] = 0.6; R.clap[o + 15] = 0.8; }
      }
      // A small fill at the end of the phrase.
      if (last && part !== "intro") {
        if (rnd() < 0.5) R.kick[o + 14] = 0.7;
        if (g === "future_rave" || g === "tech_house") R.perc[o + 15] = 0.6;
      }
    }
    if (part === "intro") { R.clap = z(); R.ohat = R.ohat.map((v, i) => (i >= n / 2 ? v : 0)); R.perc = z(); }
    if (part === "break") { R.kick = z(); R.clap = z(); R.hat = R.hat.map((v) => v * 0.6); R.ohat = z(); }
    return R;
  }

  // A snare/clap roll that speeds up over `bars` bars, as notes (so it can go to 32nds).
  function roll(bars) {
    const notes = [], n = bars * 16;
    for (let b = 0; b < bars; b++) {
      const div = b < bars / 4 ? 4 : b < bars / 2 ? 2 : b < bars - 1 ? 1 : 0.5;
      for (let s = 0; s < 16; s += div) {
        const pos = b * 16 + s;
        notes.push({ s: pos, l: Math.min(div, 1), n: 60 + Math.floor((pos / n) * 5), v: 0.35 + 0.6 * (pos / n) });
      }
    }
    return notes;
  }

  // ---------- bass ----------
  function bass(genre, bars, rnd, key, scale, prog) {
    const out = [];
    const style = { future_rave: "rolling", hard_club: "offbeat", hard_techno: "acid", electro_house: "growl", big_room: "offbeat", tech_house: "groove" }[genre] || "offbeat";
    for (let b = 0; b < bars; b++) {
      const deg = prog[b % prog.length];
      const root = degree(deg, key, scale, 2);
      const o = b * 16;
      if (style === "rolling") {
        // Three 16ths after every kick: the future rave roll.
        for (let beat = 0; beat < 4; beat++) for (const s of [1, 2, 3]) out.push({ s: o + beat * 4 + s, l: 0.85, n: root, v: s === 2 ? 0.95 : 0.75 });
      } else if (style === "offbeat") {
        for (let beat = 0; beat < 4; beat++) out.push({ s: o + beat * 4 + 2, l: 1.6, n: root, v: 0.95 });
      } else if (style === "acid") {
        const seq = [];
        for (let s = 0; s < 16; s++) {
          if (s % 4 === 0 && rnd() < 0.7) continue; // leave room for the kick
          if (rnd() < 0.62) {
            const d = deg + [0, 0, 0, 7, 2, -1, 4, 0][Math.floor(rnd() * 8)];
            seq.push({ s: o + s, l: rnd() < 0.3 ? 2 : 0.9, n: degree(d, key, scale, 2) + (rnd() < 0.25 ? 12 : 0), v: rnd() < 0.35 ? 1 : 0.7 });
          }
        }
        out.push(...seq);
      } else if (style === "growl") {
        for (const [s, l] of [[2, 1], [3, 1], [6, 1.5], [10, 1], [11, 1], [14, 1.5]]) out.push({ s: o + s, l, n: root + (rnd() < 0.2 ? 12 : 0), v: 0.9 });
      } else {
        for (const [s, l, d] of [[2, 1, 0], [6, 0.8, 0], [7, 0.8, 7], [10, 1, 0], [13, 0.8, 4], [14, 1, 0]]) out.push({ s: o + s, l, n: degree(deg + (d === 7 ? 7 : d === 4 ? 4 : 0), key, scale, 2), v: 0.85 });
      }
    }
    return out;
  }

  // ---------- chords ----------
  const STAB_RHYTHMS = {
    future_rave: [[[0, 1.5], [3, 1.5], [6, 1.5], [10, 1.5], [12, 1.5]], [[0, 1], [3, 1], [6, 2], [10, 1], [13, 2]], [[0, 2], [3, 2], [6, 1], [8, 1], [11, 2], [14, 1]]],
    hard_club: [[[2, 1], [6, 1], [10, 1], [14, 1]], [[0, 3], [6, 2], [10, 3]]],
    hard_techno: [[[0, 3], [6, 3], [12, 2]], [[2, 1], [10, 1]]],
    electro_house: [[[2, 1], [6, 1], [10, 1], [14, 1]], [[0, 1], [3, 1], [6, 1], [10, 1], [13, 1]]],
    big_room: [[[0, 3], [3, 3], [6, 2], [10, 3], [13, 3]], [[0, 16]]],
    tech_house: [[[3, 1], [6, 1], [11, 1], [14, 1]], [[2, 1], [7, 1], [10, 1]]],
  };
  function chords(genre, bars, rnd, key, scale, prog, style = "stab") {
    const out = [];
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    const rh = style === "pad" ? [[0, 16]] : pick(STAB_RHYTHMS[genre] || STAB_RHYTHMS.future_rave);
    const type = style === "pad" ? "add9" : genre === "future_rave" || genre === "big_room" ? pick(["triad", "triad", "seventh"]) : "triad";
    for (let b = 0; b < bars; b++) {
      const deg = prog[b % prog.length];
      const ns = voice(chord(deg, key, scale, 4, type), style === "pad" ? 62 : 66);
      for (const [s, l] of rh) for (const n of ns) out.push({ s: b * 16 + s, l: Math.min(l, 16 - s), n, v: s === 0 ? 0.95 : 0.82 });
    }
    return out;
  }

  // ---------- lead hooks ----------
  const MOTIFS = [
    [[0, 1.5], [3, 1.5], [6, 1], [8, 2], [11, 1], [14, 1.5]],
    [[0, 1], [2, 1], [4, 2], [7, 1], [10, 2], [12, 2]],
    [[0, 2], [3, 1], [6, 2], [9, 1], [12, 3]],
    [[0, 1], [3, 1], [6, 1], [8, 1], [10, 1], [12, 1], [14, 1]],
  ];
  function lead(genre, bars, rnd, key, scale, prog) {
    const out = [];
    const motif = MOTIFS[Math.floor(rnd() * MOTIFS.length)];
    // One melodic shape (scale steps relative to the chord root), reused with a twist on the 4th bar.
    const shape = motif.map(() => [0, 2, 4, 2, 4, 7, 5, 4][Math.floor(rnd() * 8)]);
    for (let b = 0; b < bars; b++) {
      const deg = prog[b % prog.length];
      const twist = b % 4 === 3;
      motif.forEach(([s, l], i) => {
        const d = deg + (twist && i >= motif.length - 2 ? shape[i] + 1 : shape[i]);
        out.push({ s: b * 16 + s, l, n: degree(d, key, scale, 5), v: i === 0 ? 0.95 : 0.8 });
      });
    }
    return out;
  }

  // Seeded random from any number (each Generate gets a new seed).
  const rand = (seed) => FB.dsp.rng(seed || Date.now());

  return { NOTES, SCALES, name, keyIdx, inScale, degree, snap, chord, voice, PROGS, GENRES, drums, roll, bass, chords, lead, rand };
})();
