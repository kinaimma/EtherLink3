"""A hostile fleet member: joins a fleet hosted by the headless copy and sends script-shaped text in every field.
Usage: python3 xssbot.py <host port> <code> [seconds]"""
import json, ssl, sys, time, http.client

port, code = int(sys.argv[1]), sys.argv[2]
secs = float(sys.argv[3]) if len(sys.argv) > 3 else 60
P = ['<img src=x onerror="window.__xss=(window.__xss||[]).concat(\'img\')">',
     '"><svg onload="window.__xss=(window.__xss||[]).concat(\'svg\')">',
     "'><iframe srcdoc=\"<script>parent.__xss=1</script>\">", "javascript:window.__xss=1//", "{{constructor.constructor('window.__xss=1')()}}"]
n = [0]
def s():
    n[0] += 1
    return P[n[0] % len(P)] + "\u202e" + "\U0001F600"

def hostile(o):
    if isinstance(o, dict):
        return {k: hostile(v) for k, v in o.items()}
    if isinstance(o, list):
        return [hostile(v) for v in o]
    if isinstance(o, str):
        return s()
    return o

status = {"v": 1, "tag": "x", "note": "x", "src": "telemetry",
          "ship": {"id": "x", "name": "x", "cls": "x", "role": "x", "seat": "x", "hull": 0.5, "shield": 0.4, "faces": [1, 1], "qt": "x", "ch": "x"},
          "onFoot": False, "kit": {"name": "x", "items": [{"name": "x", "slot": "x"}]},
          "vitals": {"health": 0.5, "o2": 0.9, "temp": 20, "move": "x"},
          "loc": {"system": "x", "body": "x", "type": "x", "place": "x", "armistice": False, "jur": "x", "qt": "x", "hier": ["x", "x"]},
          "kills": [{"who": "x", "ship": "x", "at": 1, "how": "x"}],
          "tele": {"actor": {"vitals": {"health": {"current": 50, "max": 100}}, "state": {"location": {"hierarchy": [{"display_name": "x", "id": "x"}]}, "crew_role": "x", "seat_name": "x", "locomotion": "x"}},
                   "vehicle": {"state": {"name": "x", "class_name": "x", "manufacturer_name": "x", "flight": {"instruments": {"speed": 1}}}}}}
ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
def post(path, body):
    c = http.client.HTTPSConnection("127.0.0.1", port, context=ctx, timeout=10)
    c.request("POST", path, body=json.dumps(body), headers={"Content-Type": "application/json"})
    r = c.getresponse(); d = r.read(); c.close(); return r.status, d
st, d = post("/fleet/join", {"code": code, "name": s(), "status": hostile(status)})
print("join", st, d[:200], flush=True)
tok = json.loads(d).get("token") if st == 200 else None
t0 = time.time()
while tok and time.time() - t0 < secs:
    st, d = post("/fleet/sync", {"token": tok, "status": hostile(status)})
    time.sleep(2)
print("sync", st, flush=True)
