# specials.py: the "special" openings to review by hand (doors and lifts, Ether Link 3).
# "Open all" copies the game's Open Exterior: the ship's door controller opens every fitted Door item it doesn't
# skip (SCItemDoorParams.IsIgnoredByDoorController), and we add the hull's own doors, hatches, lifts, ladders and
# component access. What the controller skips, and hull moves that are none of those, are the specials.
# in: /tmp/openings.json (invsheet.py), lcd_all.jsonl (livecheck LCD=1 ALL); out: /tmp/specials.json
import json, re, sys, collections
op = json.load(open('/tmp/openings.json'))
doors = [json.loads(l) for l in open(sys.argv[1])]
COMP = re.compile(r'(^|_)(comp|panel)(_|$)|battery|life_?support|computer|quantum|quantium|q_drive|qed|relay|shieldgen|shield_gen|gravity_gen|vent|cooler|radar|powerplant|power_plant', re.I)
rows = collections.OrderedDict()
def add(key, ship, **kw):
    r = rows.setdefault(key, dict(kw, ships=[]))
    if ship not in r['ships']:
        r['ships'].append(ship)
# 1. Door items the controller skips (blast shields, cargo armour, docking bays...)
for d in doors:
    if d.get('doorparams') and d.get('ignored') is True:
        it = d['item']
        hay = it.lower()
        if 'portaltoggle' in hay:
            inc, cat = 'No', 'Not a real door (game-internal)'
        elif 'fuel' in hay:
            inc, cat = 'No', 'Fuel port'
        elif 'elevator' in hay or 'lift' in hay:
            inc, cat = 'No', 'Lift door (opens with Open all\'s lift)'
        else:
            inc, cat = 'Yes', 'Skipped by the game\'s Open Exterior'
        lbl = re.sub(r'^(Door_)?(RN_)?(No)?(Room)?(Connector_)?(Breachable_)?(OpenClose_)?(Ship_)?(Exterior_)?(IP_)?', '', it)
        lbl = re.sub(r'^[A-Z]{3,4}_', '', lbl).replace('_', ' ')
        add(('item', it), d['ship'], kind='Fitted item', cat=cat, label=lbl, model=it, port=d['port'], open='', close='', include=inc)
# 2. hull moves the filters couldn't place (not doors, lifts, ladders, hatches, gear or weapons)
for o in op:
    if o['cat'] != 'Other':
        continue
    if o['model'].startswith(('GMISL', 'MISL')):
        continue
    if COMP.search(o['open']):
        continue  # component access: part of Open all
    key = ('clip', o['model'], o['open'])
    add(key, o['ship'], kind='Hull' if o['model'] == 'hull' else 'Fitted item', cat='Unique move', label=o['label'],
        model=o['model'], port=o['port'], open=o['open'], close=o['close'], include='Yes', parts=o['parts'], moves=o['moves'])
out = list(rows.values())
for r in out:
    r['ships'] = ', '.join(sorted(r['ships']))
out.sort(key=lambda r: (r['include'] != 'Yes', r['ships'], r['label']))
json.dump(out, open('/tmp/specials.json', 'w'), indent=0)
print(len(out), collections.Counter((r['cat'], r['include']) for r in out))
for r in out:
    print(r['include'], '|', r['ships'][:60], '|', r['label'], '|', r['open'] or r['model'])

# ---- tidy the list for review, and work out what "Open all" covers per ship ----
inv = collections.defaultdict(list)
for l in open('/tmp/inv.jsonl'):
    r = json.loads(l)
    if 'clip' in r:
        inv[(r['ship'], r['model'], r['port'])].append(r)
        inv[(r['ship'], r['model'])].append(r)  # the inventory lists an item class once, at its first port
def item_open(ship, model, port):
    if not inv[(ship, model, port)]:
        port = None
    key = (ship, model, port) if port is not None else (ship, model)
    cl = [r['clip'] for r in inv[key]]
    o = [c for c in cl if re.search(r'(open|deploy)$', c)] or [c for c in cl if 'open' in c or 'deploy' in c]
    c = [x for x in cl if re.search(r'(close|retract)$', x)]
    mv = next((r['moves'] for r in inv[key] if o and r['clip'] == o[0]), [])
    return (o[0] if o else ''), (c[0] if c else ''), mv
