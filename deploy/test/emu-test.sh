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
#   6. the arm64 binary also boots under qemu-aarch64 (smoke test);
#   7. supervisor.sh with a stand-in for vela: private data folder, a second
#      copy refused, stale pid files ignored, back-off, bounded log, clean stop.
#
# It touches only high ports (18361-18363), never 4173, and stops every
# process it starts by exact pid. Exit 0 = all passed.
#
# VELA_TEST_SH picks the shell that runs the supervisor (default sh), to try the
# ones a TV may have: VELA_TEST_SH=dash, or VELA_TEST_SH="busybox sh".
set -u

QEMU_ARM=/usr/bin/qemu-arm
QEMU_A64=/usr/bin/qemu-aarch64
REPO=$(cd "$(dirname "$0")/../.." && pwd)
BIN_ARM="$REPO/server/bin/vela-arm"
BIN_A64="$REPO/server/bin/vela-arm64"
SUP="$REPO/deploy/vela/supervisor.sh"

RUN=${VELA_TEST_SH:-sh}

WORK=$(mktemp -d /tmp/vela-emu.XXXXXX) || { echo "FAIL: mktemp"; exit 1; }
[ -n "$WORK" ] && [ -d "$WORK" ] || { echo "FAIL: mktemp gave no folder"; exit 1; }
PIDS=""
FAILS=0

note() { echo "  $*"; }
pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*"; FAILS=$((FAILS + 1)); }

# Only pids of direct children go in PIDS, and each leaves it once waited for, so
# a number here can never belong to somebody else's process.
begin() { PIDS="$PIDS $1"; }
end() { # end <pid> [signal] ; stop a child and wait for it
  kill "-${2:-TERM}" "$1" 2>/dev/null
  wait "$1" 2>/dev/null
  left=""
  for p in $PIDS; do [ "$p" = "$1" ] || left="$left $p"; done
  PIDS=$left
}
cleanup() {
  trap - EXIT INT TERM
  # A supervisor stops its own vela, by force after 10s, before it exits.
  for p in $PIDS; do end "$p"; done
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT TERM

# The vela a supervisor started writes its own pid down (see the stand-ins below).
# Before that pid is used, make sure it still is that supervisor's child.
worker_of() { # worker_of <supervisor pid> <pid file>
  w=$(cat "$2" 2>/dev/null)
  case "$w" in ''|*[!0-9]*) return ;; esac
  [ "$(ps -o ppid= -p "$w" 2>/dev/null | tr -d ' ')" = "$1" ] && echo "$w"
}
until_ok() { # until_ok <tenths of a second> <command...>
  n=$1; shift
  while [ "$n" -gt 0 ]; do "$@" && return 0; n=$((n - 1)); sleep 0.1; done
  return 1
}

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
ARM=$!; begin "$ARM"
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
end "$ARM"

echo "== 5: supervisor relaunches vela after a kill =="
# Wrap the arm binary so the supervisor runs it through qemu-arm.
cat > "$WORK/vela-wrap" <<EOF
#!/bin/sh
echo \$\$ > "$WORK/worker"
exec "$QEMU_ARM" "$BIN_ARM" "\$@"
EOF
chmod +x "$WORK/vela-wrap"
cat > "$WORK/vela.conf" <<EOF
VELA_BIN="$WORK/vela-wrap"
VELA_DATA="$WORK/d2"
VELA_PORT=18363
VELA_TV_HOST=127.0.0.1
VELA_RESTART_DELAY=1
VELA_LOG_CHECK=1
EOF
# supervisor.sh reads vela.conf from its OWN dir, so run a copy from $WORK.
cp "$SUP" "$WORK/supervisor.sh"; mkdir -p "$WORK/bin"
$RUN "$WORK/supervisor.sh" > "$WORK/sup.log" 2>&1 &
SUP_PID=$!; begin "$SUP_PID"

i=0; while [ $i -lt 40 ]; do [ "$(code http://127.0.0.1:18363/remote)" = 200 ] && break; i=$((i+1)); sleep 0.2; done
if [ "$(code http://127.0.0.1:18363/remote)" = 200 ]; then pass "supervisor brought vela up (port 18363)"
else fail "supervisor did not bring vela up"; sed 's/^/    /' "$WORK/sup.log"; fi

