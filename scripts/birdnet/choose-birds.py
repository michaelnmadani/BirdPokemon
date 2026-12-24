"""Writes australian-birds.txt: the BirdNET classes the apps keep.

That is every bird in the Australian field guide, plus any other that BirdNET's
place model expects (a chance of 10% or more, its suggested threshold) at some
time of year anywhere in Australia, its islands or just offshore. Only needed
when the field guide or BirdNET changes; needs `pip install ai-edge-litert`.

  choose-birds.py <BirdNET labels.csv> <geomodel.tflite> <geomodel labels.txt> <taxonomy_AU.json>
"""
import csv, json, pathlib, re, sys
import numpy as np
from ai_edge_litert.interpreter import Interpreter

labels, geomodel, places, taxonomy = sys.argv[1:]
# BirdNET's name for a field-guide bird where both of its names differ; the
# same list as RENAMED in web/src/js/soundid-core.js.
core = pathlib.Path(__file__).parents[2] / "web/src/js/soundid-core.js"
renamed = dict(re.findall(r"^  '([a-z ]+)': '([a-z ]+)',", core.read_text(encoding="utf-8"), re.M))
plain = lambda name: re.sub(r"[^a-z]", "", name.lower())
guide = json.load(open(taxonomy, encoding="utf-8"))
known = {plain(s["commonName"]) for s in guide} | {s["scientificName"].lower() for s in guide}
place = {line.split("\t")[0]: i for i, line in enumerate(open(places, encoding="utf-8"))}

spots = [(lat, lon) for lat in np.arange(-44, -9, 1.0) for lon in np.arange(112, 155, 1.0)]
spots += [(-29.0, 167.9), (-31.5, 159.1), (-54.6, 158.9), (-10.5, 105.6), (-12.2, 96.8)]  # Norfolk, Lord Howe, Macquarie, Christmas, Cocos
net = Interpreter(geomodel)
net.allocate_tensors()
best = np.zeros(net.get_output_details()[0]["shape"][-1], np.float32)
for lat, lon in spots:
    for week in range(2, 49, 4):
        net.set_tensor(net.get_input_details()[0]["index"], np.array([[lat, lon, week]], np.float32))
        net.invoke()
        best = np.maximum(best, net.get_tensor(net.get_output_details()[0]["index"])[0])

out = pathlib.Path(__file__).with_name("australian-birds.txt")
count = 0
with open(out, "w", encoding="utf-8", newline="\n") as f:
    for row in csv.DictReader(open(labels, encoding="utf-8", newline="")):
        if row["taxon_group"] != "Aves" or row["birdnet_id"] not in place:
            continue
        sci = row["scientific_name"].lower()
        in_guide = plain(row["common_name"]) in known or sci in known or renamed.get(sci) in known
        if in_guide or best[place[row["birdnet_id"]]] >= 0.1:
            f.write(f'{row["birdnet_id"]}\t{row["scientific_name"]}\t{row["common_name"]}\n')
            count += 1
print(count, "birds")
