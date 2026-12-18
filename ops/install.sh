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
[[ -s /etc/chatbi/runtime.env ]] || { echo "Configure ChatBI authentication before deployment"; exit 1; }
old=$(readlink -f "$root/current" || true)
if [[ -f /var/lib/chatbi/chatbi.sqlite ]]; then
  runuser -u chatbi -- python3 "$release/ops/backup.py"
  latest=$(find /var/lib/chatbi/backups -name 'chatbi-*.sqlite' -type f | sort | tail -n1)
  runuser -u chatbi -- python3 "$release/ops/rehearse.py" "$latest" "$release/chatbi"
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
  if [[ -f "$backup/chatbi.service" && -x "$old/chatbi" && "$old" != "$root/current" ]]; then
    ln -sfn "$old" "$root/current"
    systemctl daemon-reload
    systemctl restart chatbi
  else
    systemctl stop chatbi chatbi-backup.timer 2>/dev/null || true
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
# The previous Nginx workers can serve requests briefly during a reload.
check_site(){
  for attempt in {1..12}; do
    if grep -qs '^CHATBI_AUTH_MODE=oidc_only$' /etc/chatbi/runtime.env; then
      local root_status session_status
      root_status=$(curl -sk --max-time 5 --resolve chatbi.qingyang.ai:443:127.0.0.1 -o /dev/null -w '%{http_code}' https://chatbi.qingyang.ai/ || true)
      session_status=$(curl -sk --max-time 5 --resolve chatbi.qingyang.ai:443:127.0.0.1 -o /dev/null -w '%{http_code}' https://chatbi.qingyang.ai/api/auth/session || true)
      if [[ $root_status == 302 && $session_status == 401 ]]; then return 0; fi
    elif curl -sfk --max-time 5 --resolve chatbi.qingyang.ai:443:127.0.0.1 https://chatbi.qingyang.ai/ | grep -q 'ChatBI · 智能问数'; then
      return 0
    fi
    sleep 1
  done
  return 1
}
check_site
systemctl enable chatbi
systemctl enable --now chatbi-backup.timer
trap - ERR
echo "ChatBI running at $release"
