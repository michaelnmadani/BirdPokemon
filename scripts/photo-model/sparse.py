# Where rarely recorded birds are found, for the species facts.py leaves without
# a "when and where" (it needs 60 sightings in the open-data snapshot).
#   python sparse.py taxonomy_AU.json inat_AU.json facts_AU.json [cache-dir]
# Asks the iNaturalist API how many research-grade sightings each of them has in
# every zone of whenwhere.py. MIN or more are enough to say where a bird with a
# small range lives; a calendar still needs facts.py's 300. Adds `zones` and `n`
# to facts_AU.json, and prints the counts so they can be read over.
import hashlib, json, os, sys, time, urllib.error, urllib.parse, urllib.request
from whenwhere import ZONES

MIN = 15
# The boxes of whenwhere.zone(): (south, west, north, east).
BOXES = {'tasmania': (-44.5, 112, -39.5, 154.5), 'north': (-20, 112, -9, 154.5), 'west': (-39.5, 112, -20, 129),
         'south': (-39.5, 129, -31.5, 141), 'inland': (-31.5, 129, -20, 141), 'southeast': (-39.5, 141, -34, 154.5),
         'east': (-34, 141, -20, 154.5)}
TAX, INAT, FACTS = sys.argv[1:4]
CACHE = sys.argv[4] if len(sys.argv) > 4 else None


def count(taxa, box):
    swlat, swlng, nelat, nelng = box
    url = 'https://api.inaturalist.org/v1/observations?' + urllib.parse.urlencode(dict(
        taxon_id=taxa, quality_grade='research', swlat=swlat, swlng=swlng, nelat=nelat, nelng=nelng, per_page=0))
    saved = CACHE and os.path.join(CACHE, hashlib.sha1(url.encode()).hexdigest() + '.json')
    if saved and os.path.exists(saved): return json.load(open(saved))['total_results']
    for attempt in range(5):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'field-guide-data/1.0'}), timeout=30) as r: body = r.read()
            break
        except urllib.error.HTTPError as err:  # asked to slow down
            if err.code != 429 or attempt == 4: raise
            time.sleep(30)
    if saved: open(saved, 'wb').write(body)
    time.sleep(1.1)  # iNaturalist asks for about one request a second
    return json.loads(body)['total_results']


facts = json.load(open(FACTS)); taxa = {}
for tid, code in json.load(open(INAT)).items(): taxa.setdefault(code, []).append(tid)
added = 0
species = json.load(open(TAX))
for s in species:
    c = s['ebirdCode']
    if 'zones' in facts.get(c, {}) or c not in taxa: continue
    n = {z: count(','.join(taxa[c]), BOXES[z]) for z in ZONES}
    total = sum(n.values())
    print(f"{s['commonName']:30s} {total:4d}  " + ', '.join(f'{z} {n[z]}' for z in sorted(ZONES, key=lambda z: -n[z]) if n[z]))
    if total < MIN: continue
    facts.setdefault(c, {}).update(zones=[z for z in sorted(ZONES, key=lambda z: -n[z]) if n[z] >= 0.15 * total], n=total)
    added += 1
json.dump({s['ebirdCode']: facts[s['ebirdCode']] for s in species if s['ebirdCode'] in facts}, open(FACTS, 'w'), separators=(',', ':'))  # field-guide order, as facts.py writes it
print(added, 'species given a place')