worker=$(worker_of "$SUP_PID" "$WORK/worker")
note "vela worker pid $worker; killing it to simulate a crash"
[ -n "$worker" ] && kill -9 "$worker"
# measure how long until it serves again
start=$(date +%s.%N 2>/dev/null || date +%s)
i=0; while [ $i -lt 50 ]; do
  [ "$(code http://127.0.0.1:18363/remote)" = 200 ] && break
  i=$((i+1)); sleep 0.2
done
end=$(date +%s.%N 2>/dev/null || date +%s)
elapsed=$(awk "BEGIN{printf \"%.1f\", $end - $start}" 2>/dev/null || echo "?")
new=$(worker_of "$SUP_PID" "$WORK/worker")
if [ "$(code http://127.0.0.1:18363/remote)" = 200 ] && [ -n "$worker" ] && [ -n "$new" ] && [ "$new" != "$worker" ]; then
  pass "supervisor relaunched vela (new pid $new) and it served again in ${elapsed}s"
  note "(relaunch is issued ~1s after exit; the rest is qemu boot latency)"
else
  fail "supervisor did not relaunch vela (old $worker new $new)"
  sed 's/^/    /' "$WORK/sup.log"
fi
end "$SUP_PID"

echo "== 6: arm64 binary smoke test under qemu-aarch64 =="
if [ -x "$QEMU_A64" ] && [ -f "$BIN_A64" ]; then
  "$QEMU_A64" "$BIN_A64" --port 18362 --data "$WORK/d3" --tv-host 127.0.0.1 \
    > "$WORK/a64.log" 2>&1 &
  A64=$!; begin "$A64"
  i=0; while [ $i -lt 40 ]; do [ "$(code http://127.0.0.1:18362/)" = 200 ] && break; i=$((i+1)); sleep 0.2; done
  if kill -0 "$A64" 2>/dev/null && [ "$(code http://127.0.0.1:18362/remote)" = 200 ]; then
    pass "arm64 binary boots and serves under qemu-aarch64"
  else
    fail "arm64 binary did not serve"; sed 's/^/    /' "$WORK/a64.log"
  fi
  end "$A64"
else
  note "skipped (no $QEMU_A64 or $BIN_A64)"
fi

echo "== 7: supervisor with a stand-in for vela =="
S="$WORK/s"; D="$S/data"; LOG="$D/supervisor.log"
mkdir -p "$S"
cp "$SUP" "$S/supervisor.sh"
export S   # the stand-ins write their pid here
stand_in() { # stand_in <what it does after writing its pid> [extra vela.conf lines]
  printf '#!/bin/sh\necho $$ > "$S/worker"\n%s\n' "$1" > "$S/fake"
  chmod +x "$S/fake"
  printf 'VELA_BIN="%s"\nVELA_LOG_CHECK=1\n%s\n' "$S/fake" "${2:-}" > "$S/vela.conf"
}
start_sup() { rm -f "$S/worker"; $RUN "$S/supervisor.sh" > "$S/out" 2>&1 & SUP_PID=$!; begin "$SUP_PID"; }
has_worker() { [ -n "$(worker_of "$SUP_PID" "$S/worker")" ]; }

stand_in 'exec sleep 600'
start_sup
until_ok 50 has_worker || fail "supervisor did not start its vela"
[ "$(stat -c %a "$D")" = 700 ] && [ "$(stat -c %a "$LOG")" = 600 ] &&
  pass "data folder is 700 and the log 600" || fail "data folder or log is open to others"

one=$(worker_of "$SUP_PID" "$S/worker")
timeout 20 $RUN "$S/supervisor.sh" > "$S/second" 2>&1; second=$?
if [ "$second" = 1 ] && grep -q "already running as pid $SUP_PID" "$S/second" &&
   [ -n "$one" ] && [ "$(worker_of "$SUP_PID" "$S/worker")" = "$one" ]; then
  pass "a second supervisor is refused, the first carries on"
else fail "second supervisor (status $second)"; sed 's/^/    /' "$S/second"; fi

