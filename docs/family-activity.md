# Family activity — who is connected, what was used, home / away, battery and place

Everything here is computed and stored on the hub PC only (`data/home.db`, `data/watch.json`).
Nothing is sent to any outside service. Both files are local and never committed.

## What the parents see (admin screen → family → a person)

| Item | Source | Notes |
|---|---|---|
| Connected now | open SSE connections of that person's paired phones | the hub PC itself is not counted |
| Home / away | the hub's LAN scan (`hosts` table, every 5 min) | needs the person's phone chosen once in "בבית או לא בבית"; home = seen in the last 12 min. iPhones with "Private Wi-Fi Address: rotating" change MAC — set it to fixed for the home network |
| Activity | `activity` table: `open`, `command`, `blocked`, `report` | 90 days kept; week totals, 24 hour bars, top 5 items, last 40 rows |
| Blocked attempts | a command the permissions refused | shown in the list and in the week totals |
| Quiet hours | per child, `from`–`to` | use inside the window writes a warning to the hub log (the bell), at most one per 30 min. It blocks nothing |
| Battery and place | reports the phone itself posts | see below |

## What a child sees

The "me" sheet on a non-admin phone states what the parents can see (`/api/me` → `told`).
The hub never reads anything else from the phone: a web app on iOS cannot read battery,
background location, other apps or screen time.

Daniel is an adult (born 2008). Location reporting for him should be his own choice.

## Battery and place — iOS Shortcuts

A web app cannot read these, so the phone sends them itself with a personal automation:

1. Admin screen on the hub PC → the person → "הגדרת דיווח מהנייד". A 36-character key is shown once (only its SHA-256 is stored).
2. On the iPhone: Shortcuts → Automation → new personal automation (time of day, arrive / leave, battery level, charger), "run immediately".
3. Actions: Get Battery Level, Get Current Location, Get Contents of URL.
4. URL `http://<hub>:8787/api/report`, method POST, JSON body: `key`, `battery`, `lat`, `lon`, optional `acc`, `charging`, `wifi`, `note`.

The automation is visible on the phone and its owner can switch it off. It only reaches the hub
while the phone is on the home network (or through the remote-access path in `remote-access.md`).
The exact Shortcuts action names have not been checked on a real iPhone yet.

## API

| Route | Who | What |
|---|---|---|
| `POST /api/report` | anyone holding a valid key | stores a report; 20 bad keys per 10 min per address, then refused |
| `GET /api/family` | admin | adds `watch`: per person `{online, home, battery, charging, reportAt}` |
| `GET /api/family/activity?person=` | admin | full detail for the profile card |
| `POST /api/family/watch` | admin | `{id, mac, quietFrom, quietTo}` |
| `POST /api/family/reportkey` | hub PC only | new key (replaces the old one) |
| `POST /api/family/reportkey-drop` | admin | removes the key and the stored place |

Removing a person deletes their rows, settings and key.

## Code

`hub/src/core/activity.ts` (storage, rules), wiring in `hub/src/core/server.ts` and `hub/src/main.ts`,
UI in `app/app.js` (`loadActivity`, `renderActivity`).
