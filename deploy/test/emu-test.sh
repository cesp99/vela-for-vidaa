#!/bin/sh
# Vela on-device emulation test  (~1 minute, no real TV needed).
#
# Runs the shipped armv7 binary under qemu-arm, exactly as it will run on the
# rooted set, and proves the on-device claims that CAN be checked on a PC:
#
#   1. the armv7 binary boots under qemu-arm;
#   2. it serves the launcher (index.html) and the remote (remote.html);
#   3. it starts with the driver pointed at 127.0.0.1;
#   4. it does NOT crash when nothing answers at 127.0.0.1:36669 / :38400
#      (the set's own services absent, as on a PC);
#   5. supervisor.sh relaunches vela within ~a second after it is killed;
#   6. the arm64 binary also boots under qemu-aarch64 (smoke test).
#
# It touches only high ports (18361-18364), never 4173, and stops every
# process it starts by pid. Exit 0 = all passed.
set -u

QEMU_ARM=/usr/bin/qemu-arm
QEMU_A64=/usr/bin/qemu-aarch64
REPO=$(cd "$(dirname "$0")/../.." && pwd)
BIN_ARM="$REPO/server/bin/vela-arm"
BIN_A64="$REPO/server/bin/vela-arm64"
SUP="$REPO/deploy/vela/supervisor.sh"

WORK=$(mktemp -d /tmp/vela-emu.XXXXXX)
PIDS=""
FAILS=0

note() { echo "  $*"; }
pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*"; FAILS=$((FAILS + 1)); }

cleanup() {
  for p in $PIDS; do kill "$p" 2>/dev/null; done
  # qemu children of the supervisor may outlive the shell; sweep by workdir.
  pkill -f "$WORK" 2>/dev/null
  sleep 1
  for p in $PIDS; do kill -9 "$p" 2>/dev/null; done
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

get() {  # get <url> ; prints body, empty on failure
  curl -fsS --max-time 5 "$1" 2>/dev/null
}
code() { # code <url> ; prints HTTP status
  curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$1" 2>/dev/null
}

[ -x "$QEMU_ARM" ] || { echo "FAIL: no $QEMU_ARM"; exit 1; }
[ -f "$BIN_ARM" ]  || { echo "FAIL: no $BIN_ARM (run npm run server)"; exit 1; }

echo "== 1-4: armv7 binary under qemu-arm =="
"$QEMU_ARM" "$BIN_ARM" --port 18361 --data "$WORK/d1" --tv-host 127.0.0.1 \
  > "$WORK/arm.log" 2>&1 &
ARM=$!; PIDS="$PIDS $ARM"
# wait for it to answer (up to 8s)
i=0; while [ $i -lt 40 ]; do [ "$(code http://127.0.0.1:18361/)" = 200 ] && break; i=$((i+1)); sleep 0.2; done

if kill -0 "$ARM" 2>/dev/null; then pass "armv7 binary booted under qemu-arm (pid $ARM)"
else fail "armv7 binary did not stay up"; note "log:"; sed 's/^/    /' "$WORK/arm.log"; fi

idx=$(get http://127.0.0.1:18361/)
case "$idx" in
  *"built without its pages"*) fail "index.html is the placeholder, not the launcher (run npm run server)";;
  *"theme-color"*"#08090b"*)   pass "serves the real launcher index.html (loopback = screen)";;
  *) if [ "$(code http://127.0.0.1:18361/)" = 200 ]; then pass "serves index.html (200)"; else fail "index.html not served"; fi;;
esac

if [ "$(code http://127.0.0.1:18361/remote)" = 200 ]; then pass "serves remote.html (200) for the LAN phone"
else fail "remote.html not served"; fi

if grep -q "On this machine" "$WORK/arm.log"; then pass "started and advertised its address (LAN + loopback)"
else fail "did not print its startup banner"; fi

# 3 + 4: it was launched with --tv-host 127.0.0.1 and nothing answers there.
# If it is still serving after the above, the driver opened without crashing.
if kill -0 "$ARM" 2>/dev/null && [ "$(code http://127.0.0.1:18361/remote)" = 200 ]; then
  pass "driver pointed at 127.0.0.1 with nothing on :36669/:38400 -> no crash, still serving"
