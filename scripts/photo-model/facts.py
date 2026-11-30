# Species-page facts from iNaturalist data and the photo model.
#   python facts.py whenwhere_counts.json head.npz features.npz taxonomy_AU.json facts_AU.json
# -> { code: { similar: [codes], months: [12 shares, 0-100], zones: [zone ids], n } }
#  - similar: the birds the photo identifier most confuses with this one (either way)
#  - months / zones: when and where it is recorded in Australia (whenwhere.py);
#    only with at least 60 observations, zones holding 15% or more of them.
import json, sys, numpy as np
from whenwhere import ZONES
WW, HEAD, FEATS, TAX, OUT = sys.argv[1:6]
SCALE = 0.02352848
ww = json.load(open(WW)); H = np.load(HEAD); F = np.load(FEATS)
codes = [str(c) for c in H['codes']]; y = F['y']; K = len(codes)
M = np.zeros((K, K), np.float32)
for s in range(0, len(y), 20000):
    Z = F['X'][s:s + 20000, 0].astype(np.float32) * SCALE @ H['W'] + H['b']
    Z -= Z.max(1, keepdims=True); P = np.exp(Z); P /= P.sum(1, keepdims=True)
    np.add.at(M, y[s:s + 20000], P)
M /= np.maximum(np.bincount(y, minlength=K), 1)[:, None]
S = (M + M.T) / 2; np.fill_diagonal(S, 0)

facts = {}
for s in json.load(open(TAX)):
    c = s['ebirdCode']; f = {}
    if c in codes:
        k = codes.index(c); top = [j for j in np.argsort(-S[k])[:3] if S[k, j] >= 0.02]
        if top: f['similar'] = [codes[j] for j in top]
    w = ww.get(c)
    if w:
        n = sum(w['zones'].values())
        if n >= 60:
            peak = max(w['months']) or 1
            f['months'] = [round(100 * m / peak) for m in w['months']]
            f['zones'] = [z for z in sorted(ZONES, key=lambda z: -w['zones'].get(z, 0)) if w['zones'].get(z, 0) >= 0.15 * n]
            f['n'] = n
    if f: facts[c] = f
json.dump(facts, open(OUT, 'w'), separators=(',', ':'))
print(len(facts), 'species;', sum('similar' in f for f in facts.values()), 'with look-alikes;', sum('months' in f for f in facts.values()), 'with when/where')
