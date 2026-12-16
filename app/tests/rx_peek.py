import sys, time, urllib.request, json
from playwright.sync_api import sync_playwright
for _ in range(60):
    try: urllib.request.urlopen("http://127.0.0.1:9340/json", timeout=1); break
    except Exception: time.sleep(0.5)
def wait(fn, t=20, step=0.5):
    s = time.time()
    while time.time() - s < t:
        try: v = fn()
        except Exception as e: v = None
        if v: return v
        time.sleep(step)
with sync_playwright() as p:
    b = p.chromium.connect_over_cdp("http://127.0.0.1:9340")
    pg = [x for c in b.contexts for x in c.pages if "fs.localhost" in x.url][0]
    pg.set_viewport_size({"width": 1280, "height": 820})
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
    ev = pg.evaluate
    wait(lambda: ev("window.__fsReady"), 30)
    print("FB loaded:", ev("typeof FB !== 'undefined' && Object.keys(FB)"), "Remix:", ev("typeof window.Remix"))
    if not ev("window.__fs.jobs().length"):
        pg.click("#folderBtn"); time.sleep(0.5)
        pg.get_by_role("radio", name="Fast").click(); time.sleep(0.2)
        ev(r"window.__fs.call('import_paths', {paths: ['C:\\FSTest\\music3\\Long.mp3']}).then(r => window.__fs.addResult(r))")
    t0 = time.time()
    j = wait(lambda: (lambda x: x if x and x[0]["status"] in ("done", "error") else None)(ev("window.__fs.jobs().map(j => ({status: j.status, bpm: j.bpm, key: j.key, error: j.error, id: j.id}))")), 900, 1)
    print("song", j, "in", round(time.time() - t0), "s")
    pg.locator(".song").get_by_role("button", name="Remix").click()
    t0 = time.time()
    ok = wait(lambda: ev("window.__rxReady"), 180)
    print("remix ready", ok, "in", round(time.time() - t0), "s", "toast:", ev("document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent"))
    print("state", json.dumps(ev("(() => { const s = window.__rx.state(); return s && {genre: s.genre, bpm: s.bpm, key: s.key, songBpm: s.songBpm, leadPart: s.leadPart, own: s.own, hook: s.hook, verse: s.verse}; })()")))
    print("scan", json.dumps(ev("(() => { const s = window.__rx.scan(); return s && {bpm: s.bpm, bars: s.bars, key: s.key, levels: s.levels}; })()")))
    print("found", ev("window.__rx.found()"))
    print("tips", ev("window.__rx.tips().map(t => [t.kind, t.text, t.label])"))
    print("tracks", ev("window.__rx.project() && window.__rx.project().tracks.map(t => t.name + ':' + t.kind)"), "arr clips", ev("window.__rx.project() && window.__rx.project().arr.clips.length"))
    pg.screenshot(path=sys.argv[1])
    print("errors", errs[:6])
