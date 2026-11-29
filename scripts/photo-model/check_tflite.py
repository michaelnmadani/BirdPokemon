# Run a built model on photos the way the app does (centre square, 224 px) and
# compare with the float head on the same features.  check_tflite.py MODEL HEAD.npz FEATURES.npz
import sys, numpy as np
from PIL import Image
from ai_edge_litert.interpreter import Interpreter
MODEL, HEAD, FEATS = sys.argv[1:4]
it = Interpreter(model_path=MODEL); it.allocate_tensors()
i = it.get_input_details()[0]; o = it.get_output_details()[0]
print('input', i['shape'], i['dtype'].__name__, 'output', o['shape'], o['dtype'].__name__, o['quantization'])
H = np.load(HEAD); E = np.load(FEATS)
agree = top3 = 0; n = min(len(E['paths']), 200); maxdiff = 0
for k in range(n):
    im = Image.open(str(E['paths'][k])).convert('RGB'); w, h = im.size; s = min(w, h)
    a = im.crop(((w - s) // 2, (h - s) // 2, (w + s) // 2, (h + s) // 2)).resize((224, 224), Image.BILINEAR)
    it.set_tensor(i['index'], np.asarray(a, np.uint8)[None]); it.invoke()
    q = it.get_tensor(o['index'])[0].astype(np.float32) / 256
    z = E['X'][k, 0].astype(np.float32) * 0.02352848 @ H['W'] + H['b']; p = np.exp(z - z.max()); p /= p.sum()
    agree += int(np.argmax(q) == np.argmax(p)); top3 += int(np.argmax(p) in np.argsort(-q)[:3]); maxdiff = max(maxdiff, np.abs(q - p).max())
print(f'top-1 agreement {agree}/{n}, float top-1 within quantized top-3 {top3}/{n}, max prob difference {maxdiff:.3f}')
