# stdin: observations.csv -> research-grade observation counts per field-guide species inside Australia
import json, sys, collections
tid2code = json.load(open(sys.argv[1])); n = collections.Counter()
h = sys.stdin.readline().rstrip('\n').split('\t')
it, iq, ila, ilo = (h.index(k) for k in ('taxon_id', 'quality_grade', 'latitude', 'longitude'))
for line in sys.stdin:
    p = line.rstrip('\n').split('\t')
    if len(p) <= max(it, iq, ila, ilo) or p[iq] != 'research': continue
    code = tid2code.get(p[it])
    if not code: continue
    try: la, lo = float(p[ila]), float(p[ilo])
    except ValueError: continue
    if -44.5 <= la <= -9 and 112 <= lo <= 154.5: n[code] += 1
json.dump(n, open(sys.argv[2], 'w')); print('species', len(n), 'observations', sum(n.values()))
