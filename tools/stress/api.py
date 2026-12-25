# local API abuse checks (stress test 12-20): tokens, Host header, bodies, junk JSON, path tricks, proxies, floods.
# Run against a throwaway headless copy (it writes saves, exports and settings): ELURL=<url> python3 api.py
import re, json, threading, socket, time, http.client, urllib.parse, random
import os
U=os.environ['ELURL']   # the app's URL with its token
p=urllib.parse.urlparse(U); HOST,PORT=p.hostname,p.port; TOK=urllib.parse.parse_qs(p.query)['t'][0]
res=[]
def req(m, path, body=None, h=None, tok=True, host=None, timeout=20):
    c=http.client.HTTPConnection(HOST,PORT,timeout=timeout); hh={"Host": host or f"{HOST}:{PORT}"}
    if tok: hh["X-Token"]=TOK
    if h: hh.update(h)
    if isinstance(body,(dict,list)): body=json.dumps(body); hh["Content-Type"]="application/json"
    c.request(m, path, body=body, headers=hh); r=c.getresponse(); d=r.read(); c.close(); return r.status, d
def check(name, ok, info=""):
    res.append((name, ok, info)); print(("PASS " if ok else "FAIL ")+name, info, flush=True)
ROUTES=["/api/settings","/api/save","/api/load","/api/export","/api/game","/api/game/cache","/api/gamelog","/api/fnav","/api/fleet","/api/telemetry/config","/api/telemetry/state","/api/afk","/api/m3d","/api/asset","/api/gamecfg","/api/radio/stream","/api/uex","/api/wiki","/api/sigscan","/api/companion","/api/open-external","/api/window","/api/info","/api/gamedata","/api/loot"]
# 1 no token
bad=[r for r in ROUTES for m in ("GET","POST") if req(m,r,b"{}",tok=False)[0] not in (403,404)]
check("every API route refuses a missing token", not bad, str(bad[:5]))
bad=[r for r in ROUTES if req("GET",r,h={"X-Token":TOK[:-1]+"0"},tok=False)[0] not in (403,404)]
check("every API route refuses a wrong token", not bad, str(bad[:5]))
# 2 DNS rebinding
s,_=req("GET","/api/info",host="evil.example:%d"%PORT); check("wrong Host header refused (DNS rebinding)", s in (403,421,400), str(s))
s,_=req("GET","/api/info",host="localhost.evil.example"); check("look-alike Host refused", s in (403,421,400), str(s))
# 3 bodies
s,_=req("POST","/api/save",b"A"*(9<<20)); check("9 MB save refused with 413", s==413, str(s))
s,_=req("POST","/api/settings",b"[1,2,3]"); check("settings: top-level array refused", s==400, str(s))
s,_=req("POST","/api/settings",b"{\"app\":"); check("settings: cut-off JSON refused", s==400, str(s))
s,_=req("POST","/api/settings",b"null"); check("settings: null refused", s==400, str(s))
s,d=req("GET","/api/settings"); check("settings still readable and valid", s==200 and isinstance(json.loads(d),dict), str(s))
# 4 malformed JSON to every POST route
crash=[]
for r in ROUTES:
    for b in [b"", b"{", b"\xff\xfe\x00", b"[]", b"\"x\"", b"{\"op\":null}", b"{\"op\":\"\x00\"}", json.dumps({"op":"x"*100000}).encode(), b"{"*5000+b"}"*5000]:
        try:
            s,_=req("POST",r,b,h={"Content-Type":"application/json"})
            if s>=500 and s not in (500,502,503): crash.append((r,s))
        except Exception as e: crash.append((r,str(e)[:40]))
alive=req("GET","/api/info")[0]==200
check("junk JSON on every route: no dropped connections, server alive", not crash and alive, str(crash[:6]))
# 5 path traversal
names=["../../../../etc/passwd","..\\..\\Windows\\win.ini","/etc/passwd","C:\\Windows\\win.ini","%2e%2e%2f%2e%2e%2fetc%2fpasswd","....//....//etc/passwd","CON","nul.md","a\x00b.md"]
s=0
for n in names:
    st,d=req("POST","/api/export",b"hello",h={"X-Filename":n})
    if st==200:
        pth=json.loads(d).get("path","")
        if os.sep+"exports"+os.sep not in pth or ".." in pth: s+=1; print("  escaped:", n, pth)
check("export file names can't leave the exports folder", s==0)
leak=[]
for q in ["/api/asset?p=../../../../etc/passwd","/api/asset?p=..%2f..%2f..%2fetc%2fpasswd","/api/asset?f=/etc/passwd","/api/m3d?f=../../../../etc/passwd","/api/m3d?p=../../../etc/passwd","/api/outfitart?f=../../../etc/passwd","/api/gamecfg?kind=../../../etc/passwd","/api/credits-art?f=../../etc/passwd"]:
    st,d=req("GET",q)
    if b"root:" in d: leak.append(q)
