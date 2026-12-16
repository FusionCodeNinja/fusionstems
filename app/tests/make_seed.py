"""Two made-up songs, already "split", for the Mashup tests: exact tempos, bar
lines and a first word at a known time, so the timeline can be checked to the
millisecond. Writes the part files and a songs.json for C:\\FSTest."""
import json, wave, sys
import numpy as np
SR = 44100
out = sys.argv[1]
def save(name, x):
    x = np.clip(x, -1, 1)
    st = np.stack([x, x], 1)
    with wave.open(f"{out}/{name}", "wb") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((st * 32767).astype("<i2").tobytes())
def tone(f, t0, t1, n, amp=0.3):
    x = np.zeros(n); i0, i1 = int(t0 * SR), int(t1 * SR)
    t = np.arange(i1 - i0) / SR
    env = np.minimum(1, np.minimum(t / 0.004, (t[-1] - t) / 0.05))
    x[i0:i1] = amp * np.sin(2 * np.pi * f * t) * env
    return x
N = 40 * SR
# Singer: 100 BPM, bar lines from 0.20 s. Three "lines"; the first starts at 5.30 s (0.3 s after a bar line).
voc = tone(440, 5.30, 7.0, N) + tone(494, 12.0, 15.0, N) + tone(523, 20.0, 26.0, N)
save("Singer (Vocals).wav", voc)
def kicks(bpm, grid, n, start=0.0):
    x = np.zeros(n); k = 0
    while True:
        t0 = grid + k * 60 / bpm; k += 1
        if t0 + 0.2 > n / SR: break
        if t0 < start: continue
        i = int(round(t0 * SR)); t = np.arange(int(0.15 * SR)) / SR
        x[i:i + len(t)] += 0.6 * np.sin(2 * np.pi * (50 + 90 * np.exp(-t * 40)) * t) * np.exp(-t * 28)
    return x
save("Singer (Drums).wav", kicks(100, 0.20, N))
# Groove: 125 BPM, bar lines from 0.10 s.
save("Groove (Drums).wav", kicks(125, 0.10, N))
save("Groove (Bass).wav", tone(55, 0.10, 39.5, N, 0.25))
save("Groove (Other).wav", tone(660, 0.10, 39.5, N, 0.08))
def song(i, title, bpm, grid, key, cam, parts, files=None, **more):
    return {"id": i, "src": "", "title": title, "dir": "C:\\FSTest\\seed", "status": "done", "format": "wav", "seconds": 40.0, "bpm": bpm, "grid": grid, "key": key, "camelot": cam,
            "stems": [{"key": p.lower(), "label": p, "file": f"{files or title} ({p}).wav"} for p in parts], "extras": [], "peaks": [[0] * 800 for _ in parts], "step": "", "done": 2, "total": 2, "added": 1, **more}
# A third entry on the list reuses Groove's files under another name: its stated tempo and key suit
# Singer better (for the "would suit these vocals better" suggestion), and it is marked as a song whose
# tempo wanders. Listed first so the other two stay the ones the Mashup opens with... it has no vocals.
# Drifter is Singer again, said to run late from 10 s on (60 ms late by 12 s, 120 ms by 20 s), for the
# "keep each line on the beat" fix.
late = [[5.0, 0.0], [10.0, 0.0], [12.0, 0.06], [20.0, 0.12], [35.0, 0.12]]
json.dump([song("seedsinger", "Singer", 100.0, 0.20, "Am", "8A", ["Vocals", "Drums"]), song("seedgroove", "Groove", 125.0, 0.10, "Bm", "10A", ["Drums", "Bass", "Other"]),
           song("seedsteady", "Steady", 104.0, 0.10, "Am", "8A", ["Drums", "Bass", "Other"], files="Groove", drift=48.0),
           song("seeddrifter", "Drifter", 100.0, 0.20, "Am", "8A", ["Vocals"], files="Singer", drift=90.0, beatmap=late)], open(f"{out}/songs.json", "w"))
