"""Switching between the Mashup, the Remix and the mixer in every order, on the real exe on the Windows test VM (port 9340).
    python3 switch_test.py <shots dir>
"""
import os, tempfile
import sys, time, urllib.request
from playwright.sync_api import sync_playwright
SHOTS = sys.argv[1]
fails = []
def check(name, ok, extra=""):
    print(("ok   " if ok else "FAIL ") + name + (f"  [{extra}]" if extra and not ok else ""), flush=True)
    if not ok: fails.append(name)
def wait(fn, t=30, step=0.25):
    s = time.time()
    while time.time() - s < t:
        try: v = fn()
        except Exception as e: v = None
        if v: return v
        time.sleep(step)
    return None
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
    pg.on("crash", lambda: errs.append("PAGE CRASHED"))
    ev = pg.evaluate
    wait(lambda: ev("window.__fsReady"), 30)
    vis = lambda: ev("['mash','remix','mixer'].filter(i => !document.getElementById(i).hidden).concat(document.getElementById('list').closest('.songs').hidden ? [] : ['songs'])")
    alive = lambda: ev("1 + 1") == 2
    mx_ready = lambda: wait(lambda: ev("window.__mxReady && document.getElementById('mxStatus').textContent === ''"), 60)
    rx_ready = lambda: wait(lambda: ev("window.__rxReady && !document.getElementById('rxPlay').disabled"), 90)

    pg.click("#mashBtn"); check("mashup opens", bool(mx_ready()))
    pg.click("#remixBtn"); ok = bool(rx_ready())
    check("mashup straight to remix: the remix is ready", ok); check("page alive", alive())
    check("only the remix shows", vis() == ["remix"], str(vis()))
    pg.screenshot(path=f"{SHOTS}/50-mash-to-remix.png")
    pg.click("#mashBtn"); check("remix straight to mashup: ready", bool(mx_ready())); check("only the mashup shows", vis() == ["mash"], str(vis()))
    # While each one plays.
    pg.keyboard.press("Escape"); pg.click("#mxPlay"); time.sleep(1.0)
    check("mashup is playing", ev("window.__mx.playing()"))
    pg.click("#remixBtn"); check("remix opens while the mashup plays", bool(rx_ready()))
    check("the mashup stopped", not ev("window.__mx.playing()")); check("only the remix shows (2)", vis() == ["remix"], str(vis()))
    pg.click("#rxPlay"); time.sleep(1.5)
    check("remix is playing", ev("!!window.__rx.engine().playing"))
    pg.click("#mashBtn"); check("mashup opens while the remix plays", bool(mx_ready()))
    check("the remix stopped", not ev("!!window.__rx.engine().playing")); check("only the mashup shows (2)", vis() == ["mash"], str(vis()))
    # Before the other has finished loading.
    for i in range(6):
        pg.click("#remixBtn"); time.sleep(0.05 * i); pg.click("#mashBtn"); time.sleep(0.05 * i)
    check("six fast flips: mashup ready", bool(mx_ready())); check("only the mashup shows (3)", vis() == ["mash"], str(vis()))
    for i in range(6):
        pg.click("#mashBtn"); time.sleep(0.04 * i); pg.click("#remixBtn"); time.sleep(0.04 * i)
    check("six fast flips the other way: remix ready", bool(rx_ready())); check("only the remix shows (3)", vis() == ["remix"], str(vis()))
    # Thirty round trips; memory must not climb without end.
    heap = lambda: ev("performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : 0")
    h0 = heap()
    for i in range(30):
        pg.click("#mashBtn"); mx_ready(); pg.click("#remixBtn"); rx_ready()
    check("thirty round trips: still alive", alive()); check("only the remix shows (4)", vis() == ["remix"], str(vis()))
    print("script memory", h0, "->", heap(), "MB; audio contexts", ev("window.__ctxCount ? window.__ctxCount() : 'n/a'"))
    pg.click("#rxBack"); time.sleep(0.4)
    check("back from the remix shows the songs", "songs" in vis() and "remix" not in vis() and "mash" not in vis(), str(vis()))
    pg.click("#mashBtn"); mx_ready(); pg.click("#mxBack"); time.sleep(0.4)
    check("back from the mashup shows the songs", "songs" in vis() and "mash" not in vis(), str(vis()))
    check("no script errors", not errs, "; ".join(errs[:6]))

    # A song opened from its own Remix button while the Mashup is up, and twice in a row.
    ids = ev("window.__fs.jobs().filter(j => j.status === 'done' && j.stems.length).map(j => j.id)")
    pg.click("#mashBtn"); mx_ready()
    ev("([a, b]) => { window.Remix.open(a); window.Remix.open(b); }", ids[:2])
    check("two remix opens in a row: the last one wins", bool(rx_ready()) and ev("window.__rx.state() && document.getElementById('rxTitle').textContent") == "Remix: " + ev("(id) => window.__fs.jobs().find(j => j.id === id).title", ids[1]))
    check("only the remix shows (5)", vis() == ["remix"], str(vis()))
    # Leaving while the remix is still being built must not start it playing later.
    pg.click("#rxBack"); time.sleep(0.2)
    ev("(id) => { window.Remix.open(id); }", ids[0]); time.sleep(0.05); pg.click("#mashBtn"); mx_ready(); time.sleep(2.5)
    check("a remix left half-built stays shut", vis() == ["mash"] and not ev("!!(window.__rx.engine() && window.__rx.engine().playing)"), str(vis()))
    check("the remix let its sounds go", ev("window.__rx.engine().samples.size") == 0)
    check("no script errors (2)", not errs, "; ".join(errs[:6]))

    # The page's own process dies: the window must come back by itself with the songs still there.
    n = len(ev("window.__fs.jobs()"))
    try: pg.context.new_cdp_session(pg).send("Page.crash")
    except Exception: pass
    time.sleep(4)
    b2 = p.chromium.connect_over_cdp("http://127.0.0.1:9340")
    pg2 = wait(lambda: next((x for c in b2.contexts for x in c.pages if "fs.localhost" in x.url), None), 20)
    back = bool(pg2) and bool(wait(lambda: pg2.evaluate("window.__fsReady"), 30))
    check("after the page's process dies the window loads again", back)
    if back:
        check("the songs are still listed", len(pg2.evaluate("window.__fs.jobs()")) == n)
        check("it says what happened", "loaded again" in pg2.evaluate("document.getElementById('toast').textContent"))
        pg2.click("#mashBtn")
        check("the mashup opens after the recovery", bool(wait(lambda: pg2.evaluate("window.__mxReady && document.getElementById('mxStatus').textContent === ''"), 60)))
        pg2.screenshot(path=f"{SHOTS}/51-after-recovery.png")
print("FAILED:" if fails else "ALL PASSED", len(fails), fails)
sys.exit(1 if fails else 0)
