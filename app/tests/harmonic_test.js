// node tests/harmonic_test.js : key matching, tempo meeting and cue points from parts.
const H = require("../web/harmonic.js");
let pass = 0, fail = 0;
const ok = (name, cond, info) => { if (cond) pass++; else { fail++; console.log("FAIL " + name + (info !== undefined ? "  [" + JSON.stringify(info) + "]" : "")); } };
// keys
ok("8A is A minor", H.name("8A") === "A minor", H.name("8A"));
ok("8B is C major", H.name("8B") === "C major");
ok("a semitone up moves 7 places", H.shift("8A", 1) === "3A", H.shift("8A", 1));
ok("two semitones up from 8A is 10A", H.shift("8A", 2) === "10A");
ok("twelve semitones is the same key", H.shift("5B", 12) === "5B" && H.shift("5B", -12) === "5B");
ok("a bad code is left alone", H.shift("xx", 2) === "xx" && H.parse("13A") === null && H.parse("0B") === null);
ok("same key scores 10", H.relation("8A", "8A").score === 10);
ok("relative major", H.relation("8A", "8B").id === "relative" && H.relation("8A", "8B").label === "Relative major");
ok("neighbours go together", H.relation("8A", "9A").score === 9 && H.relation("8A", "7A").score === 9);
ok("the wheel wraps", H.relation("12A", "1A").id === "up1" && H.relation("1B", "12B").id === "down1");
ok("opposite side clashes", H.relation("8A", "2A").score === 0);
ok("unknown key", H.relation("", "8A").id === "unknown");
// pitch to fit
ok("neighbours need no move", H.bestShift("8A", "9A").semis === 0);
ok("8A vocals on a 10A beat: two up to the same key", H.bestShift("10A", "8A").semis === 2 && H.bestShift("10A", "8A").rel.id === "same", H.bestShift("10A", "8A"));
ok("3A vocals on an 8A beat: one down", H.bestShift("8A", "3A").semis === -1, H.bestShift("8A", "3A"));
ok("max 0 never moves", H.bestShift("8A", "2A", 0).semis === 0);
ok("a clash that nothing in range fixes stays a clash", H.bestShift("8A", "11B", 1).rel.score === 0 || H.bestShift("8A", "11B", 1).semis !== 0);
// tempo
const tm = H.tempoMeet(100, 125);
ok("100 and 125 meet at about 111.8", Math.abs(tm.target - 111.803) < 0.01 && tm.f === 1 && Math.abs(tm.apart - 25) < 1e-9, tm);
ok("each moves about 11.8%", Math.abs(tm.each - 11.803) < 0.01);
ok("70 under 140 is counted double", H.tempoMeet(70, 140).f === 2 && H.tempoMeet(70, 140).apart < 1e-9);
ok("140 over 70 is counted half", H.tempoMeet(140, 70).f === 0.5);
ok("no tempo, no answer", H.tempoMeet(0, 120) === null && H.tempoMeet(120, null) === null);
// partners
const S = (id, bpm, camelot, energy) => ({ id, title: id, bpm, camelot, energy });
const lib = [S("a", 100, "8A", 6), S("same", 102, "8A", 6), S("near", 101, "9A", 6), S("two", 100, "10A", 6), S("far", 100, "5A", 6), S("fast", 150, "8A", 6), S("half", 200, "8A", 6), S("nokey", 100, "", 6), S("nobpm", 0, "8A", 6)];
const P = H.partners(lib[0], lib, "vocals");
ok("the base is not its own partner", !P.some((p) => p.t.id === "a"));
ok("same key and close tempo comes first", P[0].t.id === "same", P.map((p) => [p.t.id, p.score]));
ok("a neighbour key needs no move", P.find((p) => p.t.id === "near").semis === 0);
ok("two steps away: the vocals move two semitones up", P.find((p) => p.t.id === "two").semis === 2 && P.find((p) => p.t.id === "two").vocalsKey === "10A");
ok("with two semitones every minor key can be reached", P.some((p) => p.t.id === "far"));
ok("a far key is left out with a one semitone limit", !H.partners(lib[0], lib, "vocals", { maxShift: 1 }).some((p) => p.t.id === "far"));
ok("a far tempo is left out", !P.some((p) => p.t.id === "fast"));
ok("double time counts", P.some((p) => p.t.id === "half" && p.tempo.f === 2));
ok("songs without key or tempo are left out", !P.some((p) => p.t.id === "nokey" || p.t.id === "nobpm"));
ok("no pitching allowed leaves out songs that need it", !H.partners(lib[0], lib, "vocals", { maxShift: 0 }).some((p) => p.t.id === "two"));
ok("a wider tempo limit lets the fast one in", H.partners(lib[0], lib, "vocals", { maxApart: 60 }).some((p) => p.t.id === "fast"));
const Pb = H.partners(lib[3], lib, "beat");   // base is the 10A beat, others sing
ok("as the beat: the 8A singer moves two up", Pb.find((p) => p.t.id === "a").semis === 2, Pb.map((p) => [p.t.id, p.semis]));
ok("energy far apart scores lower", H.partners(S("x", 100, "8A", 2), [S("lo", 100, "8A", 2), S("hi", 100, "8A", 9)], "vocals")[0].t.id === "lo");
ok("a base with no key has no partners", H.partners(S("x", 100, ""), lib, "vocals").length === 0);
ok("five friends on the wheel", H.friends("8A").map((f) => f.key).join(",") === "8A,8B,9A,7A,9B", H.friends("8A"));
ok("a major key's diagonal goes the other way", H.friends("8B").find((f) => f.rel === "diagonal").key === "7A");
// bar levels
const sr = 1000, x = new Float32Array(sr * 8);
for (let i = 2000; i < 6000; i++) x[i] = 0.5;
const lv = H.barLevels(x, sr, 1, 0, 1);
ok("one level per bar", lv.length === 8 && lv[0] === 0 && Math.abs(lv[3] - 0.5) < 1e-6 && lv[7] === 0, lv);
ok("the grid shifts the bars", H.barLevels(x, sr, 1, 0.6, 1).length === 7 && Math.abs(H.barLevels(x, sr, 1, 0.6, 1)[1] - Math.sqrt(0.15)) < 1e-6);
ok("no bar length, nothing", H.barLevels(x, sr, 0).length === 0);
ok("one stray bar is smoothed", H.playing([0, 0, 1, 0, 0, 1, 1, 1, 0.01, 1, 1]).join("") === "falsefalsefalsefalsefalsetruetruetruetruetruetrue");
// cues: 32 bars. drums: in at 4, out 16-19, back at 20, stop at 28. bass from 8. vocals from 12. other all through.
const mk = (f) => Array.from({ length: 32 }, (_, b) => (f(b) ? 0.5 : 0));
const cues = H.stemCues({ drums: mk((b) => (b >= 4 && b < 16) || (b >= 20 && b < 28)), bass: mk((b) => b >= 8 && b < 30), vocals: mk((b) => b >= 12 && b < 26), other: mk(() => true) }, 2, 0.1);
const at = (kind) => cues.filter((c) => c.kind === kind).map((c) => c.bar);
ok("starts at bar 0", at("start")[0] === 0, cues);
ok("drums in at bar 4", at("in")[0] === 4 && cues.find((c) => c.kind === "in").label === "Drums in");
ok("bass in at bar 8", at("bass")[0] === 8);
ok("vocals in at bar 12", at("vocal")[0] === 12);
ok("breakdown at 16, drop at 20", at("break")[0] === 16 && at("drop")[0] === 20, cues);
ok("outro at 28", at("outro")[0] === 28);
ok("times follow the grid", cues.find((c) => c.kind === "drop").t === 40.1);
ok("in order of time", cues.every((c, i) => !i || c.bar > cues[i - 1].bar));
ok("never more than eight", H.stemCues({ drums: mk((b) => b % 6 < 3 && b > 3), other: mk(() => true) }, 2).length <= 8);
ok("a steady beat has only a start", H.stemCues({ drums: mk(() => true), bass: mk(() => true) }, 2).map((c) => c.kind).join() === "start");
ok("two breakdowns are numbered", (() => { const c = H.stemCues({ drums: mk((b) => !(b >= 8 && b < 10) && !(b >= 20 && b < 23)), other: mk(() => true) }, 2); return c.filter((x) => x.kind === "break").map((x) => x.label).join() === "Breakdown 1,Breakdown 2"; })());
ok("no drums: the bass carries the beat", H.stemCues({ bass: mk((b) => b >= 4), other: mk(() => true) }, 2).find((c) => c.kind === "in").label === "Bass in");
ok("silence gives nothing", H.stemCues({ drums: mk(() => false) }, 2).length === 0 && H.stemCues({}, 2).length === 0 && H.stemCues(null, 2).length === 0);
ok("a short clip gives nothing", H.stemCues({ drums: [1, 1, 1] }, 2).length === 0);
console.log(`${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
