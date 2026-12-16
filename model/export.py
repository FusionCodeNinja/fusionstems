"""Export the neural core of HTDemucs to ONNX (FusionStems).

The STFT before the network and the inverse STFT after it stay outside (the
app does them in Rust), because ONNX has no complex tensors. Inputs:
  mix (1, 2, N)          one padded segment of audio, N = segment * 44100
  mag (1, 4, 2048, T)    its spectrogram, real/imag folded into channels
Outputs:
  spec (1, S, 4, 2048, T)  per-source spectrogram (real/imag in channels)
  wave (1, S, 2, N)        per-source time-branch audio
The app adds istft(spec) + wave. Weights: the official htdemucs checkpoint.
"""
import sys, torch, torch.nn.functional as F
from demucs.pretrained import get_model

name, out = sys.argv[1], sys.argv[2]
bag = get_model(name); assert len(bag.models) == 1
h = bag.models[0].eval()
N = int(h.segment * h.samplerate)


class Core(torch.nn.Module):
    def __init__(self, h):
        super().__init__(); self.h = h

    def forward(self, mix, mag):
        h = self.h
        x = mag
        B, C, Fq, T = x.shape
        mean = x.mean(dim=(1, 2, 3), keepdim=True)
        std = x.std(dim=(1, 2, 3), keepdim=True)
        x = (x - mean) / (1e-5 + std)
        xt = mix
        meant = xt.mean(dim=(1, 2), keepdim=True)
        stdt = xt.std(dim=(1, 2), keepdim=True)
        xt = (xt - meant) / (1e-5 + stdt)
        saved, saved_t, lengths, lengths_t = [], [], [], []
        for idx, encode in enumerate(h.encoder):
            lengths.append(x.shape[-1])
            inject = None
            if idx < len(h.tencoder):
                lengths_t.append(xt.shape[-1])
                tenc = h.tencoder[idx]
                xt = tenc(xt)
                if not tenc.empty:
                    saved_t.append(xt)
                else:
                    inject = xt
            x = encode(x, inject)
            if idx == 0 and h.freq_emb is not None:
                frs = torch.arange(x.shape[-2], device=x.device)
                emb = h.freq_emb(frs).t()[None, :, :, None].expand_as(x)
                x = x + h.freq_emb_scale * emb
            saved.append(x)
        if h.crosstransformer:
            if h.bottom_channels:
                b, c, f, t = x.shape
                x = h.channel_upsampler(x.reshape(b, c, f * t)).reshape(b, -1, f, t)
                xt = h.channel_upsampler_t(xt)
            x, xt = h.crosstransformer(x, xt)
            if h.bottom_channels:
                b, c, f, t = x.shape
                x = h.channel_downsampler(x.reshape(b, c, f * t)).reshape(b, -1, f, t)
                xt = h.channel_downsampler_t(xt)
        for idx, decode in enumerate(h.decoder):
            skip = saved.pop(-1)
            x, pre = decode(x, skip, lengths.pop(-1))
            offset = h.depth - len(h.tdecoder)
            if idx >= offset:
                tdec = h.tdecoder[idx - offset]
                length_t = lengths_t.pop(-1)
                if tdec.empty:
                    pre = pre[:, :, 0]
                    xt, _ = tdec(pre, None, length_t)
                else:
                    skip = saved_t.pop(-1)
                    xt, _ = tdec(xt, skip, length_t)
        S = len(h.sources)
        x = x.view(B, S, -1, Fq, T) * std[:, None] + mean[:, None]
        xt = xt.view(B, S, -1, N) * stdt[:, None] + meant[:, None]
        return x, xt


core = Core(h).eval()
torch.backends.mha.set_fastpath_enabled(False)
torch.manual_seed(1)
mix = torch.randn(1, 2, N) * 0.1
with torch.no_grad():
    z = h._spec(mix); mag = h._magnitude(z)
    print("N", N, "mag", tuple(mag.shape), "sources", h.sources)
    # the wrapper must reproduce the real forward exactly
    x, xt = core(mix, mag)
    full = h._ispec(h._mask(z, x), N) + xt
    ref = h(mix)
    print("wrapper vs model max abs diff", float((full - ref).abs().max()))
    torch.onnx.export(core, (mix, mag), out, input_names=["mix", "mag"], output_names=["spec", "wave"],
                      opset_version=17, dynamo=False, do_constant_folding=True)
import onnxruntime as ort, numpy as np
s = ort.InferenceSession(out, providers=["CPUExecutionProvider"])
a, b = s.run(None, {"mix": mix.numpy(), "mag": mag.numpy()})
print("onnx vs torch: spec", float(np.abs(a - x.numpy()).max()), "wave", float(np.abs(b - xt.numpy()).max()),
      "| scale", float(x.abs().max()), float(xt.abs().max()))
