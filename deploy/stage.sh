#!/bin/sh
# Stage the on-device bundle: copy the FRESH armv7 binary into deploy/vela/bin.
#
# Run `npm run server` (or server/build.sh) first so server/bin/vela-arm is
# current. Then this copies it in, leaving deploy/vela/ ready to copy to the
# set's app area (e.g. /APPS/vela). See docs/ONDEVICE.md.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/.." && pwd)
SRC="$REPO/server/bin/vela-arm"

[ -f "$SRC" ] || { echo "No $SRC -- run: npm run server" >&2; exit 1; }

# Confirm it really is an armv7 ELF, not an x86 build.
if command -v file >/dev/null 2>&1; then
  case "$(file -b "$SRC")" in
    *ARM*) : ;;
    *) echo "warning: $SRC does not look like an ARM binary" >&2 ;;
  esac
fi

mkdir -p "$HERE/vela/bin"
cp "$SRC" "$HERE/vela/bin/vela"
chmod 755 "$HERE/vela/bin/vela"
chmod 755 "$HERE/vela/supervisor.sh" "$HERE/autostart" 2>/dev/null || true

size=$(wc -c < "$HERE/vela/bin/vela")
echo "staged deploy/vela/bin/vela ($size bytes, armv7)"
echo "next: copy deploy/vela/ to the set (e.g. /APPS/vela), register deploy/autostart,"
echo "      see docs/ONDEVICE.md."
