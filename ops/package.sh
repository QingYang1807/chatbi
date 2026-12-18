#!/usr/bin/env bash
set -euo pipefail
bun run build
mkdir -p artifacts/release
bun build server/index.ts --compile --target=bun-linux-x64 --outfile=artifacts/release/chatbi
COPYFILE_DISABLE=1 tar --no-xattrs -czf artifacts/chatbi-linux-x64.tar.gz --exclude='._*' -C artifacts/release chatbi -C ../.. dist ops docs/*.md docs/prompts/fixtures README.md server/vendor/ossie
(cd artifacts && shasum -a 256 chatbi-linux-x64.tar.gz >SHA256SUMS)
