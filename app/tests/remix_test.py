"""FusionStems Remix screen over CDP against the real exe on the Windows test VM (port 9340).
Start from tests/redeploy.sh fresh, then run.ps1 in the background.
    python3 remix_test.py <shots dir>
"""
import os, tempfile
HOST = os.environ.get("FSTEMS_TEST_HOST", "fstems-test-vm")   # ssh name of the Windows test machine
FFMPEG = os.environ.get("FFMPEG", "ffmpeg")
TMPDIR = os.environ.get("FSTEMS_TMP", tempfile.gettempdir())
import sys, time, subprocess, urllib.request, math
from array import array
from playwright.sync_api import sync_playwright
SHOTS = sys.argv[1]
FF = FFMPEG
TMP = TMPDIR
res = []
def check(n, ok, info=""):
    res.append((n, bool(ok))); print(("PASS " if ok else "FAIL ") + n + (f"  [{str(info)[:400]}]" if info != "" else ""), flush=True)
def ssh(cmd): return subprocess.run(["ssh", HOST, cmd], capture_output=True).stdout.decode("utf-8", "replace")
def ls(d): return sorted(f.strip() for f in ssh(f'dir /b "{d}" 2>nul').split("\n") if f.strip())
def wait(fn, t=20, step=0.25):
    s = time.time()
    while time.time() - s < t:
        try: v = fn()
        except Exception: v = None
        if v: return v
        time.sleep(step)
    return None
