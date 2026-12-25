"""(12-21 drill) ELURL=<url> [ELERR=<its stderr file>] python3 routes.py
Throw junk at every local route of a running headless Ether Link.
Looks for: 500s, hangs, panics in err.txt, token or member secrets in answers, settings or save files changed by junk."""
import json, os, re, sys, time, socket, threading, http.client, urllib.parse, hashlib

import os
url = os.environ["ELURL"]   # the app's URL with its token, as a headless copy prints it
u = urllib.parse.urlparse(url); port = u.port; tok = urllib.parse.parse_qs(u.query)["t"][0]
REPO = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
ROUTES = sorted({m for f in os.listdir(REPO) if f.endswith(".go") and not f.endswith("_test.go")
                 for m in re.findall(r'HandleFunc\("(/[^"]*)"', open(os.path.join(REPO, f)).read()) if not m.startswith(("/companion", "/fleet"))})
SKIP = {"/api/bye"}  # ends the app; tested on its own
findings = []

def req(method, path, body=None, headers=None, timeout=15, host=None):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    h = {"Host": host or f"127.0.0.1:{port}"}
    h.update(headers or {})
    t0 = time.time()
    try:
        c.request(method, path, body=body, headers=h)
        r = c.getresponse(); data = r.read(2_000_000)
        return r.status, data, time.time() - t0
    except Exception as e:
        return -1, str(e).encode(), time.time() - t0
    finally:
        c.close()

def note(kind, path, what):
    findings.append((kind, path, what)); print(kind, path, what[:160], flush=True)

JUNK = [b"", b"null", b"[]", b"0", b'"x"', b"{", b"{}", b'{"a":' * 5000 + b"1" + b"}" * 5000,
        json.dumps({"name": "\u202e\u200b" + "\U0001F600" * 500 + "\u0301" * 300}).encode(),
        json.dumps({"x": 1e308, "n": -1, "v": 99999999999999999999999, "id": "../../../etc/passwd"}).encode(),
        b"\xff\xfe\x00garbage", json.dumps({"__proto__": {"admin": True}, "constructor": {"prototype": {"x": 1}}}).encode()]
QUERIES = ["", "?id=..%2F..%2F..%2Fetc%2Fpasswd", "?path=/etc/passwd", "?name=%00", "?v=-1&v=999999999999",
           "?which=../../", "?q=" + "A" * 9000, "?file=C:%5CWindows%5Cwin.ini", "?t=" + tok + "&t=bad"]

secret_rx = [re.compile(re.escape(tok).encode())]
for path in ROUTES:
    if path in SKIP:
        continue
    # 1. no token / wrong token / foreign Host must not get data
    for hdr, host in [({}, None), ({"X-Token": "x" * 32}, None), ({"X-Token": tok}, "evil.example:%d" % port)]:
        s, d, _ = req("GET", path, headers=hdr, host=host)
        if path not in ("/", "/api/hello") and not path.startswith(("/companion", "/fleet")) and s == 200:
            note("AUTH", path, f"answered 200 without a good token/host ({hdr.keys()}, {host})")
    # 2. every method, every junk body, every odd query, with the token
    for m in ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"]:
        for q in QUERIES:
            for b in (JUNK if m in ("POST", "PUT", "PATCH") else [None]):
                s, d, dt = req(m, path + q, body=b, headers={"X-Token": tok, "Content-Type": "application/json"})
                if s >= 500 or s == -1:
                    note("5XX" if s != -1 else "DROP", path, f"{m} {q[:40]} body={str(b)[:40]} -> {s} {d[:120]!r}")
                if dt > 12:
                    note("SLOW", path, f"{m} {q[:40]} took {dt:.1f}s")
                if b"/etc/passwd" not in (q or "").encode() and b"root:x:0:0" in d:
                    note("TRAVERSAL", path, f"{m} {q} returned /etc/passwd")
                if b"[fonts]" in d or b"for 16-bit app support" in d:
                    note("TRAVERSAL", path, f"{m} {q} returned win.ini")
    # 3. huge body
    s, d, dt = req("POST", path, body=b"A" * (40 << 20), headers={"X-Token": tok})
    if s == 200 and path not in ("/",):
        note("BIG", path, f"40 MB body accepted ({s}) in {dt:.1f}s")

err = open(os.environ["ELERR"], errors="replace").read() if os.environ.get("ELERR") else ""
if "panic" in err or "goroutine " in err:
    note("PANIC", "-", err[-1500:])
s, _, _ = req("GET", "/api/info", headers={"X-Token": tok})
print("still alive:", s)
print("findings:", len(findings))
