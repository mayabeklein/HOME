# KLEIN on klein-server (Ubuntu 24.04)

The live hub runs on the closet server. These files are the server's own setup, kept here so it can be rebuilt.
No secrets are in this folder: `config/`, `data/` (including `data/wireguard/`) live only on the server and in its backups.

| File | Goes to | What it does |
|---|---|---|
| `klein-hub.service` | `/etc/systemd/system/` | Runs the hub from boot, restarts it if it stops. Logs: `journalctl -u klein-hub` |
| `klein-backup.service`, `klein-backup.timer` | `/etc/systemd/system/` | Nightly backup at 03:30 with `ops/backup.sh` (keeps 14) |
| `52klein-auto-reboot` | `/etc/apt/apt.conf.d/` | Security updates install by themselves; when one needs a restart, the server restarts itself at 04:00 (after the backup, before the 05:00 schedules) |
| `nftables.conf` | `/etc/nftables.conf` | Firewall: SSH and the app from the home network only, the app over the tunnel, WireGuard UDP 51820 from anywhere |

## Rebuild in short

1. Ubuntu Server 24.04, user `klein`, SSH by key.
2. `sudo apt-get install libatomic1 wireguard-tools`; Node 26 from nodejs.org unpacked in `/opt/node`.
3. Code in `~/HomeHub` (this repo's `app`, `hub`, `ops`); restore `config/` and `data/` from the latest backup.
4. `sudo install -m 600 ~/HomeHub/data/wireguard/klein.conf /etc/wireguard/klein.conf` then `sudo systemctl enable --now wg-quick@klein`.
5. Copy the units, `nftables.conf` and `52klein-auto-reboot` into place, then `sudo systemctl daemon-reload` and
   `sudo systemctl enable --now klein-hub klein-backup.timer nftables`.

When changing the firewall over SSH, arm an undo first: `sudo systemd-run --on-active=120 /usr/sbin/nft flush ruleset`,
apply, check a fresh SSH login, then `sudo systemctl stop <the run unit>.timer`.

Never run line-ending fixes over `data/`: it corrupts `home.db`.