def audio(win_path):
    local = TMP + "/fetched" + win_path[win_path.rfind("."):]
    subprocess.run(["scp", "-q", HOST + ":" + win_path.replace("\\", "/"), local], check=True)
    raw = subprocess.run([FF, "-v", "error", "-i", local, "-ar", "11025", "-ac", "1", "-f", "f32le", "pipe:1"], capture_output=True).stdout
    return array("f", raw[:len(raw) // 4 * 4])
def rms(a, t0, t1):
    seg = a[int(t0 * 11025):int(t1 * 11025)]
    return math.sqrt(sum(x * x for x in seg) / max(1, len(seg)))
for _ in range(80):
    try: urllib.request.urlopen("http://127.0.0.1:9340/json", timeout=1); break
    except Exception: time.sleep(0.5)

with sync_playwright() as p:
    b = p.chromium.connect_over_cdp("http://127.0.0.1:9340")
    pg = [x for c in b.contexts for x in c.pages if "fs.localhost" in x.url][0]
    pg.set_viewport_size({"width": 1280, "height": 820})
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
    ev = pg.evaluate
    toast = lambda: ev("document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent")
    st = lambda: ev("(() => { const s = window.__rx.state(); return s && JSON.parse(JSON.stringify(s)); })()")
    tips = lambda: ev("window.__rx.tips().map(t => ({kind: t.kind, text: t.text, label: t.label || ''}))")
    cell = lambda row, i: pg.locator(f'#rxGrid tr[data-row="{row}"] td.cell button').nth(i)
    step = lambda: ev("window.__rx.engine().playing ? window.__rx.engine().position() : null")
    ready = lambda t=180: wait(lambda: ev("window.__rxReady && !document.getElementById('rxPlay').disabled && document.getElementById('rxStatus').textContent === ''"), t)
    wait(lambda: ev("window.__fsReady"), 30)

    # ---------- nothing to remix yet
    pg.click("#remixBtn")
    check("Remix with no songs says to split one first", "Split a song first" in toast() and not pg.locator("#remix").is_visible(), toast())
    check("the synth engine loaded inside FusionStems", ev("['dsp', 'sounds', 'synth', 'Engine', 'music', 'proj'].every(k => FB[k]) && !!FB.music.GENRES.trance"))

    # ---------- split a 45 second song
    pg.click("#folderBtn"); wait(lambda: pg.locator("#folderPath").inner_text() == r"C:\FSTest\out", 5)
    pg.get_by_role("radio", name="Fast").click(); time.sleep(0.2)
    ev(r"window.__fs.call('import_paths', {paths: ['C:\\FSTest\\music3\\Long.mp3']}).then(r => window.__fs.addResult(r))")
    song = wait(lambda: (lambda x: x if x and x[0]["status"] in ("done", "error") else None)(ev("window.__fs.jobs().map(j => ({status: j.status, bpm: j.bpm, key: j.key, id: j.id, error: j.error}))")), 900, 1)
    check("the song is split and its tempo found (Future Rave is 126 BPM)", song and song[0]["status"] == "done" and abs(song[0]["bpm"] - 126) < 1, song)

    # ---------- open the remix
    pg.locator(".song").get_by_role("button", name="Remix").click()
    check("Remix opens and takes over the window (list, mixer and split settings step aside)", wait(lambda: pg.locator("#remix").is_visible(), 5) and not pg.locator("#songsWrap").is_visible() and not pg.locator("#mixer").is_visible() and not pg.locator(".side").is_visible())
    check("it listens to the song and gets ready", ready(), toast())
    s = st()
    check("it starts as Trance at 138 BPM in the song's key, counted in its relative minor", s["genre"] == "trance" and s["bpm"] == 138 and pg.locator("#rxBpm").input_value() == "138" and s["key"] == "F" and pg.locator("#rxKey").input_value() == "F", (s["genre"], s["bpm"], s["key"]))
    check("seven styles are offered", ev("[...document.getElementById('rxStyle').options].map(o => o.value)") == ["trance", "electro_house", "future_rave", "big_room", "tech_house", "hard_club", "hard_techno"])
    found = ev("window.__rx.found()")
    check("the guide says what it found", any("126 BPM" in f for f in found) and any("10% faster" in f for f in found) and any("F minor" in f and "Ab major" in f for f in found) and any("hook" in f for f in found) and any("72 bars" in f for f in found), found)
    check("with nothing wrong the first suggestion is reassurance", tips()[0]["kind"] == "good" and not any(t["kind"] == "warn" for t in tips()), tips())
    rows = ev("[...document.querySelectorAll('#rxGrid tbody tr[data-row]')].map(r => r.dataset.row)")
    check("rows: the vocals, the song's own parts, then the six new ones", rows == ["lead_part", "own_drums", "own_bass", "own_other", "drums", "bass", "chords", "lead", "pad", "fx"], rows)
    on = lambda row: ev(f"""[...document.querySelectorAll('#rxGrid tr[data-row="{row}"] td.cell button')].map(b => b.getAttribute('aria-pressed') === 'true' ? b.textContent : '')""")
    check("the starting arrangement: hook in both drops and the break, beat everywhere but the break, bass in the drops", on("lead_part") == ["", "", "Hook", "Hook", "", "Hook", ""] and on("drums") == ["On", "On", "On", "", "On", "On", "On"] and on("bass") == ["", "", "On", "", "", "On", ""] and on("own_drums") == [""] * 7, (on("lead_part"), on("drums"), on("bass")))
    proj = ev("(() => { const p = window.__rx.project(); return {bpm: p.bpm, key: p.key, kinds: p.tracks.map(t => t.kind), names: p.tracks.map(t => t.name), clips: p.arr.clips.length, end: FB.Engine.arrEnd(p) / 16, hash: p.tracks[0].sample.hash}; })()")
    check("the project behind it: real audio chunks and new instruments over 72 bars", proj["bpm"] == 138 and proj["key"] == "F" and proj["kinds"].count("sample") in (4, 5) and proj["kinds"].count("synth") == 4 and proj["end"] == 72 and proj["clips"] >= 20, proj)
    check("the vocal chunk was cut and fitted to 138 BPM by the app", "-vocals-b" in proj["hash"] and proj["hash"].endswith("-33-1-12600-13800-0") and ev(f"fetch('sample/{proj['hash']}').then(r => r.ok && r.arrayBuffer()).then(b => b.byteLength)") > 44100 * 4 * 10, proj["hash"])
    check("nothing scrolls sideways and every row fits", ev("document.documentElement.scrollWidth <= innerWidth && document.getElementById('rxGrid').getBoundingClientRect().right <= innerWidth"))
    pg.screenshot(path=f"{SHOTS}/20-remix.png")

    # ---------- play
    pg.click("#rxPlay")
    check("Play starts from the intro", wait(lambda: step() is not None and step() > 2, 20) and pg.locator("#rxPlay").inner_text() == "Stop" and ev("document.querySelector('#rxGrid thead th.now').dataset.s") == "0")
    s1 = step(); time.sleep(2.0); s2 = step()
    check("it plays in time (138 BPM is 9.2 steps a second)", 15 < s2 - s1 < 22, (s1, s2))
    pg.locator('#rxGrid thead th[data-s="2"] button.sec').click()
    check("clicking a section plays from there", wait(lambda: step() is not None and 256 <= step() < 300, 20) and ev("document.querySelector('#rxGrid thead th.now').dataset.s") == "2", step())
    ph = pg.locator("#rxPlayhead").bounding_box(); th = pg.locator('#rxGrid thead th[data-s="2"]').bounding_box()
    check("a line moves across the grid as it plays, inside the section that is playing", pg.locator("#rxPlayhead").is_visible() and th["x"] - 2 <= ph["x"] <= th["x"] + th["width"] + 2, (ph, th))
    # The ruler: bar 25 is the ninth bar of the first drop (bars 17 to 32), half-way through its 8 bars of vocals.
    rb = pg.locator("#rxRuler").bounding_box(); x25 = ev("window.__rx.barX(24.5)")
    joined = ev("""(() => { const e = window.__rx.engine(), was = e.trigger.bind(e); window.__joined = []; e.trigger = (m, p, tr, pad, t, midi, vel, dur, skip) => { if (skip > 0) window.__joined.push([tr.name, Math.round(skip * 100) / 100, Math.round(dur * 100) / 100]); return was(m, p, tr, pad, t, midi, vel, dur, skip); }; return true; })()""")
    pg.mouse.click(rb["x"] + x25, rb["y"] + 10)
    check("clicking a bar number plays from that bar", wait(lambda: step() is not None and 24 * 16 <= step() < 24 * 16 + 60, 20) and ev("document.querySelector('#rxGrid thead th.now').dataset.s") == "2", step())
    # The drop's vocals loop every 8 bars: bar 25 is the start of the second pass, so nothing needs joining there. Bar 21 is half-way through the first.
    pg.mouse.click(rb["x"] + ev("window.__rx.barX(20.5)"), rb["y"] + 10); wait(lambda: step() is not None and 20 * 16 <= step() < 20 * 16 + 60, 20)
    j = ev("window.__joined")
    bar = 240 / 138
    check("starting in the middle of the vocals joins them where they would be (4 bars in)", any("hook" in n and abs(sk - 4 * bar) < 0.03 for n, sk, d in j), j)
    pg.click("#rxLoop"); time.sleep(0.3)
    check("Loop section keeps it inside the drop", ev("JSON.stringify(window.__rx.engine().tr.loop)") == "[256,512]")
    pg.click("#rxLoop")

    # ---------- the song strip
    sb = pg.locator("#rxStrip").bounding_box(); sc = ev("window.__rx.scan().bars"); per = sb["width"] / max(8, sc)
    drawn = ev("""(() => { const c = document.getElementById('rxStrip'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 150) n++; return n; })()""")
    h0 = st()["hook"]; hash0 = ev("window.__rx.project().tracks[0].sample.hash")
    check("the whole song's vocals are drawn with the hook marked", drawn > 1500 and sc >= 16, (drawn, sc, h0))
    to = h0 + 3 if h0 + 3 + 8 <= sc else h0 - 3
    pg.mouse.move(sb["x"] + (h0 + 2) * per, sb["y"] + 30); pg.mouse.down()
    for i in range(1, 7): pg.mouse.move(sb["x"] + (h0 + 2 + (to - h0) * i / 6) * per, sb["y"] + 30)
    said = pg.locator("#rxStripSay").inner_text(); pg.mouse.up()
    check("dragging the Hook box three bars moves the hook three bars, saying where it will start", wait(lambda: st()["hook"] == to, 5) and ready(120) and st().get("hookOwn") and "Hook: 8 bars from" in said and ev("window.__rx.project().tracks[0].sample.hash") != hash0 and f"-b{to * 4}-33-1-" in ev("window.__rx.project().tracks[0].sample.hash"), (h0, to, st()["hook"], said))
    pg.mouse.dblclick(sb["x"] + (h0 + 0.5) * per, sb["y"] + 30)
    check("a double-click puts the hook there", wait(lambda: st()["hook"] == h0, 5) and ready(120), (st()["hook"], h0))
    # A singer who comes in a beat before the bar: the outline of the vocals says so, and the remix keeps that beat.
    ev("""(() => { const s = window.__rx.state(), f = window.__rx.scan().fine[s.leadPart], at = (s.hook + 2) * 16; window.__fineWas = f.slice(at - 16, at); for (let k = 1; k <= 16; k++) f[at - k] = k <= 3 ? 0.6 : 0; })()""")
    check("a line that starts a beat before the bar is seen as a one beat lead-in", ev("window.__rx.leadBeats(window.__rx.state().hook)") == 1 and not ev("window.__rx.midLine(window.__rx.state().hook)"))
    cell("pad", 0).click(); ready(60); cell("pad", 0).click(); ready(60)
    li = ev("""(() => { const p = window.__rx.project(), t = p.tracks.find(t => / lead-in$/.test(t.name)); if (!t) return null; const c = p.clips.find(c => c.t === t.id); return {name: t.name, hash: t.sample.hash, notes: c.notes, len: c.len, at: p.arr.clips.filter(a => a.t === t.id).map(a => a.b), starts: window.__rx.START}; })()""")
    hk = st()["hook"]
    check("the lead-in is its own short chunk, played in the last beat before each section where the vocals come in from nothing", li and f"-b{hk * 4 - 1}-1-0-" in li["hash"] and li["notes"][0]["s"] == 12 and li["notes"][0]["l"] == 4 and li["at"] == [li["starts"][2] - 1, li["starts"][5] - 1], li)
    check("and the guide says the lead-in is kept", any("a beat before the bar" in f for f in ev("window.__rx.found()")), ev("window.__rx.found()"))
    tail = ev("(() => { const p = window.__rx.project(), t = p.tracks[0]; return [t.params.over, p.clips.find(c => c.t === t.id).notes[0].l]; })()")
    check("the 8 bars of vocals ring one beat past the bar line instead of being cut on it", tail == [4, 132], tail)
    ev("""(() => { const s = window.__rx.state(), f = window.__rx.scan().fine[s.leadPart], at = (s.hook + 2) * 16; for (let k = 1; k <= 16; k++) f[at - k] = 0.6; })()""")
    cell("pad", 0).click(); ready(60); cell("pad", 0).click(); ready(60)
    mid = [t for t in tips() if "middle of a sung line" in t["text"]]
    check("a hook that starts in the middle of a sung line is pointed out", ev("window.__rx.midLine(window.__rx.state().hook)") and ev("window.__rx.leadBeats(window.__rx.state().hook)") == 0 and mid and not ev("window.__rx.project().tracks.some(t => / lead-in$/.test(t.name))"), tips())
    ev("""(() => { const s = window.__rx.state(), f = window.__rx.scan().fine[s.leadPart], at = (s.hook + 2) * 16; window.__fineWas.forEach((v, i) => { f[at - 16 + i] = v; }); })()""")
    cell("pad", 0).click(); ready(60); cell("pad", 0).click(); ready(60)

    # ---------- the guide reacts
    cell("bass", 2).click()
    check("taking the bass out of a drop brings a warning, and the music carries on", wait(lambda: any(t["kind"] == "warn" and "Drop 1 has no bass" in t["text"] for t in tips()), 10) and pg.locator("#rxTips li.warn").count() >= 1 and wait(lambda: step() is not None, 20), tips())
    pg.locator("#rxTips li.warn", has_text="Drop 1 has no bass").get_by_role("button", name="Add the bass").click()
    check("its button puts the bass back and the warning goes", wait(lambda: on("bass")[2] == "On" and not any(t["kind"] == "warn" for t in tips()), 10), (on("bass"), tips()))
    cell("own_drums", 2).click()
    check("the song's own drums over the new drums is called out", wait(lambda: any("Two kicks" in t["text"] for t in tips()), 10), tips())
    pg.locator("#rxTips li", has_text="Two kicks").get_by_role("button").click()
    check("and fixed with one click", wait(lambda: on("own_drums")[2] == "" and not any("Two kicks" in t["text"] for t in tips()), 10))
    cell("lead", 2).click()
    check("lead and vocals together in the first drop gets a gentler tip", wait(lambda: any(t["kind"] == "tip" and "fight for attention" in t["text"] for t in tips()), 10), tips())
    cell("lead", 2).click()
    cell("fx", 1).click()
    check("a build with no riser is noticed", wait(lambda: any("no riser" in t["text"] for t in tips()), 10))
    cell("fx", 1).click()
    pg.click("#rxPlay"); time.sleep(0.4)
    check("Stop stops", step() is None and pg.locator("#rxPlay").inner_text() == "Play")

    # ---------- new ideas
    drums0 = ev("JSON.stringify(window.__rx.project().clips.find(c => c.name === 'Main beat').steps)")
    pg.get_by_role("button", name="New drums").click(); ready(60)
    check("New drums writes a different beat", ev("JSON.stringify(window.__rx.project().clips.find(c => c.name === 'Main beat').steps)") != drums0 and st()["seed"]["drums"] == 12)
    chords0 = ev("JSON.stringify(window.__rx.project().clips.find(c => c.name === 'Chords').notes)")
    pg.get_by_role("button", name="New chords").click(); ready(60)
    check("New chords moves to another progression", ev("JSON.stringify(window.__rx.project().clips.find(c => c.name === 'Chords').notes)") != chords0 and st()["prog"] == 1)
    notes = ev("(() => { const p = window.__rx.project(); const all = p.clips.filter(c => Array.isArray(c.notes) && p.tracks.find(t => t.id === c.t).kind === 'synth').flatMap(c => c.notes.map(n => n.n)); return all.every(n => FB.music.inScale(n, 'F', 'minor')) && all.length; })()")
    check("every new note is in the song's key", notes and notes > 100, notes)
    hook0 = st()["hook"]
    if ev("window.__rx.hooks().length") > 1:
        pg.click("#rxNextHook"); ready(60)
        check("Another hook picks a different stretch of the vocals", st()["hook"] != hook0 and "hook now starts at" in toast(), (hook0, st()["hook"], toast()))
    pg.locator("#rxGrid tr[data-row='pad'] td.vol input").fill("40"); pg.locator("#rxGrid tr[data-row='pad'] td.vol input").dispatch_event("change"); ready(60)
    check("a volume slider changes that track's level", abs(st()["vol"]["pad"] - 0.4) < 1e-9 and abs(ev("window.__rx.project().tracks.find(t => t.name === 'Pad').mix.vol") - 0.42 * 0.4) < 1e-6)

    # ---------- style and tempo
    pg.select_option("#rxStyle", "electro_house")
    check("changing the style changes the tempo and refits the song", ready(120) and st()["bpm"] == 128 and pg.locator("#rxBpm").input_value() == "128" and ev("window.__rx.project().tracks[0].sample.hash").endswith("-12600-12800-0"), ev("window.__rx.project().tracks[0].sample.hash"))
    check("the name follows the style", pg.locator("#rxName").input_value() == "Long (Electro House remix)", pg.locator("#rxName").input_value())
    pg.fill("#rxBpm", "300"); pg.locator("#rxBpm").dispatch_event("change"); time.sleep(0.3)
    check("a silly tempo is refused", "60 to 200" in toast() and pg.locator("#rxBpm").input_value() == "128")
    pg.fill("#rxBpm", "170")
    check("a typed tempo is taken without leaving the box", wait(lambda: st()["bpm"] == 170, 5) and ready(120))
    check("a tempo far from the song's warns and offers a better one", any(t["kind"] == "warn" and "sped up a lot" in t["text"] and "BPM" in t["label"] for t in tips()), tips())
    pg.locator("#rxTips li.warn", has_text="sped up a lot").get_by_role("button").click(); ready(120)
    check("taking the offer brings the tempo back in range", st()["bpm"] == 145 and not any("a lot" in t["text"] for t in tips()), st()["bpm"])
    pg.fill("#rxBpm", "128"); pg.locator("#rxBpm").dispatch_event("change"); ready(120)
    pg.select_option("#rxKey", "A"); ready(60)
    check("the key can be overridden", ev("window.__rx.project().key") == "A")
    moved = [t for t in tips() if "semitones up to match" in t["text"]]
    check("the vocals and the song's parts follow the new key (F to A is 4 semitones up), and it says so", ev("window.__rx.shift()") == 4 and moved and moved[0]["kind"] == "warn" and "F minor" in moved[0]["label"] and any(k.endswith(":4") for k in ev("Object.keys(window.__rx.samples)")), (ev("window.__rx.shift()"), moved, ev("Object.keys(window.__rx.samples)")))
    pg.select_option("#rxKey", "F"); ready(60)
    check("back in the song's own key nothing is moved", ev("window.__rx.shift()") == 0 and not any("to match" in t["text"] for t in tips()))

    # ---------- save
    pg.fill("#rxName", "Long: test remix"); time.sleep(0.2)
    t0 = time.time()
    pg.click("#rxSave")
    saved = wait(lambda: pg.locator("#rxResult").is_visible() and ev("window.__rxSaved"), 900, 1)
    print("   rendering and saving took", round(time.time() - t0), "s")
    check("Save remix renders it and writes it to the Remixes folder", saved and "Long test remix.wav" in pg.locator("#rxResult").inner_text() and ls(r"C:\FSTest\out\Remixes") == ["Long test remix.wav"], (pg.locator("#rxResult").inner_text(), ls(r"C:\FSTest\out\Remixes")))
    a = audio(r"C:\FSTest\out\Remixes\Long test remix.wav")
    secs = len(a) / 11025
    bar = 240 / 128
    check("it is the whole 72 bars", 72 * bar - 0.5 < secs < 72 * bar + 3.5, (secs, 72 * bar))
    lv = {n: round(rms(a, s0 * bar, s1 * bar), 4) for n, s0, s1 in (("intro", 1, 7), ("drop", 17, 31), ("break", 33, 39), ("drop2", 49, 63), ("outro", 65, 71))}
    check("it has sound all the way through, and the drops are the loudest part", all(v > 0.01 for v in lv.values()) and lv["drop"] > lv["intro"] and lv["drop"] > lv["break"] and lv["drop2"] > lv["outro"], lv)
    pg.screenshot(path=f"{SHOTS}/21-remix-saved.png")

    # ---------- back, and it is kept
    pg.click("#rxBack")
    check("Back to songs returns the list and the split settings", wait(lambda: not pg.locator("#remix").is_visible() and pg.locator("#songsWrap").is_visible() and pg.locator(".side").is_visible(), 5))
    pg.click("#remixBtn")
    check("opening it again brings the remix back as it was left", ready() and st()["genre"] == "electro_house" and st()["bpm"] == 128 and st()["seed"]["drums"] == 12 and abs(st()["vol"]["pad"] - 0.4) < 1e-9 and pg.locator("#rxName").input_value() == "Long: test remix", (st()["genre"], st()["bpm"], pg.locator("#rxName").input_value()))
    pg.get_by_role("button", name="Start over").click(); ready(60)
    check("Start over resets the arrangement and volumes but keeps the style", st()["genre"] == "electro_house" and st()["vol"]["pad"] == 1 and st()["seed"]["drums"] == 11 and on("drums") == ["On", "On", "On", "", "On", "On", "On"])

    # ---------- sections
    sect = lambda: ev("window.__rx.state().sect.map(s => s[0] + ' ' + s[1])")
    def menu(i, text):
        pg.locator(f'#rxGrid thead th[data-s="{i}"] button.more').click(); time.sleep(0.15)
        m = pg.locator("#rxMenu"); ok = m.is_visible()
        m.get_by_role("menuitem", name=text, exact=True).first.click(); time.sleep(0.2)
        return ok
    widths = ev("[...document.querySelectorAll('#rxGrid thead th[data-s]')].map(t => t.getBoundingClientRect().width)")
    check("the sections are drawn to scale: a 16 bar drop is twice as wide as an 8 bar build", 1.85 < widths[2] / widths[1] < 2.15 and ev("document.getElementById('rxRuler').getBoundingClientRect().width") > 300, widths)
    check("Edit opens that section's menu, and 4 bars shortens it", menu(0, "4 bars") and ready(60) and sect()[0] == "Intro 4" and ev("window.__rx.TOTAL") == 68 and any("68 bars" in f for f in ev("window.__rx.found()")) and ev("FB.Engine.arrEnd(window.__rx.project()) / 16") == 68, sect())
    menu(2, "Copy it"); ready(60)
    check("Copy it adds the same section again with the same parts", sect() == ["Intro 4", "Build 8", "Drop 16", "Drop 16", "Break 8", "Build 8", "Drop 16", "Outro 8"] and on("bass")[2:4] == ["On", "On"] and ev("window.__rx.TOTAL") == 84, sect())
    menu(3, "Remove it"); ready(60)
    check("Remove it takes it out", len(sect()) == 7 and ev("window.__rx.TOTAL") == 68)
    pg.locator('#rxGrid thead th[data-s="3"] button.more').click(); time.sleep(0.15)
    pg.locator("#rxMenu button").filter(has_text="Build").last.click(); ready(60)
    check("Add after it puts a new section in with that kind's usual parts", sect()[4] == "Build 8" and len(sect()) == 8 and on("fx")[4] == "On" and on("drums")[4] == "On" and on("bass")[4] == "", (sect(), on("fx")))
    menu(4, "Move it earlier"); ready(60)
    check("Move it earlier swaps it with the one before", sect()[3] == "Build 8" and sect()[4] == "Break 8", sect())
    pg.locator('#rxGrid thead th[data-s="0"] button.sec').click(button="right"); time.sleep(0.15)
    pg.locator("#rxMenu").get_by_role("menuitem", name="Drop", exact=True).first.click(); ready(60)
    check("a right-click opens the same menu, and changing the kind gives the section that kind's parts", sect()[0] == "Drop 4" and on("bass")[0] == "On" and on("lead_part")[0] == "Hook", (sect(), on("bass")))
    pg.keyboard.press("Escape")
    st_sect = st()["sect"]
    pg.click("#rxBack"); time.sleep(0.3); pg.click("#remixBtn"); ready()
    check("the sections are kept with the song", st()["sect"] == st_sect and len(on("drums")) == 8, st()["sect"])
    pg.get_by_role("button", name="Start over").click(); ready(60)
    check("Start over brings back the first seven sections", sect() == ["Intro 8", "Build 8", "Drop 16", "Break 8", "Build 8", "Drop 16", "Outro 8"] and ev("window.__rx.TOTAL") == 72 and on("drums") == ["On", "On", "On", "", "On", "On", "On"], sect())

    # ---------- a song finishing in the background doesn't push the remix aside
    pg.click("#rxBack"); time.sleep(0.3)
    ev(r"window.__fs.call('import_paths', {paths: ['C:\\FSTest\\music\\second.wav']}).then(r => window.__fs.addResult(r))")
    pg.click("#remixBtn"); ready()
    other = wait(lambda: (lambda x: x if x and x[0]["status"] in ("done", "error") else None)(ev("window.__fs.jobs().filter(j => j.title === 'second').map(j => ({status: j.status}))")), 600, 1)
    check("while another song is split the Remix stays on screen", other and other[0]["status"] == "done" and pg.locator("#remix").is_visible() and not pg.locator("#songsWrap").is_visible() and not pg.locator("#mixer").is_visible())

    # ---------- small window, light look
    pg.set_viewport_size({"width": 1024, "height": 700}); time.sleep(0.5)
    check("at 1024 wide the Remix fits", ev("document.documentElement.scrollWidth <= innerWidth && document.getElementById('rxSave').getBoundingClientRect().right <= innerWidth && document.getElementById('rxSave').getBoundingClientRect().bottom <= innerHeight"))
    over = ev("[...document.querySelectorAll('#remix .btn, #rxGrid thead button')].filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent)")
    check("no button text is cut off", over == [], over)
    pg.screenshot(path=f"{SHOTS}/22-remix-1024.png")
    pg.set_viewport_size({"width": 1280, "height": 820})
    ev("window.Look.set({mode: 'light'})"); time.sleep(0.5)
    pg.screenshot(path=f"{SHOTS}/23-remix-light.png")
    ev("window.Look.set({mode: 'dark'})"); time.sleep(0.3)
    pg.click("#rxBack")
    check("no page errors", errs == [], errs[:5])

bad = [n for n, ok in res if not ok]
print(f"\n{len(res) - len(bad)} passed, {len(bad)} failed")
for n in bad: print("  FAILED:", n)
sys.exit(1 if bad else 0)
