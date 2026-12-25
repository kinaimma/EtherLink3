import json, re, collections
rows=[json.loads(l) for l in open('/tmp/inv.jsonl') if '"clip"' in l]
OPEN={'open':'close','deploy':'retract','extend':'retract','opendeploy':'closeretract','up':'down','raise':'lower','lower':'raise','down':'up','opened':'closed','extended':'retracted'}
NOISE_MODEL=re.compile(r'^(MRCK|GMRCK|MISL|POWR|JDRV|QDRV|COOL|SHLD|RADR|KLWE|BEHR|GATS|AMRS|APAR|HRST|KRON|JOKR|PRAR|MXOX|NONE|Weapon|WeaponMount|PersonalStorage|SalvageFillerStation|Salvage|Mining|TRCT|Seat|Bed|Toilet|Shower|Locker|Bench|Chair|Ammo|Rack|Remote_Turret)|(Cannon|Repeater|Gatling|Scattergun|Turret|Missile|Torpedo|Seat|Bed|Tractor|Mining|Salvage|Rack_|Ammo|Bomb|Mount|Locker|Console|Screen|Display|Dashboard|Chair)', re.I)
NOISE_CLIP=re.compile(r'(recoil|clamp|release|spin|running|idle|fire|select|enter|exit|eject|charge|power_|_seat|seat_|stubby|setaoffset|atran|_atc|flare|reload|holster|overheat|_hold|operate|reset|loop)', re.I)
GEAR=re.compile(r'(landing|_gear|lg_|^lg|vtol|_wing|wings|thruster|_flight)', re.I)
LIFT=re.compile(r'(elevator|lift)', re.I)
DOOR=re.compile(r'(door|hatch|ramp|airlock|hangar|hanger|canopy|gate|bay)', re.I)
def split(clip):
    t=clip.split('_')
    for i in range(len(t)-1,-1,-1):
        if t[i] in OPEN: return '_'.join(t[:i]+t[i+1:]), t[i], i
    return None,None,None
shipclips=collections.defaultdict(set)
for r in rows: shipclips[(r['ship'],r['model'],r['port'])].add(r['clip'])
lead=collections.defaultdict(collections.Counter); nclip=collections.Counter()
for r in rows:
    toks=r['clip'].lower().split('_'); nclip[r['ship']]+=1
    for t in set(toks[:3]): lead[r['ship']][t]+=1
common={s:{t for t,n in c.items() if n>0.3*nclip[s]} for s,c in lead.items()}
out=[]; seen=set()
for r in rows:
    m,c=r['model'],r['clip']
    if m!='hull' and NOISE_MODEL.search(m) and not m.startswith('Door'): continue
    if NOISE_CLIP.search(c): continue
    base,verb,i=split(c)
    if base is None: continue
    # pair partner present?
    toks=c.split('_'); toks[i]=OPEN[verb]; partner='_'.join(toks)
    have=shipclips[(r['ship'],m,r['port'])]
    if verb in ('close','retract','down','lower','closed','closeretract','retracted') and partner in have: continue  # the pair is listed under its opening clip
    key=(r['ship'],m,r['port'],base)
    if key in seen: continue
    seen.add(key)
    ship=r['ship']
    stoks=set(x.lower() for x in ship.split('_'))
    lbl=[x for x in base.split('_') if x.lower() not in stoks and x.lower() not in common[ship] and x.lower() not in ('anim','ext','int','ip')]
    lbl=[x for i,x in enumerate(lbl) if i==0 or x.lower()!=lbl[i-1].lower()]
    label=' '.join(lbl).strip().capitalize() or base
    hay='_'.join(t for t in re.split(r'[_ ]', (c+' '+m).lower()) if t not in stoks)  # ship names out (Starlifter is not a lift)
    def has(p): return re.search(p, hay)
    if GEAR.search(c): cat,inc='Landing gear / flight (already animated)','No'
    elif has(r'_delay'): cat,inc='Duplicate (delayed copy)','No'
    elif has(r'locker|gunrack|gun_rack|component_case|cabinet|drawer|fridge|storage|inventory|wardrobe|weapon_rack'): cat,inc='Interior fitting','No'
    elif has(r'elevator|lift'): cat,inc='Lift','Yes'
    elif has(r'ladder'): cat,inc='Ladder','Yes'
    elif has(r'fuel'): cat,inc='Fuel port','No'
    elif has(r'comp_|component|avionics|cooler|radar|shield_gen|jumpdrive|powerplant|power_plant|_panel|panel_'): cat,inc='Component access','No'
    elif has(r'missile|weapon|turret|nacelle|airbrake|engine|stabilizer|intake|torpedo|bomb|gun_'): cat,inc='Weapons / flight mode','No'
    elif DOOR.search(hay) or m.startswith('Door'): cat,inc='Door','Yes'
    else: cat,inc='Other','Yes'
    out.append({'ship':ship,'cat':cat,'label':label,'model':m,'port':r['port'],'open':c,'close':partner if partner in have else '','moves':len(r['moves']),'parts':', '.join(r['moves'][:8])+(' …' if len(r['moves'])>8 else ''),'include':inc})
ORDER=['Door','Lift','Ladder','Other','Component access','Fuel port','Weapons / flight mode','Interior fitting','Duplicate (delayed copy)','Landing gear / flight (already animated)']
out.sort(key=lambda x:(x['ship'], ORDER.index(x['cat']), x['label'], x['port']))
json.dump(out,open('/tmp/openings.json','w'))
print(len(out), 'rows', len(set(x['ship'] for x in out)),'ships with any')
print(collections.Counter(x['cat'] for x in out))
for s in ['MRAI_Guardian','GAMA_Railen','ANVL_Carrack','AEGS_Reclaimer','ANVL_Asgard']:
    print('==',s)
    for x in out:
        if x['ship']==s: print('  ',x['cat'][:6],'|',x['label'],'|',x['model'][:50],'|',x['open'],'| moves',x['moves'])