NICE = {'Carrack Blastshield': 'Blast shield', 'Paladin Blastshield Lower': 'Blast shield (lower)', 'Paladin Blastshield Upper': 'Blast shield (upper)',
        'Railen CargoRack': 'Cargo armour', 'MXC Blastshield': 'Blast shield', 'Guardian MX Blastshield': 'Cockpit armour',
        'Constellation GS Merlin Bay': 'Merlin bay doors', 'Apollo Docking Arm': 'Docking arm', 'Tractorbeamhead': 'Tractor beam head', 'Armourwindow': 'Armour window', 'Sat array': 'Satellite array', 'Constellation Mk5 Interior Snub': 'Snub bay door', 'Constellation Mk5 Skylark Docking': 'Skylark docking door',
        'Constellation Merlin Docking': 'Merlin docking port', 'Polaris BlastShield': 'Blast shields', 'Polaris Front EntranceHatch': 'Front entrance hatch',
        'Ground': 'Ground deploy', 'Leg': 'Legs', 'cockpit': 'Cockpit', 'Blade': 'Blades', 'Cargo': 'Cargo deploy', 'Shield': 'Shield'}
final, liftdoors, seen = [], [], set()
for r in out:
    if r['cat'].startswith('Lift door'):
        liftdoors.append(r); continue
    if r['include'] == 'No':
        continue
    if r['kind'] == 'Fitted item' and not r['open']:
        ship0 = r['ships'].split(', ')[0]
        r['open'], r['close'], mv = item_open(ship0, r['model'], r['port'])
        r['moves'], r['parts'] = len(mv), ', '.join(mv[:8]) + (' …' if len(mv) > 8 else '')
        if not r['open']:
            continue  # no animation of its own in the files (Apollo docking arm/floor)
    k = (r['ships'], r['open'])
    if k in seen or (r['ships'], r['label'].lower()) in seen:
        continue  # MPUV and MPUV 1T clips of the same part
    seen.add(k); seen.add((r['ships'], r['label'].lower()))
    r['label'] = NICE.get(r['label'], r['label']) or 'Deploy'
    final.append(r)

# Open all per ship: fitted Door items the controller drives (+ lift doors it leaves to their lift), and hull doors,
# hatches, lifts, ladders and component access
LIFTITEMS = {(s, r['model']) for r in liftdoors for s in r['ships'].split(', ')}
openall = collections.defaultdict(list)
for d in doors:
    if d.get('type') != 'Door' or not d.get('doorparams'):
        continue
    if d.get('ignored') is True and (d['ship'], d['item']) not in LIFTITEMS:
        continue
    o, c, mv = item_open(d['ship'], d['item'], d['port'])
    if o:
        openall[d['ship']].append({'model': d['item'], 'port': d['port'], 'open': o, 'close': c, 'moves': len(mv)})
HULLCAT = {'Door', 'Lift', 'Ladder', 'Component access'}
for o in op:
    if o['model'] != 'hull':
        continue
    if o['cat'] in HULLCAT or (o['cat'] == 'Other' and COMP.search(o['open'])):
        openall[o['ship']].append({'model': 'hull', 'port': '', 'open': o['open'], 'close': o['close'], 'moves': o['moves'], 'label': o['label']})
json.dump(openall, open('/tmp/openall.json', 'w'))
ships = {d['ship'] for d in doors}
print('Open all: ships with moves', len(openall), 'of', len(ships), 'moves', sum(len(v) for v in openall.values()))
print('none:', sorted(ships - set(openall)))

# a special is only what Open all doesn't already play
covered = {(sh, x['model'], x['open']) for sh, v in openall.items() for x in v}
final = [r for r in final if not all((sh, r['model'], r['open']) in covered for sh in r['ships'].split(', '))]
json.dump(final, open('/tmp/specials.json', 'w'), indent=0)
print('review rows', len(final), 'lift doors moved to Open all', len(liftdoors))
