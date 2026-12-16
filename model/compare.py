import sys, numpy as np
name, srcs = sys.argv[1], sys.argv[2].split(",")
worst = 1e9
for s in srcs:
    a = np.fromfile(f"ref/{name}.{s}.f32", dtype=np.float32); b = np.fromfile(f"out/{name}.{s}.f32", dtype=np.float32)
    assert a.shape == b.shape, (s, a.shape, b.shape)
    err = a - b
    sdr = 10 * np.log10((a.astype(np.float64) ** 2).sum() / max((err.astype(np.float64) ** 2).sum(), 1e-30))
    worst = min(worst, sdr)
    print(f"{s:7} match {sdr:6.1f} dB   max diff {np.abs(err).max():.2e}   peak {np.abs(a).max():.3f}")
print("WORST", round(worst, 1)); sys.exit(0 if worst > 50 else 1)
