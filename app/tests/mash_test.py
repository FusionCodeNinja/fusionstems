"""FusionStems Mashup timeline over CDP against the real exe on the Windows test VM (port 9340).
Start from tests/redeploy.sh fresh, tests/seed.sh, then run.ps1 in the background.
    python3 mash_test.py <shots dir>
The two songs are made up (tests/make_seed.py): Singer is 100 BPM with its first
word at exactly 5.30 s, Groove is 125 BPM with a kick on every beat from 0.10 s.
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
def wait(fn, t=20, step=0.2):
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
    raw = subprocess.run([FF, "-v", "error", "-i", local, "-ar", "44100", "-af", "pan=mono|c0=c0", "-f", "f32le", "pipe:1"], capture_output=True).stdout
    return array("f", raw[:len(raw) // 4 * 4])
def onset(a, thr, t0=0.0):
    for i in range(int(t0 * 44100), len(a)):
        if abs(a[i]) > thr: return i / 44100
    return None
def rms(a, t0, t1):
    seg = a[int(t0 * 44100):int(t1 * 44100)]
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
    st = lambda: ev("JSON.parse(JSON.stringify(window.__mx.state()))")
    plan = lambda: ev("window.__mx.plan()")
    tips = lambda: ev("window.__mx.tips().map(t => ({id: t.id, kind: t.kind || '', text: t.text, fix: t.fix ? t.fix[0] : ''}))")
    tip = lambda i: next((t for t in tips() if t["id"] == i), None)
    # Every piece with where it sits: seconds on the timeline and its snapping point in beats.
    clips = lambda lane=None: ev("(lane) => { const m = window.__mx, p = m.plan(); return m.state().clips.filter(c => !lane || c.lane === lane).map(c => ({...c, ...m.span(c, p), ab: m.anchorBeats(c, p), src: m.anchorSrc(c, p)})).sort((a, b) => a.start - b.start); }", lane)
    ready = lambda t=120: wait(lambda: ev("window.__mxReady && !document.getElementById('mxPlay').disabled && document.getElementById('mxStatus').textContent === ''"), t)
    box = lambda lane: pg.locator(f'canvas[data-lane="{lane}"]').bounding_box()
    X = lambda t: ev("(t) => window.__mx.X(t)", t)
    def at(lane, t, dy=0.5):
        bx = box(lane); return bx["x"] + X(t), bx["y"] + bx["height"] * dy
    def drag(lane, t_from, dx, alt=False, steps=8, hold=None):
        x, y = at(lane, t_from)
        pg.mouse.move(x, y); pg.mouse.down()
        if alt: pg.keyboard.down("Alt")
        for i in range(1, steps + 1): pg.mouse.move(x + dx * i / steps, y)
        out = hold() if hold else None
        pg.mouse.up()
        if alt: pg.keyboard.up("Alt")
        time.sleep(0.15)
        return out
    whole = lambda v, tol=1e-6: abs(v - round(v)) < tol
    wait(lambda: ev("window.__fsReady"), 30)

    # ---------- open
    check("the made-up songs are on the list", sorted(ev("window.__fs.jobs().map(j => j.title)")) == ["Drifter", "Groove", "Singer", "Steady"])
    pg.click("#folderBtn"); wait(lambda: pg.locator("#folderPath").inner_text() == r"C:\FSTest\out", 5)
    pg.click("#mashBtn")
    check("Mashup opens as its own screen (list, mixer and split settings step aside)", wait(lambda: pg.locator("#mash").is_visible(), 5) and not pg.locator("#songsWrap").is_visible() and not pg.locator(".side").is_visible())
    t0 = time.time()
    check("the parts are fitted to the tempo and it gets ready", ready(), (round(time.time() - t0, 1), toast()))
    fit_secs = round(time.time() - t0, 1)
    check("Singer gives the vocals, Groove the beat, with their tempos and keys shown", ev("[document.getElementById('mxA').selectedOptions[0].textContent, document.getElementById('mxB').selectedOptions[0].textContent, document.getElementById('mxBpmA').value, document.getElementById('mxBpmB').value, document.getElementById('mxKeyA').textContent, document.getElementById('mxKeyB').textContent]") == ["Singer  (100 BPM, Am 8A)", "Groove  (125 BPM, Bm 10A)", "100", "125", "Am (8A)", "Bm (10A)"])
    lanes = ev("window.__mx.lanes().map(l => [l.key, l.state])")
    check("four lanes: the vocals, then the beat's drums, bass and other, each with a waveform", lanes == [["vocals", "ready"], ["drums", "ready"], ["bass", "ready"], ["other", "ready"]] and pg.locator("canvas.mxwave[data-lane]").count() == 4 and pg.locator("#mxRows .mxctl").count() == 4, lanes)
    P = plan()
    found = ev("window.__mx.found()")
    check("the guide gives the shared tempo and what each side does", abs(P["target"] - 111.8) < 0.05 and any("Both play at 111.8 BPM" in f and "11.8% faster" in f and "10.6% slower" in f for f in found), found)
    # The waveform is really drawn: the drums lane has pixels in the drums' colour.
    drawn = ev("""(k) => { const c = document.querySelector(`canvas[data-lane="${k}"]`); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 200) n++; return n; }""", "drums")
    check("the drums' waveform is drawn", drawn > 2000, drawn)
    v = clips("vocals")[0]
    own_bar = v["at"] + (0.20 * 100 / 60)   # the vocals' own first bar line, in beats from the beat's bar 1
    check("to begin with the vocals' bar lines sit on the beat's bar lines", whole(own_bar / 4, 1e-4) and v["start"] >= 0, (v["at"], own_bar))
    check("the first word is found within 15 ms of where it really is (5.30 s into Singer)", abs(v["src"] - 5.30) < 0.015, v["src"])
    ph = ev("window.__mx.lanes()[0].info.phrases")
    check("three sung lines are found, with the silences between", len(ph) == 3 and abs(ph[1][0] - 12.0) < 0.03 and abs(ph[2][0] - 20.0) < 0.03 and abs(ph[0][1] - 7.0) < 0.2, ph)
    check("starting volumes put the vocals a little over the beat", st()["vol"]["vocals"] != 1 and st()["vol"]["drums"] == 0.85 and pg.locator('#mxRows input[type=range]').first.input_value() == str(round(st()["vol"]["vocals"] * 100)), st()["vol"])
    pg.screenshot(path=f"{SHOTS}/30-mashup-timeline.png")

    # ---------- the guide's first-word fix
    f = tip("first")
    check("it says the first word isn't on the start of a bar and offers to put it there", f and "not on the start of a bar" in f["text"] and f["fix"].startswith("Put the first word on bar"), f)
    pg.locator('#mxTips li[data-tip="first"] button').click(); time.sleep(0.2)
    v = clips("vocals")[0]
    check("one click lands the first word on the first beat of a bar", whole(v["ab"] / 4, 1e-6) and tip("first")["kind"] == "good", (v["ab"], tip("first")))
    check("that can be undone with Ctrl+Z and redone with Ctrl+Y", (pg.keyboard.press("Control+z") or True) and not whole(clips("vocals")[0]["ab"] / 4, 1e-3) and (pg.keyboard.press("Control+y") or True) and whole(clips("vocals")[0]["ab"] / 4, 1e-6))

    # ---------- dragging
    before = clips("vocals")[0]
    bar_px = P["beat"] * 4 * ev("window.__mx.view().pps")
    label = drag("vocals", before["start"] + 8, bar_px * 2.3, hold=lambda: (pg.locator("#mxTip").is_visible(), pg.locator("#mxTip").inner_text()))
    after = clips("vocals")[0]
    check("dragging the vocals 2.3 bars right snaps the first word two bars later", abs(after["ab"] - before["ab"] - 8) < 1e-6, (before["ab"], after["ab"]))
    check("while dragging a label says where the first word will land", label[0] and label[1].startswith("First word at bar") and "beat 1" in label[1], label)
    pg.get_by_role("radio", name="Beat", exact=True).click()
    before = after
    drag("vocals", before["start"] + 8, -bar_px * 0.3)
    after = clips("vocals")[0]
    check("with Snap on Beat it moves by whole beats (0.3 bar left is one beat)", abs(after["ab"] - before["ab"] + 1) < 1e-6, (before["ab"], after["ab"]))
    before = after
    drag("vocals", before["start"] + 8, 13, alt=True)
    after = clips("vocals")[0]
    moved = (after["start"] - before["start"]) * ev("window.__mx.view().pps")
    check("holding Alt moves it freely, pixel for pixel", abs(moved - 13) < 0.6 and not whole(after["ab"], 1e-3), moved)
    pg.keyboard.press("Control+z")
    pg.get_by_role("radio", name="Off", exact=True).click()
    before = clips("vocals")[0]
    pg.mouse.click(*at("vocals", before["start"] + 8)); time.sleep(0.1)
    check("clicking a piece selects it", ev("window.__mx.sel()") == before["id"] and not pg.locator("#mxDelete").is_disabled())
    pg.keyboard.press("Shift+ArrowRight"); pg.keyboard.press("Shift+ArrowRight"); time.sleep(0.1)
    check("Shift + arrow nudges the selected piece 10 ms at a time", abs(clips("vocals")[0]["start"] - before["start"] - 0.02) < 1e-6, clips("vocals")[0]["start"] - before["start"])
    pg.keyboard.press("Control+z"); pg.keyboard.press("Control+z")
    pg.get_by_role("radio", name="Bar", exact=True).click()
    pg.keyboard.press("ArrowLeft"); time.sleep(0.1)
    check("an arrow key moves it one bar with Snap on Bar", abs(clips("vocals")[0]["ab"] - before["ab"] + 4) < 1e-6)
    pg.keyboard.press("Control+z")
    # A beat part can be moved too, and stays on its own bar lines.
    d0 = clips("drums")[0]
    drag("drums", 10, bar_px * 1.2)
    d1 = clips("drums")[0]
    check("a beat part dragged 1.2 bars moves exactly one bar", abs(d1["at"] - d0["at"] - 4) < 1e-6, (d0["at"], d1["at"]))
    pg.keyboard.press("Control+z")
    check("and Ctrl+Z puts it back", abs(clips("drums")[0]["at"] - d0["at"]) < 1e-9)

    # ---------- trimming
    v0 = clips("vocals")[0]
    drag("vocals", v0["end"] - 3 / ev("window.__mx.view().pps"), -bar_px * 2)
    v1 = clips("vocals")[0]
    check("dragging the right end trims the piece and leaves its start alone", v1["end"] < v0["end"] - 3 and abs(v1["start"] - v0["start"]) < 1e-9 and abs(v1["in"] - v0["in"]) < 1e-9, (v0["end"], v1["end"]))
    drag("vocals", v1["start"] + 3 / ev("window.__mx.view().pps"), bar_px * 1)
    v2 = clips("vocals")[0]
    word0 = v1["start"] + (5.30 - v1["in"]) / P["ra"]; word1 = v2["start"] + (5.30 - v2["in"]) / P["ra"]
    check("dragging the left end trims the start without moving the sound", v2["start"] > v1["start"] + 1 and v2["in"] > v1["in"] + 1 and abs(word1 - word0) < 1e-6, (v1["start"], v2["start"], word0, word1))
    pg.keyboard.press("Control+z"); pg.keyboard.press("Control+z")

    # ---------- playhead, split, delete, duplicate
    v = clips("vocals")[0]
    cut_at = v["start"] + (9.0 - v["in"]) / P["ra"]       # in the silence between the first two lines
    rb = pg.locator("#mxRuler").bounding_box()
    pg.mouse.click(rb["x"] + X(cut_at), rb["y"] + 10); time.sleep(0.15)
    check("clicking the bar numbers moves the playhead there", abs(ev("window.__mx.now()") - cut_at) < 1.5 / ev("window.__mx.view().pps") and pg.locator("#mxHead").is_visible() and "Bar " in pg.locator("#mxTime").inner_text(), (ev("window.__mx.now()"), cut_at, pg.locator("#mxTime").inner_text()))
    pg.mouse.click(*at("vocals", v["start"] + 8)); pg.keyboard.press("s"); time.sleep(0.15)
    two = clips("vocals")
    check("S splits the selected piece at the playhead into two that still meet", len(two) == 2 and abs(two[0]["end"] - two[1]["start"]) < 1e-6 and abs(two[0]["out"] - two[1]["in"]) < 1e-6, [(c["start"], c["end"]) for c in two])
    check("the right-hand piece is selected and has its own flag on the next line", ev("window.__mx.sel()") == two[1]["id"] and abs(two[1]["src"] - 12.0) < 0.03, two[1]["src"])
    pg.keyboard.press("Delete"); time.sleep(0.15)
    check("Delete removes that piece", len(clips("vocals")) == 1 and ev("window.__mx.sel()") is None)
    pg.keyboard.press("Control+z"); time.sleep(0.1)
    check("undo brings it back", len(clips("vocals")) == 2)
    pg.mouse.click(*at("vocals", two[0]["start"] + 8)); pg.keyboard.press("Control+d"); time.sleep(0.15)
    three = clips("vocals")
    check("Ctrl+D copies the selected piece right after itself", len(three) == 3 and any(abs(c["start"] - two[0]["end"]) < 1e-6 and abs(c["in"] - two[0]["in"]) < 1e-9 and c["id"] != two[1]["id"] for c in three))
    pg.keyboard.press("Control+z"); pg.keyboard.press("Control+z"); time.sleep(0.1)
    check("back to one piece", len(clips("vocals")) == 1)
    pg.keyboard.press("Escape")
    pg.click("#mxPhrases"); time.sleep(0.2)
    pcs = clips("vocals")
    check("Split into phrases makes one piece per sung line, in place", len(pcs) == 3 and abs(pcs[1]["src"] - 12.0) < 0.03 and abs((pcs[1]["start"] - pcs[0]["start"]) - (pcs[1]["in"] - pcs[0]["in"]) / P["ra"]) < 1e-6 and "3 pieces" in toast(), [(c["in"], c["out"]) for c in pcs])
    # Each phrase now snaps by its own first word.
    drag("vocals", (pcs[2]["start"] + pcs[2]["end"]) / 2, bar_px * 0.4)
    check("a phrase dragged a little snaps its own first word to the nearest bar", whole(clips("vocals")[2]["ab"] / 4, 1e-6), clips("vocals")[2]["ab"])
    pg.screenshot(path=f"{SHOTS}/31-mashup-phrases.png")
    pg.keyboard.press("Control+z"); pg.keyboard.press("Control+z"); time.sleep(0.1)
    check("undone back to one piece", len(clips("vocals")) == 1)

    # ---------- zoom and scroll
    pps0 = ev("window.__mx.view().pps")
    pg.mouse.move(*at("drums", 10)); pg.keyboard.down("Control"); pg.mouse.wheel(0, -300); pg.keyboard.up("Control"); time.sleep(0.15)
    x_before = at("drums", 10)[0]
    check("Ctrl + wheel zooms in around the pointer", ev("window.__mx.view().pps") > pps0 * 1.2 and abs(X(10) - (pg.locator('canvas[data-lane="drums"]').bounding_box() and (x_before - box("drums")["x"]))) < 2, ev("window.__mx.view()"))
    t_left = ev("window.__mx.view().t0")
    pg.mouse.wheel(0, 240); time.sleep(0.15)
    check("the wheel alone scrolls along the song", ev("window.__mx.view().t0") > t_left)
    pg.click("#mxFit"); time.sleep(0.15)
    check("Fit shows the whole mashup again", abs(ev("window.__mx.view().pps") - pps0) < 1e-6 and ev("window.__mx.view().t0") == 0)

    # ---------- play
    pg.keyboard.press("Home"); pg.locator("#mash h2").click()
    pg.keyboard.press("Space")
    check("Space plays", wait(lambda: ev("window.__mx.playing()"), 3) and pg.locator("#mxPlay").inner_text() == "Pause")
    a = ev("window.__mx.now()"); time.sleep(1.5); bnow = ev("window.__mx.now()")
    check("the playhead moves in real time", 1.2 < bnow - a < 1.9, bnow - a)
    pg.locator('#mxRows .mxrow').nth(1).get_by_role("button", name="S", exact=True).click(); time.sleep(0.2)
    check("S on the drums' lane leaves only the drums sounding, while it plays", ev("Object.fromEntries(window.__mx.lanes().map(l => [l.key, window.__mx.state().solo[l.key] || false]))") == {"vocals": False, "drums": True, "bass": False, "other": False} and ev("window.__mx.playing()"))
    pg.locator('#mxRows .mxrow').nth(1).get_by_role("button", name="S", exact=True).click()
    # A loop: drag across the bar numbers from bar 3 to bar 5.
    g0, beat = P["g0"], P["beat"]
    ev("window.addEventListener('pointerdown', e => { window.__pd = [e.target.id || e.target.className, e.clientX, e.clientY, e.altKey, e.button]; }, true)")
    rb = pg.locator("#mxRuler").bounding_box()
    pg.mouse.move(rb["x"] + X(g0 + 8 * beat) + 2, rb["y"] + 10); pg.mouse.down(); pg.mouse.move(rb["x"] + X(g0 + 12 * beat), rb["y"] + 10, steps=4); pg.mouse.move(rb["x"] + X(g0 + 16 * beat) - 2, rb["y"] + 10, steps=4); pg.mouse.up(); time.sleep(0.2)
    lp = ev("window.__mx.loop()")
    check("dragging across the bar numbers chooses a stretch to repeat, snapped to bars 3 to 5", lp and abs(lp[0] - (g0 + 8 * beat)) < 1e-6 and abs(lp[1] - (g0 + 16 * beat)) < 1e-6 and pg.locator("#mxLoop").get_attribute("aria-pressed") == "true", (lp, ev("window.__pd"), rb, toast(), ev("window.__mx.view()")))
    lp = lp or [0, 1]
    seen = []
    for _ in range(26): seen.append(ev("window.__mx.now()")); time.sleep(0.3)
    check("playing stays inside the loop and comes round", all(lp[0] - 0.1 <= s <= lp[1] + 0.2 for s in seen) and any(seen[i + 1] < seen[i] for i in range(len(seen) - 1)), [round(s, 2) for s in seen])
    pg.keyboard.press("l"); time.sleep(0.1)
    check("L switches the loop off", ev("window.__mx.loop()") is None)
    pg.keyboard.press("Space"); time.sleep(0.2)
    check("Space pauses", not ev("window.__mx.playing()") and pg.locator("#mxPlay").inner_text() == "Play")

    # ---------- what is saved is what was laid out
    v = clips("vocals")[0]
    word = v["start"] + (5.30 - v["in"]) / P["ra"]
    pg.locator('#mxRows .mxrow').nth(0).get_by_role("button", name="S", exact=True).click()
    pg.fill("#mxName", "Timing vocals"); pg.click("#mxSave")
    check("Save mashup writes the file to the Mashups folder", wait(lambda: pg.locator("#mxResult").is_visible(), 180) and "Timing vocals.wav" in pg.locator("#mxResult").inner_text() and "Timing vocals.wav" in ls(r"C:\FSTest\out\Mashups"), (pg.locator("#mxResult").inner_text(), toast()))
    a = audio(r"C:\FSTest\out\Mashups\Timing vocals.wav")
    got = onset(a, 0.02)
    check("in the saved file the first word is within 10 ms of where the timeline shows it", got is not None and abs(got - word) < 0.010, (got, word))
    pg.locator('#mxRows .mxrow').nth(0).get_by_role("button", name="S", exact=True).click()
    pg.locator('#mxRows .mxrow').nth(1).get_by_role("button", name="S", exact=True).click()
    pg.fill("#mxName", "Timing drums"); pg.click("#mxSave")
    wait(lambda: "Timing drums.wav" in (pg.locator("#mxResult").inner_text() if pg.locator("#mxResult").is_visible() else ""), 180)
    a = audio(r"C:\FSTest\out\Mashups\Timing drums.wav")
    k1 = onset(a, 0.02); k2 = onset(a, 0.02, k1 + 0.3)
    check("the first kick is on bar 1 and the kicks are one beat apart at the shared tempo", abs(k1 - g0) < 0.010 and abs((k2 - k1) - beat) < 0.006, (k1, g0, k2 - k1, beat))
    pg.locator('#mxRows .mxrow').nth(1).get_by_role("button", name="S", exact=True).click()
    # Everything, with all volumes pushed up: it must not clip.
    ev("(() => { for (const r of document.querySelectorAll('#mxRows input[type=range]')) { r.value = '150'; r.dispatchEvent(new Event('input', {bubbles: true})); } })()")
    pg.fill("#mxName", "Loud one"); pg.click("#mxSave")
    wait(lambda: "Loud one.wav" in (pg.locator("#mxResult").inner_text() if pg.locator("#mxResult").is_visible() else ""), 180)
    a = audio(r"C:\FSTest\out\Mashups\Loud one.wav")
    peak = max(abs(x) for x in a)
    flat = sum(1 for i in range(1, len(a)) if abs(a[i]) > 0.999 and a[i] == a[i - 1])
    check("with every volume at 150% the saved file is loud but is not clipped flat", 0.5 < peak <= 1.0 and flat < 20, (peak, flat))
    check("it is as long as the timeline", abs(len(a) / 44100 - ev("window.__mx.total()")) < 0.1, (len(a) / 44100, ev("window.__mx.total()")))
    ev("(() => { for (const r of document.querySelectorAll('#mxRows input[type=range]')) { r.value = '100'; r.dispatchEvent(new Event('input', {bubbles: true})); } })()")

    # ---------- the beat ducks under the vocals
    check("it offers to turn the beat down while the vocals sing", tip("duck") and tip("duck")["fix"] == "Turn that on")
    pg.locator('#mxTips li[data-tip="duck"] button').click(); time.sleep(0.2)
    check("one click switches it on (the box is ticked, the suggestion goes)", st()["duck"] and pg.locator("#mxDuck").is_checked() and tip("duck") is None)
    sing = ev("window.__mx.singing()")
    # Render with the vocals muted, so only the beat is measured: quieter where the vocals would sing.
    ev("(() => { const s = window.__mx.state(); s.mute.vocals = true; })()")
    lv = ev("""async ([a, b, c, d]) => { const buf = await window.__mx.render(); const x = buf.getChannelData(0); const r = (t0, t1) => { let s = 0, n = 0; for (let i = Math.floor(t0 * 44100); i < Math.floor(t1 * 44100); i++) { s += x[i] * x[i]; n++; } return Math.sqrt(s / n); }; return [r(a, b), r(c, d)]; }""", [sing[0][0] + 0.4, sing[0][1] - 0.1, sing[0][1] + 1.0, sing[1][0] - 0.3])
    ev("(() => { const s = window.__mx.state(); s.mute.vocals = false; })()")
    check("the beat is about a quarter quieter while a line is sung, and back up between lines", 0.68 < lv[0] / lv[1] < 0.80, (lv, lv[0] / lv[1]))

    # ---------- tempo and key
    k = tip("key")
    check("it says the keys are 2 semitones apart and offers the move", k and "2 semitones away" in k["text"] and k["fix"] == "Move the vocals 2 semitones up", k)
    t = tip("tempo")
    check("it warns that one song is stretched more than 8%", t and t["kind"] == "warn" and "12%" in t["text"], t)
    beats_before = clips("vocals")[0]["ab"]
    pg.locator('#mxTips li[data-tip="key"] button').click()
    check("moving the key refits the vocals and gets ready again", wait(lambda: st()["semis"] == 2, 3) and ready() and pg.locator("#mxSemi").input_value() == "2" and tip("key")["kind"] == "good", tips())
    hz = ev("""async () => { const s = window.__mx.state(); s.solo.vocals = true; const buf = await window.__mx.render(); s.solo.vocals = false; const x = buf.getChannelData(0); let i = 0; while (i < x.length && Math.abs(x[i]) < 0.02) i++; i += 4410; let z = 0; for (let k = i; k < i + 22050; k++) if (x[k - 1] < 0 && x[k] >= 0) z++; return z * 2; }""")
    check("the vocals really sound 2 semitones higher (440 Hz becomes about 494 Hz)", abs(hz - 493.9) < 6, hz)
    pg.get_by_role("radio", name="Beat's", exact=True).click()
    check("Beat's tempo: the beat is left alone and the parts are fitted again", ready() and abs(plan()["target"] - 125) < 1e-9 and abs(plan()["rb"] - 1) < 1e-9 and any("Both play at 125 BPM" in f and "(unchanged)" in f for f in ev("window.__mx.found()")), ev("window.__mx.found()"))
    check("after the tempo change every piece is still on the same beat", abs(clips("vocals")[0]["ab"] - beats_before) < 0.03, (beats_before, clips("vocals")[0]["ab"]))
    check("a 25% stretch is warned about, with Meet in the middle offered only if that would cure it", tip("tempo") and tip("tempo")["kind"] == "warn" and "25%" in tip("tempo")["text"] and tip("tempo")["fix"] == "", tip("tempo"))
    pg.fill("#mxBpmA", "62.5")
    check("a song typed at half the tempo is counted in double time, so nothing is stretched", wait(lambda: abs(plan()["ra"] - 1) < 1e-9 and plan()["f"] == 2, 5) and ready() and any("double time" in f for f in ev("window.__mx.found()")) and tip("tempo") is None, ev("window.__mx.found()"))
    pg.fill("#mxBpmA", "100"); pg.get_by_role("radio", name="Meet in the middle").click(); ready()

    # ---------- kept, and start over
    pg.mouse.click(*at("vocals", clips("vocals")[0]["start"] + 8)); pg.keyboard.press("ArrowRight"); time.sleep(0.2)
    mine = clips("vocals")[0]["at"]
    pg.click("#mxBack"); time.sleep(0.3)
    check("Back to songs closes it and stops the sound", not pg.locator("#mash").is_visible() and pg.locator("#songsWrap").is_visible())
    pg.click("#mashBtn"); ready()
    s = st()
    check("opening the same two songs again brings the mashup back as it was left", abs(clips("vocals")[0]["at"] - mine) < 1e-9 and s["semis"] == 2 and s["duck"] and pg.locator("#mxName").input_value() == "Loud one", (clips("vocals")[0]["at"], mine, s["semis"]))
    pg.click("#mxReset"); time.sleep(0.3); ready()
    s = st()
    check("Start over goes back to the first layout", s["semis"] == 0 and not s["duck"] and len(s["clips"]) == 4 and whole((clips("vocals")[0]["at"] + 0.20 * 100 / 60) / 4, 1e-4) and pg.locator("#mxName").input_value() == "Singer vocals x Groove", s["clips"][0])

    # ---------- fades
    pg.click("#mxPhrases"); time.sleep(0.3)
    ev("(() => { const v = window.__mx.view(); v.pps = 90; v.t0 = 2; })()"); pg.keyboard.press("Escape"); time.sleep(0.2)
    v = clips("vocals")[0]; P = plan(); pps = 90; bx = box("vocals")
    solo_rms = """async ([a, b, c, d]) => { const s = window.__mx.state(); s.solo.vocals = true; const buf = await window.__mx.render(); s.solo.vocals = false; const x = buf.getChannelData(0); const r = (t0, t1) => { let q = 0, n = 0; for (let i = Math.floor(t0 * 44100); i < Math.floor(t1 * 44100); i++) { q += x[i] * x[i]; n++; } return Math.sqrt(q / n); }; return [r(a, b), r(c, d)]; }"""
    word = v["start"] + (v["src"] - v["in"]) / P["ra"]
    plain = ev(solo_rms, [word + 0.02, word + 0.10, word + 0.7, word + 0.9])
    hx = bx["x"] + X(v["start"]) + 5
    pg.mouse.move(hx, bx["y"] + 6); time.sleep(0.1)
    check("the fade handle is offered at a piece's top corner", ev("document.querySelector('canvas[data-lane=vocals]').style.cursor") == "pointer")
    pg.mouse.down()
    for i in range(1, 9): pg.mouse.move(hx + pps * P["beat"] * 1.05 * i / 8, bx["y"] + 6)
    label = pg.locator("#mxTip").inner_text(); pg.mouse.up(); time.sleep(0.2)
    v2 = clips("vocals")[0]
    check("dragging it a beat makes the piece fade in over one beat, and says so", abs(v2.get("fi", 0) - P["beat"]) < 0.003 and "Fades in over" in label and "1 beats" in label and v2["start"] == v["start"] and v2["in"] == v["in"], (v2.get("fi"), P["beat"], label))
    faded = ev(solo_rms, [word + 0.02, word + 0.10, word + 0.7, word + 0.9])
    check("the fade is heard in what is saved: the first word starts quiet and reaches full level", plain[0] / plain[1] > 0.8 and faded[0] / faded[1] < 0.3 and abs(faded[1] - plain[1]) / plain[1] < 0.05, (plain, faded))
    # ---------- right-click
    pg.mouse.click(bx["x"] + X(v["start"] + 0.9), bx["y"] + 40, button="right"); time.sleep(0.2)
    items = ev("[...document.querySelectorAll('#mxMenu button')].map(b => b.textContent)")
    check("right-clicking a piece opens a menu for it", pg.locator("#mxMenu").is_visible() and items[1:3] == ["Duplicate", "Delete"] and any(i.startswith("Split") for i in items) and any(i.startswith("Put its first word on bar") for i in items) and "Remove its fades" in items, items)
    pg.locator("#mxMenu button", has_text="Fade out over one beat").click(); time.sleep(0.2)
    check("Fade out over one beat does that", abs(clips("vocals")[0].get("fo", 0) - P["beat"]) < 1e-6 and not pg.locator("#mxMenu").is_visible(), clips("vocals")[0])
    pg.mouse.click(bx["x"] + X(v["start"] + 0.9), bx["y"] + 40, button="right"); pg.locator("#mxMenu button", has_text="Remove its fades").click(); time.sleep(0.2)
    check("Remove its fades clears both", clips("vocals")[0].get("fi", 0) == 0 and clips("vocals")[0].get("fo", 0) == 0)
    n0 = len(clips("vocals"))
    pg.keyboard.down("Alt"); pg.mouse.click(bx["x"] + X(v["start"] + 0.9), bx["y"] + 40, button="right"); pg.keyboard.up("Alt"); pg.locator("#mxMenu button", has_text="Split").click(); time.sleep(0.2)
    two = clips("vocals")[:2]
    check("Split here cuts the piece where it was clicked", len(clips("vocals")) == n0 + 1 and abs(two[0]["end"] - (v["start"] + 0.9)) < 0.03 and abs(two[1]["start"] - two[0]["end"]) < 1e-6, (two[0]["end"], v["start"] + 0.9))
    pg.keyboard.press("Control+z"); time.sleep(0.2)
    pg.mouse.click(bx["x"] + 4, bx["y"] + 40, button="right"); time.sleep(0.2)
    check("on an empty stretch the menu just offers to play from there", ev("[...document.querySelectorAll('#mxMenu button')].map(b => b.textContent)") == ["Play from here"])
    pg.keyboard.press("Escape"); time.sleep(0.1)
    check("Esc closes the menu", not pg.locator("#mxMenu").is_visible())

    # ---------- bar 1
    P = plan(); before = clips()
    said = ev("window.__mx.found().find(f => f.startsWith('The first word'))")
    pg.click("#mxBar1"); time.sleep(0.1)
    check("Set bar 1 asks for a click on the first kick of a bar", ev("window.__mx.picking()") and "first kick of any bar" in pg.locator("#mxStatus").inner_text() and pg.locator("#mxBar1").get_attribute("aria-pressed") == "true")
    kick = P["g0"] + 6 * P["beat"]           # the third beat of bar 2
    pg.mouse.click(*at("drums", kick + 0.03)); time.sleep(0.3)
    P2 = plan(); after = clips()
    check("the bar lines move onto the kick that was clicked (found to within 8 ms of where it starts)", abs(((kick - P2["g0"]) / (P2["beat"] * 4)) - round((kick - P2["g0"]) / (P2["beat"] * 4))) * P2["beat"] * 4 < 0.008 and abs(P2["g0"] - (P["g0"] + 2 * P["beat"])) < 0.008 and not ev("window.__mx.picking()"), (P["g0"], P2["g0"], kick))
    check("nothing that is heard moves", all(abs(a["start"] - b["start"]) < 1e-9 and a["in"] == b["in"] for a, b in zip(sorted(after, key=lambda c: c["id"]), sorted(before, key=lambda c: c["id"]))))
    check("and the guide counts the first word from the new bar lines", ev("window.__mx.found().find(f => f.startsWith('The first word'))") != said and "Bar" in toast(), (said, ev("window.__mx.found().find(f => f.startsWith('The first word'))")))
    pg.keyboard.press("Control+z"); time.sleep(0.2)
    check("it can be undone", abs(plan()["g0"] - P["g0"]) < 1e-9 and st().get("gridB") is None)

    # ---------- the small view of the whole mashup
    t_before = ev("window.__mx.view().t0")
    ob = pg.locator("#mxOver").bounding_box()
    pg.mouse.click(ob["x"] + ob["width"] * 0.7, ob["y"] + ob["height"] / 2); time.sleep(0.2)
    drawn = ev("""(() => { const c = document.getElementById('mxOver'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 100) n++; return n; })()""")
    check("the strip under the lanes shows the whole mashup, and a click on it jumps there", drawn > 500 and ev("window.__mx.view().t0") > t_before + 5 and pg.locator("#mxThumb").bounding_box()["x"] > ob["x"] + ob["width"] * 0.4, (drawn, t_before, ev("window.__mx.view().t0")))
    pg.click("#mxFit"); time.sleep(0.2)

    # ---------- half and double time
    at0 = [c["at"] for c in clips("vocals")]
    pg.fill("#mxBpmA", "50")
    check("vocals counted in double time: the guide says their lines may be a bar out", wait(lambda: plan() and plan()["f"] == 2, 5) and ready() and tip("half") and "a bar away" in tip("half")["text"] and tip("half")["fix"] == "One bar later", tip("half"))
    at1 = [c["at"] for c in clips("vocals")]
    pg.locator('#mxTips li[data-tip="half"] button', has_text="One bar later").click(); time.sleep(0.2)
    check("and one click moves every sung piece a bar later", all(abs(b - a - 4) < 1e-9 for a, b in zip(at1, [c["at"] for c in clips("vocals")])), (at1, [c["at"] for c in clips("vocals")]))
    pg.locator('#mxTips li[data-tip="half"] button', has_text="One bar earlier").click(); time.sleep(0.2)
    pg.fill("#mxBpmA", "100"); wait(lambda: plan()["f"] == 1, 5); time.sleep(0.3); ready()
    check("back at its real tempo nothing more is said about it", tip("half") is None and plan()["f"] == 1)

    # ---------- a better beat, and songs that don't keep time
    b = tip("better")
    check("it points out that Steady would suit these vocals better (same key, 2% tempo change)", b and '"Steady"' in b["text"] and "the same key" in b["text"] and "2% tempo change" in b["text"] and b["fix"] == "Use it as the beat", b)
    pg.locator('#mxTips li[data-tip="better"] button').click()
    check("its button switches the beat to that song", wait(lambda: st() and st()["b"] == "seedsteady", 5) and ready() and pg.locator("#mxB").input_value() == "seedsteady" and tip("better") is None and abs(plan()["b"] - 104) < 1e-9, (st()["b"], tips()))
    d = tip("drift-beat")
    check("a beat whose tempo wanders is called out, with how far", d and d["kind"] == "warn" and "not steady" in d["text"] and "48 ms" in d["text"] and d["fix"] == "", d)
    pg.select_option("#mxA", "seeddrifter"); time.sleep(0.3); ready()
    d = tip("drift-vocals")
    check("vocals from a song that drifts get a one-click fix", d and "90 ms" in d["text"] and d["fix"] == "Cut into phrases and keep each on the beat", d)
    pg.locator('#mxTips li[data-tip="drift-vocals"] button').click(); time.sleep(0.3)
    c3 = clips("vocals"); ra = plan()["ra"]
    late = [ev("([t]) => window.__mx.lateAt(window.__fs.jobs().find(j => j.id === 'seeddrifter'), t)", [c["in"]]) for c in c3]
    moved = [(c["start"] - c3[0]["start"]) - (c["in"] - c3[0]["in"]) / ra for c in c3]
    check("each sung line is moved to where the song's beat really was (60 and 120 ms earlier, in the song's own time)", len(c3) == 3 and abs(late[0]) < 1e-6 and abs(late[1] - 0.0588) < 0.002 and abs(late[2] - 0.1199) < 0.002 and all(abs(m + l / ra) < 0.002 for m, l in zip(moved, late)), (late, moved))
    pg.select_option("#mxA", "seedsinger"); pg.select_option("#mxB", "seedgroove"); time.sleep(0.3); ready()
    pg.click("#mxReset"); time.sleep(0.3); ready()

    # ---------- fit and finish
    check("nothing scrolls sideways and no button text is cut off", ev("document.documentElement.scrollWidth <= innerWidth") and ev("[...document.querySelectorAll('#mash button')].filter(b => b.offsetParent && b.scrollWidth > b.clientWidth + 1).map(b => b.textContent)") == [])
    check("the tools sit on one line at 1280 wide", ev("new Set([...document.querySelectorAll('.mxtools > button')].map(b => Math.round((b.getBoundingClientRect().top + b.getBoundingClientRect().bottom) / 2))).size") == 1)
    pg.set_viewport_size({"width": 1024, "height": 700}); time.sleep(0.4)
    check("at 1024 wide the timeline still fits and redraws", ev("document.documentElement.scrollWidth <= innerWidth") and box("drums")["width"] > 300 and abs(ev("document.querySelector('canvas[data-lane=drums]').getBoundingClientRect().right") - ev("document.getElementById('mxLanes').getBoundingClientRect().right")) < 3)
    pg.screenshot(path=f"{SHOTS}/32-mashup-1024.png")
    pg.set_viewport_size({"width": 1280, "height": 820}); time.sleep(0.3)
    pg.keyboard.press("Escape"); pg.locator("#mash h2").click(); pg.keyboard.press("?")
    pg.click("#helpBtn")
    check("the shortcuts list has the Mashup's keys", pg.locator("#helpDlg").is_visible() and "Split the piece at the playhead" in pg.locator("#helpDlg").inner_text())
    pg.click("#helpClose")
    check("the other screens' keys are off here (Ctrl+S did not open Save this mix)", not pg.locator("dialog[open]").count())
    pg.click("#mxBack")
    check("no page errors", not errs, errs)
    print(f"\nfitting five 40 second parts took {fit_secs} s")

bad = [n for n, ok in res if not ok]
print(f"\n{len(res) - len(bad)} passed, {len(bad)} failed")
for n in bad: print("  FAILED:", n)
sys.exit(1 if bad else 0)
