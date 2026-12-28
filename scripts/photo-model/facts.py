# Species-page facts from iNaturalist data and the photo model.
#   python facts.py whenwhere_counts.json head.npz features.npz taxonomy_AU.json facts_AU.json
#   python facts.py - head.npz features.npz taxonomy_AU.json facts_AU.json   (after retraining
#     alone: the when and where already in facts_AU.json is kept, and so are a bird's
#     look-alikes as candidates beside the new model's, as pairs near the 2% line
#     come and go between trainings; the three it confuses most now are listed)
# -> { code: { similar: [codes], months: [12 shares, 0-100], zones: [zone ids], n } }
#  - similar: the birds the photo identifier most confuses with this one (either way)
#  - months / zones: when and where it is recorded in Australia (whenwhere.py);
#    zones with at least 60 observations (those holding 15% or more of them),
#    months with at least 300.
#    Months are divided by how many birds of any kind are recorded that month,
#    so they show the bird's season rather than when people go birdwatching.
import json, sys, numpy as np
from whenwhere import ZONES
WW, HEAD, FEATS, TAX, OUT = sys.argv[1:6]
SCALE = 0.02352848
kept = json.load(open(OUT)) if WW == '-' else None
ww = {} if kept is not None else json.load(open(WW)); H = np.load(HEAD); F = np.load(FEATS)
codes = [str(c) for c in H['codes']]; y = F['y']; K = len(codes)
M = np.zeros((K, K), np.float32)
for s in range(0, len(y), 20000):
    Z = F['X'][s:s + 20000, 0].astype(np.float32) * SCALE @ H['W'] + H['b']
    Z -= Z.max(1, keepdims=True); P = np.exp(Z); P /= P.sum(1, keepdims=True)
    np.add.at(M, y[s:s + 20000], P)
M /= np.maximum(np.bincount(y, minlength=K), 1)[:, None]
S = (M + M.T) / 2; np.fill_diagonal(S, 0)

if ww: effort = np.sum([w['months'] for w in ww.values()], axis=0).astype(float); effort /= effort.mean()

facts = {}
for s in json.load(open(TAX)):
    c = s['ebirdCode']; f = {}
    if c in codes:
        k = codes.index(c); before = {codes.index(x) for x in (kept or {}).get(c, {}).get('similar', []) if x in codes}
        top = [j for j in np.argsort(-S[k]) if S[k, j] >= 0.02 or j in before][:3]
        if top: f['similar'] = [codes[j] for j in top]
    if kept is not None: f.update({k: v for k, v in kept.get(c, {}).items() if k != 'similar'})
    w = ww.get(c)
    if w:
        n = sum(w['zones'].values())
        if n >= 60:
            if n >= 300:  # fewer sightings make a noisy calendar
                share = np.array(w['months']) / effort; peak = share.max() or 1
                f['months'] = [int(round(100 * m / peak)) for m in share]
            f['zones'] = [z for z in sorted(ZONES, key=lambda z: -w['zones'].get(z, 0)) if w['zones'].get(z, 0) >= 0.15 * n]
            f['n'] = n
    if f: facts[c] = f
json.dump(facts, open(OUT, 'w'), separators=(',', ':'))
print(len(facts), 'species;', sum('similar' in f for f in facts.values()), 'with look-alikes;', sum('months' in f for f in facts.values()), 'with when/where')
