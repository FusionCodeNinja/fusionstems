import sys, time, urllib.request
from playwright.sync_api import sync_playwright
for _ in range(60):
    try: urllib.request.urlopen("http://127.0.0.1:9340/json", timeout=1); break
    except Exception: time.sleep(0.5)
with sync_playwright() as p:
    b = p.chromium.connect_over_cdp("http://127.0.0.1:9340")
    pg = [x for c in b.contexts for x in c.pages if "fs.localhost" in x.url][0]
    if len(sys.argv) > 3: pg.set_viewport_size({"width": int(sys.argv[2]), "height": int(sys.argv[3])})
    time.sleep(1)
    print("ready", pg.evaluate("window.__fsReady"), "missing:", pg.evaluate("document.getElementById('missing').textContent"))
    print("jobs", pg.evaluate("JSON.stringify(window.__fs.jobs().map(j => [j.title, j.status, j.step, j.done, j.total, j.eta, j.error, j.note]))"))
    pg.screenshot(path=sys.argv[1])
