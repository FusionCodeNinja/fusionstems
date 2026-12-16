#!/bin/bash
# Put the app folder together: pack.sh <exe> <out dir>
# Needs rt/win, model/*.onnx, tools/win/ffmpeg.exe and licenses/ in place. See docs/BUILDING.md.
set -e
EXE=$1; OUT=$2
cd "$(dirname "$0")"
rm -rf "$OUT"; mkdir -p "$OUT/engine" "$OUT/tools" "$OUT/licenses"
cp "$EXE" "$OUT/FusionStems.exe"
cp rt/win/onnxruntime.dll rt/win/DirectML.dll rt/win/onnxruntime_providers_shared.dll "$OUT/"
cp model/htdemucs.onnx model/htdemucs_6s.onnx "$OUT/engine/"
cp tools/win/ffmpeg.exe "$OUT/tools/"
cp licenses/* "$OUT/licenses/"
du -sh "$OUT"