timeout 30 $RUN "$S/supervisor.sh" stop > "$S/stop" 2>&1; stopped=$?
if [ "$stopped" = 0 ] && [ -n "$one" ] && ! kill -0 "$one" 2>/dev/null && [ ! -e "$D/supervisor.pid" ]; then
  pass "'supervisor.sh stop' stops it and its vela and removes the pid file"
else fail "stop (status $stopped)"; sed 's/^/    /' "$S/stop"; fi
end "$SUP_PID"

# Stale pid files. "other" is a live process that is no supervisor.
sleep 600 & other=$!; begin "$other"
boot=$(cat /proc/sys/kernel/random/boot_id)
tick=$(sed 's/.*) //' "/proc/$other/stat" | awk '{print $20}')
sh -c : & gone=$!; wait "$gone"
stale() { # stale <what> <pid file content>
  printf '%s\n' "$2" > "$D/supervisor.pid"
  timeout 20 $RUN "$S/supervisor.sh" stop > /dev/null 2>&1
  start_sup
  if until_ok 50 has_worker && kill -0 "$other"; then pass "starts despite a pid file $1"
  else fail "does not start with a pid file $1"; sed 's/^/    /' "$S/out"; fi
  end "$SUP_PID"
}
stale "whose pid is gone"                "$gone 12345 $boot"
stale "whose pid is now another program" "$other 1 $boot"
stale "from before a reboot"             "$other $tick 00000000-0000-0000-0000-000000000000"
stale "that is empty"                    ""
stale "full of rubbish"                  "-1 * /etc"
start_sup; until_ok 50 has_worker; one=$(worker_of "$SUP_PID" "$S/worker")
end "$SUP_PID" KILL   # what a power cut leaves behind, apart from the vela
[ -n "$one" ] && [ "$(cat "/proc/$one/comm" 2>/dev/null)" = sleep ] && kill "$one"
start_sup
if until_ok 50 has_worker; then pass "starts after the last one was killed outright"
else fail "does not start after a kill -9"; fi
end "$SUP_PID"; end "$other"

# Launches at 0, 1, 3 and 7 seconds; without the back-off there would be 9.
stand_in 'echo launched; exit 3'
rm -f "$LOG"; start_sup; sleep 9.5
count=$(grep -c '^launched' "$LOG")
if [ "$count" -ge 3 ] && [ "$count" -le 4 ] && grep -q "relaunching in 1s" "$LOG" && grep -q "relaunching in 4s" "$LOG"; then
  pass "backs off while vela keeps exiting ($count launches in 9s)"
else fail "no back-off ($count launches)"; fi
from=$(date +%s); end "$SUP_PID"; took=$(($(date +%s) - from))
[ "$took" -le 2 ] && pass "stops at once in the middle of a wait" || fail "stopping took ${took}s"

# A vela that never exits and writes all the time, about 40 KB a second.
stand_in 'line=$(printf "%0400d" 0); n=0
while :; do n=$((n + 1)); echo "$n $line"; [ $((n % 10)) -ne 0 ] || sleep 0.1; done' 'VELA_LOG_MAX=50000'
rm -f "$LOG"*; start_sup; until_ok 50 has_worker; one=$(worker_of "$SUP_PID" "$S/worker")
top=0; n=0
while [ $n -lt 40 ]; do
  now=$(cat "$D"/supervisor.log* 2>/dev/null | wc -c)
  [ "$now" -le "$top" ] || top=$now
  n=$((n + 1)); sleep 0.25
done
wrote=$(tail -n 2 "$LOG" | sed -n '1s/ .*//p')
old=$(wc -c < "$LOG.1")
if [ "$top" -lt 250000 ] && [ "${wrote:-0}" -gt 700 ] && [ "$old" -le 50000 ] &&
   [ -n "$one" ] && [ "$(worker_of "$SUP_PID" "$S/worker")" = "$one" ]; then
  pass "log stays bounded while the same vela keeps writing (wrote $((wrote * 405 / 1000)) KB, at most $((top / 1000)) KB kept)"
else fail "log not bounded: at most $top bytes, old copy $old, line $wrote"; fi
end "$SUP_PID"

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL PASSED"; exit 0
else echo "$FAILS CHECK(S) FAILED"; exit 1; fi
