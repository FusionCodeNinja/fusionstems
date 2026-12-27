"""FusionStems 1.5: Songs that fit (the key wheel), cue points and the key advice, over CDP
against the real exe on the Windows test VM (port 9340). Start from tests/redeploy.sh fresh,
SEED=seedfit tests/seed.sh, then run.ps1 in the background.
    python3 fit_test.py <shots dir>
The songs are made up (tests/make_seed.py, tests/make_seed_fit.py), so every key, tempo and
bar is known: Singer 100 BPM 8A (vocals), Steady 104 8A, Neighbour 102 9A, Clash 100 2A,
Groove 125 10A, Breaks 100 8A (drums in at bar 3, breakdown at 9, drop at 11, outro at 15),
Choir 96 8B (vocals), Mystery (no tempo or key yet)."""
import sys, time, urllib.request
from playwright.sync_api import sync_playwright
SHOTS = sys.argv[1]
res = []
def check(n, ok, info=""):
    res.append((n, bool(ok))); print(("PASS " if ok else "FAIL ") + n + (f"  [{str(info)[:500]}]" if info != "" else ""), flush=True)
def wait(fn, t=20, step=0.2):
    s = time.time()
    while time.time() - s < t:
        try: v = fn()
        except Exception: v = None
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
    ev = pg.evaluate
    toast = lambda: ev("document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent")
    fit = lambda: ev("window.__fit")
    ids = lambda: [m["id"] for m in fit()["list"]]
    row = lambda i: next((m for m in fit()["list"] if m["id"] == i), None)
    st = lambda: ev("JSON.parse(JSON.stringify(window.__mx.state()))")
    tips = lambda: ev("window.__mx.tips().map(t => ({id: t.id, kind: t.kind || '', text: t.text, fix: t.fix ? t.fix[0] : ''}))")
    tip = lambda i: next((t for t in tips() if t["id"] == i), None)
    cues = lambda: ev("window.__mx.cues().map(c => [c.kind, c.bar, c.label])")
    ready = lambda t=120: wait(lambda: ev("window.__mxReady && !document.getElementById('mxPlay').disabled && document.getElementById('mxStatus').textContent === ''"), t)
    wait(lambda: ev("window.__fsReady"), 30)
    check("the made-up songs are on the list", sorted(ev("window.__fs.jobs().map(j => j.title)")) == ["Breaks", "Choir", "Clash", "Groove", "Mystery", "Neighbour", "Singer", "Steady"], ev("window.__fs.jobs().map(j => j.title)"))
    pg.click("#folderBtn"); wait(lambda: pg.locator("#folderPath").inner_text() == r"C:\FSTest\out", 5)
    check("a song's row shows its energy beside the tempo and key", "energy 5" in pg.locator('.song[data-id="fsinger"] .state').inner_text() and "8A" in pg.locator('.song[data-id="fsinger"] .state').inner_text(), pg.locator('.song[data-id="fsinger"] .state').inner_text())

    # ---------- Songs that fit
    pg.click("#fitBtn")
    check("Songs that fit opens from the top bar", wait(lambda: pg.locator("#fitDlg").is_visible(), 5))
    pg.select_option("#fitBase", "fsinger")
    wait(lambda: fit()["base"] == "fsinger", 3)
    check("the wheel has all 24 keys", pg.locator("#fitDlg .camwheel .seg").count() == 24)
    check("it counts the songs in each key", fit()["counts"] == {"8A": 3, "10A": 1, "9A": 1, "2A": 1, "8B": 1}, fit()["counts"])
    lit = ev("[...document.querySelectorAll('#fitDlg .camwheel .seg:not(.far)')].map(s => s.dataset.key).sort()")
    check("the keys that go with 8A are lit: 8A, 8B, 7A, 9A and 9B", lit == sorted(["8A", "8B", "7A", "9A", "9B"]), lit)
    check("Singer has vocals and a beat, so both roles can be picked", ev("[...document.getElementById('fitRole').children].map(b => [b.dataset.v, b.disabled, b.getAttribute('aria-checked')])") == [["vocals", False, "true"], ["beat", False, "false"]])
    L = ids()
    check("best first: the same key and tempo, then the same key a little faster, then the neighbour key", L[:3] == ["fbreaks", "fsteady", "fnear"], fit()["list"])
    check("Clash is there because one semitone fixes it", row("fclash") and row("fclash")["semis"] == 1 and row("fclash")["rel"] == "up1", row("fclash"))
    check("Groove is left out: its tempo is 25% away", "fgroove" not in L)
    check("a song with no vocals part is not offered a vocals-only partner, and Choir (no beat) is not listed", "fchoir" not in L)
    check("Mystery has no tempo or key, so it is not listed and the dialog says so", "fnokey" not in L and pg.locator("#fitTodo").is_visible() and "1 song has no tempo or key yet" in pg.locator("#fitTodoSay").inner_text(), pg.locator("#fitTodoSay").inner_text())
    txt = pg.locator('.fitrow[data-id="fnear"] .fitwhy').inner_text()
    check("a row says why it fits (key, tempo, energy)", "Neighbour keys" in txt and "2% apart" in txt and "energy 5" in txt, txt)
    txt = pg.locator('.fitrow[data-id="fclash"] .fitwhy').inner_text()
    check("a row that needs a key move says so", "once the vocals move 1 semitone up" in txt, txt)
    pg.screenshot(path=f"{SHOTS}/f1-songs-that-fit.png")
    pg.select_option("#fitShift", "0")
    check("with no key move allowed, Clash goes", wait(lambda: "fclash" not in ids(), 3) and "fnear" in ids(), ids())
    pg.select_option("#fitShift", "2")
    pg.select_option("#fitApart", "30")
    check("with tempos up to 30% apart, Groove comes in, two semitones up", wait(lambda: "fgroove" in ids(), 3) and row("fgroove")["semis"] == 2, row("fgroove"))
    pg.select_option("#fitApart", "16")
    pg.locator('#fitDlg .camwheel .seg[data-key="9A"]').click()
    check("clicking 9A on the wheel lists only its songs", wait(lambda: ids() == ["fnear"], 3) and fit()["wheelKey"] == "9A", ids())
    pg.locator('#fitDlg .camwheel .seg[data-key="9A"]').click()
    check("clicking it again shows them all", wait(lambda: len(ids()) >= 4, 3), ids())
    # the other way round: this song's beat, someone else's vocals
    pg.select_option("#fitBase", "fsteady")
    wait(lambda: fit()["base"] == "fsteady", 3)
    check("Steady has no vocals, so only its beat can be used", fit()["role"] == "beat" and ev("document.querySelector('#fitRole [data-v=vocals]').disabled"))
    check("for Steady's beat: Singer (same key) then Choir (relative major, no move)", ids() == ["fsinger", "fchoir"] and row("fchoir")["semis"] == 0 and row("fchoir")["rel"] == "relative", fit()["list"])
    # analyse the one that has no key
    pg.select_option("#fitBase", "fsinger")
    wait(lambda: fit()["base"] == "fsinger", 3)
    check("the role stays as it was left (beat) when the song can do both", fit()["role"] == "beat")
    pg.click('#fitRole [data-v="vocals"]')
    wait(lambda: fit()["role"] == "vocals", 3)
    pg.click("#fitAnalyse")
    got = wait(lambda: ev("(() => { const j = window.__fs.jobs().find(j => j.id === 'fnokey'); return j.bpm > 0 && j.camelot ? [j.bpm, j.camelot, j.energy] : null; })()"), 60)
    check("Find their tempo and key listens to Mystery: about 125 BPM, a key and an energy", got and abs(got[0] - 125) < 1.5 and got[2] >= 1, got)
    check("the note about missing songs goes away", wait(lambda: not pg.locator("#fitTodo").is_visible(), 5))
    check("Escape closes it", (pg.keyboard.press("Escape"), wait(lambda: not pg.locator("#fitDlg").is_visible(), 3))[1])

    # ---------- from a row straight into the Mashup, with the key move
    pg.click("#fitBtn"); wait(lambda: pg.locator("#fitDlg").is_visible(), 5)
    pg.select_option("#fitBase", "fsinger"); wait(lambda: fit()["base"] == "fsinger", 3)
    pg.click('#fitRole [data-v="vocals"]'); wait(lambda: fit()["role"] == "vocals", 3)
    pg.locator('.fitrow[data-id="fclash"] button').click()
    check("Make this mashup opens the Mashup with that pair", wait(lambda: pg.locator("#mash").is_visible(), 5) and not pg.locator("#fitDlg").is_visible() and pg.locator("#mxA").input_value() == "fsinger" and pg.locator("#mxB").input_value() == "fclash")
    check("it gets ready", ready(), toast())
    check("the vocals are already moved the one semitone it was chosen for", st()["semis"] == 1 and pg.locator("#mxSemi").input_value() == "1", st()["semis"])
    k = tip("key")
    check("the guide says the keys go together now (neighbours on the wheel)", k and k["kind"] == "good" and "go together now" in k["text"] and "neighbours on the key wheel" in k["text"], k)
    pg.fill("#mxSemi", "0"); pg.locator("#mxSemi").dispatch_event("change")
    check("back at no move it says they clash and offers the one semitone", wait(lambda: st()["semis"] == 0, 3) and ready() and tip("key")["fix"] == "Move the vocals 1 semitone up" and "clashes" in tip("key")["text"], tip("key"))
    pg.locator('#mxTips li[data-tip="key"] button').click()
    check("the fix moves them and it is good again", wait(lambda: st()["semis"] == 1, 3) and ready() and tip("key")["kind"] == "good", tip("key"))
    # neighbour keys need nothing
    pg.click("#mxMatch")
    check("Songs that fit opens from the Mashup for the vocals' song", wait(lambda: pg.locator("#fitDlg").is_visible(), 5) and fit()["base"] == "fsinger" and fit()["role"] == "vocals", fit())
    pg.locator('.fitrow[data-id="fnear"] button').click()
    check("picking Neighbour swaps the beat", wait(lambda: pg.locator("#mxB").input_value() == "fnear", 5) and ready() and st()["semis"] == 0, st()["b"])
    k = tip("key")
    check("8A over 9A: the keys go together as they are, with no move offered", k and k["kind"] == "good" and "as they are" in k["text"] and not k["fix"], k)

    # ---------- cue points on the Mashup timeline
    pg.click("#mxMatch"); wait(lambda: pg.locator("#fitDlg").is_visible(), 5)
    pg.locator('.fitrow[data-id="fbreaks"] button').click()
    check("Breaks as the beat gets ready", wait(lambda: pg.locator("#mxB").input_value() == "fbreaks", 5) and ready(), toast())
    C = cues()
    kinds = {k: bar for k, bar, _ in C}
    check("cue points: drums in at bar 3, breakdown at bar 9, drop at bar 11, outro at bar 15", kinds.get("in") == 2 and kinds.get("break") == 8 and kinds.get("drop") == 10 and kinds.get("outro") == 14 and C[0][0] == "start", C)
    check("the bass coming in at bar 5 is a cue too", kinds.get("bass") == 4, C)
    check("they are shown as buttons above the timeline, numbered", pg.locator("#mxCues").is_visible() and pg.locator("#mxCues .cue").count() == len(C) and pg.locator("#mxCues .cue").nth(1).inner_text().replace("\n", " ").startswith("2 "), pg.locator("#mxCues").inner_text())
    P = ev("window.__mx.plan()")
    bar = P["beat"] * 4
    di = [i for i, c in enumerate(C) if c[0] == "drop"][0]
    pg.locator("#mxCues .cue").nth(di).click()
    check("clicking the Drop cue puts the playhead on bar 11", wait(lambda: abs(ev("window.__mx.now()") - (P["g0"] + 10 * bar)) < 0.002, 3), (ev("window.__mx.now()"), P["g0"] + 10 * bar))
    pg.keyboard.press("Digit1")
    check("pressing 1 jumps to the first cue", wait(lambda: abs(ev("window.__mx.now()") - (P["g0"] + C[0][1] * bar)) < 0.002, 3), ev("window.__mx.now()"))
    pg.keyboard.press(f"Digit{di + 1}")
    check("pressing the Drop's number jumps back to it", wait(lambda: abs(ev("window.__mx.now()") - (P["g0"] + 10 * bar)) < 0.002, 3), ev("window.__mx.now()"))
    pg.locator("#mxName").focus(); pg.keyboard.press("Digit1")
    check("typing a number in the name box does not jump", abs(ev("window.__mx.now()") - (P["g0"] + 10 * bar)) < 0.002)
    pg.keyboard.press("Backspace"); pg.keyboard.press("Escape")
    d = tip("drop")
    check("the guide points out the drop and offers to land the first word on it", d and "comes back in at bar 11" in d["text"] and d["fix"] == "Put the first word on bar 11", d)
    pg.locator('#mxTips li[data-tip="drop"] button').click()
    ab = wait(lambda: (lambda v: v if abs(v - 40) < 1e-6 else None)(ev("(() => { const m = window.__mx, c = m.state().clips.filter(c => c.lane === 'vocals').sort((a, b) => a.at - b.at)[0]; return m.anchorBeats(c, m.plan()); })()")), 3)
    check("the fix puts the first word exactly on bar 11", ab is not None and tip("drop") is None, (ab, tip("drop")))
    pg.keyboard.press("Control+z")
    check("undo takes it back and the suggestion returns", wait(lambda: tip("drop") is not None, 3))
    # the menu
    bx = pg.locator('canvas[data-lane="vocals"]').bounding_box()
    x = bx["x"] + ev("window.__mx.X(window.__mx.span(window.__mx.state().clips.find(c => c.lane === 'vocals'), window.__mx.plan()).start + 6)")
    pg.mouse.click(x, bx["y"] + bx["height"] / 2, button="right")
    items = wait(lambda: pg.locator("#mxMenu").is_visible() and pg.locator("#mxMenu button").all_inner_texts(), 3) or []
    check("right-click on the vocals offers the drums coming in and the drop", "Put its first word on the drums in (bar 3)" in items and "Put its first word on the drop (bar 11)" in items, items)
    pg.locator("#mxMenu button", has_text="on the drop (bar 11)").click()
    check("choosing it lands the first word on bar 11", wait(lambda: abs(ev("(() => { const m = window.__mx, c = m.state().clips.filter(c => c.lane === 'vocals').sort((a, b) => a.at - b.at)[0]; return m.anchorBeats(c, m.plan()); })()") - 40) < 1e-6, 3))
    pg.screenshot(path=f"{SHOTS}/f2-mashup-cues.png")
    pg.click("#mxZoomIn"); pg.click("#mxFit"); time.sleep(0.2)
    check("the zoom Fit button is still its own button (it does not open Songs that fit)", not pg.locator("#fitDlg").is_visible() and ev("window.__mx.view().t0") == 0)
    # muting the drums changes what the cues are read from
    pg.locator('.mxrow:has(canvas[data-lane="drums"]) .tg[data-t="mute"]').click()
    check("with the drums muted the cues are read from what is left (no breakdown)", wait(lambda: not any(c[0] == "break" for c in cues()), 3), cues())
    pg.locator('.mxrow:has(canvas[data-lane="drums"]) .tg[data-t="mute"]').click()
    check("and they come back with the drums", wait(lambda: any(c[0] == "break" for c in cues()), 3), cues())
    # it still plays
    ev("document.activeElement && document.activeElement.blur()")
    check("the drums are not left muted", ev("!window.__mx.state().mute.drums"))
    pg.keyboard.press("Home"); pg.keyboard.press("Space")
    check("Space still plays the mashup", wait(lambda: ev("window.__mx.playing()"), 3))
    t1 = ev("window.__mx.now()"); time.sleep(1.0); t2 = ev("window.__mx.now()")
    check("the playhead moves", t2 - t1 > 0.7, (t1, t2))
    pg.keyboard.press("Space")
    pg.click("#mxBack")
    check("Back to songs closes the Mashup and hides its cues", wait(lambda: not pg.locator("#mash").is_visible(), 3) and not pg.locator("#mxCues").is_visible())

    # ---------- cue points in the mixer
    pg.locator('.song[data-id="fbreaks"]').click()
    check("Breaks opens in the mixer", wait(lambda: pg.locator("#mixer").is_visible() and not pg.locator("#playBtn").is_disabled(), 30))
    mc = wait(lambda: ev("window.__cues && window.__cues.length ? window.__cues.map(c => [c.kind, c.bar, c.t]) : null"), 5) or []
    mk = {k: (bar, t) for k, bar, t in mc}
    check("the mixer finds the same cue points from the parts", mk.get("in", [None])[0] == 2 and mk.get("bass", [None])[0] == 4 and mk.get("break", [None])[0] == 8 and mk.get("drop", [None])[0] == 10 and mk.get("outro", [None])[0] == 14, mc)
    check("the drop is at 24.2 seconds (bar 11 at 100 BPM from 0.2 s)", abs(mk["drop"][1] - 24.2) < 0.001, mk.get("drop"))
    check("they are shown as a row of buttons with their times", pg.locator("#cueRow").is_visible() and pg.locator("#cueRow .cue").count() == len(mc) and "0:24" in pg.locator('#cueRow .cue[data-kind="drop"]').inner_text(), pg.locator("#cueRow").inner_text())
    pg.locator('#cueRow .cue[data-kind="drop"]').click()
    check("clicking Drop moves the mixer's playhead there", wait(lambda: abs(ev("window.__fs.pos()") - 24.2) < 0.01, 3), ev("window.__fs.pos()"))
    pg.screenshot(path=f"{SHOTS}/f3-mixer-cues.png")
    pg.keyboard.press("Digit1")
    check("the number keys still mute parts in the mixer", wait(lambda: ev("window.__fs.mix.mute[0]") is True, 2))
    pg.keyboard.press("Digit1")
    pg.locator('.song[data-id="fsteady"]').click()
    check("a song with a steady beat shows no cue row", wait(lambda: pg.locator("#mixTitle").inner_text() == "Steady" and not pg.locator("#playBtn").is_disabled(), 30) and not pg.locator("#cueRow").is_visible(), ev("window.__cues"))
    pg.keyboard.press("Escape")
    check("closing the mixer clears the cue row", wait(lambda: not pg.locator("#mixer").is_visible(), 3) and pg.locator("#cueRow .cue").count() == 0)
    # the old way in still works
    pg.click("#mashBtn")
    check("the Mashup button still opens the Mashup the old way", wait(lambda: pg.locator("#mash").is_visible(), 5) and ready(), toast())
    pg.click("#mxBack")
    check("no page errors", not errs, errs)

bad = [n for n, ok in res if not ok]
print(f"\n{len(res) - len(bad)} passed, {len(bad)} failed")
for n in bad: print("  FAILED:", n)
sys.exit(1 if bad else 0)
