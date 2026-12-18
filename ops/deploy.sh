#!/usr/bin/env bash
set -euo pipefail
host=${1:-vps}
release="/opt/chatbi/releases/$(date -u +%Y%m%dT%H%M%SZ)-$(git rev-parse --short HEAD)"
(cd artifacts && shasum -a 256 -c SHA256SUMS)
ssh "$host" "install -d -m755 /opt/chatbi/releases && mkdir -m755 '$release'"
scp -q artifacts/{chatbi-linux-x64.tar.gz,SHA256SUMS} "$host:$release/"
ssh "$host" "cd '$release' && sha256sum -c SHA256SUMS && tar --no-same-owner -xzf chatbi-linux-x64.tar.gz && bash ops/install.sh"
