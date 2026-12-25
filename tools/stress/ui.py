"""Checklist Part 4 on every app: zoom 25 % / 500 %, keyboard only, odd text in every box, held keys, menus spammed,
timezone and language changed while open, offline and back. Reports page errors, frozen pages and settings damage."""
import json, sys, time, random
from playwright.sync_api import sync_playwright
import os
url = os.environ["ELURL"]   # the app's URL with its token, as a headless copy prints it
errs, notes = [], []
TEXTS = ["\u05e9\u05dc\u05d5\u05dd \u0645\u0631\u062d\u0628\u0627", "e\u0301\u0301\u0301\u0301\u0301\u0301\u0301\u0301", "\u200b\u200b\u200b", "   ", "-99999999999999999999",
         "1e309", "0.000000000000000000001", "NaN", "-0", "9007199254740993", "\U0001F600" * 300, "A" * 50000, "<b>x</b>\n" * 400]
with sync_playwright() as p:
    b = p.chromium.launch(args=["--no-sandbox", "--disable-dev-shm-usage"])
    ctx = b.new_context(viewport={"width": 1400, "height": 860}, timezone_id="America/New_York", locale="en-US")
    ctx.add_init_script("sessionStorage.setItem('el.booted','1'); try{localStorage.setItem('el.boot', JSON.stringify({mode:'off'}))}catch(e){}")
    pg = ctx.new_page(); pg.on("pageerror", lambda e: errs.append((cur[0], str(e)[:180])))
    cur = ["boot"]
    pg.goto(url); pg.wait_for_timeout(3000)
    pg.evaluate("try{Tour.stop()}catch(e){}; App.sec('help').auto=false; 1")
    apps = pg.evaluate("() => App.features.filter(x => !x.hidden).map(f => f.id)")
    def alive(tag):
        t0 = time.time()
        try:
            pg.evaluate("() => 1")
        except Exception as e:
            notes.append((tag, "page gone: " + str(e)[:80])); return False
        if time.time() - t0 > 2: notes.append((tag, f"busy for {time.time()-t0:.1f}s"))
        return True
    for app in apps:
        cur[0] = app
        pg.evaluate(f"() => App.switchTo('{app}')"); pg.wait_for_timeout(900)
        views = pg.evaluate(f"() => (App.byId['{app}'].nav?.() || []).filter(x => x.length > 1).map(x => x[0])")[:6] or [None]
        for v in views:
            cur[0] = f"{app}/{v}"
            if v: pg.evaluate(f"() => {{ const f = App.byId['{app}']; if (f.ui) {{ f.ui.view = '{v}'; App.render(); }} }}"); pg.wait_for_timeout(400)
            # odd text in every visible text box (not passwords / keys)
            boxes = pg.locator("input[type=text]:visible, input:not([type]):visible, input[type=number]:visible, input[type=search]:visible, textarea:visible")
            n = min(boxes.count(), 6)
            for i in range(n):
                for t in random.sample(TEXTS, 4):
                    t0 = time.time()
                    try:
                        boxes.nth(i).fill(t, timeout=1500); boxes.nth(i).press("Enter", timeout=1500)
                    except Exception: pass
                    if time.time() - t0 > 4: notes.append((cur[0], f"typing {len(t)} characters took {time.time()-t0:.1f}s"))
                if not alive(cur[0] + " typing"): break
            # zoom 25 % and 500 %
            for z in ("0.25", "5"):
                pg.evaluate(f"() => {{ document.body.style.zoom = '{z}' }}"); pg.wait_for_timeout(250)
            pg.evaluate("() => { document.body.style.zoom = '' }")
            # keyboard only: tab through 40 stops, press Space on each non-dangerous one
            for i in range(40):
                pg.keyboard.press("Tab")
                tag = pg.evaluate("() => { const e = document.activeElement; return e ? (e.tagName + ' ' + (e.textContent||'').trim().slice(0,30)) : '' }")
                if any(w in tag.lower() for w in ("delete", "remove", "kick", "leave", "reset", "clear", "quit", "self", "eject", "power")):
                    continue
                if tag.startswith(("BUTTON", "SELECT")) and random.random() < 0.3:
                    pg.keyboard.press("Space"); pg.wait_for_timeout(60)
            pg.keyboard.press("Escape")
            alive(cur[0] + " keyboard")
            # menus / dropdowns opened and closed fast
            sel = pg.locator("select:visible")
            for i in range(min(sel.count(), 3)):
                for _ in range(10):
                    try: sel.nth(i).click(timeout=500); pg.keyboard.press("Escape")
                    except Exception: pass
            # a held key: 200 repeats of Enter and of the arrow keys
            for k in ("Enter", "ArrowDown", "ArrowRight"):
                for _ in range(200): pg.keyboard.press(k)
            alive(cur[0] + " held keys")
    # timezone and language while open, then offline and back
    cur[0] = "env"
    pg.evaluate("() => { Object.defineProperty(Intl.DateTimeFormat.prototype, 'resolvedOptions', {value: () => ({timeZone: 'Asia/Tokyo', locale: 'ja-JP'})}); }")
    ctx.set_offline(True); pg.wait_for_timeout(1500)
    for app in apps[:8]:
        pg.evaluate(f"() => App.switchTo('{app}')"); pg.wait_for_timeout(300)
    ctx.set_offline(False); pg.wait_for_timeout(2500)
    alive("after offline")
    st = pg.evaluate("() => fetch('/api/settings', {headers: {'X-Token': App.token || new URLSearchParams(location.search).get('t')}}).then(r => r.status + ' ' + r.headers.get('content-type'))")
    b.close()
print("page errors:", len(errs))
for e in errs[:30]: print("  ", e)
print("notes:", len(notes)); [print("  ", n) for n in notes[:40]]
print("settings after:", st)
