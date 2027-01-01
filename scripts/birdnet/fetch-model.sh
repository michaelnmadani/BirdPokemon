#!/usr/bin/env bash
# Download the BirdNET+ V3.0 sound-identification models and cut them down to
# Australia's birds, into models/birdnet/.
#
# BirdNET (the BirdNET Team: Cornell Lab of Ornithology and Chemnitz University
# of Technology) - models and labels licensed Apache-2.0. The files are too big
# for git, so builds make them: the originals come from the BirdNET team's own
# releases (Zenodo and GitHub), slim-model.py keeps the birds listed in
# australian-birds.txt, and everything is checked against known SHA-256 hashes.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/../../models/birdnet"
SOUND_RELEASE="https://zenodo.org/records/24362980/files"
PLACES_RELEASE="https://github.com/birdnet-team/geomodel/releases/download/v4.0"

MODEL="BirdNET_V3.0_Australia.tflite"                      # for the iPhone app
MODEL_SHA="6f3b3fa6cde9d79a7a71c0839bdf7125c0719e3ef62dfa865a9e715ac78aa9f1"
WEB_MODEL="BirdNET_V3.0_Australia_float32.tflite.gz"       # the same with 32-bit weights, for browsers
WEB_MODEL_SHA="c67684b34facb7d1216fba7fb77e74dc8098362a076d93198ac470cf672caf0f" # once unpacked
PLACES="BirdNET_Geomodel_V4.0_Australia.tflite"            # how likely each bird is at a latitude, longitude and week
PLACES_SHA="3562e0967f469f587db4fbd4b4469ccc3c5b2b7151972735301501510bbba4c2"
LABELS="australian-birds.txt"

sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi | cut -d' ' -f1
}

verify() { # file expected-sha
  [[ -f "$1" && "$(sha256 "$1")" == "$2" ]]
}

ready() {
  verify "$OUT/$MODEL" "$MODEL_SHA" && verify "$OUT/$PLACES" "$PLACES_SHA" \
    && [[ -f "$OUT/$WEB_MODEL" && "$(gzip -dc "$OUT/$WEB_MODEL" | sha256)" == "$WEB_MODEL_SHA" ]]
}

mkdir -p "$OUT"
if ! ready; then
  TMP="$(mktemp -d)"
  trap 'rc=$?; rm -rf "$TMP"; exit $rc' EXIT
  fetch() { # url file expected-sha
    echo "Downloading $2..."
    curl -fsSL --retry 6 --retry-delay 20 --retry-all-errors "$1" -o "$TMP/$2"
    verify "$TMP/$2" "$3" || { echo "Checksum mismatch for $2" >&2; exit 1; }
  }
  fetch "$SOUND_RELEASE/BirdNET+_V3.0_Global_12K_FP16_pruned.tflite?download=1" sound.tflite \
    26eaf4c1fabfed48dfb849e460ae67a3856af5b82c989e55c806d479c3a771ba
  fetch "$SOUND_RELEASE/BirdNET+_V3.0_Global_12K_Labels.csv?download=1" sound.csv \
    88d976477fac81127ac8ac4c215c37749d0a6537944112ea606d321317cb7640
  fetch "$PLACES_RELEASE/BirdNET+_Geomodel_V4.0_Global_17K_FP16.tflite" places.tflite \
    ffdeb492b040a4e0120d8057876a5b32416a55f673e921dc63df859c79c88210
  fetch "$PLACES_RELEASE/BirdNET+_Geomodel_V4.0_Global_17K_Labels.txt" places.txt \
    d29ac5169565bc26c89ec406bc969937622f0e41500ef9a40b959a1ec5e83615

  # Reading and writing model files needs flatbuffers, numpy and the format's
  # description, a Python file inside Google's LiteRT package (any platform's).
  python3 -m venv "$TMP/venv"
  export PIP_DISABLE_PIP_VERSION_CHECK=1
  "$TMP/venv/bin/pip" install --quiet --only-binary :all: flatbuffers==25.12.19 numpy
  "$TMP/venv/bin/pip" download --quiet --no-deps --only-binary :all: --platform manylinux_2_27_x86_64 --python-version 3.12 \
    ai-edge-litert==2.4.1 -d "$TMP"
  verify "$TMP"/ai_edge_litert-*.whl 45c2ca46719a26dd4ead7910362053567c29ad86ec4152efcb97eb066477a1bc || { echo "Checksum mismatch for ai-edge-litert" >&2; exit 1; }
  unzip -q -j "$TMP"/ai_edge_litert-*.whl ai_edge_litert/schema_py_generated.py -d "$TMP"

  echo "Keeping Australia's birds..."
  slim() { "$TMP/venv/bin/python" -I "$HERE/slim-model.py" "$TMP/schema_py_generated.py" "$@"; }
  slim "$TMP/sound.tflite" "$TMP/sound.csv" "$HERE/$LABELS" "$TMP/$MODEL" "$TMP/$WEB_MODEL"
  slim "$TMP/places.tflite" "$TMP/places.txt" "$HERE/$LABELS" "$TMP/$PLACES"
  mv "$TMP/$MODEL" "$TMP/$WEB_MODEL" "$TMP/$PLACES" "$OUT/"
  ready || { echo "Checksum mismatch for the models made" >&2; exit 1; }
fi
cp "$HERE/$LABELS" "$HERE/LICENSE-BirdNET.txt" "$OUT/"
echo "BirdNET files ready in models/birdnet/"
