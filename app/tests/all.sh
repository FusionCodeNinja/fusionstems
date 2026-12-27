#!/bin/bash
# Both suites against the real exe on the Windows test VM, each from a fresh profile.
cd "$(dirname "$0")/.."
S=${FSTEMS_SHOTS:-$PWD/../shots}; mkdir -p "$S"
for t in ${SUITES:-switch mash fit ui extra remix}; do
  tests/redeploy.sh fresh
  { [ $t = mash ] || [ $t = switch ]; } && tests/seed.sh
  [ $t = fit ] && SEED=seedfit tests/seed.sh
  ssh -L 9340:127.0.0.1:9340 ${FSTEMS_TEST_HOST:-fstems-test-vm} 'powershell -NoProfile -ExecutionPolicy Bypass -File C:\FSTest\run.ps1' > $S/run-$t.log 2>&1 &
  SSHPID=$!
  if [ $t = extra ]; then python3 -u tests/extra_test.py $S ../model/out/second.drums.f32 > $S/$t.log 2>&1
  else python3 -u tests/${t}_test.py $S > $S/$t.log 2>&1; fi
  echo "$t exit $?" >> $S/all.log
  ssh ${FSTEMS_TEST_HOST:-fstems-test-vm} 'echo x > C:\FSTest\cmd-close.txt'
  wait $SSHPID
done
echo finished >> $S/all.log
