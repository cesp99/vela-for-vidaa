#!/bin/sh
# Puts the built pages inside the server and builds it for this PC and for ARM.
# Usage: server/build.sh [folder with the built pages, default ../dist]
set -eu
from=$(realpath "${1:-$(dirname "$0")/../dist}")
cd "$(dirname "$0")"

for page in index.html remote.html; do
  [ -f "$from/$page" ] || { echo "No $page in $from. Run: npm run server" >&2; exit 1; }
done
rm -rf web
cp -r "$from" web

build() {
  out=$1
  shift
  env CGO_ENABLED=0 "$@" go build -tags pages -trimpath -buildvcs=false -ldflags '-s -w' -o "bin/$out" .
}
build vela
build vela-arm GOOS=linux GOARCH=arm GOARM=7
build vela-arm64 GOOS=linux GOARCH=arm64
ls -l bin | awk 'NR > 1 { printf "%-12s %.1f MB\n", $NF, $5 / 1048576 }'
