#!/bin/sh
# Run remotely only after stage.sh acceptance succeeds.
set -eu
commit=$1
case "$commit" in *[!a-f0-9]*|'') exit 1;; esac
test ${#commit} -eq 40
release=/opt/screenrecorder-releases/$commit
# The public domain of the companion server, e.g. recorder.example.com.
domain=${OWNSCREEN_DOMAIN:?Set OWNSCREEN_DOMAIN to the domain of the companion server.}
case "$domain" in *[!A-Za-z0-9.-]*|'') exit 1;; esac
backup=${2:-${OWNSCREEN_BACKUP:?Pass the backup folder of the running release as the second argument or as OWNSCREEN_BACKUP.}}
test -r "$backup/service"
test -r "$release/release.json"
rollback() {
  trap - EXIT HUP INT TERM
  tar -C /var/www -czf "$backup/failed-v2-media.tar.gz" screenrecords
  chmod 600 "$backup/failed-v2-media.tar.gz"
  tar -C /var/www --same-owner --same-permissions -xzf "$backup/media.tar.gz"
  cp -a "$backup/service" /etc/systemd/system/screenrecorder.service
  if [ -r "$backup/release-environment" ]; then
    cp -a "$backup/release-environment" /etc/screenrecorder/release.env
  fi
  cp -a "$backup/nginx-site" /etc/nginx/sites-available/$domain
  cp -a "$backup/nginx-locations" /etc/nginx/snippets/screenrecords-root-locations.conf
  systemctl daemon-reload
  nginx -t && systemctl reload nginx
  systemctl restart screenrecorder
  echo "Restored the previous application and configuration." >&2
}
trap 'status=$?; if [ "$status" -ne 0 ]; then rollback; fi' EXIT
trap 'exit 1' HUP INT TERM
chown -R screenrecorder:screenrecorder /var/www/screenrecords
umask 077
cat > /etc/screenrecorder/release.env <<EOF
RELEASE_COMMIT=$commit
HOME=/var/lib/screenrecorder
HETZNER_SSH_HOST=
EOF
cat > /etc/systemd/system/screenrecorder.service <<EOF
[Unit]
Description=Sternberg Screen Recorder
After=network.target
[Service]
Type=simple
User=screenrecorder
Group=screenrecorder
WorkingDirectory=$release
EnvironmentFile=/etc/screenrecorder/screenrecorder.env
EnvironmentFile=/etc/screenrecorder/release.env
ExecStart=/usr/bin/node $release/companion/server.mjs
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
CapabilityBoundingSet=
UMask=0077
ReadWritePaths=/var/www/screenrecords /var/lib/screenrecorder
MemoryHigh=768M
MemoryMax=1536M
CPUQuota=200%
[Install]
WantedBy=multi-user.target
EOF
cat > /etc/nginx/snippets/screenrecords-root-locations.conf <<'EOF'
location / {
    proxy_pass http://127.0.0.1:5173;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 2048m;
    proxy_request_buffering off;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
}
EOF
cat > /etc/nginx/sites-available/$domain <<EOF
server {
    server_name $domain;
    include /etc/nginx/snippets/screenrecords-root-locations.conf;
    listen [::]:443 ssl;
    listen 443 ssl;
    ssl_certificate /etc/letsencrypt/live/$domain/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/$domain/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;
}
server {
    listen 80;
    listen [::]:80;
    server_name $domain;
    return 301 https://$domain\$request_uri;
}
EOF
nginx -t
systemctl daemon-reload
systemctl restart screenrecorder
systemctl reload nginx
for attempt in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:5173/api/version > /dev/null; then break; fi
  sleep 1
done
node "$release/tools/test/smoke.mjs" "https://$domain" /var/www/screenrecords "$commit"
sha256sum --check "$backup/media-sha256"
systemctl stop screenrecorder-stage
trap - EXIT HUP INT TERM
echo "Deployed $commit"
