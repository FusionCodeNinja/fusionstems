#!/bin/bash
# Rebuild the test exe, close the running app, copy it over. Relaunch separately.
# "fresh" also clears the app's data and output folders.
set -e
cd "$(dirname "$0")/.."
cargo build --release --target x86_64-pc-windows-gnu --features test-hooks 2>&1 | grep -E "^error|Finished" -A8 || true
ssh ${FSTEMS_TEST_HOST:-fstems-test-vm} 'echo x > C:\FSTest\cmd-close.txt' || true
for i in $(seq 1 30); do
  n=$(ssh ${FSTEMS_TEST_HOST:-fstems-test-vm} 'tasklist /FI "IMAGENAME eq FusionStems.exe" /NH' | grep -c FusionStems.exe || true)
  [ "$n" = "0" ] && break; sleep 0.5
done
ssh ${FSTEMS_TEST_HOST:-fstems-test-vm} 'if exist C:\FSTest\cmd-close.txt del C:\FSTest\cmd-close.txt' || true
scp -q target/x86_64-pc-windows-gnu/release/FusionStems.exe ${FSTEMS_TEST_HOST:-fstems-test-vm}:C:/FSTest/app/FusionStems.exe
scp -q tests/run.ps1 ${FSTEMS_TEST_HOST:-fstems-test-vm}:C:/FSTest/run.ps1
if [ "$1" = "fresh" ]; then
  ssh ${FSTEMS_TEST_HOST:-fstems-test-vm} '(if exist C:\FSTest\data rmdir /s /q C:\FSTest\data) & (if exist C:\FSTest\out rmdir /s /q C:\FSTest\out) & mkdir C:\FSTest\out' || true
fi
echo deployed
