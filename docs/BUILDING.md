# Building FusionStems

The app is cross-compiled from Linux to 64-bit Windows. That is the only setup that has been used and
tested. Building on Windows itself with the GNU toolchain should work, but has not been tried.

The repo holds the code. Four things it needs are too big or not ours to put here, so you fetch them:

| What | Goes in | Where it comes from |
|---|---|---|
| The two model files | `model/htdemucs.onnx`, `model/htdemucs_6s.onnx` | Exported with `model/export.py` (step 3) |
| ONNX Runtime 1.24.4, DirectML build | `rt/win/onnxruntime.dll`, `rt/win/onnxruntime_providers_shared.dll` | NuGet package `Microsoft.ML.OnnxRuntime.DirectML` 1.24.4 |
| DirectML | `rt/win/DirectML.dll` | NuGet package `Microsoft.AI.DirectML` 1.15.4 |
| FFmpeg for Windows | `tools/win/ffmpeg.exe` | Any recent 64-bit build with libmp3lame |

A `.nupkg` file is a zip. The DLLs are under `runtimes/win-x64/native/` and `bin/x64-win/`.

The quickest way to get all four is to take them out of the release zip.

## 1. Tools

```bash
# Rust, with the Windows target
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
rustup target add x86_64-pc-windows-gnu

# The Windows linker and resource compiler (Debian or Ubuntu)
sudo apt install mingw-w64
```

`app/build.rs` calls `x86_64-w64-mingw32-windres` to embed the icon, the version details and the manifest.

Used here: Rust 1.99 and mingw-w64 GCC 13.

## 2. Build the exe

```bash
cd app
cargo build --release --target x86_64-pc-windows-gnu
```

The result is `app/target/x86_64-pc-windows-gnu/release/FusionStems.exe`.

The release profile uses full link-time optimisation, so expect several minutes.

`app/vendor/webview2-com-sys` is a patched copy of that crate. The app writes `WebView2Loader.dll` out
of the exe on first run and loads it by full path, so the DLL does not have to ship beside it.

## 3. Export the model

This is the only step that needs Python, and only on the build machine.

```bash
cd model
python3 -m venv venv
venv/bin/pip install torch demucs onnx onnxruntime
venv/bin/python export.py htdemucs htdemucs.onnx
venv/bin/python export.py htdemucs_6s htdemucs_6s.onnx
```

`export.py` downloads the official checkpoint the first time, exports the network, and prints how far
the ONNX output is from PyTorch's. Used here: torch 2.15, demucs 4.1.0, onnx 1.23.2.

`ref.py` and `compare.py` check the Rust engine against PyTorch Demucs on a clip of your own. They
expect raw 32-bit float stereo audio at `model/ref/mix.f32` and the engine's output in `model/out/`.

## 4. Put the folder together

```bash
./pack.sh app/target/x86_64-pc-windows-gnu/release/FusionStems.exe dist/FusionStems
```

That makes the folder the app runs from:

```
FusionStems.exe
onnxruntime.dll
onnxruntime_providers_shared.dll
DirectML.dll
engine/
    htdemucs.onnx        4 parts
    htdemucs_6s.onnx     6 parts
tools/
    ffmpeg.exe
licenses/
```

The DLLs sit beside the exe on purpose. Windows has its own older `onnxruntime.dll` in System32, and
the app must load this one.

`pack.sh` in this repo was adapted from the script that made the release. The adapted copy has not been run.

## 5. Tests

**Rust tests** run on Linux with the real model. They need a Linux `ffmpeg` in `tools/linux/` and
`libonnxruntime.so` (1.24.4) in `rt/linux/`.

```bash
cd app
cargo test                                    # quick ones
cargo test -- --ignored --test-threads=1      # the real model, slow, needs about 3 GB of memory
```

**End-to-end tests** drive the real exe on a Windows machine over SSH. They are here to show how the
app was tested. They expect a Windows box reachable as `$FSTEMS_TEST_HOST` with a `C:\FSTest` folder,
Python with Playwright on the Linux side, and a build with `--features test-hooks`. The `test-hooks`
feature opens the WebView2 debugging port and is never in a release build.

The test audio is not in the repo. `app/tests/make_seed.py` generates the two made-up songs the Mashup
tests use, and `app/tests/make_seed_fit.py` the ones for Songs that fit and the cue points
(`SEED=seedfit tests/seed.sh`). `node tests/harmonic_test.js` checks the key matching and cue logic
without the app.

The paths in the test scripts and in `app/src/tests.rs` were changed for this repo, and the tests have
not been re-run from it.
