# How rare each field-guide species is, from how often it is recorded.
#   python rarity.py au_counts.json world_counts.json taxonomy_AU.json rarity_AU.json
# au_counts.json: { ebirdCode: research-grade iNaturalist observations inside
# Australia } (aucount.py). world_counts.json: the same worldwide.
#
# Tiers go by rank, so they don't depend on how many people use iNaturalist:
# the most recorded 30% are common (1), the next 35% uncommon (2), the next 25%
# rare (3) and the rest very rare (4). Species with no reliable Australian
# count get no tier rather than a wrong "very rare": none recorded at all, or
# almost none while common worldwide — usually a bird iNaturalist files under
# a different species in Australia, which then belongs in AUSTRALIAN in taxa.py.
# VERY_RARE are the exception, checked by hand: iNaturalist files them under
# the same species and has no sighting in Australia, or one, so "very rare" is
# right. They go last, without moving anyone else's tier.
# Also lists every ranked species, commonest first (`order`), which the app
# uses to show the birds people are most likely to see first; `common` is the
# first 30 of it.
import json, sys
VERY_RARE = ['nitpar1', 'bufbbq1', 'tawpip1', 'whtgra1']  # Night Parrot, Buff-breasted Buttonquail, Tawny Pipit, White-throated Grasswren
au = json.load(open(sys.argv[1])); world = json.load(open(sys.argv[2])); species = json.load(open(sys.argv[3]))
codes = [s['ebirdCode'] for s in species]
known = [c for c in codes if au.get(c, 0) > 0 and not (au[c] < 10 and world.get(c, 0) > 1500)]
ranked = sorted(known, key=lambda c: -au[c])
n = len(ranked); tiers = {}
for i, c in enumerate(ranked):
    share = i / n
    tiers[c] = 4 if share >= 0.90 else 3 if share >= 0.65 else 2 if share >= 0.30 else 1
for c in VERY_RARE:
    if c in codes and c not in tiers: tiers[c] = 4; ranked.append(c)
json.dump({'source': 'iNaturalist open data: research-grade observations in Australia', 'tiers': dict(sorted(tiers.items())), 'common': ranked[:30], 'order': ranked},
          open(sys.argv[4], 'w'), separators=(',', ':'))
print({t: sum(1 for v in tiers.values() if v == t) for t in (1, 2, 3, 4)}, 'no tier:', len(codes) - len(ranked))
