# 1280-d features from the bird model's pooled layer (tensor 168), for 3 views
# per photo: the centre crop as the app takes it, its mirror image, and a
# tighter centre crop.  features.py MODEL.tflite img/ features.npz
import sys, os, numpy as np, multiprocessing as mp
from pathlib import Path
from PIL import Image
MODEL, IMG, OUT = sys.argv[1:4]
def views(im):
    w, h = im.size; s = min(w, h)
    c = im.crop(((w - s) // 2, (h - s) // 2, (w + s) // 2, (h + s) // 2))
    t = int(s * 0.75); tight = im.crop(((w - t) // 2, (h - t) // 2, (w + t) // 2, (h + t) // 2))
    a = c.resize((224, 224), Image.BILINEAR)
    return [a, a.transpose(Image.FLIP_LEFT_RIGHT), tight.resize((224, 224), Image.BILINEAR)]
def work(paths):
    from ai_edge_litert.interpreter import Interpreter
    it = Interpreter(model_path=MODEL, experimental_preserve_all_tensors=True, num_threads=1); it.allocate_tensors()
    i = it.get_input_details()[0]['index']; out = []
    for p in paths:
        try: vs = views(Image.open(p).convert('RGB'))
        except Exception: out.append(None); continue
        f = []
        for v in vs:
            it.set_tensor(i, np.asarray(v, dtype=np.uint8)[None]); it.invoke()
            f.append(it.get_tensor(168).reshape(1280).copy())   # uint8, scale 0.0235
        out.append(np.stack(f))
    return out
if __name__ == '__main__':
    codes = sorted(d for d in os.listdir(IMG)); paths, labels = [], []
    for ci, c in enumerate(codes):
        for f in sorted(os.listdir(f"{IMG}/{c}")): paths.append(f"{IMG}/{c}/{f}"); labels.append(ci)
    chunks = [paths[k:k + 200] for k in range(0, len(paths), 200)]
    feats = []
    with mp.Pool(4) as pool:
        for n, r in enumerate(pool.imap(work, chunks)):
            feats.extend(r)
            if n % 50 == 0: print(n * 200, len(paths), flush=True)
    keep = [k for k, f in enumerate(feats) if f is not None]
    np.savez(OUT, X=np.stack([feats[k] for k in keep]), y=np.array([labels[k] for k in keep], dtype=np.int16), codes=np.array(codes), paths=np.array([paths[k] for k in keep]))
    print('features', len(keep))
