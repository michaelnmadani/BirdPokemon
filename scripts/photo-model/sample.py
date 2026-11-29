# Pick training photos from iNaturalist's open data, streamed from stdin.
#
#   curl -sS https://inaturalist-open-data.s3.amazonaws.com/observations.csv.gz | zcat \
#     | python sample.py observations tid2code.json obs2code.json
#   curl -sS https://inaturalist-open-data.s3.amazonaws.com/photos.csv.gz | zcat \
#     | python sample.py photos obs2code.json taxonomy_AU.json photos.tsv
#
# observations: up to CAP research-grade observations per species, sampled
#   evenly (reservoir sampling) so one prolific observer or year doesn't dominate.
# photos: the first photo of each picked observation -> code, photo id,
#   extension, licence. The field guide's own photos are left out so they can
#   serve as a fair test.
import collections, json, random, re, sys
CAP = 220

def observations(tid2code_path, out_path):
    tid2code = json.load(open(tid2code_path)); random.seed(7)
    keep, seen = collections.defaultdict(list), collections.Counter()
    h = sys.stdin.readline().rstrip('\n').split('\t')
    iu, it, iq = h.index('observation_uuid'), h.index('taxon_id'), h.index('quality_grade')
    for line in sys.stdin:
        p = line.rstrip('\n').split('\t')
        if len(p) <= iq or p[iq] != 'research' or not (code := tid2code.get(p[it])): continue
        seen[code] += 1
        if len(keep[code]) < CAP: keep[code].append(p[iu])
        elif (j := random.randrange(seen[code])) < CAP: keep[code][j] = p[iu]
    json.dump({u: c for c, us in keep.items() for u in us}, open(out_path, 'w'))
    print('species:', len(keep), 'observations kept:', sum(map(len, keep.values())))

def photos(obs2code_path, species_path, out_path):
    obs2code = json.load(open(obs2code_path))
    guide = {m.group(1) for s in json.load(open(species_path))
             if (m := re.search(r'/photos/(\d+)/', s.get('thumbnailURL') or ''))}
    h = sys.stdin.readline().rstrip('\n').split('\t')
    ip, io, ie, il, ipos = (h.index(k) for k in ('photo_id', 'observation_uuid', 'extension', 'license', 'position'))
    n = 0
    with open(out_path, 'w') as out:
        for line in sys.stdin:
            p = line.rstrip('\n').split('\t')
            if len(p) <= ipos or p[ipos] != '0' or p[ip] in guide or not (code := obs2code.get(p[io])): continue
            out.write(f'{code}\t{p[ip]}\t{p[ie]}\t{p[il]}\n'); n += 1
    print('photos:', n)

{'observations': observations, 'photos': photos}[sys.argv[1]](*sys.argv[2:])
