# פרוטוקולי Vitrea VBox — מה שפוענח (נבדק חי מול הבקר 10.0.0.136, 6.12.2026)

הבקר מאזין על שלושה פורטים, וכל אחד מדבר פרוטוקול שונה:

| פורט | למי | אימות | מה אפשר |
|---|---|---|---|
| 11501 | כלי הגדרות / בקרה ("VTU") | login לאדמין נדרש לכתיבה ולפרטים | **זה מה שהשרת שלנו משתמש בו מאז 9.12.2026**: קריאה חיה ושליטה בכל סוגי המקשים |
| 11503 | אפליקציית הטלפון ("VTP") | כן (משתמש+סיסמה) | שליטה מלאה; היה בשימוש עד 8.12.2026, היום גיבוי בלבד |
| 11502 | מערכות בקרה (RTI/Control4/HA) | **אין** | שליטה ASCII + קריאת פרמטרים |

## 11503 — פרוטוקול האפליקציה (VTP) — היסטורי, לא בשימוש שוטף
- Frame: `56 54 50 3E` (יוצא) / `56 54 50 3C` (נכנס), opcode, len(בايט אחד = payload+2), msgId, payload, checksum (סכום כל הקודמים mod 256).
- התחברות (op 0x01): שם משתמש וסיסמה, כל אחד באורך בايט אחד + טקסט UTF-16LE. הצלחה = הד של op 0x01 עם אסימון 4 בايט, או ACK (op 0x00) עם קוד 0.
- גרסת הבקר שהוחזרה: 6.3.2.
- כל שאר הפקודות מתועדות ב-`hub/src/adapters/vitrea.ts`.

## 11501 — פרוטוקול הכלי/בקרה (VTU) — פוענח חלקית
- Frame שונה מ-11503: קידומת `56 54 55` (**"VTU"**, הבايт השלישי U=0x55 ולא P), direction, cmd, **len בשני בايטים big-endian** (=payload+2), msgId, payload, checksum.
- **קריאות סיכום פתוחות בלי שום אימות** (כל מכשיר ברשת הביתית מקבל אותן):
  - 0x1d RoomCount → 21 חדרים (מזהים 0–20).
  - 0x24 NodeCount → 34 יחידות.
  - 0x12 → מחרוזת מיקום "Jerusalem" (UTF-16LE).
  - 0x0a → מידע בקר/אסימון. 0x10 → חותמת זמן/תאריך. 0x13, 0x15, 0x33, 0x35, 0x3f → מבני דגלים/מונים.
  - 0x1c → רשימה בת 3 פריטים (0,1,2) — ייתכן שאלה משתמשים; לא אומת.
- **login של Eyal נדחה כאן (ERROR)** — האפליקציה והכלי משתמשים במאגר משתמשים נפרד. ל-11501 צריך משתמש אדמין/מתקין.
- קריאות "פרטים" לפי מזהה (0x1a חדר, 0x1f יחידה, 0x2b מפסק) מחזירות ERROR בלי login אדמין. כלומר פרטים וכתיבה חסומים מאחורי אדמין.
- טווח opcodes 0x40+ גרם ל-RESET של החיבור בבקר — לא ממשיכים ל-fuzz שם על בקר חי.