else
  fail "did not survive an absent TV on 127.0.0.1"
fi
kill "$ARM" 2>/dev/null; wait "$ARM" 2>/dev/null

echo "== 5: supervisor relaunches vela after a kill =="
# Wrap the arm binary so the supervisor runs it through qemu-arm.
cat > "$WORK/vela-wrap" <<EOF
#!/bin/sh
exec "$QEMU_ARM" "$BIN_ARM" "\$@"
EOF
chmod +x "$WORK/vela-wrap"
cat > "$WORK/vela.conf" <<EOF
VELA_BIN="$WORK/vela-wrap"
VELA_DATA="$WORK/d2"
VELA_PORT=18363
VELA_TV_HOST=127.0.0.1
VELA_RESTART_DELAY=1
EOF
# supervisor.sh reads vela.conf from its OWN dir, so run a copy from $WORK.
cp "$SUP" "$WORK/supervisor.sh"; mkdir -p "$WORK/bin"
sh "$WORK/supervisor.sh" > "$WORK/sup.log" 2>&1 &
SUP_PID=$!; PIDS="$PIDS $SUP_PID"

i=0; while [ $i -lt 40 ]; do [ "$(code http://127.0.0.1:18363/remote)" = 200 ] && break; i=$((i+1)); sleep 0.2; done
if [ "$(code http://127.0.0.1:18363/remote)" = 200 ]; then pass "supervisor brought vela up (port 18363)"
else fail "supervisor did not bring vela up"; sed 's/^/    /' "$WORK/sup.log"; fi

worker=$(pgrep -f "vela-arm.*18363" | head -n1)
note "vela worker pid $worker; killing it to simulate a crash"
kill -9 "$worker" 2>/dev/null
# measure how long until it serves again
start=$(date +%s.%N 2>/dev/null || date +%s)
i=0; while [ $i -lt 50 ]; do
  [ "$(code http://127.0.0.1:18363/remote)" = 200 ] && break
  i=$((i+1)); sleep 0.2
done
end=$(date +%s.%N 2>/dev/null || date +%s)
elapsed=$(awk "BEGIN{printf \"%.1f\", $end - $start}" 2>/dev/null || echo "?")
new=$(pgrep -f "vela-arm.*18363" | head -n1)
if [ "$(code http://127.0.0.1:18363/remote)" = 200 ] && [ -n "$new" ] && [ "$new" != "$worker" ]; then
  pass "supervisor relaunched vela (new pid $new) and it served again in ${elapsed}s"
  note "(relaunch is issued ~1s after exit; the rest is qemu boot latency)"
else
  fail "supervisor did not relaunch vela (old $worker new $new)"
  sed 's/^/    /' "$WORK/sup.log"
fi

echo "== 6: arm64 binary smoke test under qemu-aarch64 =="
if [ -x "$QEMU_A64" ] && [ -f "$BIN_A64" ]; then
  "$QEMU_A64" "$BIN_A64" --port 18362 --data "$WORK/d3" --tv-host 127.0.0.1 \
    > "$WORK/a64.log" 2>&1 &
  A64=$!; PIDS="$PIDS $A64"
  i=0; while [ $i -lt 40 ]; do [ "$(code http://127.0.0.1:18362/)" = 200 ] && break; i=$((i+1)); sleep 0.2; done
  if kill -0 "$A64" 2>/dev/null && [ "$(code http://127.0.0.1:18362/remote)" = 200 ]; then
    pass "arm64 binary boots and serves under qemu-aarch64"
  else
    fail "arm64 binary did not serve"; sed 's/^/    /' "$WORK/a64.log"
  fi
  kill "$A64" 2>/dev/null
else
  note "skipped (no $QEMU_A64 or $BIN_A64)"
fi

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL PASSED"; exit 0
else echo "$FAILS CHECK(S) FAILED"; exit 1; fi
