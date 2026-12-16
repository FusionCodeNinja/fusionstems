import sys, numpy as np, torch
from demucs.pretrained import get_model
from demucs.apply import apply_model
name = sys.argv[1]
wav = torch.from_numpy(np.fromfile("ref/mix.f32", dtype=np.float32).reshape(-1, 2).T.copy())
m = get_model(name)
ref = wav.mean(0); mean, std = ref.mean(), ref.std()
x = (wav - mean) / std
torch.set_num_threads(2)
with torch.no_grad():
    out = apply_model(m, x[None], shifts=0, split=True, overlap=0.25, progress=False)[0]
out = out * std + mean
print(name, m.sources, tuple(out.shape), "resid", float((out.sum(0) - wav).abs().max()))
for s, o in zip(m.sources, out):
    o.T.contiguous().numpy().astype(np.float32).tofile(f"ref/{name}.{s}.f32")
