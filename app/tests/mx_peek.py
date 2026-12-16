import sys, time, urllib.request, json
from playwright.sync_api import sync_playwright
S = sys.argv[1]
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
    for _ in range(60):
        if ev("window.__fsReady"): break
        time.sleep(0.5)
    print(ev("window.__fs.jobs().map(j => j.title + ':' + j.status)"))
    if not ev("!document.getElementById('mash').hidden"): pg.click("#mashBtn")
    t = time.time()
    for _ in range(240):
        if ev("window.__mxReady"): break
        time.sleep(0.5)
    print("ready after", round(time.time() - t, 1), ev("window.__mxReady"), ev("document.getElementById('mxStatus').textContent"))
    print(json.dumps(ev("({st: window.__mx.state(), plan: window.__mx.plan(), lanes: window.__mx.lanes().map(l => ({k: l.key, s: l.state, ph: l.info && l.info.phrases, loud: l.info && l.info.loud, secs: l.info && l.info.secs})), found: window.__mx.found(), tips: window.__mx.tips().map(t => [t.id, t.kind, t.text, t.fix && t.fix[0]])})"), indent=1)[:5000])
    pg.screenshot(path=f"{S}/mx-peek.png")
    print("errs", errs)
