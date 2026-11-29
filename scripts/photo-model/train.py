# Train a softmax layer for the field-guide species on the bird model's pooled
# 1280-d features, and test it.
#   train.py features.npz guide_features.npz photos.tsv head.npz
# Holds out 10% of each species' photos for testing (the test uses only the
# centre view, which is what the app sees), then tests on the field guide's
# own photos, which training never sees. Writes head.npz and head.json (scores).
import sys, json, numpy as np
from pathlib import Path
SCALE = 0.02352848  # the pooled layer's uint8 scale
# Catalog entries that are the same bird as another entry (for scoring only).
SAME_BIRD = {'whibros1': 'wbrsw1', 'cargra2': 'cargra1', 'litshr1': 'littern1'}
rng = np.random.default_rng(0)
F = np.load(sys.argv[1]); E = np.load(sys.argv[2]); PHOTOS = sys.argv[3]; OUT = sys.argv[4]
X, y, codes = F['X'], F['y'].astype(np.int64), list(F['codes'])
# Leave out "no derivatives" photos, to be safe.
nd = {r.split('\t')[1] for r in open(PHOTOS) if '-ND' in r.split('\t')[3]}
keep = np.array([Path(str(p)).stem not in nd for p in F['paths']])
X, y = X[keep], y[keep]; print('left out', (~keep).sum(), 'no-derivatives photos')
K = len(codes); N = len(y)

test = np.zeros(N, bool)
for c in range(K):
    idx = np.flatnonzero(y == c); rng.shuffle(idx)
    test[idx[:max(1, len(idx) // 10)] if len(idx) > 1 else []] = True
tr, te = np.flatnonzero(~test), np.flatnonzero(test)
print('species', K, 'train photos', len(tr), 'test photos', len(te))

Xtr = (X[tr].reshape(-1, 1280).astype(np.float32) * SCALE); ytr = np.repeat(y[tr], 3)
mu = Xtr.mean(0); sd = Xtr.std(0) + 1e-3
# Balance species: weight each photo by 1/sqrt(count) so rare birds still count.
cnt = np.bincount(ytr, minlength=K).astype(np.float32)
w_cls = 1 / np.sqrt(np.maximum(cnt, 1)); w_cls *= len(ytr) / (w_cls[ytr].sum())
log_prior = np.log(np.maximum(cnt, 1) / cnt.sum())

def norm(a): return (a - mu) / sd

def train(Xn, yv, epochs=40, lr=2e-3, wd=1e-4, bs=1024):
    W = np.zeros((1280, K), np.float32); b = np.zeros(K, np.float32)
    m = [np.zeros_like(W), np.zeros_like(b)]; v = [np.zeros_like(W), np.zeros_like(b)]; t = 0
    n = len(yv)
    for ep in range(epochs):
        perm = rng.permutation(n); a = lr * 0.5 * (1 + np.cos(np.pi * ep / epochs)); loss = 0
        for k in range(0, n, bs):
            j = perm[k:k + bs]; xb = Xn[j]; yb = yv[j]; wb = w_cls[yb]
            z = xb @ W + b; z -= z.max(1, keepdims=True); p = np.exp(z); p /= p.sum(1, keepdims=True)
            loss += -(wb * np.log(p[np.arange(len(j)), yb] + 1e-9)).sum()
            p[np.arange(len(j)), yb] -= 1; p *= wb[:, None] / len(j)
            gW = xb.T @ p + wd * W; gb = p.sum(0); t += 1
            for q, g, P in ((0, gW, W), (1, gb, b)):
                m[q] = 0.9 * m[q] + 0.1 * g; v[q] = 0.999 * v[q] + 0.001 * g * g
                P -= a * (m[q] / (1 - 0.9 ** t)) / (np.sqrt(v[q] / (1 - 0.999 ** t)) + 1e-8)
        print(f'epoch {ep + 1} loss {loss / n:.3f}', flush=True)
    return W, b

def probs(Xc, W, b):
    z = norm(Xc) @ W + b; z -= z.max(1, keepdims=True); p = np.exp(z); return p / p.sum(1, keepdims=True)

def report(name, P, yt):
    top = np.argsort(-P, 1)[:, :3]; ok = yt >= 0
    t1 = (top[:, 0] == yt)[ok].mean(); t3 = (top == yt[:, None]).any(1)[ok].mean()
    # The app's rules: show up to 3 with p >= 0.05; "unsure" unless the best is >= 0.5.
    best = P.max(1); conf = best >= 0.5
    right_conf = ((top[:, 0] == yt) & conf)[ok].mean(); wrong_conf = ((top[:, 0] != yt) & conf)[ok].mean()
    shown = (top == yt[:, None]) & (np.take_along_axis(P, top, 1) >= 0.05)
    print(f'{name}: n={ok.sum()} top1 {t1:.1%} top3 {t3:.1%} | confident-right {right_conf:.1%} '
          f'confident-wrong {wrong_conf:.1%} | right bird among suggestions {shown.any(1)[ok].mean():.1%}')
    for th in (0.3, 0.5, 0.7, 0.85):
        sel = (best >= th) & ok
        print(f'   best >= {th}: {sel.sum() / ok.sum():.1%} of photos, right {(top[:, 0] == yt)[sel].mean():.1%}')
    return dict(n=int(ok.sum()), top1=float(t1), top3=float(t3), confident_right=float(right_conf),
                confident_wrong=float(wrong_conf), in_suggestions=float(shown.any(1)[ok].mean()))

W, b = train(norm(Xtr), ytr)
Xte = X[te, 0].astype(np.float32) * SCALE; yte = y[te]
res = {'heldout': report('held-out iNat photos', probs(Xte, W, b), yte)}

# Field-guide photos (never trained on). Species with no training photos count as misses.
ecodes = [SAME_BIRD.get(c, c) for c in E['codes']]
ey = np.array([codes.index(ecodes[c]) if ecodes[c] in codes else -2 for c in E['y']])
Pe = probs(E['X'][:, 0].astype(np.float32) * SCALE, W, b)
r = report('field-guide photos', Pe, np.where(ey >= 0, ey, -1))
r['all496_top1'] = float((np.argmax(Pe, 1) == ey).sum() / len(ey)); print('field-guide top1 over all', len(ey), f"{r['all496_top1']:.1%}")
res['fieldguide'] = r

# Fold the normalisation into the layer so it reads the raw pooled features.
Wf = W / sd[:, None]; bf = b - mu / sd @ W
np.savez(OUT, W=Wf.astype(np.float32), b=bf.astype(np.float32), codes=np.array(codes), log_prior=log_prior)
json.dump(res, open(OUT.replace('.npz', '.json'), 'w'), indent=1)
print('saved', OUT)
