# KLEIN - guide for every Claude Code session in this repo

KLEIN is the family's self-built smart-home system. This repo holds its code (`app/` web app, `hub/` server, `ops/` scripts,
`docs/`). The **live** system runs on the closet server **klein-server**; this repo is where changes are made, then they
are pushed to the server. The old Windows hub on the PC (`C:\Users\Emmak\HomeHub`) is retired: do not run or change it.

## Talking with the user
- Always answer in **Hebrew, in Hebrew script** (never Hebrew in Latin letters). Simple words, short steps.
- The user writes in masculine form. They prefer that you do the work yourself instead of handing them commands.
- When they must type on the server's own screen, give very short commands (they cannot copy-paste there).

## Reaching the server
Works only from the family PC (it holds the key) and only while on the home network.

| What | Value |
|---|---|
| Server | Ubuntu 24.04, usually `10.0.0.25` (DHCP from the Bezeq router, no reservation). The KLEIN icon finds it by itself if the address changes, saves the current one in `%LOCALAPPDATA%\KLEIN\server.txt` and points the `server` git remote at it. Read that file first if `10.0.0.25` does not answer. |
| User | `klein`, SSH by key only |
| Key on the PC | `~/.ssh/klein_server_ed25519`, server identity in `~/.ssh/known_hosts_klein_server` under the name `klein-server` |
| Code on the server | `~/HomeHub` (git clone of this repo), private data in `~/HomeHub/config` and `~/HomeHub/data` |
| Service | `klein-hub` (systemd), logs `journalctl -u klein-hub -n 100` |
| App | port 8787. HTTPS front door: `https://kleinfamly.duckdns.org` (Caddy → hub, Let's Encrypt via DuckDNS DNS-01; resolves to the tunnel IP 10.77.0.1). Old `http://10.77.0.1:8787` / `http://10.0.0.25:8787` still work. See `docs/decisions.md` 2026-12-11. |

Run a command on the server (Git Bash):

```bash
ssh -q -i ~/.ssh/klein_server_ed25519 -o BatchMode=yes -o UserKnownHostsFile=~/.ssh/known_hosts_klein_server -o HostKeyAlias=klein-server klein@10.0.0.25 '<command>'
```

`HostKeyAlias=klein-server` checks the server's identity by name, so the same command works at any address and refuses any other machine.

Use Git's ssh (`C:\Program Files\Git\usr\bin\ssh.exe`). Windows' own `OpenSSH\ssh.exe` refuses this key because of the key file's permissions. Do not change the key file's permissions.

`sudo` works without a password for the `klein` user. Every system change still needs the user's approval first (see the rules below).

## Shipping a change (method A)
1. On the PC: commit in this repo, `git pull`, then `git push origin main` and `git push server main`.
   The `server` remote is the server's git repo.
2. On the server: `cd ~/HomeHub && git pull --ff-only && sudo systemctl restart klein-hub`.
3. Check: `systemctl is-active klein-hub` and the log above.
4. **No restart near Shabbat.** Never restart the hub in the two hours before Shabbat or a festival starts, nor
   during one. A docs-only change needs no restart and may ship anytime. See `GET /api/shabbat` for the times.

## The app on this PC with full management
The hub fully trusts only requests made on the server itself. The desktop and Start-menu icon **KLEIN** runs
`ops/klein-open.ps1`. That script opens a private SSH tunnel from this PC's `127.0.0.1:8787` to the server, then opens the app
window, so admin screens (family, phone QR codes, permissions) work from the PC. Rebuild the icon with `ops/desktop-app.ps1`.

## Phones
Every iPhone uses the WireGuard tunnel "klein" with On-Demand turned on, and the app added from `http://10.77.0.1:8787`.
So a change of the server's home-network address does not affect the phones. New phone: on the PC in the app, open
the family screen, go to the person's card and press "חיבור אייפון חדש לבית". Details are in `docs/remote-access.md`.

## More reading
- Server setup and rebuild: `ops/linux/README.md`
- Remote access: `docs/remote-access.md`
- Decisions: `docs/decisions.md`
- Vitrea: `docs/vitrea-*.md`

## Rules that always apply
- **Everything that needs Eyal or Maya happens in the KLEIN app.** Approving, paying, opening an account, choosing,
  confirming: build a screen or button for it in the app. Never ask them to do it in a Claude Code chat or on the server.
  The app sends them to the outside site only for the part a person must type there (password, SMS code, credit card).
  Full statement: `docs/decisions.md` (2026-12-14).
- **All logic lives in the hub.** The server is the brain; a device only executes an explicit command and reports its
  state. Never store scene state or timers inside a device (receiver Quick/Smart Select, Vitrea controller scenarios,
  device sleep timers) — build it in the hub so it stays editable in KLEIN. Full statement: `docs/decisions.md` (2026-12-11).
- **Ask before you act.** Get the user's explicit approval before any change to a device, the router, the BIOS, the system,
  the firewall, network settings, or before a download or install. When asking about a download or install, name the
  file, its source and its size.
- **Firewall over SSH.** Before applying a change, arm an undo (see `ops/linux/README.md`). Then check a fresh SSH login.
- **Secrets stay hidden.** Never print, commit or copy into text any of these:
  - `config/secrets.local.json`, `config/vitrea-admin-pass.txt`, `data/vitrea-auth.json`, `data/wireguard/*`
  - SSH private keys, WireGuard keys, Wi-Fi keys, serial numbers, MAC addresses, the Vitrea radio identity
  - stored git credentials

  Move these only as whole files, without opening them.
- **Passwords.** Never type passwords. The user signs in to the router and to other accounts themselves.
- **Vitrea.**
  - Never handle the admin password.
  - Never repeat login attempts in a loop.
  - Keep about 30 seconds between admin sessions on port 11501, and run only one at a time.
  - Respect `data/vitrea-admin.pause`.
  - Never send any of these: reset-controller, network scans, undocumented commands, or scenario status 0 or 2.
  - Change node registration only after the user decides to.
  - Never contact the Vitrea vendor or installer.
  - Every command to a panel goes through its per-panel queue: one at a time, 400 ms apart, read back, and sent again
    up to 3 times if it did not take (lights and switches; shutters are not re-sent). Keep it for every new path.
- **No device control from scripts.** Never turn real devices on or off from a script.
- **RTI** is unplugged on purpose; it is not a problem to report.
- **Data.**
  - Never erase data on the TOSHIBA backup drive.
  - Confirm with the user before deleting files or branches.
  - Never run line-ending fixes over `data/`.
- **Purchases.** Don't push buying new hardware.
- **Git.**
  - Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
  - Merging a pull request needs the user's approval.
