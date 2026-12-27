#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
image=stellar/quickstart@sha256:f71acf58972277966ca954ae24c8cec4c028b1dd7e0ee2d588d50e099e6ae14c
container=$(docker run --rm -d -p 127.0.0.1:18267:8000 "$image" --local --enable rpc)
trap 'docker stop "$container" >/dev/null' EXIT
ready=0
for ((i=0;i<120;i++)); do
  if node --input-type=module -e 'import {health,connect} from "./src/stellar.mjs"; await health(connect("local"),Date.now(),"local")' 2>/dev/null; then
    ready=1
    break
  fi
  sleep 1
done
if [[ "$ready" != 1 ]]; then
  echo 'Local Quickstart did not become ready.' >&2
  exit 2
fi
node scripts/seed.mjs --local
node scripts/integration.mjs out/local
node cli.mjs live out/local
