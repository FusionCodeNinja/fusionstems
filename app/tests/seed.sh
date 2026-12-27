#!/bin/bash
# Put the two made-up, already split songs on the Windows test VM (after redeploy.sh fresh, before run.ps1).
cd "$(dirname "$0")/.."
ssh ${FSTEMS_TEST_HOST:-fstems-test-vm} '(if exist C:\FSTest\seed rmdir /s /q C:\FSTest\seed) & mkdir C:\FSTest\seed & (if not exist C:\FSTest\data mkdir C:\FSTest\data)'
scp -q tests/${SEED:-seed}/*.wav ${FSTEMS_TEST_HOST:-fstems-test-vm}:C:/FSTest/seed/
scp -q tests/${SEED:-seed}/songs.json ${FSTEMS_TEST_HOST:-fstems-test-vm}:C:/FSTest/data/songs.json
echo seeded