## 11502 — מערכות בקרה (אומת חי חלקית 6.12.2026)
- **בלי אימות בכלל.** הלקוח שולח `P:VITREA\r\n` ("אני מערכת בקרה") ומקבל שליטה. חיבור אחד בכל רגע.
- שליטה ב-ASCII: `H:N{node:03d}:{key}:O:{sec:03d}` הדלקה, `...:F` כיבוי, `...:T` toggle, `H:NALL:G` מצב הכל.
- קריאת פרמטרים בבינארי "VTH" (קריאה בלבד). אין פקודות כתיבה/משתמשים.
- **נבדק חי:**
  - כל עוד ה-RTI היה מחובר, הבקר קיבל את חיבור ה-TCP שלנו אבל לא ענה כלום (0 בתים).
  - אחרי ניתוק ה-RTI: `P:VITREA` מחזיר `S:PSW:OK`, ופקודות מחזירות `OK`.
  - **הפקודות שלנו לא הזיזו שום אור.** על `H:N018:2:O:000`, `H:N018:2:F` ו-`H:N018:3:D:000:100` חזר תמיד אותו הד `E:N018:1:005`. הפורמט הנכון לקושחה 6.3.2 לא פוענח.
  - הבקר לא דחף לנו אירועים כשהדליקו אור במתג הקיר (60 שניות האזנה).
  - `H:NALL:G` החזיר פעם אירוע אחד ופעם רק `OK`.

## ניהול משתמשים — איפה זה עומד
> **עודכן 9.12.2026:** פרטי האדמין של 11501 נמצאים (בקובץ מקומי במחשב הבית בלבד), והשרת עובד דרכו. החלק שלמטה מתאר את המצב ב-6.12.2026.
- **לא קיים בשום פרוטוקול פתוח.** זה חי רק בכלי ההגדרות הקנייני של Vitrea.
- ב-11501 יש כנראה פקודות כאלה, אבל הן חסומות מאחורי login אדמין/מתקין שאין לנו. Eyal (משתמש אפליקציה) נדחה שם.
- **נעילה (6.12.2026):** אחרי ניסיונות כניסה רבים, כל כניסה ל-11503 נדחית בקוד 2, גם אחרי 25 דקות בלי ניסיונות. ראו `decisions.md`.
- **מסקנה:** כדי לנהל משתמשים/סיסמאות בלי Vitrea צריך את פרטי האדמין של 11501, או ללכוד תעבורה של הכלי הקנייני. לשליטה היומית — לא צריך את זה כלל; יש לנו שליטה מלאה דרך 11503.

## אזהרת אבטחה (חשוב)
- **11502 מאפשר לכל מכשיר ברשת הביתית לשלוט בכל הבית בלי סיסמה.** גם 11501 חושף הגדרות בלי אימות.
- אורח ב-Wi-Fi, או כל מכשיר פרוץ ברשת, יכול לכבות/להדליק הכל. שווה בהמשך לחסום את הבקר ברמת הראוטר כך שרק השרת שלנו (והטלפונים) יגיעו אליו.

## Admin channel (TCP 11501) as the hub's live-state source — stage 1, read only (2026-12-09)

`hub/src/adapters/vitrea-admin.ts`. Used when the device has `adminPort` in `config/home.json` and the
local file `config/vitrea-admin-pass.txt` exists; the hub then stops logging in to 11503 on its own.

- Frame `56 54 55 3E|3C`, opcode, 2-byte length, msgId, payload, checksum. Replies are matched by msgId.
- The file can send only: login `0x01`, room list `0x1d`, room `0x1a`, node list `0x24`,
  key parameters `0x2b [node, key]`, key status `0x29 [node, key]`. No write opcode exists in it.
- Key parameters reply: `[node, key, class (255 = in use), category, room, 7 bytes, nameLen, name UTF-16LE]`.
- Key status reply: `[node, key, status letter, ratio, timerHi, timerLo, line quality, ackNeeded]`.
  Line quality `255` = no radio contact; the app shows such a key as "אין קשר למתג" instead of its stale state.
- Admin key numbers start at 0 and include unused slots (on 8-slot switches the odd slots are the loads).
  Entity ids keep the app-channel numbering: index among the node's keys that are in use.
  A node is followed only if its key names equal the stored map, key by key.
- All used keys are read every 3 s (about 2 ms per read), which also keeps the session alive.
  A rejected login is never retried until the password file changes. ~30 s between sessions.
- `data/vitrea-admin.pause` (any content): the hub releases the channel for the backup / restore tools.

Not in this stage: commands (the app answers that it only shows state), scenarios, rebuilding an existing map.

