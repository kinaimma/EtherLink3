import sys, json
from playwright.sync_api import sync_playwright
import os
url=os.environ['ELURL']
errs=[]; hits=[]
APPS=sys.argv[1].split(",") if len(sys.argv)>1 else None
with sync_playwright() as p:
    b=p.chromium.launch(args=["--no-sandbox","--disable-dev-shm-usage"])
    ctx=b.new_context(viewport={"width":1400,"height":860})
    ctx.add_init_script("sessionStorage.setItem('el.booted','1'); try{localStorage.setItem('el.boot', JSON.stringify({mode:'off'}))}catch(e){}; window.alert=()=>{window.__xss=(window.__xss||[]).concat('alert')}")
    pg=ctx.new_page(); pg.on("pageerror", lambda e: errs.append(str(e)[:200]))
    pg.goto(url); pg.wait_for_timeout(2500)
    apps = APPS or pg.evaluate("() => (App.list||Object.values(App.byId)).map(f => f.id).filter(Boolean)")
    print("apps:", apps)
    for app in apps:
        try:
            pg.evaluate(f"() => App.switchTo('{app}')"); pg.wait_for_timeout(1200)
            views = pg.evaluate(f"() => (App.byId['{app}'].nav?.() || []).filter(x => x.length > 1).map(x => x[0])")
            for v in views[:10]:
                pg.evaluate(f"() => {{ const f = App.byId['{app}']; if (f.ui) {{ f.ui.view = '{v}'; App.render(); }} }}"); pg.wait_for_timeout(700)
                x = pg.evaluate("() => window.__xss || null")
                if x: hits.append((app, v, x)); pg.evaluate("() => { window.__xss = null }")
                # every clickable member row / card: open it
                n = pg.evaluate("() => { let n=0; for (const el of document.querySelectorAll('[data-member],[data-mid],.fl-card,.member,.crew-row')) { try { el.click(); n++ } catch(e){} } return n }")
                pg.wait_for_timeout(300)
                x = pg.evaluate("() => window.__xss || null")
                if x: hits.append((app, v+" (clicked)", x)); pg.evaluate("() => { window.__xss = null }")
        except Exception as e: errs.append(app+": "+str(e)[:160])
    # the HUD page with every panel
    h=ctx.new_page(); h.on("pageerror", lambda e: errs.append("hud: "+str(e)[:200]))
    h.goto(url.replace("/?t=", "/hud.html?t=")); h.wait_for_timeout(4000)
    x=h.evaluate("() => window.__xss || null")
    if x: hits.append(("hud.html","-",x))
    b.close()
print("XSS hits:", hits)
print("page errors:", errs[:12])
