"""FusionStems 1.1 UI test over CDP against the real exe on the Windows test VM (port 9340).
Start from tests/redeploy.sh fresh, then run.ps1 in the background.
    python3 ui_test.py <shots dir>
"""
import os, tempfile
HOST = os.environ.get("FSTEMS_TEST_HOST", "fstems-test-vm")   # ssh name of the Windows test machine
FFMPEG = os.environ.get("FFMPEG", "ffmpeg")
TMPDIR = os.environ.get("FSTEMS_TMP", tempfile.gettempdir())
import sys, time, subprocess, urllib.request
from array import array
from playwright.sync_api import sync_playwright
SHOTS = sys.argv[1]
FF = FFMPEG
TMP = TMPDIR
res = []
def check(n, ok, info=""):
    res.append((n, bool(ok))); print(("PASS " if ok else "FAIL ") + n + (f"  [{str(info)[:300]}]" if info != "" else ""), flush=True)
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
def seconds(win_path):
    local = TMP + "/fetched" + win_path[win_path.rfind("."):]
    subprocess.run(["scp", "-q", HOST + ":" + win_path.replace("\\", "/"), local], check=True)
    raw = subprocess.run([FF, "-v", "error", "-i", local, "-ar", "44100", "-ac", "2", "-f", "f32le", "pipe:1"], capture_output=True).stdout
    return len(raw) / 8 / 44100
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
    jobs = lambda: ev("window.__fs.jobs().map(j => ({id: j.id, title: j.title, status: j.status, step: j.step, done: j.done, total: j.total, error: j.error, note: j.note, bpm: j.bpm, key: j.key, stems: (j.stems || []).map(s => s.label), extras: (j.extras || []).map(s => s.label), format: j.format}))")
    job = lambda title: [j for j in jobs() if j["title"] == title]
    S = lambda: ev("window.__fs.settings()")
    sel = lambda box: ev(f"[...document.getElementById('{box}').children].filter(b => b.getAttribute('aria-checked') === 'true').map(b => b.textContent)")
    toast = lambda: ev("document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent")
    eff = lambda: ev("window.__fs.mix.job.stems.map((_, i) => window.__fs.effective(i))")
    wait(lambda: ev("window.__fsReady"), 30)

    # ---------- start
    check("opens empty with the drop box", pg.locator("#empty").is_visible() and not pg.locator("#songsWrap").is_visible() and not pg.locator("#mixer").is_visible())
    check("nothing is reported missing", not pg.locator("#missing").is_visible(), pg.locator("#missing").inner_text())
    acc = ev("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()")
    check("its own Studio look, dark, square corners", acc == "#4d8dff" and ev("getComputedStyle(document.getElementById('addBtn')).borderRadius") == "2px" and ev("document.documentElement.dataset.theme") == "dark", acc)
    check("defaults: 4 parts, Normal, WAV 16-bit, one folder", sel("sixSeg") == ["4 parts"] and sel("qSeg") == ["Normal"] and sel("fmtSeg") == ["WAV"] and sel("bitsSeg") == ["16-bit"] and sel("whereSeg") == ["One folder"] and sel("nameSeg") == ["Song (Vocals)"], (sel("qSeg"), sel("bitsSeg")))
    check("all four parts and the instrumental are ticked; guitar and piano are not offered", ev("[...document.querySelectorAll('#partChecks input')].map(c => [c.dataset.part, c.checked])") == [["vocals", True], ["drums", True], ["bass", True], ["other", True]] and ev("[...document.querySelectorAll('#extraChecks input')].map(c => c.checked)") == [True, False, False])
    check("the version shows", "Version 1.5.0" in pg.locator("#ver").inner_text())
    check("no sideways scroll", ev("document.documentElement.scrollWidth <= innerWidth"))
    pg.screenshot(path=f"{SHOTS}/01-empty.png")

    # ---------- what to save, file detail
    pg.get_by_role("button", name="Karaoke").click(); time.sleep(0.3)
    check("Karaoke keeps the vocals and the instrumental", S()["parts"] == {"vocals": True, "drums": False, "bass": False, "guitar": True, "piano": True, "other": False} and S()["extras"]["instrumental"] and pg.get_by_role("button", name="Karaoke").get_attribute("aria-pressed") == "true", S()["parts"])
    pg.uncheck('[data-part="vocals"]'); pg.uncheck('[data-extra="instrumental"]'); time.sleep(0.3)
    check("with nothing ticked it warns", pg.locator("#saveWarn").is_visible())
    pg.click("#addBtn2")
    check("and adding a song says why not", wait(lambda: "Nothing is ticked" in toast(), 5) and len(jobs()) == 0, toast())
    pg.get_by_role("button", name="All parts").click(); time.sleep(0.3)
    check("All parts ticks everything again", all(S()["parts"].values()) and not pg.locator("#saveWarn").is_visible())
    pg.get_by_role("radio", name="MP3").click(); time.sleep(0.2)
    check("MP3 offers bitrates instead of bit depths", pg.locator("#rateSeg").is_visible() and not pg.locator("#bitsSeg").is_visible() and sel("rateSeg") == ["320 kbps"])
    pg.get_by_role("radio", name="WAV").click(); pg.get_by_role("radio", name="24-bit").click(); time.sleep(0.2)
    check("24-bit is remembered", S()["wavBits"] == 24 and pg.locator("#bitsSeg").is_visible())
    pg.get_by_role("radio", name="Beside each song").click(); time.sleep(0.2)
    check("Beside each song hides the folder button and says where files go", not pg.locator("#folderBtn").is_visible() and "same folder as the song" in pg.locator("#folderPath").inner_text())
    pg.get_by_role("radio", name="One folder").click(); time.sleep(0.2)
    pg.click("#folderBtn")
    check("Change folder shows the new folder", wait(lambda: pg.locator("#folderPath").inner_text() == r"C:\FSTest\out", 5), pg.locator("#folderPath").inner_text())

    # ---------- split a song
    pg.click("#addBtn2")
    check("Add songs puts the song on the list", wait(lambda: len(jobs()) == 1, 10) and jobs()[0]["title"] == "Club clip", jobs())
    done = wait(lambda: (lambda j: j if j["status"] in ("done", "error") else None)(jobs()[0]), 600, 0.5)
    time.sleep(1.5)
    titles = [t.strip() for t in ssh(r'type C:\FSTest\titles.log').split("\n") if t.strip()]
    check("the song finishes", done and done["status"] == "done", done)
    check("progress showed in the title bar, and it is plain again after", any("% " in t and "Club clip - FusionStems" in t for t in titles) and titles[-1] == "FusionStems", titles)
    check("four parts in order, instrumental too", done["stems"] == ["Vocals", "Drums", "Bass", "Other"] and done["extras"] == ["Instrumental"], done)
    check("the files are in the folder", ls(r"C:\FSTest\out\Club clip") == sorted(f"Club clip ({n}).wav" for n in ["Vocals", "Drums", "Bass", "Other", "Instrumental"]), ls(r"C:\FSTest\out\Club clip"))
    check("the row says 24-bit WAV", "WAV 24-bit" in pg.locator(".song .state").first.inner_text(), pg.locator(".song .state").first.inner_text())
    check("a sound was queued for when everything is done", wait(lambda: ev("window.__fsChimes || 0") >= 1, 5))
    check("no work files are left", ls(r"C:\FSTest\data\work") == [], ls(r"C:\FSTest\data\work"))

    # ---------- mixer
    check("the mixer opens on the finished song", wait(lambda: pg.locator("#mixer").is_visible(), 10) and pg.locator("#mixTitle").inner_text() == "Club clip")
    check("the parts load and Play turns on", wait(lambda: not pg.locator("#playBtn").is_disabled(), 60))
    check("four lanes, each with volume, left/right, waveform and a file button", pg.locator(".lane").count() == 4 and pg.locator(".lane .vol").count() == 4 and pg.locator(".lane .pan").count() == 4 and pg.locator(".lane .file").count() == 4
          and ev("[...document.querySelectorAll('.lane canvas')].slice(1).every(c => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n > 200; })"))
    check("the mixer's controls sit on one line", ev("new Set([...document.querySelectorAll('.transport > *')].filter(e => e.offsetParent).map(e => Math.round(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2))).size") == 1)
    check("the mixer fits the window", ev("document.getElementById('mixer').getBoundingClientRect().bottom <= innerHeight + 1 && document.getElementById('list').getBoundingClientRect().height > 40"))
    pg.click("#playBtn"); time.sleep(1.5)
    p1 = ev("window.__fs.pos()"); time.sleep(1.0); p2 = ev("window.__fs.pos()")
    check("Play moves the playhead in real time", 0.8 < p2 - p1 < 1.3 and pg.locator("#playBtn").inner_text() == "Pause", (p1, p2))
    check("the drums' level meter moves", wait(lambda: ev("parseFloat(document.querySelectorAll('.lane .meter')[1].style.width) > 3"), 5), ev("[...document.querySelectorAll('.lane .meter')].map(m => m.style.width)"))
    pg.screenshot(path=f"{SHOTS}/03-mixer.png")
    pg.select_option("#speedSel", "0.5"); time.sleep(0.5)
    p1 = ev("window.__fs.pos()"); time.sleep(1.0); p2 = ev("window.__fs.pos()")
    check("50% speed moves the playhead at half the pace", 0.35 < p2 - p1 < 0.7, (p1, p2))
    pg.select_option("#speedSel", "1")
    pg.locator(".lane").nth(0).locator(".m").click()
    check("Mute silences that part only and lights Instrumental", eff() == [0, 1, 1, 1] and ev("[...document.getElementById('quick').children].filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.textContent)") == ["Instrumental"])
    pg.locator(".lane").nth(1).locator(".s").click()
    check("Solo leaves only that part", eff() == [0, 1, 0, 0])
    pg.get_by_role("button", name="Everything").click()
    pg.locator(".lane .pan").nth(1).fill("-100"); time.sleep(0.2)
    check("left/right moves a part and the quick mixes go dark", ev("window.__fs.mix.pan") == [0, -1, 0, 0] and ev("[...document.getElementById('quick').children].every(b => b.getAttribute('aria-pressed') === 'false')"))
    pg.locator(".lane .pan").nth(1).dblclick(); time.sleep(0.2)
    check("double-click centres it", ev("window.__fs.mix.pan") == [0, 0, 0, 0])
    pg.locator("#mixTitle").click()
    for key, want in (("2", [1, 0, 1, 1]), ("Shift+3", [0, 0, 1, 0]), ("0", [1, 1, 1, 1])):
        pg.keyboard.press(key); time.sleep(0.15)
        check(f"key {key}", eff() == want, eff())
    pg.keyboard.press("Home"); time.sleep(0.3); p0 = ev("window.__fs.pos()")
    pg.keyboard.press("ArrowRight"); time.sleep(0.3)
    check("Home and Right arrow move the playhead", p0 < 0.6 and 4.8 < ev("window.__fs.pos()") < 6.2, (p0, ev("window.__fs.pos()")))
    pg.keyboard.press("Space"); time.sleep(0.3)
    check("Space pauses", not ev("window.__fs.mix.playing") and pg.locator("#playBtn").inner_text() == "Play")

    # ---------- loop
    pg.click("#loopBtn")
    check("Loop with nothing chosen explains how", "Shift" in toast() and pg.locator("#loopBtn").get_attribute("aria-pressed") == "false", toast())
    box = pg.locator(".lane canvas").nth(2).bounding_box()
    y = box["y"] + box["height"] / 2
    pg.keyboard.down("Shift"); pg.mouse.move(box["x"] + box["width"] * 0.2, y); pg.mouse.down(); pg.mouse.move(box["x"] + box["width"] * 0.3, y, steps=4); pg.mouse.move(box["x"] + box["width"] * 0.4, y, steps=4); pg.mouse.up(); pg.keyboard.up("Shift"); time.sleep(0.3)
    dur = ev("window.__fs.mix.dur"); a, bb = ev("window.__fs.mix.a"), ev("window.__fs.mix.b")
    check("Shift and drag chooses the loop and switches it on", abs(a - dur * 0.2) < 0.15 and abs(bb - dur * 0.4) < 0.15 and ev("window.__fs.mix.loop") and pg.locator("#loopBtn").get_attribute("aria-pressed") == "true" and " to " in pg.locator("#loopText").inner_text(), (a, bb, pg.locator("#loopText").inner_text()))
    pg.click("#playBtn"); inside = []
    for _ in range(14): time.sleep(0.3); inside.append(ev("window.__fs.pos()"))
    check("playing stays inside the loop and comes round", all(a - 0.05 <= x <= bb + 0.05 for x in inside) and any(inside[i + 1] < inside[i] for i in range(len(inside) - 1)), [round(x, 2) for x in inside])
    pg.screenshot(path=f"{SHOTS}/04-loop.png")
    pg.locator("#mixTitle").click(); pg.keyboard.press("l"); time.sleep(0.3)
    check("L switches the loop off and playing carries on", not ev("window.__fs.mix.loop") and ev("window.__fs.mix.playing"))
    pg.click("#playBtn")

    # ---------- save a mix: the loop only, slower, up two semitones, as MP3
    pg.get_by_role("button", name="No drums").click()
    pg.locator(".lane .vol").nth(2).fill("60")
    pg.keyboard.press("Control+s")
    check("Ctrl+S opens Save this mix with a name and the loop offered", wait(lambda: pg.locator("#nameDlg").is_visible(), 5) and pg.locator("#nameInput").input_value() == "No drums (my mix)" and pg.locator("#loopOnlyRow").is_visible() and "Only the loop" in pg.locator("#loopOnlyText").inner_text(), pg.locator("#nameInput").input_value())
    pg.fill("#nameInput", "Practice: loop"); pg.select_option("#mixFmt", "mp3"); pg.fill("#mixTempo", "80"); pg.fill("#mixKey", "2"); pg.check("#loopOnly")
    pg.screenshot(path=f"{SHOTS}/05-save-mix.png")
    pg.locator("#nameForm button[type=submit]").click()
    check("the mix is saved and listed under Also saved", wait(lambda: "Practice loop" in pg.locator("#extras").inner_text(), 60), pg.locator("#extras").inner_text())
    secs = seconds(r"C:\FSTest\out\Club clip\Club clip (Practice loop).mp3")
    check("it is just the loop, at 80% speed", abs(secs - (bb - a) / 0.8) < 0.2, (secs, (bb - a) / 0.8))
    pg.fill("#mixTempo", "100") if pg.locator("#nameDlg").is_visible() else None
    pg.get_by_role("button", name="Everything").click()
    for i in range(4): pg.locator(".lane").nth(i).locator(".m").click()
    pg.click("#saveMixBtn"); time.sleep(0.3)
    check("everything muted: nothing to save, said plainly", not pg.locator("#nameDlg").is_visible() and "muted" in toast())
    pg.get_by_role("button", name="Everything").click()

    # ---------- record what is played
    if ev("window.__fs.mix.playing"): pg.keyboard.press("Space")
    if pg.locator("#loopBtn").get_attribute("aria-pressed") == "true": pg.click("#loopBtn")
    ev("(() => { const s = document.getElementById('speedSel') || document.querySelector('#mixer select'); if (s && s.value !== '1') { s.value = '1'; s.dispatchEvent(new Event('change', {bubbles: true})); } })()")
    pg.keyboard.press("Home"); time.sleep(0.2)
    pg.click("#recBtn")
    check("Record starts the song and shows that it is recording", wait(lambda: ev("window.__fs.mix.playing") and pg.locator("#recBtn").get_attribute("aria-pressed") == "true" and "Stop recording" in pg.locator("#recBtn").inner_text(), 5), pg.locator("#recBtn").inner_text())
    time.sleep(2.0)
    for i in range(4): pg.locator(".lane").nth(i).locator(".m").click()
    time.sleep(1.5)
    pg.keyboard.press("Space"); time.sleep(1.0); pg.keyboard.press("Space")       # a pause in the middle leaves no gap
    time.sleep(0.5)
    pg.get_by_role("button", name="Everything").click()
    time.sleep(2.0)
    pg.click("#recBtn")
    r = wait(lambda: ev("window.__recSaved"), 60)
    check("Stop recording saves it as its own MP3 beside the song, listed under Also saved", r and r["name"] == "Club clip (Recording 1).mp3" and "Club clip (Recording 1).mp3" in ls(r"C:\FSTest\out\Club clip") and "Recording 1" in pg.locator("#extras").inner_text() and pg.locator("#recBtn").inner_text() == "Record" and "Saved Club clip (Recording 1).mp3" in toast(), (r, toast()))
    rs = seconds(r"C:\FSTest\out\Club clip\Club clip (Recording 1).mp3")
    check("it is as long as what was played (about 6 seconds), without the second that was paused", r and abs(rs - r["secs"]) < 0.15 and 5.3 < rs < 8.2, (rs, r))
    local = os.path.join(TMPDIR, "rec.mp3")
    subprocess.run(["scp", "-q", HOST + ":C:/FSTest/out/Club clip/Club clip (Recording 1).mp3", local], check=True)
    raw = subprocess.run([FFMPEG, "-v", "error", "-i", local, "-ar", "8000", "-ac", "1", "-f", "f32le", "pipe:1"], capture_output=True).stdout
    import array as _a, math as _m
    x = _a.array("f", raw[:len(raw) // 4 * 4]); lv = lambda t0, t1: _m.sqrt(sum(v * v for v in x[int(t0 * 8000):int(t1 * 8000)]) / max(1, int((t1 - t0) * 8000)))
    check("the mutes made while recording are in the file: music, then silence, then music again", lv(0.4, 1.6) > 0.01 and lv(2.5, 3.3) < lv(0.4, 1.6) * 0.05 and lv(rs - 1.4, rs - 0.3) > 0.01, (lv(0.4, 1.6), lv(2.5, 3.3), lv(rs - 1.4, rs - 0.3)))
    pg.click("#recBtn"); time.sleep(1.2); pg.keyboard.press("r")
    r2 = wait(lambda: (lambda v: v if v and v["label"] == "Recording 2" else None)(ev("window.__recSaved")), 60)
    check("R stops it too, and the next take gets the next number", r2 and "Club clip (Recording 2).mp3" in ls(r"C:\FSTest\out\Club clip"), r2)
    # Focus is still on Record after the click: Space there would press Record again.
    ev("document.activeElement && document.activeElement.blur()")
    if ev("window.__fs.mix.playing"): pg.keyboard.press("Space")

    # ---------- a new beat in place of the song's drums
    def rms_of(name):
        local = os.path.join(TMPDIR, "nb.mp3")
        subprocess.run(["scp", "-q", f"{HOST}:C:/FSTest/out/Club clip/{name}", local], check=True, timeout=60)
        raw = subprocess.run([FFMPEG, "-v", "error", "-i", local, "-ar", "8000", "-ac", "1", "-f", "f32le", "pipe:1"], capture_output=True, timeout=60).stdout
        y = _a.array("f", raw[:len(raw) // 4 * 4]); return _m.sqrt(sum(v * v for v in y) / max(1, len(y))), len(y) / 8000, max(abs(v) for v in y)
    di = ev("window.__fs.mix.job.stems.findIndex(s => s.key === 'drums')")
    before = ev("(i) => { const d = window.__fs.mix.buffers[i].getChannelData(0); let s = 0; for (let k = 0; k < d.length; k += 7) s += d[k] * d[k]; return s; }", di)
    check("the Drums lane has a New beat button, and only that lane", pg.locator(".lane .newbeat").count() == 1 and pg.locator(".lane").nth(di).locator(".newbeat").is_visible())
    pg.locator(".lane .newbeat").click()
    nb = wait(lambda: (lambda v: v if v and not ev("window.__beatState().busy") else None)(ev("window.__beat")), 90)
    after = ev("(i) => { const d = window.__fs.mix.buffers[i].getChannelData(0); let s = 0; for (let k = 0; k < d.length; k += 7) s += d[k] * d[k]; return s; }", di)
    check("New beat writes a beat at the song's tempo and puts it in place of the drums", nb and ev("window.__beatState().on") and pg.locator("#beatBar").is_visible() and after != before and nb["on"] >= 1 and "BPM" in pg.locator("#beatStatus").inner_text(), (nb, pg.locator("#beatStatus").inner_text(), toast()))
    check("it is set to about the level of the drums it replaces", nb and 0.5 < after / before < 2.0, (before, after))
    pg.click("#playBtn"); p1 = ev("window.__fs.mix.playing"); time.sleep(0.8); pg.click("#playBtn")
    check("it plays with the song's other parts", p1)
    pg.select_option("#beatStyle", "tech_house")
    check("picking another style writes that style's beat", wait(lambda: (ev("window.__beat") or {}).get("style") == "tech_house" and not ev("window.__beatState().busy"), 90) and ev("(i) => { const d = window.__fs.mix.buffers[i].getChannelData(0); let s = 0; for (let k = 0; k < d.length; k += 7) s += d[k] * d[k]; return s; }", di) != after)
    pg.click("#beatNext")
    check("Another pattern writes a different one", wait(lambda: (ev("window.__beat") or {}).get("seed") == 2 and not ev("window.__beatState().busy"), 90))
    pg.click("#saveMixBtn"); time.sleep(0.3)
    check("Save this mix explains it would bring the old drums back", not pg.locator("#nameDlg").is_visible() and "old drums" in toast(), toast())
    pg.click("#beatSave")
    b1 = wait(lambda: ev("window.__beatSaved"), 120)
    check("Save as MP3 saves the song with the new beat beside its other files", b1 and b1["name"] == "Club clip (New beat 1).mp3" and b1["name"] in ls(r"C:\FSTest\out\Club clip") and "New beat 1" in pg.locator("#extras").inner_text(), (b1, toast()))
    q1 = rms_of("Club clip (New beat 1).mp3")
    check("the file is the whole song", abs(q1[1] - ev("window.__fs.mix.dur")) < 0.3 and q1[0] > 0.01, q1)
    # ---------- louder, and hiss off
    pg.locator("#louder").fill("6"); pg.locator("#louder").dispatch_event("input"); pg.select_option("#hissSel", "1"); time.sleep(0.2)
    check("Louder and Hiss are set in the mixer and say what they are at", pg.locator("#louderSay").inner_text() == "+6 dB" and ev("window.__finish") == {"hiss": 1, "louder": 6})
    ev("window.__beatSaved = null"); pg.click("#beatSave")
    b2 = wait(lambda: ev("window.__beatSaved"), 120)
    q2 = rms_of("Club clip (New beat 2).mp3") if b2 else (0, 0, 0)
    check("with Louder at +6 dB the saved file is about twice as loud, and still not clipped", b2 and 1.4 < q2[0] / q1[0] < 2.1 and q2[2] <= q1[2] * 1.1, (q1, q2))
    pg.locator("#louder").fill("0"); pg.locator("#louder").dispatch_event("input"); pg.select_option("#hissSel", "0"); time.sleep(0.2)
    pg.click("#beatBack"); time.sleep(0.4)
    back = ev("(i) => { const d = window.__fs.mix.buffers[i].getChannelData(0); let s = 0; for (let k = 0; k < d.length; k += 7) s += d[k] * d[k]; return s; }", di)
    check("Back to the song's drums puts them back", back == before and not pg.locator("#beatBar").is_visible() and not ev("window.__beatState().on"))

    # ---------- a second song: tempo and key, search
    pg.get_by_role("radio", name="16-bit").click(); pg.get_by_role("radio", name="Fast").click(); time.sleep(0.2)
    r = ev(r"window.__fs.call('import_paths', {paths: ['C:\\FSTest\\music2\\Tune.mp3']}).then(r => { window.__fs.addResult(r); return r; })")
    tune = wait(lambda: (lambda j: j if j and j[0]["status"] in ("done", "error") else None)(job("Tune")), 600, 1)
    check("a second song is split (Fast)", tune and tune[0]["status"] == "done", tune)
    check("its tempo and key are found and shown", tune and tune[0]["bpm"] and 70 <= tune[0]["bpm"] <= 180 and tune[0]["key"] and "BPM" in pg.locator(f'.song[data-id="{tune[0]["id"]}"] .state').inner_text(), (tune[0]["bpm"], tune[0]["key"], pg.locator(f'.song[data-id="{tune[0]["id"]}"] .state').inner_text()))
    check("the search box appears with two songs", pg.locator("#search").is_visible())
    pg.fill("#search", "tun"); time.sleep(0.2)
    check("typing filters the list", pg.locator(".song").count() == 1 and pg.locator(".song .name").inner_text() == "Tune")
    pg.fill("#search", "zzz"); time.sleep(0.2)
    check("no match says so", pg.locator(".song").count() == 0 and pg.locator("#nomatch").is_visible())
    pg.fill("#search", ""); time.sleep(0.2)

    # ---------- mashup (its timeline has its own suite, mash_test.py)
    mx_ready = lambda t=180: wait(lambda: ev("window.__mxReady && !document.getElementById('mxPlay').disabled && document.getElementById('mxStatus').textContent === ''"), t)
    pg.click("#mashBtn")
    check("Mashup opens with the open song as the vocals and the other as the beat", wait(lambda: pg.locator("#mash").is_visible(), 5) and ev("[document.getElementById('mxA').selectedOptions[0].textContent, document.getElementById('mxB').selectedOptions[0].textContent]") == ["Club clip  (145 BPM, C 8B)", "Tune  (168 BPM, Ab 4B)"], ev("[document.getElementById('mxA').selectedOptions[0].textContent, document.getElementById('mxB').selectedOptions[0].textContent]"))
    check("the short song's tempo is found on the spot, and the parts are fitted", mx_ready() and pg.locator("#mxBpmA").input_value() != "" and pg.locator("#mxBpmB").input_value() != "", (pg.locator("#mxBpmA").input_value(), pg.locator("#mxBpmB").input_value(), toast()))
    check("lanes: the vocals, then the beat's parts without its vocals", ev("window.__mx.lanes().map(l => l.key)") == ["vocals", "drums", "bass", "other"])
    pg.fill("#mxBpmA", "120"); pg.fill("#mxBpmB", "130"); time.sleep(1.0); mx_ready()
    plan = ev("window.__mx.plan()")
    txt = pg.locator("#mxFound").inner_text()
    check("Meet in the middle: both move about 4% to 124.9 BPM", abs(plan["target"] - 124.9) < 0.1 and "Both play at 124.9 BPM" in txt and "4.1% faster" in txt and "3.9% slower" in txt and not ev("window.__mx.tips().some(t => t.id === 'tempo')"), txt)
    pg.get_by_role("radio", name="Beat's", exact=True).click(); mx_ready()
    txt = pg.locator("#mxFound").inner_text()
    check("Beat's tempo: the beat is unchanged, over 8% warns", "Both play at 130 BPM" in txt and "(unchanged)" in txt and "8.3% faster" in txt and ev("window.__mx.tips().some(t => t.id === 'tempo' && t.kind === 'warn')"), txt)
    pg.get_by_role("radio", name="Meet in the middle").click(); mx_ready()
    pg.keyboard.press("Escape"); pg.locator("#mash h2").click(); pg.keyboard.press("Space")
    a0 = wait(lambda: ev("window.__mx.playing() && window.__mx.now()"), 5); time.sleep(1.2)
    check("it plays straight away, no preview to wait for", a0 and 0.9 < ev("window.__mx.now()") - a0 < 1.6, (a0, ev("window.__mx.now()")))
    pg.keyboard.press("Space")
    pg.screenshot(path=f"{SHOTS}/06-mashup.png")
    pg.fill("#mxName", "Club x Tune")
    pg.click("#mxSave")
    check("Save mashup writes it to the Mashups folder", wait(lambda: pg.locator("#mxResult").is_visible(), 180) and "Club x Tune.wav" in pg.locator("#mxResult").inner_text() and ls(r"C:\FSTest\out\Mashups") == ["Club x Tune.wav"], (pg.locator("#mxResult").inner_text(), ls(r"C:\FSTest\out\Mashups")))
    secs = seconds(r"C:\FSTest\out\Mashups\Club x Tune.wav")
    check("the mashup is as long as the timeline", abs(secs - ev("window.__mx.total()")) < 0.2 and secs > 12 * 130 / 124.9 - 0.3, (secs, ev("window.__mx.total()")))
    pg.click("#mxBack"); time.sleep(0.3)
    check("Back to songs closes the mashup and stops it", not pg.locator("#mash").is_visible() and not ev("window.__mx.playing()") and pg.locator("#mixer").is_visible())

    # ---------- six parts, MP3, karaoke: split again, stop all
    pg.get_by_role("radio", name="6 parts").click(); pg.get_by_role("radio", name="MP3").click(); pg.get_by_role("radio", name="Normal").click(); time.sleep(0.3)
    check("six parts offers guitar and piano", ev("[...document.querySelectorAll('#partChecks input')].map(c => c.dataset.part)") == ["vocals", "drums", "bass", "guitar", "piano", "other"])
    pg.locator(f'.song[data-id="{tune[0]["id"]}"]').get_by_role("button", name="Split again").click()
    check("Split again queues the song with the new settings", wait(lambda: len(job("Tune")) == 2, 10) and "again" in toast(), toast())
    r = ev(r"window.__fs.call('import_paths', {paths: ['C:\\FSTest\\music']}).then(r => { window.__fs.addResult(r); return r; })")
    check("a folder adds its two songs", r["added"] == 2 and len(jobs()) == 5, (r["added"], [j["title"] + ":" + j["status"] for j in jobs()]))
    check("Stop all shows with several waiting", pg.locator("#stopAllBtn").is_visible())
    wait(lambda: any(j["status"] == "working" and j["step"] == "Separating" for j in jobs()), 120)
    pg.click("#stopAllBtn")
    check("Stop all stops the lot", wait(lambda: sum(j["status"] == "stopped" for j in jobs()) == 3, 120), [j["title"] + ":" + j["status"] for j in jobs()])
    second = [j for j in jobs() if j["title"] == "second"][0]
    pg.locator(f'.song[data-id="{second["id"]}"]').get_by_role("button", name="Try again").click()
    six = wait(lambda: (lambda j: j if j[0]["status"] in ("done", "error") else None)([j for j in jobs() if j["id"] == second["id"]]), 900, 1)
    check("Try again finishes the six part MP3 song", six and six[0]["status"] == "done" and six[0]["stems"] == ["Vocals", "Drums", "Bass", "Guitar", "Piano", "Other"] and six[0]["format"] == "mp3", six)
    check("six MP3 files and the instrumental", ls(r"C:\FSTest\out\second") == sorted(f"second ({n}).mp3" for n in ["Vocals", "Drums", "Bass", "Guitar", "Piano", "Other", "Instrumental"]), ls(r"C:\FSTest\out\second"))
    check("the first song's mixer stays open while another finishes", pg.locator("#mixTitle").inner_text() == "Club clip")
    pg.locator(f'.song[data-id="{second["id"]}"]').click()
    check("opening the six part song shows six lanes and loads MP3s", wait(lambda: pg.locator(".lane").count() == 6 and not pg.locator("#playBtn").is_disabled(), 60))
    check("the mixer still fits with six lanes", ev("document.getElementById('mixer').getBoundingClientRect().bottom <= innerHeight + 1 && document.getElementById('mixer').getBoundingClientRect().top > 60"))
    pg.get_by_role("radio", name="Bars").click() if False else None
    pg.screenshot(path=f"{SHOTS}/07-six-parts.png")

    # ---------- more options
    pg.locator("#more summary").click(); time.sleep(0.2)
    pg.get_by_role("radio", name="Bars").click(); time.sleep(0.3)
    gaps = ev("(() => { const c = document.querySelectorAll('.lane canvas')[1]; const d = c.getContext('2d').getImageData(0, Math.floor(c.height / 2), c.width, 1).data; let n = 0; for (let x = 60; x < c.width - 60; x++) if (!d[4 * x + 3]) n++; return n; })()")
    check("Bars draws the waveform with gaps", S()["wave"] == "bars" and gaps > 20, gaps)
    pg.get_by_role("radio", name="Gentle").click(); pg.uncheck("#metersChk"); time.sleep(0.2)
    check("Gentle and the meters switch are remembered", S()["cores"] == "half" and S()["meters"] is False)
    pg.screenshot(path=f"{SHOTS}/08-options.png")
    pg.get_by_role("radio", name="Solid").click(); pg.get_by_role("radio", name="Full speed").click(); pg.check("#metersChk")

    # ---------- look
    pg.click("#lookBtn"); time.sleep(0.4)
    names = ev("[...document.querySelectorAll('.lk-preset')].map(b => b.textContent.trim())")
    check("Colours and look offers the new looks", all(n in names for n in ["Studio", "Console", "Synthwave", "Miami", "Lava", "Aurora", "Midnight", "Matrix", "Gold", "Vinyl", "Ice", "Bubblegum"]) and len(names) >= 20, names)
    labels = ev("[...document.querySelectorAll('.lk-color label')].map(l => l.textContent.trim())")
    check("every part and area has its own colour", all(n in labels for n in ["Vocals", "Drums", "Bass", "Guitar", "Piano", "Other", "Top bar", "Settings panel", "Song rows", "Mixer"]), labels)
    pg.locator(".lk-preset", has_text="Synthwave").click(); time.sleep(0.4)
    check("picking Synthwave recolours the app and the parts", ev("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()") == "#ff3cac" and ev("getComputedStyle(document.documentElement).getPropertyValue('--st-bass').trim()") == "#2de2e6")
    pg.screenshot(path=f"{SHOTS}/09-look.png")
    pg.locator(".lk-preset", has_text="Studio").click(); time.sleep(0.3)
    pg.keyboard.press("Escape"); time.sleep(0.3)
    check("Esc closes the look panel, not the mixer", not ev("window.Look.isOpen()") and pg.locator("#mixer").is_visible())

    # ---------- help, close, clear
    pg.locator("#mixTitle").click(); pg.keyboard.press("?"); time.sleep(0.3)
    check("? shows the shortcuts", pg.locator("#helpDlg").is_visible() and "Shift + drag" in pg.locator("#helpDlg").inner_text())
    pg.click("#helpClose")
    pg.keyboard.press("Escape"); time.sleep(0.3)
    check("Esc closes the mixer", not pg.locator("#mixer").is_visible())
    pg.click("#clearBtn")
    check("Clear finished empties the list and leaves the files", wait(lambda: len(jobs()) == 0, 5) and pg.locator("#empty").is_visible() and len(ls(r"C:\FSTest\out\Club clip")) == 10, ls(r"C:\FSTest\out\Club clip"))
    pg.click("#mashBtn")
    check("Mashup with no songs says what it needs", "needs two split songs" in toast() and not pg.locator("#mash").is_visible(), toast())

    # ---------- small window and light look
    pg.set_viewport_size({"width": 1024, "height": 700}); time.sleep(0.5)
    check("at 1024 wide nothing scrolls sideways", ev("document.documentElement.scrollWidth <= innerWidth"))
    over = ev("[...document.querySelectorAll('.btn, .seg button')].filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent)")
    check("no button text is cut off", over == [], over)
    check("the top bar's buttons stay on one line", ev("new Set([...document.querySelectorAll('.topacts .btn')].map(b => Math.round(b.getBoundingClientRect().top))).size") == 1)
    pg.screenshot(path=f"{SHOTS}/10-1024.png")
    pg.set_viewport_size({"width": 1280, "height": 820})
    ev("window.Look.set({mode: 'light'})"); time.sleep(0.5)
    con = ev("window.Look._contrast(getComputedStyle(document.documentElement).getPropertyValue('--ink').trim(), getComputedStyle(document.documentElement).getPropertyValue('--surface').trim())")
    check("light look applies and text is readable", ev("document.documentElement.dataset.theme") == "light" and con > 7, con)
    pg.screenshot(path=f"{SHOTS}/11-light.png")
    ev("window.Look.set({mode: 'dark'})"); time.sleep(0.3)
    check("no page errors", errs == [], errs[:5])

bad = [n for n, ok in res if not ok]
print(f"\n{len(res) - len(bad)} passed, {len(bad)} failed")
for n in bad: print("  FAILED:", n)
sys.exit(1 if bad else 0)