### Stage 2 (2026-12-09): on / off for plain lights

One control opcode was added to the admin reader: SetKeyStatus `0x28 [node, key, 'O' | 'F', ratio, timerHi, timerLo]`.
The adapter uses it only for keys of kind light that are not dimmable, only for `on` / `off`, and refuses a key
whose switch has no radio contact. The key is read back 0.5 s later. Dimmers, blinds, boilers, heaters and
scenarios still answer "not checked yet" until each was verified on the real house.
Verified live on node 25 (guest toilet), seen by Maya.

### Stage 3 (2026-12-09): every key kind

Superseding stage 2: the adapter now sends SetKeyStatus for every key kind (see `adminCommand` in `hub/src/adapters/vitrea.ts`):
toggle / dual-pole / AC: `O`/`F`; dimmer: `O` + ratio 1-100, `F` for 0; blind and curtain: `O` + 100 (open), 0 (close), 255 (stop) or a position;
boiler: `O`, ratio 0, timer in seconds (5-240 min), `F` to stop. Verified on a real device: plain light (node 25) and the parents' boiler (node 12).
Not yet seen on the real house: dimmer drag, blind/curtain, AC, fireplace gas valve.
Controller scenarios are not run: SetScenarioStatus takes a number, and the numbers on this channel cannot be matched to the names.

### Replaced switches (2026-12-09)

The four hex digits printed on a wall switch are the last two bytes of its serial in the controller's node table.
When a switch was replaced on the wall, the controller can hold two records: the old node (names, no radio
contact) and the new one (factory key names, alive). `replaced` on the Vitrea device in `config/home.json`
maps old node -> new node; the hub then shows and commands the old node's names on the new node's keys
(same model, same key slots). Nothing is changed on the controller. First case: parents' room, 33 -> 37,
confirmed by pressing each key and watching the pushes.
A second admin login while a session is open gets no answer (one admin session at a time).

### Pairing window (2026-12-09)

`0x14 [1]` opens the controller's join window, `0x14 [0]` closes it; the reply is a `0x14 [state, 0]` frame, not an ACK.
Switches that were replaced on the wall and never paired joined on their own within 3 seconds of the window opening,
with no key press. The controller announces each with `0xc8 [status, nodeNo, 8-byte address]` and gives it the next free
node number. Kitchen/dining became node 39 and Kai's room node 38; both are followed through `replaced` (18 -> 39, 22 -> 38).
A full flash image was taken first with `ops/vitrea-box-image.mjs`. The window was open for four minutes, once.

**Lost after a controller drop (12.12.2026):** the controller went silent for about 30 s at 17:36 on 12.12. From the next
layout read on, nodes 39 and 38 carry no keys, so 18 -> 39 and 22 -> 38 are skipped and their 8 keys are not followed
(89 -> 81). Up to that moment all 89 keys were followed and commanded. No `SaveDataToFlash 0x8c` after the 9.12 window is
recorded; the likely cause is that the join was held in RAM only. Re-joining (window `0x14`, then `0x8c`) changes the
controller and waits for an explicit decision.

**Re-joined and saved (13.12.2026):** with Eyal's explicit OK, `ops/vitrea-rejoin.mjs` opened the window for two minutes.
Both switches joined again within 4 seconds, with no key press, but the numbers came out swapped: kitchen/dining (type 75, 8 keys)
is now node 38 and Kai's room (type 18, 6 keys) node 39, so `replaced` is now 18 -> 38, 22 -> 39. Match a re-joined switch by its
type, never by its number. `0x8c [0xff]` gave no reply frame, but a second flash image taken right after differs from the one taken
before in 56 pages, so the join is in flash. The radio identity `0x0a` was compared by hash against the lab log: unchanged.
A full flash image was taken before and after (`data/vitrea-image/`, on the server). The hub reads the layout once per process,
so a restart is needed after a re-join.
