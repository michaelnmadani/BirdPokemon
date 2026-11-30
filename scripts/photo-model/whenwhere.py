# When and where each field-guide species is recorded in Australia.
#   curl -sS https://inaturalist-open-data.s3.amazonaws.com/observations.csv.gz | zcat \
#     | python whenwhere.py tid2code.json whenwhere_counts.json
# Counts research-grade iNaturalist observations per species by month and by
# broad zone (rough latitude/longitude boxes, not state borders).
import json, sys, collections
ZONES = ['north', 'east', 'southeast', 'tasmania', 'south', 'inland', 'west']

def zone(la, lo):
    if not (-44.5 <= la <= -9 and 112 <= lo <= 154.5): return None
    if la < -39.5: return 'tasmania'
    if la > -20: return 'north'
    if lo < 129: return 'west'
    if lo < 141: return 'south' if la <= -31.5 else 'inland'
    return 'southeast' if la <= -34 else 'east'

if __name__ == '__main__':
    tid2code = json.load(open(sys.argv[1]))
    months = collections.defaultdict(lambda: [0] * 12); zones = collections.defaultdict(collections.Counter)
    h = sys.stdin.readline().rstrip('\n').split('\t')
    it, iq, ila, ilo, idt = (h.index(k) for k in ('taxon_id', 'quality_grade', 'latitude', 'longitude', 'observed_on'))
    for line in sys.stdin:
        p = line.rstrip('\n').split('\t')
        if len(p) <= max(it, iq, ila, ilo, idt) or p[iq] != 'research': continue
        code = tid2code.get(p[it])
        if not code: continue
        try: z = zone(float(p[ila]), float(p[ilo]))
        except ValueError: continue
        if not z: continue
        zones[code][z] += 1
        d = p[idt]
        if len(d) >= 7 and d[5:7].isdigit() and 1 <= int(d[5:7]) <= 12: months[code][int(d[5:7]) - 1] += 1
    json.dump({c: {'months': months[c], 'zones': dict(zones[c])} for c in zones}, open(sys.argv[2], 'w'))
    print('species', len(zones))
