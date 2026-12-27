"""Made-up, already "split" songs for the Songs that fit and cue point tests:
known keys, tempos and energies, and one beat with a breakdown at a known bar.
Writes the part files and a songs.json. Run after make_seed.py's files exist:
    python3 make_seed_fit.py tests/seed tests/seedfit"""
import json, wave, sys, shutil, glob, os
import numpy as np
SR = 44100
src, out = sys.argv[1], sys.argv[2]
for f in glob.glob(f"{src}/*.wav"): shutil.copy(f, out)
def save(name, x):
    x = np.clip(x, -1, 1); st = np.stack([x, x], 1)
    with wave.open(f"{out}/{name}", "wb") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((st * 32767).astype("<i2").tobytes())
N = 40 * SR
BAR = 2.4      # 100 BPM
GRID = 0.20
def kicks(bars):
    x = np.zeros(N)
    for b in bars:
        for k in range(4):
            t0 = GRID + b * BAR + k * 0.6
            i = int(round(t0 * SR)); t = np.arange(int(0.15 * SR)) / SR
            if i + len(t) > N: continue
            x[i:i + len(t)] += 0.6 * np.sin(2 * np.pi * (50 + 90 * np.exp(-t * 40)) * t) * np.exp(-t * 28)
    return x
def tone(f, b0, b1, amp):
    x = np.zeros(N); i0, i1 = int((GRID + b0 * BAR) * SR), min(N, int((GRID + b1 * BAR) * SR))
    t = np.arange(i1 - i0) / SR
    x[i0:i1] = amp * np.sin(2 * np.pi * f * t) * np.minimum(1, np.minimum(t / 0.004, (t[-1] - t) / 0.05))
    return x
# Breaks: 16 bars. Drums in at bar 3, gone for bars 9 and 10, back at bar 11, gone from bar 15. Bass from bar 5. Other all the way.
save("Breaks (Drums).wav", kicks([2, 3, 4, 5, 6, 7, 10, 11, 12, 13]))
save("Breaks (Bass).wav", tone(55, 4, 16, 0.25))
save("Breaks (Other).wav", tone(660, 0, 16, 0.08))
def song(i, title, bpm, grid, key, cam, energy, parts, files=None, **more):
    d = {"id": i, "src": "", "title": title, "dir": "C:\\FSTest\\seed", "status": "done", "format": "wav", "seconds": 40.0, "bpm": bpm, "grid": grid, "key": key, "camelot": cam, "energy": energy,
         "stems": [{"key": p.lower(), "label": p, "file": f"{files or title} ({p}).wav"} for p in parts], "extras": [], "peaks": [[0] * 800 for _ in parts], "step": "", "done": 2, "total": 2, "added": 1, **more}
    return {k: v for k, v in d.items() if v is not None}
beat = ["Drums", "Bass", "Other"]
json.dump([
    song("fsinger", "Singer", 100.0, 0.20, "Am", "8A", 5, ["Vocals", "Drums"]),
    song("fgroove", "Groove", 125.0, 0.10, "Bm", "10A", 8, beat),
    song("fsteady", "Steady", 104.0, 0.10, "Am", "8A", 5, beat, files="Groove"),
    song("fnear", "Neighbour", 102.0, 0.10, "Em", "9A", 5, beat, files="Groove"),
    song("fclash", "Clash", 100.0, 0.10, "Ebm", "2A", 5, beat, files="Groove"),
    song("fbreaks", "Breaks", 100.0, 0.20, "Am", "8A", 6, beat),
    song("fchoir", "Choir", 96.0, 0.20, "C", "8B", 4, ["Vocals"], files="Singer"),
    song("fnokey", "Mystery", None, None, None, None, None, beat, files="Groove"),
], open(f"{out}/songs.json", "w"))
