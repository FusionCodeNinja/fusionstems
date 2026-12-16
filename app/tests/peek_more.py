import sys, time, urllib.request
from playwright.sync_api import sync_playwright
for _ in range(60):
    try: urllib.request.urlopen("http://127.0.0.1:9340/json", timeout=1); break
    except Exception: time.sleep(0.5)
with sync_playwright() as p:
    b = p.chromium.connect_over_cdp("http://127.0.0.1:9340")
    pg = [x for c in b.contexts for x in c.pages if "fs.localhost" in x.url][0]
    pg.set_viewport_size({"width": 1280, "height": 820}); time.sleep(1)
    pg.locator("#more summary").click(); time.sleep(0.3)
    pg.locator("#metersChk").scroll_into_view_if_needed(); time.sleep(0.3)
    gaps = pg.evaluate("[...document.querySelector('.morebody').children].map(e => Math.round(e.getBoundingClientRect().top))")
    print("tops", gaps, "min gap", min(b - a for a, b in zip(gaps, gaps[1:])))
    pg.screenshot(path=sys.argv[1], clip={"x": 0, "y": 56, "width": 300, "height": 764})
