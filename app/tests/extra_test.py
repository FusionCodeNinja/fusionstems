"""Drag and drop from the computer, Windows output against the Linux build of
the same engine, and the graphics card setting, on the real exe on the Windows test VM.
Start from tests/redeploy.sh fresh, then run.ps1 in the background.
    python3 extra_test.py <shots dir> <linux drums f32 for second.wav>
"""
import os, tempfile
HOST = os.environ.get("FSTEMS_TEST_HOST", "fstems-test-vm")   # ssh name of the Windows test machine
FFMPEG = os.environ.get("FFMPEG", "ffmpeg")
TMPDIR = os.environ.get("FSTEMS_TMP", tempfile.gettempdir())
import sys, time, subprocess, urllib.request
from array import array
import math
from playwright.sync_api import sync_playwright
SHOTS, LINUX = sys.argv[1], sys.argv[2]
FF = FFMPEG
res = []
def check(n, ok, info=""):
    res.append((n, bool(ok))); print(("PASS " if ok else "FAIL ") + n + (f"  [{info}]" if info != "" else ""), flush=True)
def ssh(cmd): return subprocess.run(["ssh", HOST, cmd], capture_output=True, text=True).stdout
def wait(fn, t=20, step=0.25):
    s = time.time()
    while time.time() - s < t:
        try: v = fn()
        except Exception: v = None
        if v: return v
        time.sleep(step)
    return None
def fetch(win_path, local):
    subprocess.run(["scp", "-q", HOST + ":" + win_path.replace("\\", "/"), local], check=True)
    raw = subprocess.run([FF, "-v", "error", "-i", local, "-ar", "44100", "-ac", "2", "-f", "f32le", "pipe:1"], capture_output=True).stdout
    return array("f", raw[:len(raw) // 4 * 4])
def match(a, b):
    n = min(len(a), len(b))
    sig = sum(x * x for x in a[:n]); err = sum((x - y) ** 2 for x, y in zip(a[:n], b[:n]))
    return 10 * math.log10(sig / max(err, 1e-30))
for _ in range(80):
    try: urllib.request.urlopen("http://127.0.0.1:9340/json", timeout=1); break
    except Exception: time.sleep(0.5)

with sync_playwright() as p:
    b = p.chromium.connect_over_cdp("http://127.0.0.1:9340")
    pg = [x for c in b.contexts for x in c.pages if "fs.localhost" in x.url][0]
    pg.set_viewport_size({"width": 1280, "height": 820})
    cdp = pg.context.new_cdp_session(pg)
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
    ev = pg.evaluate
    jobs = lambda: ev("window.__fs.jobs().map(j => ({id: j.id, title: j.title, status: j.status, step: j.step, error: j.error, note: j.note}))")
    wait(lambda: ev("window.__fsReady"), 30)
    pg.click("#folderBtn"); wait(lambda: pg.locator("#folderPath").inner_text() == r"C:\FSTest\out", 5)

    # ---------- a file dragged in from the computer
    ev("window.__drops = 0; document.addEventListener('drop', () => window.__drops++, true)")
    box = pg.locator("#empty .dropbox").bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    data = {"items": [], "files": [r"C:\FSTest\music\second.wav", r"C:\FSTest\music\notes.txt"], "dragOperationsMask": 1}
    veil = False
    for attempt in range(4):
        before = ev("window.__drops")
        cdp.send("Input.dispatchDragEvent", {"type": "dragEnter", "x": x, "y": y, "data": data})
        cdp.send("Input.dispatchDragEvent", {"type": "dragOver", "x": x, "y": y, "data": data})
        veil = veil or pg.locator("#dropveil").is_visible()
        if attempt == 0: pg.screenshot(path=f"{SHOTS}/08-drop.png")
        cdp.send("Input.dispatchDragEvent", {"type": "drop", "x": x, "y": y, "data": data})
        if wait(lambda: ev("window.__drops") > before, 1.5, 0.1): break
    check("dragging files over the window shows Drop to add", veil)
    check("the dropped song is added, the text file is not", wait(lambda: len(jobs()) == 1, 15) and jobs()[0]["title"] == "second", jobs())
    check("the message says what was skipped", "Added 1 song" in pg.locator("#toast").inner_text() and "wasn't music" in pg.locator("#toast").inner_text(), pg.locator("#toast").inner_text())
    check("the veil goes away after the drop", not pg.locator("#dropveil").is_visible())
    done = wait(lambda: (lambda j: j if j["status"] in ("done", "error") else None)(jobs()[0]), 600, 1)
    check("the dropped song is split", done and done["status"] == "done", done)
    win = fetch(r"C:\FSTest\out\second\second (Drums).wav", os.path.join(TMPDIR, "win-drums.wav"))
    lin = array("f", open(LINUX, "rb").read())
    m = match(lin, win)
    check("Windows gives the same audio as the Linux build of the engine", len(win) == len(lin) and m > 60, (len(win), len(lin), round(float(m), 1)))
    pg.screenshot(path=f"{SHOTS}/09-waveforms.png")

    # ---------- the graphics card setting
    pg.click("#addBtn")
    cpu = wait(lambda: (lambda j: j if j and j[0]["status"] in ("done", "error") else None)([j for j in jobs() if j["title"] == "Club clip"]), 600, 1)
    check("Club clip on the processor", cpu and cpu[0]["status"] == "done", cpu)
    cpu_drums = fetch(r"C:\FSTest\out\Club clip\Club clip (Drums).wav", os.path.join(TMPDIR, "cpu-drums.wav"))
    pg.locator(f'.song[data-id="{cpu[0]["id"]}"]').get_by_role("button", name="Remove").click()
    wait(lambda: len(jobs()) == 1, 5)
    pg.locator("#more summary").click(); time.sleep(0.2)
    pg.get_by_role("radio", name="Graphics card").click(); time.sleep(0.3)
    check("the graphics card hint says it is untested", "Not yet tested" in pg.locator("#gpuHint").inner_text())
    pg.click("#addBtn")
    t0 = time.time()
    gpu = wait(lambda: (lambda j: j if j and j[0]["status"] in ("done", "error") else None)([j for j in jobs() if j["title"] == "Club clip"]), 1200, 1)
    print("   graphics card run:", gpu, "in", round(time.time() - t0), "s")
    check("with Graphics card chosen the song still finishes", gpu and gpu[0]["status"] == "done", gpu)
    gpu_drums = fetch(r"C:\FSTest\out\Club clip\Club clip (Drums).wav", os.path.join(TMPDIR, "gpu-drums.wav"))
    m = match(cpu_drums, gpu_drums)
    note = gpu[0]["note"] if gpu else None
    print("   note:", note, "| match with the processor run:", round(float(m), 1), "dB")
    check("its audio matches the processor run", m > 40, round(float(m), 1))
    if note:
        check("falling back to the processor is said in the mixer", wait(lambda: pg.locator(f'.song[data-id="{gpu[0]["id"]}"]').click() or pg.locator("#mixNote").is_visible(), 10) and "processor" in pg.locator("#mixNote").inner_text(), pg.locator("#mixNote").inner_text())
    pg.screenshot(path=f"{SHOTS}/10-gpu.png")
    pg.get_by_role("radio", name="Processor").click()
    check("no page errors", errs == [], errs[:5])

bad = [n for n, ok in res if not ok]
print(f"\n{len(res) - len(bad)} passed, {len(bad)} failed")
for n in bad: print("  FAILED:", n)
sys.exit(1 if bad else 0)
