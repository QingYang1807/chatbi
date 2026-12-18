#!/usr/bin/env bash
set -euo pipefail
root=/opt/chatbi
release=$(pwd -P)
[[ $release == "$root"/releases/* && -x chatbi && -s dist/index.html ]]
exec 9>/run/chatbi-deploy.lock
flock -n 9
if ! id chatbi >/dev/null 2>&1; then
  useradd --system --no-create-home --home-dir /var/lib/chatbi --shell /usr/sbin/nologin --user-group chatbi
fi
install -d -m 700 -o chatbi -g chatbi /var/lib/chatbi
install -d -m 700 /etc/chatbi
old=$(readlink -f "$root/current" || true)
if [[ -f /var/lib/chatbi/chatbi.sqlite ]]; then
  runuser -u chatbi -- python3 "$release/ops/backup.py"
fi
site=/etc/nginx/conf.d/chatbi.qingyang.ai.conf
backup=$(mktemp -d "$root"/config.XXXXXX)
for f in "$site" /etc/systemd/system/chatbi{.service,-backup.service,-backup.timer}; do
  if [[ -f $f ]]; then cp -p "$f" "$backup/"; fi
done
rollback(){
  trap - ERR
  set +e
  for f in "$site" /etc/systemd/system/chatbi{.service,-backup.service,-backup.timer}; do
    if [[ -f "$backup/${f##*/}" ]]; then cp -p "$backup/${f##*/}" "$f"; else rm -f "$f"; fi
  done
  if [[ -x "$old/chatbi" && "$old" != "$root/current" ]]; then
    ln -sfn "$old" "$root/current"
    systemctl daemon-reload
    systemctl restart chatbi
  else
    systemctl stop chatbi chatbi-backup.timer
    systemctl daemon-reload
  fi
  nginx -t && systemctl reload nginx
  exit 1
}
trap rollback ERR
install -m 644 ops/chatbi.service ops/chatbi-backup.service ops/chatbi-backup.timer /etc/systemd/system/
install -m 644 ops/nginx.conf "$site"
nginx -t
ln -sfn "$release" "$root/new"
mv -Tf "$root/new" "$root/current"
systemctl daemon-reload
systemctl restart chatbi
curl -sf --retry 8 --retry-all-errors --retry-delay 1 http://127.0.0.1:45197/healthz | grep -q '"ok"'
systemctl reload nginx
curl -sfk --resolve chatbi.qingyang.ai:443:127.0.0.1 https://chatbi.qingyang.ai/ | grep -q 'ChatBI · 智能问数'
systemctl enable chatbi
systemctl enable --now chatbi-backup.timer
trap - ERR
echo "ChatBI running at $release"