check("file endpoints don't serve files outside their folders", not leak, str(leak))
st,_=req("GET","/api/open-external?u="+urllib.parse.quote("file:///C:/Windows/System32/calc.exe")); check("open-external refuses non-web links", st==400, str(st))
st,_=req("GET","/api/open-external?u="+urllib.parse.quote("javascript:alert(1)")); check("open-external refuses javascript:", st==400, str(st))
st,_=req("GET","/api/popout?u="+urllib.parse.quote("https://evil.example/")); check("popout only opens the radio site", st==400, str(st))
st,_=req("GET","/api/radio/stream?u="+urllib.parse.quote("http://127.0.0.1:%d/api/info?t=%s"%(PORT,TOK))); check("radio proxy refuses this PC's own addresses", st>=400 and st!=200, str(st))
st,_=req("GET","/api/radio/stream?u="+urllib.parse.quote("http://169.254.169.254/latest/meta-data/")); check("radio proxy refuses link-local (cloud metadata)", st>=400, str(st))
st,_=req("POST","/api/telemetry/config",{"enabled":True,"addr":"8.8.8.8:2942","passphrase":"secret"}); check("telemetry refuses an internet address for the passphrase", st>=400, str(st))
req("POST","/api/telemetry/config",{"enabled":False,"addr":"127.0.0.1:2942","passphrase":""})
st,d=req("POST","/api/fnav",{"op":"logTail","after":99999999}); check("fnav logTail far past the end", st==200, str(st))
st,d=req("POST","/api/fnav",{"op":"logTail","after":-5}); check("fnav logTail negative", st<500, str(st))
# 6 concurrency: 50 parallel settings writes of different sections + reads
errs=[]
def w(i):
    try:
        s,_=req("POST","/api/settings",{"stress%d"%(i%5):{"v":i,"pad":"x"*2000}})
        if s!=200: errs.append(s)
        s,d=req("GET","/api/settings"); json.loads(d)
    except Exception as e: errs.append(str(e)[:40])
th=[threading.Thread(target=w,args=(i,)) for i in range(60)]; [t.start() for t in th]; [t.join() for t in th]
check("60 parallel settings writes/reads: all ok, file valid", not errs, str(errs[:5]))
# 7 parallel save + export
errs=[]
def sv(i):
    try:
        s,_=req("POST","/api/save",("save %d "%i)*1000); s2,_=req("POST","/api/export",b"x",h={"X-Filename":"same.md"})
        if s!=200 or s2!=200: errs.append((s,s2))
    except Exception as e: errs.append(str(e)[:40])
th=[threading.Thread(target=sv,args=(i,)) for i in range(40)]; [t.start() for t in th]; [t.join() for t in th]
s,d=req("GET","/api/load"); txt=json.loads(d)["text"]; okfile=re.fullmatch(r"(save \d+ ){1000}", txt) is not None
check("40 parallel saves: every one ok, the file is one whole save", not errs and okfile, str(errs[:3]))
# 8 slowloris: 400 idle sockets, then a real request
socks=[]
for i in range(400):
    try:
        so=socket.create_connection((HOST,PORT),timeout=5); so.send(b"GET /api/info HTTP/1.1\r\nHost: x\r\n"); socks.append(so)
    except Exception as e: break
t=time.time(); s,_=req("GET","/api/info"); dt=time.time()-t
check("400 half-open connections: the app still answers", s==200 and dt<3, f"{len(socks)} sockets, {dt:.2f}s")
for so in socks: so.close()
# 9 request storm
cnt={"ok":0,"bad":0}
def storm():
    for _ in range(50):
        try:
            s,_=req("GET",random.choice(["/api/info","/api/settings","/api/game","/api/fnav","/api/fleet","/api/telemetry/state","/api/game/cache"]))
            cnt["ok" if s<500 else "bad"]+=1
        except Exception: cnt["bad"]+=1
th=[threading.Thread(target=storm) for _ in range(40)]; t=time.time(); [x.start() for x in th]; [x.join() for x in th]
check("2000-request storm from 40 threads: no errors", cnt["bad"]==0, f"{cnt} in {time.time()-t:.1f}s")
# 10 cache abuse: rebuild/clear spam while import-busy
codes=[req("POST","/api/game/cache",{"op":"rebuild"})[0] for _ in range(20)]
check("rebuild spam: no server errors", all(c<500 for c in codes), str(sorted(set(codes))))
print("SUMMARY", sum(1 for r in res if r[1]), "/", len(res))
json.dump(res, open('api-results.json','w'))
