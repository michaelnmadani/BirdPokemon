# How rare each field-guide species is, from how often it is recorded.
#   python rarity.py counts.json taxonomy_AU.json rarity_AU.json
# counts.json: { ebirdCode: research-grade iNaturalist observations in the
# region } (count them with aucount.py). Tiers go by rank, so they don't
# depend on how many people use iNaturalist: the most recorded 30% are common
# (1), the next 35% uncommon (2), the next 25% rare (3), and the rest, plus
# anything never recorded, very rare (4). Also lists the 30 commonest species.
import json, sys
counts = json.load(open(sys.argv[1])); species = json.load(open(sys.argv[2]))
codes = [s['ebirdCode'] for s in species]
ranked = sorted(codes, key=lambda c: -counts.get(c, 0))
n = len(ranked); tiers = {}
for i, c in enumerate(ranked):
    share = i / n
    tiers[c] = 4 if counts.get(c, 0) == 0 or share >= 0.90 else 3 if share >= 0.65 else 2 if share >= 0.30 else 1
json.dump({'source': 'iNaturalist open data: research-grade observations', 'tiers': dict(sorted(tiers.items())), 'common': ranked[:30]},
          open(sys.argv[3], 'w'), separators=(',', ':'))
print({t: sum(1 for v in tiers.values() if v == t) for t in (1, 2, 3, 4)})
