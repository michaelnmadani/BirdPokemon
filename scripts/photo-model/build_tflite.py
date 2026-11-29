# Swap the bird model's final layer (965 world species) for the trained
# Australian head, keeping the rest of the network as is.
#   build_tflite.py BASE.tflite HEAD.npz FEATURES.npz TAXONOMY.json OUT.tflite OUT_labels.txt
import sys, json, numpy as np
from ai_edge_litert import schema_py_generated as s
import flatbuffers
BASE, HEAD, FEATS, TAX, OUT, LABELS = sys.argv[1:7]
S_IN = 0.02352848
FEAT, WEIGHTS, BIAS, LOGITS, PROBS = 168, 169, 18, 170, 171

m = s.ModelT.InitFromPackedBuf(open(BASE, 'rb').read(), 0)
g = m.subgraphs[0]
H = np.load(HEAD); W = H['W'].T.astype(np.float64); b = H['b'].astype(np.float64); codes = list(H['codes'])
K = len(codes)

# Weights: one uint8 scale for the layer (as the original), clipped at the
# 0.01%/99.99% points so a few outliers don't cost everyone resolution.
lo, hi = min(np.quantile(W, 1e-4), 0.0), max(np.quantile(W, 1 - 1e-4), 0.0)
s_w = (hi - lo) / 255; zp_w = int(np.clip(round(-lo / s_w), 0, 255))
Wq = np.clip(np.round(W / s_w) + zp_w, 0, 255).astype(np.uint8)
bq = np.round(b / (S_IN * s_w)).astype(np.int32)

# Logit range from the training features (what the quantized layer will see).
F = np.load(FEATS)['X'][:, 0].astype(np.float64) * S_IN
L = F @ ((Wq.astype(np.float64) - zp_w) * s_w).T + bq * (S_IN * s_w)
l_lo, l_hi = np.quantile(L, 1e-4), L.max() + 1.0
s_l = (l_hi - l_lo) / 255; zp_l = int(np.clip(round(-l_lo / s_l), 0, 255))
print(f'K={K} weights scale {s_w:.6g} zp {zp_w} | logits [{l_lo:.2f}, {l_hi:.2f}] scale {s_l:.6g} zp {zp_l}')

def set_q(t, scale, zp):
    q = g.tensors[t].quantization; q.scale = np.array([scale], np.float32); q.zeroPoint = np.array([zp], np.int64)

g.tensors[WEIGHTS].shape = np.array([K, 1280], np.int32); set_q(WEIGHTS, s_w, zp_w)
m.buffers[g.tensors[WEIGHTS].buffer].data = np.frombuffer(Wq.tobytes(), np.uint8)
g.tensors[BIAS].shape = np.array([K], np.int32); set_q(BIAS, S_IN * s_w, 0)
m.buffers[g.tensors[BIAS].buffer].data = np.frombuffer(bq.tobytes(), np.uint8)
g.tensors[LOGITS].shape = np.array([1, K], np.int32); set_q(LOGITS, s_l, zp_l)
g.tensors[PROBS].shape = np.array([1, K], np.int32)
g.tensors[WEIGHTS].name = b'Logits/weights_au'; g.tensors[BIAS].name = b'Logits/biases_au'

# Drop the old metadata (it describes the 965 world labels); keep the runtime version.
old = [md for md in m.metadata if md.name == b'TFLITE_METADATA']
m.metadata = [md for md in m.metadata if md.name != b'TFLITE_METADATA']
for md in old: m.buffers[md.buffer].data = None
m.description = b'MobileNet V2 iNat birds (Google, Apache-2.0) with an Australian 500-species head.'

bld = flatbuffers.Builder(len(Wq.tobytes()) + 4_000_000)
bld.Finish(m.Pack(bld), file_identifier=b'TFL3')
open(OUT, 'wb').write(bld.Output())

tax = json.load(open(TAX)); sp = tax if isinstance(tax, list) else tax['species']
by = {x['ebirdCode']: x for x in sp}
open(LABELS, 'w').write(''.join(f"{by[c]['scientificName']} ({by[c]['commonName']})\n" for c in codes))
print('wrote', OUT, 'and', LABELS)
