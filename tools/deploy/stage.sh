#!/bin/sh
# Run remotely with the tested release's full commit as the first argument.
set -eu
commit=$1
case "$commit" in *[!a-f0-9]*|'') exit 1;; esac
test ${#commit} -eq 40
release=/opt/screenrecorder-releases/$commit
test -r "$release/release.json"
stage_root=/var/lib/screenrecorder/stage-$(printf '%.7s' "$commit")
test ! -e "$stage_root"
cp -a /var/www/screenrecords "$stage_root"
chown -R screenrecorder:screenrecorder "$stage_root"
umask 077
cat > /run/screenrecorder-stage.env <<EOF
PORT=5840
RECORDINGS_DIR=$stage_root
RELEASE_COMMIT=$commit
HETZNER_SSH_HOST=
HOME=/var/lib/screenrecorder
EOF
cat > /run/systemd/system/screenrecorder-stage.service <<EOF
[Unit]
Description=Screenrecorder isolated acceptance release
[Service]
User=screenrecorder
Group=screenrecorder
WorkingDirectory=$release
EnvironmentFile=/etc/screenrecorder/screenrecorder.env
EnvironmentFile=/run/screenrecorder-stage.env
ExecStart=/usr/bin/node $release/companion/server.mjs --port 5840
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
ReadWritePaths=/var/lib/screenrecorder
MemoryHigh=768M
MemoryMax=1536M
CPUQuota=200%
EOF
systemctl daemon-reload
systemctl start screenrecorder-stage
for attempt in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:5840/api/version > /dev/null; then break; fi
  sleep 1
done
node "$release/tools/test/smoke.mjs" http://127.0.0.1:5840 "$stage_root" "$commit"
