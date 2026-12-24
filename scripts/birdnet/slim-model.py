"""Cuts a BirdNET model down to the birds in australian-birds.txt.

The model's last layer has a row per class; the other rows are dropped, which
leaves the scores of the birds that are kept exactly as they were. Outputs after
the first are dropped too, and an input size left open is fixed.

  slim-model.py <schema.py> <model.tflite> <its labels> <birds.txt> <out.tflite> [<out-float32.tflite.gz>]

The float32 copy is for browsers: a model with 16-bit weights is unpacked there
into several 32-bit copies, which takes four times the memory.
"""
import gzip, importlib.util, sys
import flatbuffers
import numpy as np

schema_file, source, labels, birds, out, *full = sys.argv[1:]
spec = importlib.util.spec_from_file_location("schema", schema_file)
T = importlib.util.module_from_spec(spec)
spec.loader.exec_module(T)
WINDOW = 96000  # 3 seconds at 32 kHz

with open(labels, encoding="utf-8") as f:
    sep = "," if labels.endswith(".csv") else "\t"
    ids = [line.split(sep)[1 if sep == "," else 0] for line in f]
    ids = ids[1:] if sep == "," else ids
with open(birds, encoding="utf-8") as f:
    keep = [ids.index(line.split("\t")[0]) for line in f]

model = T.ModelT.InitFromObj(T.Model.GetRootAs(open(source, "rb").read(), 0))
graph = model.subgraphs[0]
FLOATS = {T.TensorType.FLOAT16: np.float16, T.TensorType.FLOAT32: np.float32}


class Buffer(T.BufferT):
    """The format wants weights to start at a multiple of 16 bytes; flatbuffers' own writer doesn't see to it."""

    def Pack(self, builder):
        if self.data is not None and len(self.data):
            data = np.asarray(self.data, np.uint8)
            builder.StartVector(1, len(data), 16)
            builder.head = builder.Head() - len(data)
            builder.Bytes[builder.Head():builder.Head() + len(data)] = data.tobytes()
            start = builder.EndVector()
        T.BufferStart(builder)
        if self.data is not None and len(self.data):
            T.BufferAddData(builder, start)
        return T.BufferEnd(builder)


def add_buffer(array):
    buffer = T.BufferT()
    buffer.data = np.frombuffer(array.tobytes(), np.uint8)
    model.buffers.append(buffer)
    return len(model.buffers) - 1


def has_data(tensor):
    data = model.buffers[tensor.buffer].data
    return data is not None and len(data) > 0


def save(path, description):
    """Writes the model without the tensors and buffers nothing uses any more."""
    used = {int(i) for op in graph.operators for i in [*op.inputs, *op.outputs]} | {int(i) for i in [*graph.inputs, *graph.outputs]}
    order = [i for i in range(len(graph.tensors)) if i in used]
    new = {old: i for i, old in enumerate(order)} | {-1: -1}
    renumber = lambda indexes: np.array([new[int(i)] for i in indexes], np.int32)
    graph.tensors = [graph.tensors[i] for i in order]
    for op in graph.operators:
        op.inputs, op.outputs = renumber(op.inputs), renumber(op.outputs)
    graph.inputs, graph.outputs = renumber(graph.inputs), renumber(graph.outputs)
    buffers, moved = [Buffer()], {}
    for i, tensor in enumerate(graph.tensors):
        tensor.name = f"t{i}"
        if not has_data(tensor):
            tensor.buffer = 0
            continue
        if tensor.buffer not in moved:
            moved[tensor.buffer] = len(buffers)
            buffers.append(Buffer(model.buffers[tensor.buffer].data))
        tensor.buffer = moved[tensor.buffer]
    model.buffers = buffers
    model.signatureDefs = model.metadata = model.metadataBuffer = None
    model.description = description
    builder = flatbuffers.Builder(1 << 20)
    builder.Finish(model.Pack(builder), b"TFL3")
    if path.endswith(".gz"):
        with open(path, "wb") as f, gzip.GzipFile("", "wb", 6, f, mtime=0) as z:
            z.write(bytes(builder.Output()))
    else:
        with open(path, "wb") as f:
            f.write(builder.Output())


for tensor in graph.tensors:
    shape = [int(n) for n in tensor.shape] if tensor.shape is not None else []
    if len(ids) not in shape:
        continue
    tensor.shape = np.array(shape, np.int32)
    if tensor.shapeSignature is not None:
        tensor.shapeSignature = np.array(tensor.shapeSignature, np.int32)
    axis = shape.index(len(ids))
    if has_data(tensor):
        weights = np.asarray(model.buffers[tensor.buffer].data).view(FLOATS[tensor.type]).reshape(shape)
        tensor.buffer = add_buffer(np.take(weights, keep, axis))
    tensor.shape[axis] = len(keep)
    if tensor.shapeSignature is not None:
        tensor.shapeSignature[axis] = len(keep)
sound = graph.tensors[graph.inputs[0]]
if sound.shapeSignature is not None and sound.shapeSignature[-1] == -1:
    sound.shape, sound.shapeSignature = np.array([1, WINDOW], np.int32), None
graph.outputs = graph.outputs[:1]

# Drop the steps that only led to the other outputs.
wanted, steps = {int(graph.outputs[0])}, []
for op in reversed(graph.operators):
    if wanted & {int(i) for i in op.outputs}:
        wanted |= {int(i) for i in op.inputs}
        steps.append(op)
graph.operators = steps[::-1]

NOTE = "BirdNET, Copyright (c) 2026 The BirdNET Team, Apache-2.0. Modified: cut down to birds found in Australia"
save(out, NOTE + ".")

if full:
    steps = []
    for op in graph.operators:
        code = model.operatorCodes[op.opcodeIndex]
        weights = graph.tensors[op.inputs[0]]
        if max(code.builtinCode, code.deprecatedBuiltinCode) == T.BuiltinOperator.DEQUANTIZE and has_data(weights):
            half = np.asarray(model.buffers[weights.buffer].data).view(np.float16)
            graph.tensors[op.outputs[0]].buffer = add_buffer(half.astype(np.float32))
        else:
            steps.append(op)
    graph.operators = steps
    save(full[0], NOTE + ", 32-bit weights.")
