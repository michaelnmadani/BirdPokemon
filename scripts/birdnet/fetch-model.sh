#!/usr/bin/env bash
# Download the BirdNET+ V3.0 sound-identification models into models/birdnet/.
#
# BirdNET (the BirdNET Team: Cornell Lab of Ornithology and Chemnitz University
# of Technology) - models and labels licensed Apache-2.0. The files are too big
# for git, so builds fetch them from the BirdNET team's own releases (Zenodo
# and GitHub) and check them against known SHA-256 hashes.
#
#   scripts/birdnet/fetch-model.sh              # models + labels
#   scripts/birdnet/fetch-model.sh --example    # also BirdNET's example soundscape (for tests)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/../../models/birdnet"
SOUND_RELEASE="https://zenodo.org/records/24362980/files"
PLACES_RELEASE="https://github.com/birdnet-team/geomodel/releases/download/v4.0"

MODEL="BirdNET_V3.0.tflite"
MODEL_URL="$SOUND_RELEASE/BirdNET+_V3.0_Global_12K_FP16_pruned.tflite?download=1"
MODEL_SHA="26eaf4c1fabfed48dfb849e460ae67a3856af5b82c989e55c806d479c3a771ba"
# BirdNET's place-and-season model: how likely each species is at a latitude, longitude and week.
PLACES="BirdNET_Geomodel_V4.0.tflite"
PLACES_URL="$PLACES_RELEASE/BirdNET+_Geomodel_V4.0_Global_17K_FP16.tflite"
PLACES_SHA="ffdeb492b040a4e0120d8057876a5b32416a55f673e921dc63df859c79c88210"
# The two label lists (8 MB with every translation) are boiled down to one small one.
LABELS="BirdNET_V3.0_Labels.txt"
LABELS_SHA="835099dae0892f5328bce93380dfc9b58c1c47a9adb627acd4607bcb518eb738"
SOUND_LABELS_URL="$SOUND_RELEASE/BirdNET+_V3.0_Global_12K_Labels.csv?download=1"
SOUND_LABELS_SHA="88d976477fac81127ac8ac4c215c37749d0a6537944112ea606d321317cb7640"
PLACES_LABELS_URL="$PLACES_RELEASE/BirdNET+_Geomodel_V4.0_Global_17K_Labels.txt"
PLACES_LABELS_SHA="d29ac5169565bc26c89ec406bc969937622f0e41500ef9a40b959a1ec5e83615"
EXAMPLE_URL="https://raw.githubusercontent.com/birdnet-team/BirdNET-Analyzer/734cb1f908aca68b390dece2d72a6f2625d1a261/birdnet_analyzer/example/soundscape.wav"

sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

verify() { # file expected-sha
  [[ -f "$1" && "$(sha256 "$1")" == "$2" ]]
}

fetch() { # url file expected-sha
  verify "$2" "$3" && return
  echo "Downloading $(basename "$2")..."
  curl -fsSL --retry 4 --retry-all-errors "$1" -o "$2.part"
  verify "$2.part" "$3" || { echo "Checksum mismatch for $(basename "$2")" >&2; exit 1; }
  mv "$2.part" "$2"
}

mkdir -p "$OUT"
rm -f "$OUT"/BirdNET_GLOBAL_6K_V2.4_* # the previous version
fetch "$MODEL_URL" "$OUT/$MODEL" "$MODEL_SHA"
fetch "$PLACES_URL" "$OUT/$PLACES" "$PLACES_SHA"

if ! verify "$OUT/$LABELS" "$LABELS_SHA"; then
  TMP="$(mktemp -d)"
  trap 'rc=$?; rm -rf "$TMP"; exit $rc' EXIT
  fetch "$SOUND_LABELS_URL" "$TMP/sound.csv" "$SOUND_LABELS_SHA"
  fetch "$PLACES_LABELS_URL" "$TMP/places.txt" "$PLACES_LABELS_SHA"
  # One line per class of the sound model: scientific name, common name (empty
  # unless it's a bird), and its place in the place model's output (if any).
  python3 -I - "$TMP/sound.csv" "$TMP/places.txt" "$OUT/$LABELS" <<'PY'
import csv, sys
sound, places, out = sys.argv[1:]
with open(places, encoding="utf-8") as f:
    place = {line.split("\t")[0]: i for i, line in enumerate(f)}
with open(sound, encoding="utf-8", newline="") as f, open(out, "w", encoding="utf-8", newline="\n") as o:
    for i, row in enumerate(csv.DictReader(f)):
        assert int(row["ix"]) == i
        common = row["common_name"] if row["taxon_group"] == "Aves" else ""
        o.write(f'{row["scientific_name"]}\t{common}\t{place.get(row["birdnet_id"], "")}\n')
PY
  verify "$OUT/$LABELS" "$LABELS_SHA" || { echo "Checksum mismatch for $LABELS" >&2; exit 1; }
fi
cp "$HERE/LICENSE-BirdNET.txt" "$OUT/"

if [[ "${1:-}" == "--example" && ! -f "$OUT/soundscape.wav" ]]; then
  echo "Downloading BirdNET example soundscape..."
  curl -fsSL "$EXAMPLE_URL" -o "$OUT/soundscape.wav"
fi
echo "BirdNET files ready in models/birdnet/"
