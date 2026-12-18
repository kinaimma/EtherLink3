# sheet.py: the review workbook for the specials, plus what Open all covers per ship (for a glance).
import json, re, collections
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
sp = json.load(open('/tmp/specials.json'))
oa = json.load(open('/tmp/openall.json'))
def nice_item(it):
    s = re.sub(r'^(Door_)?(RN_)?(NoRoomConnector_|RoomConnector_)?(Breachable_)?(OpenClose_|OpenReverse_)?(Ship_)?(Exterior_)?(IP_)?', '', it)
    s = re.sub(r'^(AEGS|ANVL|ARGO|CNOU|CRUS|DRAK|ESPR|KRIG|MISC|ORIG|XNAA|XIAN|GAMA|RSI|MRAI|TMBL|GRIN|BANU)_', '', s, flags=re.I)
    return s.replace('_', ' ')
wb = Workbook()
ws = wb.active; ws.title = 'Specials'
H = ['Ships', 'Include', 'Button label', 'Where it comes from', 'Notes', 'Open clip', 'Close clip', 'Model / item', 'Parts moved']
ws.append(H)
for r in sp:
    src = 'Hull animation' if r['model'] == 'hull' else ('Item the game\'s Open Exterior skips' if r['cat'].startswith('Skipped') else 'Fitted item')
    ws.append([r['ships'], r['include'], r['label'], src, '', r['open'], r['close'], r['model'], f"{r.get('moves', '')}: {r.get('parts', '')}"])
ws2 = wb.create_sheet('Open all')
ws2.append(['Ship', 'Moves', 'What Open all opens'])
for ship in sorted(oa):
    labs = collections.Counter()
    for x in oa[ship]:
        toks = {t.lower() for t in ship.split('_')} | {'mk2', 'gs', 'mx'}
        lab = x.get('label') or ' '.join(w for w in nice_item(x['model']).split() if w.lower() not in toks) or 'Door'
        labs[lab[:1].upper() + lab[1:]] += 1
    ws2.append([ship, len(oa[ship]), ', '.join(f"{k} ×{n}" if n > 1 else k for k, n in labs.items())])
for w in (ws, ws2):
    for c in w[1]:
        c.font = Font(bold=True, color='FFFFFF'); c.fill = PatternFill('solid', fgColor='1F2A36')
    w.freeze_panes = 'B2'
for col, wd in zip('ABCDEFGHI', [34, 9, 24, 30, 30, 40, 40, 44, 60]):
    ws.column_dimensions[col].width = wd
for col, wd in zip('ABC', [32, 8, 140]):
    ws2.column_dimensions[col].width = wd
wb.save('/mnt/user-data/outputs/ship-specials.xlsx')
print(len(sp), 'specials;', len(oa), 'ships in Open all')
