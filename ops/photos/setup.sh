#!/usr/bin/env bash
# Start Immich for the first time, after prepare-disk.sh and after Docker is installed.
#   sudo ops/photos/setup.sh
set -euo pipefail
cd "$(dirname "$0")"

mountpoint -q /srv/photos || { echo "STOP: the photo drive is not mounted on /srv/photos"; exit 1; }
command -v docker >/dev/null || { echo "STOP: Docker is not installed"; exit 1; }

if [ ! -f .env ]; then
  cp example.env .env
  sed -i "s/^DB_PASSWORD=.*/DB_PASSWORD=$(tr -dc A-Za-z0-9 </dev/urandom | head -c 32)/" .env
  chmod 600 .env
  chown klein:klein .env
fi
mkdir -p /srv/photos-db

install -m 644 klein-photos.service /etc/systemd/system/klein-photos.service
systemctl daemon-reload
systemctl enable --now klein-photos.service
echo "Immich is starting. Check: curl -s http://127.0.0.1:2283/api/server/ping"
