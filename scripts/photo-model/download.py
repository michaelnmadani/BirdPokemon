# Download each listed photo (iNaturalist open data, "medium" size) and keep a
# JPEG with a 256 px short side.  download.py photos.tsv img/  (resumable)
import sys, io, urllib.request, concurrent.futures as cf
from pathlib import Path
from PIL import Image
rows = [l.rstrip('\n').split('\t') for l in open(sys.argv[1])]; out = Path(sys.argv[2])
def get(r):
    code, pid, ext, lic = r
    p = out / code / f"{pid}.jpg"
    if p.exists(): return 1
    try:
        raw = urllib.request.urlopen(urllib.request.Request(f"https://inaturalist-open-data.s3.amazonaws.com/photos/{pid}/medium.{ext}", headers={'User-Agent': 'DownUnderBirdCollector-Train/1.0'}), timeout=60).read()
        im = Image.open(io.BytesIO(raw)).convert('RGB'); w, h = im.size; s = 256 / min(w, h)
        if s < 1: im = im.resize((max(256, round(w * s)), max(256, round(h * s))), Image.BILINEAR)
        p.parent.mkdir(parents=True, exist_ok=True); im.save(p, quality=88); return 1
    except Exception: return 0
with cf.ThreadPoolExecutor(24) as ex:
    ok = 0
    for i, r in enumerate(ex.map(get, rows)):
        ok += r
        if i % 10000 == 0: print(i, ok, flush=True)
print('done', ok, 'of', len(rows))
