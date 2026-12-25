# chaos clicker (stress test 12-20): random clicks, junk typing, page switches and resizes against a running copy.
# ELURL=<url> python3 chaos.py <seed> <steps>; a step that takes over 20 s is reported with the action before it.
import asyncio, os, re, sys, random, time
from playwright.async_api import async_playwright
url=os.environ['ELURL']   # the app's URL with its token, as a headless copy prints it
SEED=int(sys.argv[1]); N=int(sys.argv[2])
random.seed(SEED)
JUNK=['<img src=x onerror="window.__xss=(window.__xss||0)+1">', '"><svg onload="window.__xss=(window.__xss||0)+1">', 'A'*20000, '😀🚀👨‍👩‍👧‍👦'*200, '', ' ', '\u202eevil', '{"a":1}', "'; DROP TABLE accounts;--", '../../../../etc/passwd', '-1e309', 'NaN', '0x41414141']
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(args=["--use-gl=swiftshader","--enable-precise-memory-info"]); ctx=await b.new_context(viewport={"width":1500,"height":950}); pg=await ctx.new_page()
        errs=[]; pg.on("pageerror", lambda e: errs.append(str(e)[:220]))
        await pg.goto(url); await pg.wait_for_timeout(5000)
        await pg.evaluate("try{Tour.stop()}catch(e){}; App.sec('help').auto=false; 1")
        log=open(f'chaos-steps-{SEED}.txt','w')
        st={'last':''}
        async def step(r):
            if r<0.12:
                st['last']='switch '+await pg.evaluate("(()=>{const f=App.features.filter(x=>!x.hidden); const x=f[Math.floor(Math.random()*f.length)]; App.switchTo(x.id); return x.id})()")
            elif r<0.22:
                els=await pg.query_selector_all("input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=range]), textarea")
                els=[e for e in els if await e.is_visible()]
                if els:
                    e=random.choice(els); st['last']='type '+(await e.evaluate('x=>x.outerHTML.slice(0,100)')); await e.fill(random.choice(JUNK), timeout=1500); await e.press("Enter", timeout=1500)
            else:
                els=await pg.query_selector_all("button, [data-act], [data-a], a[href^='#'], .chip, [role=button], select, input[type=checkbox]")
                els=[e for e in els if await e.is_visible()]
                if els:
                    e=random.choice(els); st['last']='click '+(await e.evaluate('x=>x.outerHTML.slice(0,140)')); n=1 if random.random()<0.7 else random.randint(2,15)
                    for _ in range(n): await e.click(timeout=800, force=True, no_wait_after=True)
            if random.random()<0.03: await pg.keyboard.press("Escape")
            if random.random()<0.02: await pg.set_viewport_size({"width":random.choice([320,640,1500,2560]),"height":random.choice([240,600,950,1440])})
        t0=time.time(); hangs=0
        for i in range(N):
            r=random.random(); t1=time.time()
            try:
                await asyncio.wait_for(step(r), 20)
            except asyncio.TimeoutError:
                hangs+=1
                try: ok=await asyncio.wait_for(pg.evaluate("[document.title, location.hash, document.querySelectorAll('*').length]"),10)
                except Exception as ex: ok='PAGE UNRESPONSIVE '+str(ex)[:80]
                print(f"HANG step {i} after {st['last'][:160]} | page: {ok}", flush=True)
                if 'UNRESPONSIVE' in str(ok): break
            except Exception as ex:
                if 'crashed' in str(ex).lower(): print('CRASH at step', i, st['last']); break
            dt=time.time()-t1
            log.write(f"{i} {dt:.1f}s {st['last'][:160]}\n"); log.flush()
            if i%50==49:
                m=await pg.evaluate("[performance.memory?Math.round(performance.memory.usedJSHeapSize/1e6):-1, document.querySelectorAll('canvas').length, document.querySelectorAll('*').length]")
                print(f"  step {i+1}: heap {m[0]} MB, canvases {m[1]}, elements {m[2]}, errors {len(errs)}, {round(time.time()-t0)}s", flush=True)
        alive=await asyncio.wait_for(pg.evaluate("[typeof App!=='undefined', !!document.body, window.__xss||0]"),15)
        print("seed",SEED,"secs",round(time.time()-t0),"hangs",hangs,"| alive", alive[:2], "XSS", alive[2])
        u=sorted(set(errs)); print("distinct page errors:", len(u))
        for e in u[:15]: print("  -", e)
        await b.close()
asyncio.run(main())
