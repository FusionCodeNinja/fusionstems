"use strict";
// Songs that fit: the key wheel and a ranked list of the split songs that
// make a good mashup with one song, by key, tempo and energy. It also draws
// the cue points of the song open in the mixer.
(() => {
  const A = window.__app, H = window.Harmonic;
  const { call, toast, fail, h, $, fmt } = A;
  const done = () => A.jobs().filter((j) => j.status === "done");
  const hasVocals = (j) => window.Mash.hasVocals(j), hasBeat = (j) => window.Mash.hasBeat(j);
  const camColor = (c) => { const p = H.parse(c); return p ? `hsl(${((p[0] - 1) * 30 + 150) % 360} ${p[1] === "A" ? 75 : 85}% ${p[1] === "A" ? 60 : 68}%)` : "#777"; };
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const fs = { base: null, role: "vocals", wheelKey: null, busy: false };

  // ---------------------------------------------------------------- the wheel
  const wheel = (base, counts) => {
    const NS = "http://www.w3.org/2000/svg";
    const el = (tag, attrs, kids = []) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); for (const c of kids) e.appendChild(c); return e; };
    const svg = el("svg", { viewBox: "-160 -160 320 320", class: "camwheel", role: "group", "aria-label": "Key wheel" });
    const friends = new Map(base ? H.friends(base).map((f) => [f.key, f.rel]) : []);
    const arc = (r0, r1, a0, a1) => {
      const p = (r, a) => `${(r * Math.sin(a)).toFixed(2)} ${(-r * Math.cos(a)).toFixed(2)}`;
      return `M${p(r1, a0)} A${r1} ${r1} 0 0 1 ${p(r1, a1)} L${p(r0, a1)} A${r0} ${r0} 0 0 0 ${p(r0, a0)} Z`;
    };
    for (let n = 1; n <= 12; n++) {
      for (const ring of ["B", "A"]) {
        const cam = `${n}${ring}`;
        const a0 = ((n - 0.5) * Math.PI) / 6 + 0.012, a1 = ((n + 0.5) * Math.PI) / 6 - 0.012;
        const [r0, r1] = ring === "B" ? [104, 152] : [54, 101];
        const rel = friends.get(cam), cnt = counts[cam] || 0;
        const g = el("g", { class: `seg${rel ? ` rel-${rel}` : base ? " far" : ""}${fs.wheelKey === cam ? " picked" : ""}`, "data-key": cam, tabindex: "0", role: "button", "aria-label": `${cam}, ${H.name(cam)}, ${plural(cnt, "song")}` });
        g.appendChild(el("path", { d: arc(r0, r1, a0, a1), fill: camColor(cam) }));
        const am = (n * Math.PI) / 6, rm = (r0 + r1) / 2, tx = rm * Math.sin(am), ty = -rm * Math.cos(am);
        const lab = el("text", { x: tx.toFixed(1), y: (ty - 1).toFixed(1), class: "wk" }); lab.textContent = cam;
        const num = el("text", { x: tx.toFixed(1), y: (ty + 11).toFixed(1), class: "wc" }); num.textContent = cnt ? String(cnt) : "";
        const tip = el("title", {}); tip.textContent = `${cam}, ${H.name(cam)}: ${plural(cnt, "song")}${rel ? `. ${H.relation(base, cam).label}.` : ""}`;
        g.append(lab, num, tip);
        const pick = () => { fs.wheelKey = fs.wheelKey === cam ? null : cam; render(); };
        g.addEventListener("click", pick);
        g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); pick(); } });
        svg.appendChild(g);
      }
    }
    const mid = el("text", { x: "0", y: "-2", class: "wmid" }); mid.textContent = base || "Keys";
    const mid2 = el("text", { x: "0", y: "14", class: "wmid2" }); mid2.textContent = base ? H.name(base) : "outer major, inner minor";
    svg.append(mid, mid2);
    return svg;
  };

  // ---------------------------------------------------------------- the list
  const can = (j, role) => (role === "vocals" ? hasVocals(j) : hasBeat(j));
  const tempoText = (m) => `${m.tempo.apart < 0.5 ? "same tempo" : `tempos ${m.tempo.apart.toFixed(0)}% apart, meet at ${Math.round(m.tempo.target)} BPM`}${m.tempo.f !== 1 ? `, vocals counted in ${m.tempo.f === 2 ? "double" : "half"} time` : ""}`;
  // For two songs playing at once the direction round the wheel does not matter.
  const REL = { same: "Same key", relative: "Relative keys", up1: "Neighbour keys", down1: "Neighbour keys", diagonal: "Close keys" };
  const keyText = (m) => (m.semis ? `${REL[m.rel.id] || m.rel.label} once the vocals move ${plural(Math.abs(m.semis), "semitone")} ${m.semis > 0 ? "up" : "down"}` : REL[m.rel.id] || m.rel.label);
  function render() {
    const all = done();
    const bases = all.filter((j) => hasVocals(j) || hasBeat(j));
    $("fitBase").replaceChildren(...bases.map((j) => h("option", { value: j.id, text: `${j.title}${j.camelot ? `  (${j.camelot}${j.bpm ? `, ${Math.round(j.bpm)} BPM` : ""})` : ""}` })));
    if (!bases.some((j) => j.id === fs.base)) fs.base = bases.length ? bases[0].id : null;
    const base = bases.find((j) => j.id === fs.base) || null;
    if (base) $("fitBase").value = base.id;
    if (base && !can(base, fs.role)) fs.role = fs.role === "vocals" ? "beat" : "vocals";
    for (const b of $("fitRole").children) { b.setAttribute("aria-checked", String(fs.role === b.dataset.v)); b.disabled = !base || !can(base, b.dataset.v); }
    const counts = {};
    for (const j of all) if (H.parse(j.camelot)) counts[j.camelot] = (counts[j.camelot] || 0) + 1;
    const baseKey = base && H.parse(base.camelot) ? base.camelot : null;
    $("fitWheelBox").replaceChildren(wheel(baseKey, counts));
    $("fitWheelSay").textContent = baseKey ? `Bright keys go with ${base.camelot} as they are. Click a key to list only its songs.` : "Each key shows how many of your split songs are in it.";
    // Partners: songs that can give the other half.
    const other = fs.role === "vocals" ? "beat" : "vocals";
    const pool = all.filter((j) => base && j.id !== base.id && can(j, other));
    const todo = [...pool, ...(base ? [base] : [])].filter((j) => !(j.bpm > 0) || !H.parse(j.camelot));
    let list = base ? H.partners(base, pool, fs.role, { maxApart: Number($("fitApart").value), maxShift: Number($("fitShift").value) }) : [];
    if (fs.wheelKey) list = list.filter((m) => m.t.camelot === fs.wheelKey);
    const say = !base ? "Split a song first. A mashup needs one song with its vocals saved and another with its beat."
      : !pool.length ? (fs.role === "vocals" ? "No other split song has a beat saved (drums, bass, other or an instrumental)." : "No other split song has its vocals saved.")
      : !H.parse(base.camelot) || !(base.bpm > 0) ? `"${base.title}" has no tempo or key yet.`
      : `${list.length ? plural(list.length, "song") : "No songs"} ${list.length === 1 ? "fits" : "fit"} ${fs.role === "vocals" ? `under the vocals of "${base.title}"` : `over the beat of "${base.title}"`}${fs.wheelKey ? ` in ${fs.wheelKey}` : ""}, best first.${!list.length && !fs.wheelKey ? " Allow a wider tempo or a bigger key move above." : ""}`;
    $("fitSay").textContent = say;
    $("fitList").replaceChildren(...list.map((m) => h("li", { class: "fitrow", "data-id": m.t.id }, [
      h("span", { class: "fitname" }, [h("b", { text: m.t.title }), h("i", { class: "kchip", style: `background:${camColor(m.t.camelot)}`, text: m.t.camelot, title: H.name(m.t.camelot) })]),
      h("span", { class: "fitbar", title: `Fit ${Math.round(m.score)} out of 100` }, [h("i", { style: `width:${Math.max(4, Math.min(100, m.score))}%` })]),
      h("button", { type: "button", class: "btn small primary", text: "Make this mashup", onclick: () => use(m) }),
      h("span", { class: "fitwhy", text: [keyText(m), tempoText(m), m.t.energy ? `energy ${m.t.energy}${base.energy ? ` (yours ${base.energy})` : ""}` : ""].filter(Boolean).join(" · ") }),
    ])));
    $("fitTodo").hidden = !todo.length;
    $("fitTodoSay").textContent = todo.length ? `${plural(todo.length, "song")} ${todo.length === 1 ? "has" : "have"} no tempo or key yet, so ${todo.length === 1 ? "it is" : "they are"} not on the list.` : "";
    $("fitAnalyse").disabled = fs.busy;
    window.__fit = { base: fs.base, role: fs.role, wheelKey: fs.wheelKey, counts, todo: todo.map((j) => j.id), list: list.map((m) => ({ id: m.t.id, semis: m.semis, rel: m.rel.id, score: m.score, apart: m.tempo.apart, f: m.tempo.f, vocalsKey: m.vocalsKey })) };
  }
  function use(m) {
    const base = done().find((j) => j.id === fs.base);
    if (!base) return;
    const a = fs.role === "vocals" ? base.id : m.t.id, b = fs.role === "vocals" ? m.t.id : base.id;
    $("fitDlg").close();
    window.Mash.openWith(a, b, m.semis);
  }
  async function analyseAll() {
    if (fs.busy) return;
    fs.busy = true; $("fitAnalyse").disabled = true;
    const ids = (window.__fit && window.__fit.todo) || [];
    let n = 0, bad = 0;
    for (const id of ids) {
      const j = A.jobs().find((x) => x.id === id);
      if (!j) continue;
      $("fitTodoSay").textContent = `Listening to "${j.title}"… ${++n} of ${ids.length}`;
      try { Object.assign(j, await call("analyse", { id })); } catch (e) { bad++; }
    }
    fs.busy = false;
    A.render();
    if ($("fitDlg").open) render();
    if (bad) toast(`${plural(bad, "song")} couldn't be read: the files have been moved, or the song is too short.`, true, 8000);
  }
  // opts: { base: id, role: "vocals" | "beat" }
  function open(opts = {}) {
    if (!done().some((j) => hasVocals(j) || hasBeat(j))) { toast("Split a song first. The key wheel shows which of your split songs go together.", true, 7000); return; }
    const id = opts.base || A.openId();
    if (id) fs.base = id;
    if (opts.role) fs.role = opts.role;
    fs.wheelKey = null;
    render();
    if (!$("fitDlg").open) $("fitDlg").showModal();
  }
  $("fitBtn").addEventListener("click", () => open());
  $("mxMatch").addEventListener("click", () => { const s = window.__mx.state(); open(s ? { base: s.a, role: "vocals" } : {}); });
  $("fitClose").addEventListener("click", () => $("fitDlg").close());
  $("fitBase").addEventListener("change", (e) => { fs.base = e.target.value; fs.wheelKey = null; render(); });
  $("fitRole").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b && !b.disabled) { fs.role = b.dataset.v; render(); } });
  $("fitApart").addEventListener("change", render);
  $("fitShift").addEventListener("change", render);
  $("fitAnalyse").addEventListener("click", () => analyseAll().catch(fail));

  // ---------------------------------------------------------------- cue points in the mixer
  // Where the song's sections change, read from its parts once they are loaded.
  const KIND = { start: "--ink", in: "--st-drums", drop: "--st-drums", break: "--muted", bass: "--st-bass", vocal: "--st-vocals", outro: "--ink" };
  function mixerCues(job, buffers) {
    const box = $("cueRow");
    box.replaceChildren(); box.hidden = true;
    window.__cues = [];
    if (!job || !buffers || !buffers.length || !(job.bpm > 0)) return;
    const bar = 240 / job.bpm, grid = job.grid || 0, acts = {};
    job.stems.forEach((s, i) => { if (buffers[i]) acts[s.key] = H.barLevels(buffers[i].getChannelData(0), buffers[i].sampleRate, bar, grid, 8); });
    const cues = H.stemCues(acts, bar, grid);
    window.__cues = cues;
    if (cues.length < 2) return;
    box.append(h("span", { class: "hint", text: "Jump to" }), ...cues.map((c) => h("button", { type: "button", class: "cue", "data-kind": c.kind, style: `--c: var(${KIND[c.kind] || "--ink"})`, title: `${c.label}: bar ${c.bar + 1}, ${fmt(c.t)}`, onclick: () => A.seekMixer(c.t) }, [h("i"), h("span", { text: c.label }), h("small", { text: fmt(c.t) })])));
    box.hidden = false;
  }

  window.Fit = { open, render, mixerCues, camColor, KIND };
})();
