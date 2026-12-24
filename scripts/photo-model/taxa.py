# Map each field-guide species to its iNaturalist taxon ids (the species and
# everything below it, e.g. subspecies).
#   python taxa.py taxa.csv.gz ../../DownUnderBirdCollector/Resources/Seeds/taxonomy_AU.json tid2code.json [photo_tid2code.json]
#
# Matching, in order: the species iNaturalist now files Australian birds under
# (AUSTRALIAN, checked by hand); the same scientific name; a bird species whose
# epithet is the only one with the same Latin stem (e.g. a genus change); a
# renamed species (RENAMES, checked by hand). The script prints what it couldn't map.
# photo_tid2code.json leaves out the overseas species, so photos are of the birds that live here.
import csv, collections, gzip, json, re, sys

# The field guide uses the older, wider species name; iNaturalist has split it and
# keeps that name for birds overseas. Both count, as some people still use the old one.
AUSTRALIAN = {
    'Himantopus himantopus': 'Himantopus leucocephalus', 'Ardea intermedia': 'Ardea plumifera',
    'Bubulcus ibis': 'Ardea coromanda', 'Butorides striata': 'Butorides atricapilla',
    'Tyto alba': 'Tyto javanica', 'Anthus novaeseelandiae': 'Anthus australis',
    'Cinnyris jugularis': 'Cinnyris frenatus', 'Todiramphus chloris': 'Todiramphus sordidus',
    'Eclectus roratus': 'Eclectus polychloros',
}
RENAMES = {  # field-guide name -> iNaturalist name(s); the first that exists wins
    'Bubulcus ibis': ['Ardea ibis', 'Ardea coromanda', 'Bubulcus coromandus'],
    'Haliaeetus leucogaster': ['Icthyophaga leucogaster'],
    'Accipiter fasciatus': ['Tachyspiza fasciata'], 'Accipiter cirrocephalus': ['Tachyspiza cirrocephala'],
    'Accipiter novaehollandiae': ['Tachyspiza novaehollandiae'],
    'Elseyornis melanops': ['Thinornis melanops', 'Charadrius melanops'],
    'Charadrius ruficapillus': ['Anarhynchus ruficapillus'], 'Lophochroa leadbeateri': ['Cacatua leadbeateri'],
    'Zanda funereus': ['Zanda funerea', 'Calyptorhynchus funereus'], 'Chrysococcyx lucidus': ['Chalcites lucidus'],
    'Artamus leucoryn': ['Artamus leucorynchus', 'Artamus leucoryn'],
    'Ixobrychus flavicollis': ['Botaurus flavicollis', 'Dupetor flavicollis'],
    'Sugomel niger': ['Sugomel nigrum', 'Sugomel niger'], 'Charadrius bicinctus': ['Anarhynchus bicinctus'],
    'Charadrius leschenaultii': ['Anarhynchus leschenaultii'],
    'Excalfactoria chinensis': ['Synoicus chinensis'],
    'Parvipsitta pusilla': ['Psitteuteles pusillus', 'Glossopsitta pusilla'],
    'Peneonanthe pulverulenta': ['Melanodryas pulverulenta', 'Peneothello pulverulenta'],
    'Neochmia modesta': ['Emblema modestum', 'Aidemosyne modesta'],
    'Glossopsitta concinna': ['Trichoglossus concinnus'], 'Parvipsitta porphyrocephala': ['Psitteuteles porphyrocephalus'],
    'Climacteris rufa': ['Climacteris rufus'], 'Chthonicola sagittata': ['Pyrrholaemus sagittatus'],
    'Neochmia ruficauda': ['Emblema ruficauda', 'Bathilda ruficauda'], 'Tregellasia leucops': ['Tregellasia leucops', 'Eopsaltria leucops'],
    'Ptilinopus magnificus': ['Megaloprepia magnifica'], 'Sericornis citreogularis': ['Neosericornis citreogularis'],
}
BIRDS = '/3/'  # Aves in iNaturalist's ancestry paths

taxa_path, species_path, out_path = sys.argv[1:4]; photo_path = sys.argv[4] if len(sys.argv) > 4 else None
species = json.load(open(species_path))
rows = [r for r in csv.DictReader(gzip.open(taxa_path, 'rt', newline=''), delimiter='\t') if r['active'] == 'true']
by_name = {r['name'].lower(): r['taxon_id'] for r in rows if r['rank'] == 'complex'}
by_name.update({r['name'].lower(): r['taxon_id'] for r in rows if r['rank'] == 'species'})  # a species beats a complex
stem = lambda e: re.sub(r'(us|um|a|is|e|i)$', '', e.lower())
by_stem = collections.defaultdict(list)
for r in rows:
    if r['rank'] == 'species' and BIRDS in (r['ancestry'] or '') + '/' and len(r['name'].split()) == 2:
        by_stem[stem(r['name'].split()[1])].append(r)

def australian(sci): return by_name.get(AUSTRALIAN.get(sci, '').lower())
def exact(sci): return by_name.get(sci.lower())
def by_epithet(sci):
    cands = by_stem.get(stem(sci.split()[1]), [])
    return cands[0]['taxon_id'] if len(cands) == 1 else None
def renamed(sci): return next((by_name[n.lower()] for n in RENAMES.get(sci, []) if n.lower() in by_name), None)

# One pass per rule over every species, so an exact match always beats a
# looser one. A taxon goes to the first species that claims it, and plain
# entries come before variants such as "White-browed Scrubwren (AU)".
tid2code, done, overseas = {}, set(), set()
ordered = sorted(species, key=lambda s: '(' in s['commonName'])
for rule in (australian, exact, by_epithet, renamed):
    for s in ordered:
        if s['ebirdCode'] in done: continue
        tid = rule(s['scientificName'])
        if not tid or tid in tid2code: continue
        tid2code[tid] = s['ebirdCode']
        if rule is australian: continue  # the overseas species still to come
        done.add(s['ebirdCode'])
        if s['scientificName'] in AUSTRALIAN: overseas.add(tid)
missing = [n for n in AUSTRALIAN.values() if n.lower() not in by_name]
if missing: sys.exit(f'Not in iNaturalist any more: {missing}')
left = [f"{s['commonName']} ({s['scientificName']})" for s in species if s['ebirdCode'] not in done]

for r in rows:  # subspecies and the like count as their species
    for a in (r['ancestry'] or '').split('/'):
        if a in tid2code and r['taxon_id'] not in tid2code: tid2code[r['taxon_id']] = tid2code[a]
        if a in overseas: overseas.add(r['taxon_id'])
json.dump(tid2code, open(out_path, 'w'))
if photo_path: json.dump({t: c for t, c in tid2code.items() if t not in overseas}, open(photo_path, 'w'))
print(len(set(tid2code.values())), 'species mapped,', len(tid2code), 'taxon ids; not mapped:', '; '.join(left) or 'none')
