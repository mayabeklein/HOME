#!/bin/sh
# Nightly backup of the home hub on the Linux server (same as backup.ps1): consistent SQLite snapshot (VACUUM INTO)
# + config + the household records in data. Keeps the newest 14 dated folders; named ones are kept for good.
set -eu
umask 077
root=$(cd "$(dirname "$0")/.." && pwd)
node=$(command -v node || echo /opt/node/bin/node)
dir="$root/backups/$(date +%Y-%m-%d_%H%M)"
mkdir -p "$dir/data"

[ -f "$root/data/home.db" ] && "$node" --disable-warning=ExperimentalWarning "$root/ops/backup-db.mjs" "$root/data/home.db" "$dir/home.db"
cp -p "$root"/config/* "$dir/"
[ -f "$root/data/vitrea-map.json" ] && cp -p "$root/data/vitrea-map.json" "$dir/"
# the household's own records: family and permissions, house structure, schedules, equipment register, remote-access setup
cp -p "$root"/data/*.json "$dir/data/" 2>/dev/null || true
[ -d "$root/data/wireguard" ] && cp -rp "$root/data/wireguard" "$dir/data/"

ls -1d "$root"/backups/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]_[0-9][0-9][0-9][0-9] 2>/dev/null | sort -r | tail -n +15 | while read -r old; do rm -rf "$old"; done
echo "backup ok: $dir"
