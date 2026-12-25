"""Scenario C, the infrastructure nightmare, on one copy: 25 fleet members syncing every second, 3 app windows switching
between pages that need the Wiki / UEX / FrontierNav while all three are down, retries, and the cache cleared midway.
Samples the process (memory, threads, open files) while it runs and after it stops."""
import json, os, ssl, sys, threading, time, http.client, urllib.parse
from playwright.sync_api import sync_playwright
import os
url = os.environ["ELURL"]   # the app's URL with its token, as a headless copy prints it
secs = int(sys.argv[1]) if len(sys.argv) > 1 else 300
u = urllib.parse.urlparse(url); port = u.port; tok = urllib.parse.parse_qs(u.query)["t"][0]
pid = int(os.environ["ELPID"])   # the copy's process id
def api(m, p, b=None):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
    c.request(m, p, body=json.dumps(b) if b is not None else None, headers={"X-Token": tok, "Content-Type": "application/json"})
    r = c.getresponse(); d = r.read(); c.close(); return r.status, d
def sample(tag):
    st = open(f"/proc/{pid}/status").read()
    rss = int([l for l in st.splitlines() if l.startswith("VmRSS")][0].split()[1]) // 1024
    thr = int([l for l in st.splitlines() if l.startswith("Threads")][0].split()[1])
    fds = len(os.listdir(f"/proc/{pid}/fd"))
    print(f"{tag:>14}: {rss} MB, {thr} threads, {fds} open files", flush=True); return rss, thr, fds
base = sample("start")
s, d = api("POST", "/api/fleet", {"action": "host", "port": 47701, "name": "Host", "fleet": "Combo"})
code = json.loads(d)["code"]
stop = threading.Event()
ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
errs = {"join": 0, "sync": 0}
def bot(i):
    def post(path, body):
        c = http.client.HTTPSConnection("127.0.0.1", 47701, context=ctx, timeout=10)
        c.request("POST", path, body=json.dumps(body), headers={"Content-Type": "application/json"}); r = c.getresponse(); d = r.read(); c.close(); return r.status, d
    try:
        s, d = post("/fleet/join", {"code": code, "name": f"Bot{i}", "status": {"v": 1, "ship": {"name": f"Ship {i}"}}})
        t = json.loads(d).get("token")
    except Exception:
        errs["join"] += 1; return
    n = 0
    while not stop.is_set():
        n += 1
        try: post("/fleet/sync", {"token": t, "status": {"v": 1, "ship": {"name": f"Ship {i}", "hull": (n % 100) / 100}}})
        except Exception: errs["sync"] += 1
        time.sleep(1)
    try: post("/fleet/leave", {"token": t})
    except Exception: pass
bots = [threading.Thread(target=bot, args=(i,)) for i in range(25)]
[b.start() for b in bots]
pages_err = []
with sync_playwright() as p:
    br = p.chromium.launch(args=["--no-sandbox", "--disable-dev-shm-usage"])
    pages = []
    for k in range(3):
        c = br.new_context(viewport={"width": 1200, "height": 800})
        c.add_init_script("sessionStorage.setItem('el.booted','1'); try{localStorage.setItem('el.boot', JSON.stringify({mode:'off'}))}catch(e){}")
        pg = c.new_page(); pg.on("pageerror", lambda e: pages_err.append(str(e)[:160])); pg.goto(url); pages.append(pg)
    t0 = time.time(); k = 0; samples = []
    apps = ["items", "factions", "uex", "blueprints", "fleet", "wikelo", "missions", "systems", "home"]
    while time.time() - t0 < secs:
        for i, pg in enumerate(pages):
            try: pg.evaluate(f"() => App.switchTo('{apps[(k + i * 3) % len(apps)]}')")
            except Exception as e: pages_err.append("switch: " + str(e)[:100])
        k += 1
        if k % 20 == 0: api("GET", "/api/cache/clear")  # every cached answer gone at once
        if k % 15 == 0: samples.append(sample(f"{int(time.time()-t0)} s"))
        time.sleep(1.5)
    s, d = api("GET", "/api/fleet"); members = len(json.loads(d)["fleet"]["members"])
    stop.set(); [b.join() for b in bots]
    br.close()
api("POST", "/api/fleet", {"action": "leave"})
time.sleep(70)
end = sample("60 s after")
print("fleet members just before the end (expect 26):", members, "bot errors:", errs, "page errors:", len(pages_err), pages_err[:5])
print("max during:", max(s[0] for s in samples), "MB,", max(s[1] for s in samples), "threads,", max(s[2] for s in samples), "files")
