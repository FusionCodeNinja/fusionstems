"use strict";
// FusionStems page: settings, the song list, and a mixer that plays a
// finished song's parts in step with mute, solo, volume and left/right for
// each, a loop, practice speed, and saving what you hear as a new file.
(() => {
  const $ = (id) => document.getElementById(id);
  const h = (tag, attrs = {}, kids = []) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "text") e.textContent = v;
      else if (k === "class") e.className = v;
      else if (k === "html") e.innerHTML = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) e.setAttribute(k, v === true ? "" : v);
    }
    for (const c of [].concat(kids)) if (c) e.append(c);
    return e;
  };

  // ---------------------------------------------------------------- bridge
  const pending = new Map();
  let seq = 0;
  const call = (cmd, args = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    window.ipc.postMessage(JSON.stringify({ id, cmd, args }));
  });
  window.fsReply = (id, ok, v) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    ok ? p.resolve(v) : p.reject(new Error(v));
  };

  // ---------------------------------------------------------------- look
  const STEMS = ["vocals", "drums", "bass", "guitar", "piano", "other"];
  const LABEL = { vocals: "Vocals", drums: "Drums", bass: "Bass", guitar: "Guitar", piano: "Piano", other: "Other" };
  const EXTRA = {
    vocals: { label: "Vocals", css: "--st-vocals", from: () => "#ff5c5c" },
    drums: { label: "Drums", css: "--st-drums", from: () => "#ffb02e" },
    bass: { label: "Bass", css: "--st-bass", from: () => "#3dc88c" },
    guitar: { label: "Guitar", css: "--st-guitar", from: () => "#c77dff" },
    piano: { label: "Piano", css: "--st-piano", from: () => "#4dd0e1" },
    other: { label: "Other", css: "--st-other", from: () => "#569cff" },
    top: { label: "Top bar", css: "--top-bg", from: (b) => b.surface },
    side: { label: "Settings panel", css: "--side-bg", from: (b) => b.surface },
    list: { label: "Song list background", css: "--list-bg", from: (b) => b.ground },
    card: { label: "Song rows", css: "--card-bg", from: (b) => b.surface },
    mixer: { label: "Mixer", css: "--mix-bg", from: (b) => b.surface },
  };
  // ground, surface, ink, accent, playhead, selection, then the six parts.
  const P = (ground, surface, ink, accent, playhead, sel, vocals, drums, bass, guitar, piano, other) =>
    ({ ground, surface, ink, accent, wave: accent, waveOff: surface, playhead, sel, vocals, drums, bass, guitar, piano, other });
  window.Look.setup({
    colors: ["ground", "surface", "ink", "accent", "playhead", "sel"], share: false, extra: EXTRA,
    presets: {
      studio: { name: "Studio",
        light: P("#f3f4f6", "#ffffff", "#14171c", "#1f5fd6", "#e0a800", "#1f5fd6", "#e03131", "#e8890c", "#12a36b", "#9c4dcc", "#0f9fb3", "#2f6fdd"),
        dark: P("#101216", "#181b21", "#eef0f4", "#4d8dff", "#ffd43b", "#4d8dff", "#ff5c5c", "#ffb02e", "#3dc88c", "#c77dff", "#4dd0e1", "#569cff") },
      console: { name: "Console", dark: P("#141414", "#1e1e1e", "#f0f0f0", "#ff7a1a", "#ffffff", "#ff7a1a", "#ff4d4d", "#ffb000", "#7bd88f", "#d49bff", "#6fd3e8", "#8aa9ff") },
      synthwave: { name: "Synthwave", dark: P("#120b24", "#1c1236", "#f5e9ff", "#ff3cac", "#f9c80e", "#7b2ff7", "#ff3cac", "#f9c80e", "#2de2e6", "#b967ff", "#7df9ff", "#6c8cff") },
      miami: { name: "Miami", dark: P("#08151c", "#0f2430", "#eafcff", "#ff6ec7", "#fee440", "#00bbf9", "#ff6ec7", "#fee440", "#00f5d4", "#c77dff", "#7df9ff", "#00bbf9") },
      lava: { name: "Lava", dark: P("#120806", "#1f0f0b", "#fff0e8", "#ff4d00", "#ffffff", "#ff7a00", "#ff1f1f", "#ffb000", "#ffd000", "#ff7a00", "#ffe0b3", "#ff9a6b") },
      aurora: { name: "Aurora", dark: P("#061218", "#0c1f26", "#e8fffa", "#3dffb0", "#ff5ea8", "#a06bff", "#ff5ea8", "#ffd166", "#3dffb0", "#a06bff", "#66ccff", "#7de3ff") },
      midnight: { name: "Midnight", dark: P("#070b1a", "#0e1530", "#e6ebff", "#6c8cff", "#ffcf5c", "#6c8cff", "#ff7aa8", "#ffcf5c", "#5ce1b0", "#b08cff", "#5ce1ff", "#8fa5ff") },
      matrix: { name: "Matrix", dark: P("#020805", "#07140c", "#d7ffe4", "#00ff66", "#e6ff00", "#00cc55", "#b3ffd1", "#e6ff00", "#00ff66", "#66ffaa", "#00cc88", "#33dd77") },
      gold: { name: "Gold", dark: P("#0d0b07", "#1a160e", "#fff6e0", "#e8b923", "#ffffff", "#c9952b", "#ff8a65", "#e8b923", "#b8d06f", "#d9a6ff", "#8fd6e8", "#f5d06f") },
      vinyl: { name: "Vinyl", light: P("#efe6d8", "#faf4ea", "#2a211a", "#a8431f", "#1f6f8b", "#a8431f", "#b3261e", "#c77a12", "#4f7a28", "#7a4b9c", "#1f6f8b", "#5b4636") },
      ice: { name: "Ice",
        light: P("#eef6fb", "#ffffff", "#0c2233", "#0077d9", "#ff3d71", "#00a6e0", "#e0366b", "#e08a00", "#0f9d74", "#8a4fd6", "#0aa0bf", "#0077d9"),
        dark: P("#07131d", "#0d1f2d", "#e4f3fd", "#4cc3ff", "#ff6b9a", "#4cc3ff", "#ff6b9a", "#ffc24c", "#4ce0b0", "#b48cff", "#8be3ff", "#4c9bff") },
      bubblegum: { name: "Bubblegum",
        light: P("#fff0f6", "#ffffff", "#3a0f2a", "#e5338f", "#6a3cff", "#ff9bd0", "#e5338f", "#ff9e3d", "#1fae7a", "#6a3cff", "#1aa6c4", "#ff7ab6"),
        dark: P("#1d0a16", "#2a1022", "#ffe6f3", "#ff5fae", "#9d7bff", "#ff9bd0", "#ff5fae", "#ffb86b", "#5fe0a8", "#9d7bff", "#6fd8f0", "#ff9bd0") },
    },
    colorGroups: [
      { title: "Main colours", keys: ["ground", "surface", "ink", "accent", "playhead", "sel"] },
      { title: "Parts", keys: STEMS },
      { title: "Areas", keys: ["top", "side", "list", "card", "mixer"] },
    ],
  });

  // ---------------------------------------------------------------- helpers
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const fmt = (s) => {
    if (!isFinite(s) || s < 0) s = 0;
    s = Math.floor(s);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  const left = (s) => (s == null ? "" : s < 50 ? "less than a minute left" : `about ${Math.max(1, Math.round(s / 60))} min left`);
  let toastTimer;
  const toast = (msg, bad = false, ms = 5000) => {
    const t = $("toast");
    t.textContent = msg;
    t.classList.toggle("bad", bad);
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, ms);
  };
  const fail = (e) => toast(e.message || String(e), true, 8000);
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  // ---------------------------------------------------------------- state
  let settings = {};
  let jobs = [];
  let openId = null;
  let filter = "";

  // ---------------------------------------------------------------- settings
  const setKey = async (key, value) => {
    try { await call("set", { key, value }); settings[key] = value; } catch (err) { fail(err); }
    paintSettings();
  };
  const seg = (id, key, hints, hintId) => {
    const box = $(id);
    box.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      const raw = b.dataset.v;
      setKey(key, raw === "true" ? true : raw === "false" ? false : /^\d+$/.test(raw) ? Number(raw) : raw);
    });
    return () => {
      for (const b of box.children) b.setAttribute("aria-checked", String(String(settings[key]) === b.dataset.v));
      if (hintId) $(hintId).textContent = hints[String(settings[key])] || "";
    };
  };
  const tick = (id, key) => {
    $(id).addEventListener("change", (e) => setKey(key, e.target.checked));
    return () => { $(id).checked = !!settings[key]; };
  };
  const paints = [
    seg("sixSeg", "six", { false: "Vocals, drums, bass and everything else. The cleanest split.", true: "Adds guitar and piano. Those two come out less clean, and the other parts a little less clean too." }, "partsHint"),
    seg("qSeg", "quality", { fast: "About a fifth quicker. The joins between sections are a little less smooth.", normal: "The usual balance.", best: "Goes through the song twice and averages. Takes twice as long for a slightly cleaner result." }, "qHint"),
    seg("fmtSeg", "format", { wav: "Full quality, big files. Best for DJ and music software.", flac: "Full quality at about half the size.", mp3: "Small files. Fine for practice tracks." }, "fmtHint"),
    seg("bitsSeg", "wavBits"), seg("rateSeg", "mp3Rate"),
    seg("whereSeg", "where"), seg("nameSeg", "naming"),
    seg("gpuSeg", "gpu", { false: "Works on every PC. A song takes a few minutes.", true: "Much faster on a PC with a good graphics card. Not yet tested on real cards: if it fails, the song is done on the processor instead." }, "gpuHint"),
    seg("coresSeg", "cores", { all: "Uses the whole processor.", half: "Uses about half, so the PC stays quick for other things. Songs take longer." }, "coresHint"),
    seg("waveSeg", "wave"),
    tick("subChk", "subfolder"), tick("analyseChk", "analyse"), tick("awakeChk", "awake"), tick("soundChk", "sound"), tick("metersChk", "meters"),
  ];
  const EXTRAS = [["instrumental", "Instrumental", "everything except the vocals"], ["drumless", "No drums", "for drummers to play along"], ["bassless", "No bass", "for bass players"]];
  const SAVE_PRESETS = {
    all: { parts: () => true, extras: ["instrumental"] },
    karaoke: { parts: (k) => k === "vocals", extras: ["instrumental"] },
    drummer: { parts: (k) => k === "drums", extras: ["drumless"] },
    bassist: { parts: (k) => k === "bass", extras: ["bassless"] },
  };
  const savedKeys = () => (settings.six ? STEMS : STEMS.filter((k) => k !== "guitar" && k !== "piano"));
  const paintSave = () => {
    const keys = savedKeys();
    $("partChecks").replaceChildren(...keys.map((k) => h("label", { class: "check", style: `--c: var(--st-${k})` }, [
      h("input", { type: "checkbox", "data-part": k, checked: !!settings.parts[k], onchange: (e) => setKey("parts", { ...settings.parts, [k]: e.target.checked }) }),
      h("i"), h("span", { text: LABEL[k] }),
    ])));
    for (const c of $("partChecks").querySelectorAll("input")) c.checked = !!settings.parts[c.dataset.part];
    $("extraChecks").replaceChildren(...EXTRAS.map(([k, label, why]) => h("label", { class: "check", title: `${label}: ${why}` }, [
      h("input", { type: "checkbox", "data-extra": k, onchange: (e) => setKey("extras", { ...settings.extras, [k]: e.target.checked }) }),
      h("span", { text: label }),
    ])));
    for (const c of $("extraChecks").querySelectorAll("input")) c.checked = !!settings.extras[c.dataset.extra];
    const any = keys.some((k) => settings.parts[k]) || EXTRAS.some(([k]) => settings.extras[k]);
    $("saveWarn").hidden = any;
    for (const b of $("savePresets").children) {
      const p = SAVE_PRESETS[b.dataset.p];
      const on = keys.every((k) => !!settings.parts[k] === !!p.parts(k)) && EXTRAS.every(([k]) => !!settings.extras[k] === p.extras.includes(k));
      b.setAttribute("aria-pressed", String(on));
    }
  };
  $("savePresets").addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const p = SAVE_PRESETS[b.dataset.p];
    const parts = {}, extras = {};
    for (const k of STEMS) parts[k] = savedKeys().includes(k) ? !!p.parts(k) : !!settings.parts[k];
    for (const [k] of EXTRAS) extras[k] = p.extras.includes(k);
    try { await call("set", { key: "parts", value: parts }); settings.parts = parts; await call("set", { key: "extras", value: extras }); settings.extras = extras; } catch (err) { fail(err); }
    paintSettings();
  });
  function paintSettings() {
    paints.forEach((p) => p());
    paintSave();
    $("bitsSeg").hidden = settings.format === "mp3";
    $("rateSeg").hidden = settings.format !== "mp3";
    // FLAC has no 32-bit float: it is written as 24-bit.
    $("bitsSeg").lastElementChild.textContent = settings.format === "flac" ? "32-bit (saved as 24)" : "32-bit float";
    const beside = settings.where === "beside";
    $("folderPath").textContent = beside ? "The parts go in the same folder as the song they came from." : settings.folder || "";
    $("folderBtn").hidden = beside;
    drawAll();
    paintMeters();
  }
  $("folderBtn").addEventListener("click", async () => {
    try { const p = await call("folder"); if (p) { settings.folder = p; paintSettings(); } } catch (err) { fail(err); }
  });
  $("outBtn").addEventListener("click", () => call("open_out").catch(fail));

  // ---------------------------------------------------------------- songs
  const detail = (j) => (j.format === "mp3" ? `MP3 ${j.mp3Rate || 320}` : `${String(j.format).toUpperCase()} ${j.wavBits === 32 && j.format === "flac" ? 24 : j.wavBits || 16}-bit`);
  const tempoKey = (j) => [j.bpm ? `${Math.round(j.bpm)} BPM` : "", j.key ? `${j.key}${j.camelot ? ` (${j.camelot})` : ""}` : "", j.energy ? `energy ${j.energy}` : ""].filter(Boolean).join(" · ");
  const stateText = (j) => {
    if (j.status === "queued") return "Waiting its turn";
    if (j.status === "working") {
      if (j.step === "Separating" && j.total) return `Separating, ${Math.round((j.done / j.total) * 100)}%${j.eta != null && j.done > 0 ? ` · ${left(j.eta)}` : ""}`;
      return `${j.step || "Starting"}…`;
    }
    if (j.status === "done") {
      const what = [...j.stems.map((s) => s.label), ...(j.stems.length ? [] : (j.extras || []).map((x) => x.label))].join(", ");
      return [what, detail(j), j.seconds ? fmt(j.seconds) : "", tempoKey(j)].filter(Boolean).join(" · ");
    }
    if (j.status === "stopped") return "Stopped";
    return j.error || "Something went wrong.";
  };
  const act = (label, fn, cls = "btn small", title = null) => h("button", { type: "button", class: cls, text: label, title, onclick: (e) => { e.stopPropagation(); fn().catch(fail); } });
  const row = (j) => {
    const acts = [];
    if (j.status === "queued" || j.status === "working") acts.push(act("Stop", async () => { jobs = await call("stop", { id: j.id }); render(); }));
    if (j.status === "stopped" || j.status === "error") acts.push(act("Try again", async () => { jobs = await call("retry", { id: j.id }); render(); }));
    if (j.status === "done") {
      if (j.stems.length) acts.push(act("Remix", async () => window.Remix.open(j.id), "btn small", "Rebuild this song as an electro or trance track"));
      acts.push(act("Split again", async () => addResult(await call("resplit", { id: j.id }), true), "btn small", "Split this song again with the settings as they are now"));
      acts.push(act("Open folder", () => call("show", { id: j.id })));
    }
    if (j.status !== "working") acts.push(act("Remove", async () => { if (openId === j.id) closeMixer(); jobs = await call("remove", { id: j.id }); render(); }, "btn small quiet", "Takes it off this list. The files stay."));
    const li = h("li", { class: `song ${j.status}${openId === j.id ? " open" : ""}`, "data-id": j.id, title: j.status === "done" ? "Open in the mixer" : null }, [
      h("span", { class: "name", text: j.title }),
      h("span", { class: "acts" }, acts),
      h("span", { class: `state${j.status === "error" ? " bad" : ""}`, text: stateText(j) }),
      j.status === "working" ? h("span", { class: "bar" }, [h("i", { style: `width:${j.total ? Math.round((j.done / j.total) * 100) : 0}%` })]) : null,
    ]);
    if (j.status === "done") {
      li.tabIndex = 0;
      li.addEventListener("click", () => openMixer(j.id));
      li.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === li) openMixer(j.id); });
    }
    return li;
  };
  const render = () => {
    $("empty").hidden = jobs.length > 0;
    $("songsWrap").hidden = jobs.length === 0 || !$("remix").hidden;
    $("search").hidden = jobs.length < 2;
    const waiting = jobs.filter((j) => j.status === "queued" || j.status === "working").length;
    const done = jobs.filter((j) => j.status === "done").length;
    $("count").textContent = [done ? `${done} done` : "", waiting ? `${waiting} to go` : ""].filter(Boolean).join(" · ");
    $("stopAllBtn").hidden = waiting < 2;
    $("clearBtn").hidden = jobs.length - waiting < 2;
    const f = filter.trim().toLowerCase();
    const shown = f ? jobs.filter((j) => j.title.toLowerCase().includes(f)) : jobs;
    $("list").replaceChildren(...shown.map(row));
    $("nomatch").hidden = !(f && !shown.length);
    if (openId && !jobs.some((j) => j.id === openId && j.status === "done")) closeMixer();
  };
  $("search").addEventListener("input", (e) => { filter = e.target.value; render(); });
  $("stopAllBtn").addEventListener("click", async () => { try { jobs = await call("stop_all"); render(); } catch (err) { fail(err); } });
  $("clearBtn").addEventListener("click", async () => { try { closeMixer(); jobs = await call("clear"); render(); } catch (err) { fail(err); } });
  const addResult = (r, again = false) => {
    if (!r) return;
    jobs = r.jobs;
    render();
    const bits = [];
    if (r.added) bits.push(again ? "Splitting it again with the settings as they are now." : `Added ${r.added} song${r.added === 1 ? "" : "s"}.`);
    if (r.already) bits.push(`${r.already} ${r.already === 1 ? "was" : "were"} already waiting.`);
    if (r.skipped) bits.push(`${r.skipped} ${r.skipped === 1 ? "item wasn't" : "items weren't"} music.`);
    if (!r.added && !r.already && !r.skipped) bits.push("No music was found in that.");
    toast(bits.join(" "), !r.added && !r.already);
  };
  const add = () => call("add").then((r) => addResult(r)).catch(fail);
  $("addBtn").addEventListener("click", add);
  $("addBtn2").addEventListener("click", add);

  // Two short notes when the whole queue is done.
  const chime = () => {
    try {
      audio();
      const t = ctx.currentTime + 0.05;
      [[660, 0], [880, 0.16]].forEach(([f, d]) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = "sine"; o.frequency.value = f;
        g.gain.setValueAtTime(0, t + d); g.gain.linearRampToValueAtTime(0.18, t + d + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t + d + 0.5);
        o.connect(g); g.connect(ctx.destination); o.start(t + d); o.stop(t + d + 0.55);
      });
      window.__fsChimes = (window.__fsChimes || 0) + 1;
    } catch (e) { /* no sound device */ }
  };
  window.fsEvent = (e) => {
    if (e.type === "job") {
      const i = jobs.findIndex((j) => j.id === e.job.id);
      if (i < 0) return;
      const was = jobs[i].status;
      jobs[i] = { ...jobs[i], ...e.job };
      const li = $("list").querySelector(`[data-id="${e.job.id}"]`);
      if (li) li.replaceWith(row(jobs[i]));
      if (was !== jobs[i].status) {
        render();
        if (jobs[i].status === "done") {
          toast(jobs[i].note || `"${jobs[i].title}" is split.`, false, jobs[i].note ? 9000 : 4000);
          // Not while the Mashup or the Remix is open: the song waits in the list.
          if (!openId && $("mash").hidden && $("remix").hidden) openMixer(jobs[i].id);
        }
      }
    } else if (e.type === "order") {
      const by = new Map(jobs.map((j) => [j.id, j]));
      jobs = e.ids.map((id) => by.get(id)).filter(Boolean);
      render();
    } else if (e.type === "idle") {
      if (settings.sound) chime();
      call("attention").catch(() => {});
    }
  };

  // ---------------------------------------------------------------- dropped files
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
  window.addEventListener("dragenter", (e) => { if (hasFiles(e)) { e.preventDefault(); dragDepth++; $("dropveil").hidden = false; } });
  window.addEventListener("dragover", (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } });
  window.addEventListener("dragleave", (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; $("dropveil").hidden = true; } });
  const dropAcked = new Set();
  window.fsDropAck = (id) => dropAcked.add(id);
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    $("dropveil").hidden = true;
    const files = [...e.dataTransfer.files];
    if (!files.length) return;
    const wv = window.chrome && window.chrome.webview;
    if (!wv || !wv.postMessageWithAdditionalObjects) { toast("Dropping files needs a newer Microsoft Edge WebView2. Use Add songs instead.", true); return; }
    const id = ++seq;
    const done = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    // WebView2 now and then loses a message carrying files, so it is sent
    // again until the app answers; the app acts on each drop only once.
    let tries = 0;
    const send = () => {
      if (!pending.has(id) || dropAcked.has(id)) return;
      if (tries++ >= 5) { pending.delete(id); toast("The dropped files couldn't be read. Try dropping them again.", true); return; }
      try { wv.postMessageWithAdditionalObjects(JSON.stringify({ fsDrop: id }), files); } catch (err) { /* tried again below */ }
      setTimeout(send, 1200);
    };
    send();
    done.then((r) => addResult(r)).catch(fail);
  });

  // ---------------------------------------------------------------- mixer
  let ctx = null;
  let master = null, bus = null;
  // Recording: what the mixer plays, kept while Record is on. It only runs
  // while the song is playing, so a pause leaves no gap. Kept as 16-bit at
  // half level, so parts turned up past full are held without clipping; the
  // take is brought back up (or down, if it was too loud) when it is saved.
  const REC_MAX = 20 * 60;
  const rec = { on: false, chunks: [], frames: 0, peak: 0, id: null,
    take(l, r) {
      const out = new Int16Array(l.length * 2);
      for (let i = 0; i < l.length; i++) {
        const a = Math.abs(l[i]), b = Math.abs(r[i]);
        if (a > this.peak) this.peak = a; if (b > this.peak) this.peak = b;
        out[i * 2] = Math.max(-32767, Math.min(32767, l[i] * 16383)); out[i * 2 + 1] = Math.max(-32767, Math.min(32767, r[i] * 16383));
      }
      this.chunks.push(out); this.frames += l.length;
      if (this.frames / ctx.sampleRate >= REC_MAX) setTimeout(() => recStop("Recordings stop at 20 minutes. "), 0);
    } };
  // Tidying what is saved from the mixer: hiss taken off, and made louder. Remembered between songs.
  const finish = (() => { try { const f = JSON.parse(localStorage.getItem("fsfinish") || "{}"); return { hiss: [0, 1, 2].includes(f.hiss) ? f.hiss : 0, louder: f.louder >= 0 && f.louder <= 12 ? f.louder : 0 }; } catch (e) { return { hiss: 0, louder: 0 }; } })();
  const paintFinish = () => { $("hissSel").value = String(finish.hiss); $("louder").value = String(finish.louder); $("louderSay").textContent = finish.louder ? `+${finish.louder} dB` : "as it is"; try { localStorage.setItem("fsfinish", JSON.stringify(finish)); } catch (e) { /* not remembered */ } };
  const paintRec = () => {
    const b = $("recBtn");
    b.setAttribute("aria-pressed", String(rec.on));
    b.textContent = rec.on ? `Stop recording ${fmt(rec.frames / (ctx ? ctx.sampleRate : 44100))}` : "Record";
  };
  function recStart() {
    if (rec.on || rec.saving || !mix.buffers.length) return;
    Object.assign(rec, { on: true, chunks: [], frames: 0, peak: 0, id: mix.id });
    paintRec();
    rec.timer = setInterval(paintRec, 500);
    if (!mix.playing) play();
    toast("Recording. Mute parts, bring them back, move the volumes: what you hear is what is kept. Press Stop recording when you are done.", false, 7000);
  }
  async function recStop(why = "") {
    if (!rec.on) return;
    rec.on = false; clearInterval(rec.timer); paintRec();
    const { chunks, frames, peak, id } = rec, sr = ctx.sampleRate;
    rec.chunks = [];
    if (frames < sr * 0.5) { toast(`${why}Nothing was recorded: press Record, then let it play.`, true); return; }
    // Up to full level; a take that went over is turned down as a whole instead of being chopped.
    const over = peak > 0.98, gain = over ? (0.9 / peak) * 2 : 2;
    const wav = new ArrayBuffer(44 + frames * 4), v = new DataView(wav), put = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    put(0, "RIFF"); v.setUint32(4, 36 + frames * 4, true); put(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); put(36, "data"); v.setUint32(40, frames * 4, true);
    const pcm = new Int16Array(wav, 44);
    let at = 0;
    for (const c of chunks) { for (let i = 0; i < c.length; i++) pcm[at + i] = Math.max(-32767, Math.min(32767, Math.round(c[i] * gain))); at += c.length; }
    rec.saving = true; $("recBtn").disabled = true;
    toast(`${why}Saving the recording…`, false, 60000);
    try {
      const res = await fetch(`record-out?id=${encodeURIComponent(id)}&hiss=${finish.hiss}&louder=${finish.louder}`, { method: "POST", body: wav });
      const out = await res.json();
      if (!res.ok) throw new Error(out);
      const j = jobs.find((x) => x.id === id);
      if (j) { j.extras = [...(j.extras || []), { label: out.label, file: out.name }]; if (mix.id === id) { mix.job = j; paintExtras(); } }
      window.__recSaved = { ...out, secs: frames / sr, peak, over };
      toast(`${why}Saved ${out.name} (${fmt(frames / sr)}). It is listed under Also saved, below the parts.${over ? " The take was louder than a file can hold, so the whole of it was turned down to keep it clean." : ""}`, false, 9000);
    } catch (err) { fail(err); } finally { rec.saving = false; $("recBtn").disabled = !mix.buffers.length; }
  }
  // New beat: the song's own drums swapped, in this window only, for a new
  // beat at the song's tempo and on its bar lines. It plays where the song's
  // drums play and rests where they rest, at about their level.
  const beat = { on: false, i: -1, orig: null, peaks: null, style: "electro_house", seed: 1, busy: false };
  const beatStatus = (t) => { $("beatStatus").textContent = t || ""; };
  function beatOff(quiet) {
    if (beat.on && beat.orig && mix.buffers[beat.i]) restart(() => { mix.buffers[beat.i] = beat.orig; });
    Object.assign(beat, { on: false, i: -1, orig: null, peaks: null });
    $("beatBar").hidden = true;
    if (!quiet) drawAll();
  }
  async function beatMake() {
    if (beat.busy || !mix.job || !mix.buffers.length) return;
    const i = mix.job.stems.findIndex((s) => s.key === "drums");
    if (i < 0) { toast("This song has no drums part to swap. Split it again with Drums ticked.", true); return; }
    const token = mix.token, j = mix.job;
    if (!$("beatStyle").options.length) { $("beatStyle").replaceChildren(...window.Remix.styles().map(([v, name]) => h("option", { value: v, text: name }))); $("beatStyle").value = beat.style; }
    beat.busy = true; $("beatBar").hidden = false;
    for (const b of $("beatBar").querySelectorAll("button, select")) b.disabled = true;
    try {
      if (!(j.bpm > 0) || j.grid == null) { beatStatus("Finding the song's tempo…"); Object.assign(j, await call("analyse", { id: j.id })); }
      beatStatus("Writing the beat…");
      const sr = ctx.sampleRate, orig = beat.orig || mix.buffers[i];
      const loop = await window.Remix.beatLoop(beat.style, beat.seed, j.bpm, sr);
      if (token !== mix.token) return;
      const N = orig.length, bar = (240 / j.bpm) * sr, g0 = (j.grid || 0) * sr;
      const L = new Float32Array(N), R = new Float32Array(N);
      for (let k = -1; ; k++) {
        const at = Math.round(g0 + k * 4 * bar);
        if (at >= N) break;
        for (let n = Math.max(0, -at), end = Math.min(loop.l.length, N - at); n < end; n++) { L[at + n] += loop.l[n]; R[at + n] += loop.r[n]; }
      }
      // Where the song's own drums play, bar by bar.
      const o = orig.getChannelData(0), first = -Math.ceil(g0 / bar), bars = [];
      for (let b = first; g0 + b * bar < N; b++) {
        const a = Math.max(0, Math.round(g0 + b * bar)), e = Math.min(N, Math.round(g0 + (b + 1) * bar));
        let s = 0; for (let n = a; n < e; n += 4) s += o[n] * o[n];
        bars.push({ a, e, rms: Math.sqrt(s / Math.max(1, (e - a) / 4)) });
      }
      const sorted = bars.map((b) => b.rms).sort((x, y) => x - y), top = sorted[Math.floor(sorted.length * 0.9)] || 0;
      let was = 0, so = 0, sn = 0, cnt = 0;
      const ramp = Math.round(sr * 0.008);
      for (const b of bars) {
        const on = top > 0.002 && b.rms > top * 0.2 ? 1 : 0;
        for (let n = b.a; n < b.e; n++) {
          const g = n - b.a < ramp ? was + (on - was) * ((n - b.a) / ramp) : on;
          L[n] *= g; R[n] *= g;
          if (on && (n & 3) === 0) { so += o[n] * o[n]; sn += L[n] * L[n]; cnt++; }
        }
        was = on;
      }
      const level = sn > 0 ? clamp(Math.sqrt(so / sn), 0.2, 3) : 1;
      const buf = ctx.createBuffer(2, N, sr), peaks = new Array(800).fill(0);
      for (let n = 0; n < N; n++) { L[n] *= level; R[n] *= level; const k = Math.floor((n / N) * 800), v = Math.abs(L[n]); if (v > peaks[k]) peaks[k] = v; }
      buf.copyToChannel(L, 0); buf.copyToChannel(R, 1);
      Object.assign(beat, { on: true, i, orig, peaks: peaks.map((v) => Math.min(255, Math.round(v * 255))) });
      restart(() => { mix.buffers[i] = buf; });
      drawAll();
      beatStatus(`${window.Remix.styles().find((s) => s[0] === beat.style)[1]} beat at the song's ${Math.round(j.bpm * 10) / 10} BPM, pattern ${beat.seed}. Press Play to try it.`);
      window.__beat = { style: beat.style, seed: beat.seed, level, on: bars.filter((b) => top > 0.002 && b.rms > top * 0.2).length, bars: bars.length };
    } catch (err) { fail(err); beatStatus(""); if (!beat.on) $("beatBar").hidden = true; } finally {
      beat.busy = false;
      for (const b of $("beatBar").querySelectorAll("button, select")) b.disabled = false;
    }
  }
  // What the mixer is playing now, start to finish, as an MP3 beside the song.
  async function beatSave() {
    if (!mix.job || !mix.buffers.length || beat.busy) return;
    if (!heard().some(Boolean)) { toast("Every part is muted, so there's nothing to save.", true); return; }
    const id = mix.id, sr = ctx.sampleRate, n = Math.ceil(mix.dur * sr);
    beat.busy = true; $("beatSave").disabled = true; beatStatus("Making the MP3…");
    try {
      const off = new OfflineAudioContext(2, n, sr);
      mix.buffers.forEach((b, i) => {
        if (!effective(i)) return;
        const s = off.createBufferSource(), g = off.createGain(), sp = off.createChannelSplitter(2), l = off.createGain(), r = off.createGain(), m = off.createChannelMerger(2);
        const [gl, gr] = sides(mix.pan[i]);
        s.buffer = b; g.gain.value = effective(i); g.channelCount = 2; g.channelCountMode = "explicit"; l.gain.value = gl; r.gain.value = gr;
        s.connect(g); g.connect(sp); sp.connect(l, 0); sp.connect(r, 1); l.connect(m, 0, 0); r.connect(m, 0, 1); m.connect(off.destination); s.start(0);
      });
      const out = await off.startRendering(), a = out.getChannelData(0), b = out.getChannelData(1);
      let peak = 0; for (let k = 0; k < n; k++) { const x = Math.abs(a[k]), y = Math.abs(b[k]); if (x > peak) peak = x; if (y > peak) peak = y; }
      const gain = peak > 0.98 ? 0.9 / peak : 1;
      const res = await fetch(`record-out?id=${encodeURIComponent(id)}&label=${encodeURIComponent(beat.on ? "New beat" : "Mix")}&hiss=${finish.hiss}&louder=${finish.louder}`, { method: "POST", body: wav16(a, b, sr, gain) });
      const saved = await res.json();
      if (!res.ok) throw new Error(saved);
      const j = jobs.find((x) => x.id === id);
      if (j) { j.extras = [...(j.extras || []), { label: saved.label, file: saved.name }]; if (mix.id === id) { mix.job = j; paintExtras(); } }
      window.__beatSaved = { ...saved, secs: n / sr, peak };
      beatStatus("");
      toast(`Saved ${saved.name}. It is listed under Also saved, below the parts.${gain < 1 ? " It was louder than a file can hold, so the whole of it was turned down to keep it clean." : ""}`, false, 8000);
    } catch (err) { fail(err); beatStatus(""); } finally { beat.busy = false; $("beatSave").disabled = false; }
  }
  // Two channels of floats as a 16-bit WAV.
  const wav16 = (a, b, sr, gain = 1) => {
    const n = a.length, buf = new ArrayBuffer(44 + n * 4), v = new DataView(buf), put = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    put(0, "RIFF"); v.setUint32(4, 36 + n * 4, true); put(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); put(36, "data"); v.setUint32(40, n * 4, true);
    const pcm = new Int16Array(buf, 44);
    for (let i = 0; i < n; i++) { pcm[i * 2] = Math.max(-32767, Math.min(32767, Math.round(a[i] * gain * 32767))); pcm[i * 2 + 1] = Math.max(-32767, Math.min(32767, Math.round(b[i] * gain * 32767))); }
    return buf;
  };
  const audio = () => {
    if (!ctx) {
      ctx = new AudioContext({ latencyHint: "interactive" });
      master = ctx.createGain();
      master.gain.value = Number($("masterVol").value) / 100;
      master.connect(ctx.destination);
      // Everything the mixer plays passes through here, before the Volume
      // knob, so a recording is the same whatever the speakers are set to.
      bus = ctx.createGain();
      bus.connect(master);
      const tap = ctx.createScriptProcessor(4096, 2, 2), mute = ctx.createGain();
      mute.gain.value = 0;
      bus.connect(tap); tap.connect(mute); mute.connect(ctx.destination);
      tap.onaudioprocess = (e) => { if (rec.on && mix.playing) rec.take(e.inputBuffer.getChannelData(0), e.inputBuffer.getChannelData(1)); };
    }
    return ctx;
  };
  const mix = { id: null, job: null, buffers: [], chains: [], nodes: [], vol: [], pan: [], mute: [], solo: [], playing: false, at: 0, started: 0, dur: 0, rate: 1,
    loop: false, a: null, b: null, token: 0, raf: 0 };
  const loopReady = () => mix.a != null && mix.b != null && mix.b - mix.a >= 0.2;
  const looping = () => mix.loop && loopReady();

  const effective = (i) => {
    const anySolo = mix.solo.some(Boolean);
    if (mix.mute[i] || (anySolo && !mix.solo[i])) return 0;
    return mix.vol[i];
  };
  // Left/right the way a balance knob works: the far side fades, the near side stays.
  const sides = (p) => [Math.min(1, 1 - p), Math.min(1, 1 + p)];
  const applyGains = () => {
    mix.chains.forEach((c, i) => {
      c.gain.gain.setTargetAtTime(effective(i), ctx.currentTime, 0.015);
      const [l, r] = sides(mix.pan[i]);
      c.l.gain.setTargetAtTime(l, ctx.currentTime, 0.015);
      c.r.gain.setTargetAtTime(r, ctx.currentTime, 0.015);
    });
    [...$("lanes").children].forEach((lane, i) => {
      lane.classList.toggle("off", effective(i) === 0);
      lane.querySelector(".m").setAttribute("aria-pressed", String(!!mix.mute[i]));
      lane.querySelector(".s").setAttribute("aria-pressed", String(!!mix.solo[i]));
      lane.querySelector(".vol").value = String(Math.round(mix.vol[i] * 100));
      lane.querySelector(".pan").value = String(Math.round(mix.pan[i] * 100));
    });
    paintQuick();
  };
  // Where the playhead is, in the song's own seconds.
  const pos = () => {
    if (!mix.playing) return mix.at;
    let p = mix.at + (ctx.currentTime - mix.started) * mix.rate;
    if (looping() && mix.at < mix.b && p >= mix.b) p = mix.a + ((p - mix.b) % (mix.b - mix.a));
    return Math.min(mix.dur, Math.max(0, p));
  };
  const stopNodes = () => {
    for (const n of mix.nodes) { try { n.stop(); } catch (e) { /* not started */ } n.disconnect(); }
    mix.nodes = [];
  };
  const pause = () => {
    if (!mix.playing) return;
    mix.at = pos();
    mix.playing = false;
    stopNodes();
    cancelAnimationFrame(mix.raf);
    $("playBtn").textContent = "Play";
    drawAll();
    paintMeters();
  };
  const play = () => {
    if (mix.playing || !mix.buffers.length) return;
    if (mix.at >= mix.dur - 0.05) mix.at = 0;
    if (looping() && (mix.at < mix.a || mix.at >= mix.b)) mix.at = mix.a;
    ctx.resume();
    const when = ctx.currentTime + 0.03;
    mix.nodes = mix.buffers.map((b, i) => {
      const n = ctx.createBufferSource();
      n.buffer = b;
      n.playbackRate.value = mix.rate;
      if (looping()) { n.loop = true; n.loopStart = mix.a; n.loopEnd = Math.min(mix.b, b.duration); }
      n.connect(mix.chains[i].gain);
      n.start(when, mix.at);
      return n;
    });
    mix.started = when;
    mix.playing = true;
    $("playBtn").textContent = "Pause";
    const tick = () => {
      if (!mix.playing) return;
      if (!looping() && pos() >= mix.dur) { pause(); mix.at = 0; drawAll(); recStop("The song ended. "); return; }
      drawAll();
      paintMeters();
      mix.raf = requestAnimationFrame(tick);
    };
    mix.raf = requestAnimationFrame(tick);
  };
  // Anything that changes how the sources were started: stop and start again where we are.
  const restart = (change) => {
    const was = mix.playing;
    if (was) pause();
    change();
    if (was) play(); else drawAll();
  };
  const seek = (t) => restart(() => { mix.at = clamp(t, 0, Math.max(0, mix.dur - 0.01)); });
  $("playBtn").addEventListener("click", () => (mix.playing ? pause() : play()));
  $("speedSel").addEventListener("change", (e) => restart(() => { mix.rate = Number(e.target.value); }));
  $("masterVol").addEventListener("input", (e) => { if (master) master.gain.setTargetAtTime(Number(e.target.value) / 100, ctx.currentTime, 0.015); });

  // Loop
  const paintLoop = () => {
    $("loopBtn").setAttribute("aria-pressed", String(mix.loop));
    $("loopText").textContent = loopReady() ? `${fmt(mix.a)} to ${fmt(mix.b)}` : mix.a != null ? `from ${fmt(mix.a)}` : "";
    drawAll();
  };
  const setLoop = (a, b, on) => restart(() => {
    mix.a = a; mix.b = b;
    if (on != null) mix.loop = on;
    if (!loopReady()) mix.loop = mix.loop && false;
  });
  $("loopBtn").addEventListener("click", () => {
    if (!loopReady()) { toast("Choose the loop first: hold Shift and drag across a waveform, or use Start and End while it plays."); return; }
    restart(() => { mix.loop = !mix.loop; });
    paintLoop();
  });
  const markA = () => { const p = pos(); setLoop(p, mix.b != null && mix.b > p + 0.2 ? mix.b : null, null); paintLoop(); };
  const markB = () => {
    const p = pos();
    if (mix.a == null || p - mix.a < 0.2) { toast("Set the loop's start first, then its end further on."); return; }
    setLoop(mix.a, p, true); paintLoop();
  };
  $("loopA").addEventListener("click", markA);
  $("loopB").addEventListener("click", markB);

  const paintMeters = () => {
    const lanes = [...$("lanes").children];
    lanes.forEach((lane, i) => {
      const m = lane.querySelector(".meter");
      const c = mix.chains[i];
      if (!settings.meters || !mix.playing || !c) { m.style.width = "0"; return; }
      c.an.getFloatTimeDomainData(c.buf);
      let pk = 0;
      for (let k = 0; k < c.buf.length; k++) { const v = Math.abs(c.buf[k]); if (v > pk) pk = v; }
      c.level = Math.max(pk, (c.level || 0) * 0.86);
      m.style.width = `${Math.min(100, Math.round(c.level * 100))}%`;
    });
  };

  const drawLane = (canvas, peaks, color, p) => {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), hgt = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== hgt) { canvas.width = w; canvas.height = hgt; }
    const g = canvas.getContext("2d");
    g.clearRect(0, 0, w, hgt);
    const style = settings.wave || "solid";
    const half = style === "mirror";
    const mid = half ? hgt - 1 : hgt / 2;
    const room = half ? hgt - 3 : mid - 1;
    const n = peaks.length;
    const split = Math.round(p * w);
    if (loopReady()) {
      g.globalAlpha = mix.loop ? 0.22 : 0.1;
      g.fillStyle = css("--playhead") || "#fd0";
      g.fillRect((mix.a / mix.dur) * w, 0, ((mix.b - mix.a) / mix.dur) * w, hgt);
    }
    g.fillStyle = color;
    const step = style === "bars" ? Math.max(3, Math.round(4 * dpr)) : 1;
    const wide = style === "bars" ? Math.max(1, step - Math.round(dpr)) : 1;
    for (let x = 0; x < w; x += step) {
      const a = Math.floor((x / w) * n), b = Math.max(a + 1, Math.floor(((x + step) / w) * n));
      let v = 0;
      for (let k = a; k < b && k < n; k++) if (peaks[k] > v) v = peaks[k];
      const y = Math.max(dpr * 0.5, (v / 255) * room);
      // Still to come: the part's own colour, fainter.
      g.globalAlpha = x < split ? 1 : 0.45;
      if (half) g.fillRect(x, mid - y, wide, y + 1); else g.fillRect(x, mid - y, wide, y * 2);
    }
    g.globalAlpha = 1;
    g.fillStyle = css("--playhead") || "#fd0";
    g.fillRect(Math.min(w - 2 * dpr, split), 0, Math.max(1, Math.round(2 * dpr)), hgt);
  };
  function drawAll() {
    const p = mix.dur ? pos() / mix.dur : 0;
    $("time").textContent = `${fmt(pos())} / ${fmt(mix.dur)}`;
    if (!mix.job) return;
    [...$("lanes").children].forEach((lane, i) => drawLane(lane.querySelector("canvas"), (beat.on && beat.i === i ? beat.peaks : mix.job.peaks[i]) || [], css(`--st-${mix.job.stems[i].key}`) || "#888", p));
  }
  window.addEventListener("resize", drawAll);
  window.addEventListener("lookchange", drawAll);

  // Quick mixes: which parts are heard.
  const QUICK = [
    ["Everything", () => true, "Full mix", null],
    ["Instrumental", (k) => k !== "vocals", "Instrumental", "vocals"],
    ["Vocals only", (k) => k === "vocals", "Acapella", "vocals"],
    ["No drums", (k) => k !== "drums", "No drums", "drums"],
    ["No bass", (k) => k !== "bass", "No bass", "bass"],
  ];
  const heard = () => mix.job.stems.map((_, i) => effective(i) > 0);
  const flat = () => !mix.vol.some((v, i) => heard()[i] && Math.abs(v - 1) > 0.005) && !mix.pan.some((v, i) => heard()[i] && Math.abs(v) > 0.005);
  const quickMatch = () => {
    if (!mix.job || !mix.job.stems.length || !flat()) return null;
    const on = heard();
    return QUICK.find(([, f, , needs]) => (!needs || mix.job.stems.some((s) => s.key === needs)) && mix.job.stems.every((s, i) => f(s.key) === on[i])) || null;
  };
  const paintQuick = () => {
    const m = quickMatch();
    for (const b of $("quick").children) b.setAttribute("aria-pressed", String(!!m && m[0] === b.textContent));
  };
  const mixName = () => {
    const m = quickMatch();
    if (m) return m[2];
    const on = heard();
    const off = mix.job.stems.filter((_, i) => !on[i]).map((s) => s.label.toLowerCase());
    if (!off.length) return "My mix";
    return `No ${off.join(" or ")}${flat() ? "" : " (my mix)"}`;
  };

  function closeMixer() {
    recStop();
    beatOff(true);
    pause();
    mix.token++;
    mix.id = null; mix.job = null; mix.buffers = []; mix.dur = 0; mix.at = 0; mix.a = null; mix.b = null; mix.loop = false;
    for (const c of mix.chains) { c.gain.disconnect(); c.merge.disconnect(); c.an.disconnect(); }
    mix.chains = [];
    openId = null;
    if (window.Fit) window.Fit.mixerCues(null);
    $("mixer").hidden = true;
    for (const li of $("list").children) li.classList.remove("open");
  }
  $("closeMix").addEventListener("click", closeMixer);
  const paintExtras = () => {
    const j = mix.job;
    const kids = [];
    if (j && j.extras && j.extras.length) {
      kids.push(h("span", { text: "Also saved:" }));
      for (const x of j.extras) kids.push(h("button", { type: "button", text: x.label, title: `Show ${x.file}`, onclick: () => call("show_path", { path: `${j.dir}\\${x.file}` }).catch(fail) }));
    }
    $("extras").replaceChildren(...kids);
  };
  const FILE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7v11h18V9h-9l-2-2z"/></svg>';
  const openMixer = async (id) => {
    const j = jobs.find((x) => x.id === id && x.status === "done");
    if (!j) return;
    if (mix.id === id) return;
    closeMixer();
    const token = ++mix.token;
    openId = id;
    mix.id = id; mix.job = j;
    mix.vol = j.stems.map(() => 1); mix.pan = j.stems.map(() => 0); mix.mute = j.stems.map(() => false); mix.solo = j.stems.map(() => false);
    mix.dur = j.seconds || 0;
    for (const li of $("list").children) li.classList.toggle("open", li.dataset.id === id);
    $("mixTitle").textContent = j.title;
    $("mixInfo").textContent = tempoKey(j);
    $("mixInfo").hidden = !tempoKey(j);
    $("mixNote").textContent = j.note || "";
    $("mixNote").hidden = !j.note;
    $("nolanes").hidden = j.stems.length > 0;
    $("quick").replaceChildren(...(j.stems.length > 1 ? QUICK.filter(([, , , needs]) => !needs || j.stems.some((s) => s.key === needs)) : []).map(([label, f]) => h("button", { type: "button", class: "btn small", text: label, "aria-pressed": "false", onclick: () => {
      mix.solo = j.stems.map(() => false);
      mix.mute = j.stems.map((s) => !f(s.key));
      mix.vol = j.stems.map(() => 1);
      mix.pan = j.stems.map(() => 0);
      applyGains();
    } })));
    $("lanes").replaceChildren(...j.stems.map((s, i) => {
      const canvas = h("canvas", { title: "Click to jump there. Hold Shift and drag to choose a loop." });
      const at = (e) => { const r = canvas.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1) * mix.dur; };
      let drag = null;
      canvas.addEventListener("pointerdown", (e) => {
        canvas.setPointerCapture(e.pointerId);
        if (e.shiftKey) { drag = at(e); } else { drag = null; seek(at(e)); }
      });
      canvas.addEventListener("pointermove", (e) => {
        if (!(e.buttons & 1)) return;
        if (drag != null) { const t = at(e); mix.a = Math.min(drag, t); mix.b = Math.max(drag, t); paintLoop(); } else seek(at(e));
      });
      canvas.addEventListener("pointerup", () => {
        if (drag == null) return;
        drag = null;
        if (loopReady()) { const a = mix.a, b = mix.b; setLoop(a, b, true); if (!mix.playing) mix.at = a; } else { mix.a = null; mix.b = null; mix.loop = false; }
        paintLoop();
      });
      return h("div", { class: "lane", style: `--c: var(--st-${s.key})` }, [
        h("span", { class: "nm" }, [h("i"), h("span", { text: s.label })]),
        h("button", { type: "button", class: "tg m", text: "M", title: `Mute ${s.label} (${i + 1})`, "aria-label": `Mute ${s.label}`, "aria-pressed": "false", onclick: () => { mix.mute[i] = !mix.mute[i]; applyGains(); } }),
        h("button", { type: "button", class: "tg s", text: "S", title: `Solo ${s.label}: hear only this (Shift+${i + 1})`, "aria-label": `Solo ${s.label}`, "aria-pressed": "false", onclick: () => { mix.solo[i] = !mix.solo[i]; applyGains(); } }),
        h("input", { type: "range", class: "vol", min: "0", max: "150", value: "100", title: `${s.label} volume. Double-click to reset.`, "aria-label": `${s.label} volume`,
          oninput: (e) => { mix.vol[i] = Number(e.target.value) / 100; applyGains(); }, ondblclick: () => { mix.vol[i] = 1; applyGains(); } }),
        h("input", { type: "range", class: "pan", min: "-100", max: "100", value: "0", title: `${s.label} left or right. Double-click to centre.`, "aria-label": `${s.label} left or right`,
          oninput: (e) => { const v = Number(e.target.value); mix.pan[i] = Math.abs(v) < 8 ? 0 : v / 100; applyGains(); }, ondblclick: () => { mix.pan[i] = 0; applyGains(); } }),
        h("span", { class: "wavebox" }, [canvas, h("i", { class: "meter" }), s.key === "drums" ? h("button", { type: "button", class: "newbeat", text: "New beat", title: "Swap this song's drums for a new beat, try it, and save it as an MP3", onclick: () => { if (!beat.on) beatMake(); else $("beatBar").hidden = false; } }) : null]),
        h("button", { type: "button", class: "file", html: FILE_ICON, title: `Show ${s.file}`, "aria-label": `Show the ${s.label} file`, onclick: () => call("show", { id, part: i }).catch(fail) }),
      ]);
    }));
    paintExtras();
    $("mixer").hidden = false;
    $("playBtn").disabled = true;
    recStop(); $("recBtn").disabled = true; beatOff(true);
    $("saveMixBtn").disabled = true;
    $("loading").hidden = j.stems.length === 0;
    paintQuick();
    paintLoop();
    if (!j.stems.length) return;
    try {
      audio();
      const bufs = [];
      // One at a time: four decoded songs at once is a lot of memory.
      for (let i = 0; i < j.stems.length; i++) {
        const r = await fetch(`part/${id}/${i}`);
        if (!r.ok) throw new Error(`"${j.stems[i].file}" has been moved or deleted.`);
        const b = await ctx.decodeAudioData(await r.arrayBuffer());
        if (token !== mix.token) return;
        bufs.push(b);
      }
      mix.buffers = bufs;
      mix.dur = Math.max(...bufs.map((b) => b.duration));
      mix.chains = bufs.map(() => {
        const gain = ctx.createGain(), split = ctx.createChannelSplitter(2), l = ctx.createGain(), r = ctx.createGain(), merge = ctx.createChannelMerger(2), an = ctx.createAnalyser();
        gain.channelCount = 2; gain.channelCountMode = "explicit";
        an.fftSize = 512;
        gain.connect(split); split.connect(l, 0); split.connect(r, 1); l.connect(merge, 0, 0); r.connect(merge, 0, 1);
        merge.connect(an); merge.connect(bus);
        return { gain, l, r, merge, an, buf: new Float32Array(512), level: 0 };
      });
      applyGains();
      $("playBtn").disabled = false;
      $("saveMixBtn").disabled = false; $("recBtn").disabled = !!rec.saving;
      drawAll();
      if (window.Fit) window.Fit.mixerCues(j, bufs);
    } catch (err) {
      if (token === mix.token) fail(err);
    } finally {
      if (token === mix.token) $("loading").hidden = true;
    }
  };

  // Saving the current mix as a new file.
  const openSave = () => {
    if (!mix.job || $("saveMixBtn").disabled) return;
    if (!heard().some(Boolean)) { toast("Every part is muted, so there's nothing to save.", true); return; }
    if (beat.on) { toast("Save this mix works from the song's own files, so it would bring the old drums back. Use Save as MP3 in the New beat bar, or Record.", true, 9000); return; }
    $("nameInput").value = mixName();
    $("mixFmt").value = mix.job.format;
    $("mixTempo").value = "100";
    $("mixKey").value = "0";
    $("loopOnlyRow").hidden = !loopReady();
    $("loopOnly").checked = false;
    if (loopReady()) $("loopOnlyText").textContent = `Only the loop (${fmt(mix.a)} to ${fmt(mix.b)})`;
    $("nameDlg").showModal();
    $("nameInput").select();
  };
  $("saveMixBtn").addEventListener("click", openSave);
  $("nameCancel").addEventListener("click", () => $("nameDlg").close());
  $("nameForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("nameInput").value.trim();
    if (!name) return;
    const tempo = Number($("mixTempo").value) / 100, semitones = Number($("mixKey").value);
    if (!(tempo >= 0.5 && tempo <= 1.5)) { toast("Speed can be from 50% to 150%.", true); return; }
    if (!(semitones >= -12 && semitones <= 12) || !Number.isInteger(semitones)) { toast("Key can move up to 12 semitones up or down.", true); return; }
    $("nameDlg").close();
    const id = mix.id;
    const args = { id, name, gains: mix.job.stems.map((_, i) => effective(i)), pans: [...mix.pan], format: $("mixFmt").value, tempo, semitones, hiss: finish.hiss, louder: finish.louder };
    if ($("loopOnly").checked && loopReady()) { args.from = mix.a; args.to = mix.b; }
    $("saveMixBtn").disabled = true;
    toast("Saving the mix…", false, 60000);
    try {
      const r = await call("save_mix", args);
      const j = jobs.find((x) => x.id === id);
      if (j && mix.id === id) { mix.job = j; paintExtras(); }
      toast(r.turnedDown > 0 ? `Saved ${r.path.split("\\").pop()}. The mix was louder than a file can hold, so the whole of it was turned down ${r.turnedDown} dB to keep it clean.` : `Saved ${r.path.split("\\").pop()}`, false, r.turnedDown > 0 ? 9000 : undefined);
    } catch (err) { fail(err); } finally { $("saveMixBtn").disabled = !mix.buffers.length; }
  });

  $("recBtn").addEventListener("click", () => (rec.on ? recStop() : recStart()));
  $("hissSel").addEventListener("change", (e) => { finish.hiss = Number(e.target.value); paintFinish(); });
  $("louder").addEventListener("input", (e) => { finish.louder = Number(e.target.value); paintFinish(); });
  $("louder").addEventListener("dblclick", () => { finish.louder = 0; paintFinish(); });
  paintFinish();
  window.__finish = finish;
  $("beatStyle").addEventListener("change", (e) => { beat.style = e.target.value; beat.seed = 1; beatMake(); });
  $("beatNext").addEventListener("click", () => { beat.seed++; beatMake(); });
  $("beatBack").addEventListener("click", () => { beatOff(); toast("The song's own drums are back."); });
  $("beatSave").addEventListener("click", beatSave);
  $("helpBtn").addEventListener("click", () => $("helpDlg").showModal());
  $("helpClose").addEventListener("click", () => $("helpDlg").close());
  document.addEventListener("keydown", (e) => {
    if (!$("mash").hidden) return;
    const typing = e.target.closest("input[type=text], input[type=search], input[type=number], select");
    if (e.ctrlKey && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === "o") { e.preventDefault(); add(); }
      else if (k === "s") { e.preventDefault(); openSave(); }
      else if (k === "f") { e.preventDefault(); if (!$("search").hidden) $("search").focus(); }
      return;
    }
    if (document.querySelector("dialog[open]") || (window.Look.isOpen && window.Look.isOpen())) return;
    if (!$("remix").hidden) return;
    if (typing) { if (e.key === "Escape") e.target.blur(); return; }
    if (e.key === "?") { $("helpDlg").showModal(); return; }
    if ($("mixer").hidden) return;
    if (e.key === "Escape") { closeMixer(); return; }
    if ($("playBtn").disabled) return;
    const n = mix.job ? mix.job.stems.length : 0;
    const digit = /^Digit([0-9])$/.exec(e.code);
    if (e.code === "Space") {
      if (e.target.closest("button")) return;
      e.preventDefault();
      mix.playing ? pause() : play();
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      if (e.target.closest("input[type=range]")) return;
      e.preventDefault();
      seek(pos() + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 1 : 5));
    } else if (e.key === "Home") { e.preventDefault(); seek(0); }
    else if (digit && digit[1] === "0") { mix.mute = mix.mute.map(() => false); mix.solo = mix.solo.map(() => false); applyGains(); }
    else if (digit && Number(digit[1]) <= n) { const i = Number(digit[1]) - 1; if (e.shiftKey) mix.solo[i] = !mix.solo[i]; else mix.mute[i] = !mix.mute[i]; applyGains(); }
    else if (e.key.toLowerCase() === "l") $("loopBtn").click();
    else if (e.key.toLowerCase() === "r") $("recBtn").click();
    else if (e.key === "[") markA();
    else if (e.key === "]") markB();
  });
  window.addEventListener("contextmenu", (e) => { if (!e.target.closest("input[type=text], input[type=search], input[type=number]")) e.preventDefault(); });
  $("lookBtn").addEventListener("click", () => window.Look.open());

  // ---------------------------------------------------------------- start
  call("init").then((r) => {
    settings = r.settings;
    jobs = r.jobs;
    $("ver").textContent = `Version ${r.version}.`;
    paintSettings();
    render();
    if (r.missing.length) {
      $("missing").textContent = `FusionStems can't split songs because these files are missing from its folder: ${r.missing.join(", ")}. Unzip FusionStems again and keep the whole folder together.`;
      $("missing").hidden = false;
    }
    if (r.recovered) toast("The window ran into a problem and was loaded again. Your songs and saved files are safe.", true, 12000);
    window.__fsReady = true;
  }).catch(fail);
  // Nothing fails silently: a fault nobody caught still tells the user something went wrong.
  let lastFault = 0;
  const fault = (what) => {
    const text = String((what && what.message) || what || "");
    if (!text || /ResizeObserver loop/.test(text)) return;
    console.error(what);
    if (Date.now() - lastFault < 10000) return;
    lastFault = Date.now();
    toast("Something went wrong there. Try it again; if it keeps happening, close FusionStems and open it again.", true, 9000);
  };
  window.addEventListener("error", (e) => fault(e.error || e.message));
  window.addEventListener("unhandledrejection", (e) => fault(e.reason));
  // For the test suite.
  window.__fs = { call, mix, jobs: () => jobs, settings: () => settings, pos, effective, addResult };
  // What the Remix screen (remix.js) borrows from here.
  window.__beatState = () => ({ on: beat.on, i: beat.i, style: beat.style, seed: beat.seed, busy: beat.busy });
  window.__app = { call, toast, fail, h, $, fmt, clamp, css, jobs: () => jobs, openId: () => openId, pauseMixer: pause, closeMixer, render, seekMixer: (t) => seek(t) };
})();
