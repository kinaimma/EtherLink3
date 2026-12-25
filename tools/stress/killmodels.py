# model data pulled out mid-load (stress test 12-20): loads must fail cleanly and work again once the data is back.
# ELURL=<url> M3D_LINK=<copy>/m3d-data python3 killmodels.py
import asyncio, os, re, json
from playwright.async_api import async_playwright
U=os.environ['ELURL']
L=os.environ['M3D_LINK']   # the copy's m3d-data folder link (renamed away and back: use a link, never real data)
KIT=json.dumps({"p": ["cds_undersuit_01_01_01", "cds_armor_heavy_core_01_iae2022_01"], "h": "behr_rifle_ballistic_01", "hd": "stocked", "k": "medium"})
JS="""async ([kit, id]) => { const v = await import('/js/m3d/viewer.js'); const c = document.createElement('canvas'); c.width = c.height = 160;
  const t0 = performance.now(); let r; try { r = await v.holoDraw('kit', kit, 0x5fe3ff + id, .5, c); } catch(e) { r = 'THREW ' + e.message; }
  const px = c.getContext('2d') ? 0 : 0; return [String(r).slice(0, 60), Math.round(performance.now() - t0)]; }"""
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(args=["--use-gl=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist"]); pg=await b.new_page(); errs=[]
        pg.on("pageerror", lambda e: errs.append(str(e)[:160])); pg.on("console", lambda m: m.type=="error" and errs.append("console: "+m.text[:160]))
        await pg.goto(U); await pg.wait_for_timeout(4000)
        task=asyncio.ensure_future(pg.evaluate(JS,[KIT,1]))
        await asyncio.sleep(0.15); os.rename(L, L+'.gone'); print("model data removed mid-load")
        print("load while removed:", await task)
        print("new load while removed:", await pg.evaluate(JS,[KIT.replace('behr_rifle_ballistic_01','klwe_pistol_energy_01'),2]))
        os.rename(L+".gone", L); print("model data back"); await asyncio.sleep(32)   # failed loads are tried again after 30 s
        print("load after it came back:", await pg.evaluate(JS,[KIT,3]))
        # spam: 40 parallel loads of different colours while removing/restoring twice
        tasks=[asyncio.ensure_future(pg.evaluate(JS,[KIT,10+i])) for i in range(40)]
        for _ in range(2):
            await asyncio.sleep(0.3); os.rename(L, L+'.gone'); await asyncio.sleep(0.3); os.rename(L+'.gone', L)
        rs=await asyncio.gather(*tasks); print("40 parallel loads with flapping data:", sorted(set(r[0][:20] for r in rs)), "max ms", max(r[1] for r in rs))
        print("app alive:", await pg.evaluate("typeof App!=='undefined' && !!document.body"))
        print("page errors:", errs[:8])
        await b.close()
asyncio.run(main())
