// Home hub - entry point.  Run:  node hub/src/main.ts
// Reads config/home.json and config/secrets.local.json (local only, never committed).
import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { State } from './core/state.ts';
import { Db } from './core/db.ts';
import { startServer } from './core/server.ts';
import type { Adapter, DeviceConfig, Entity, HubContext } from './types.ts';
import { PollAdapter } from './adapters/base.ts';
import { HostAdapter } from './adapters/host.ts';
import { InternetAdapter } from './adapters/internet.ts';
import { LanScanAdapter } from './adapters/lanscan.ts';
import { MarantzAdapter } from './adapters/marantz.ts';
import { PioneerAdapter } from './adapters/pioneer.ts';
import { SamsungAdapter } from './adapters/samsung.ts';
import { CastAdapter } from './adapters/cast.ts';
import { RtiAdapter } from './adapters/rti.ts';
import { IppAdapter } from './adapters/ipp.ts';
import { RemoteAdapter, phoneSetup } from './adapters/remote.ts';
import { VitreaAdapter, mapCatalog } from './adapters/vitrea.ts';
import { Family } from './core/family.ts';
import { Activity } from './core/activity.ts';
import { Inventory } from './core/inventory.ts';
import { Schedules } from './core/schedules.ts';
import { Shabbat } from './core/shabbat.ts';
import { Labels } from './core/labels.ts';
import { Today } from './core/today.ts';
import { Photos } from './core/photos.ts';
import { Push } from './core/push.ts';
import { Shopping } from './core/shopping.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const configDir = process.env.HOME_CONFIG ?? join(root, 'config');
const dataDir = process.env.HOME_DATA ?? join(root, 'data');
mkdirSync(dataDir, { recursive: true });

const config = JSON.parse(readFileSync(join(configDir, 'home.json'), 'utf8'));
const secretsPath = join(configDir, 'secrets.local.json');
const secrets = existsSync(secretsPath) ? JSON.parse(readFileSync(secretsPath, 'utf8')) : {};

const state = new State();
const db = new Db(dataDir);
const started = Date.now();
const devices: DeviceConfig[] = config.devices;
const critical = new Set(devices.filter(d => d.critical).map(d => d.id));

// The list of rooms and items for permissions: from the saved house map, so it works even while the controller is offline.
// how a command reads in the house log
const SAID: Record<string, string> = { on: 'הדלקה', off: 'כיבוי', open: 'פתיחה', close: 'סגירה', stop: 'עצירה', run: 'הפעלה' };
const said = (action: string, value?: number) => action === 'level' ? `עמעום ל-${value}%` : action === 'position' ? `הזזה ל-${value}%`
  : action === 'on' && value !== undefined ? `הדלקה ל-${value} דק׳` : (SAID[action] ?? action) + (value !== undefined ? ' ' + value : '');

const catalog = () => {
  const live = state.list().filter(e => e.id.startsWith('vitrea.')).map(e => ({ id: e.id, name: e.name, kind: e.kind, room: e.room ?? 'ללא חדר' }));
  if (live.length) return live;
  const f = join(dataDir, 'vitrea-map.json');
  return existsSync(f) ? mapCatalog(JSON.parse(readFileSync(f, 'utf8')), devices.find(d => d.type === 'vitrea')?.names) : [];
};
const family = new Family(dataDir, catalog);
const labels = new Labels(dataDir);

// The house by spaces (config/spaces.json) laid over the catalog; `can` leaves out what the viewer may not see.
type CatItem = { id: string; name: string; kind: string; room: string };
// Once the structure is edited from the app it lives in data/house.json: from then on that file, not the repo default, is the truth.
const houseFile = join(dataDir, 'house.json');
// Same for moments: once a parent builds or changes one in the app, data/moments.json is the truth.
const momentsFile = join(dataDir, 'moments.json');
// A step of a moment: a group by name, one item by its original name, or (the older form) items by kind / word / floor.
type MStep = { group?: string; item?: string; kinds?: string[]; name?: string; floor?: string; action: string };
type Mo = { name: string; icon?: string; scenes?: string[]; do?: MStep[] };
const spacesFor = (can: (it: CatItem) => boolean, withEmpty = false) => {
  const f = join(configDir, 'spaces.json');
  const cfg: { spaces?: { name: string; floor?: string; fav?: boolean; rooms?: string[]; items?: string[] }[]; moments?: Mo[]; groups?: { name: string; match: { kinds: string[]; name?: string; floor?: string }[] }[]; setAside?: string[] } = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {};
  if (existsSync(houseFile)) cfg.spaces = JSON.parse(readFileSync(houseFile, 'utf8')).spaces;
  if (existsSync(momentsFile)) cfg.moments = JSON.parse(readFileSync(momentsFile, 'utf8')).moments;
  const all = catalog() as CatItem[];
  const out = (cfg.spaces ?? []).map(s => ({ name: s.name, floor: s.floor ?? '', fav: !!s.fav, items: [] as { id: string; name: string; kind: string }[] }));
  const byItem = new Map<string, number>(), byRoom = new Map<string, number>();
  (cfg.spaces ?? []).forEach((s, i) => { for (const n of s.items ?? []) byItem.set(n.trim(), i); for (const r of s.rooms ?? []) byRoom.set(r, i); });
  for (const it of all) {
    if (it.kind === 'scene' || !can(it)) continue;
    let i = byItem.get(it.name.trim()) ?? byRoom.get(it.room);
    if (i === undefined) { i = out.findIndex(s => s.name === it.room && s.floor === 'עוד'); if (i < 0) i = out.push({ name: it.room, floor: 'עוד', fav: false, items: [] }) - 1; }
    out[i].items.push({ id: it.id, name: it.name, kind: it.kind });
  }
  const scenes = all.filter(it => it.kind === 'scene');
  const floorOf = (it: CatItem) => (cfg.spaces ?? [])[byItem.get(it.name.trim()) ?? byRoom.get(it.room) ?? -1]?.floor;
  // A moment is carried out by KLEIN itself: "do" picks items by kind (and optionally by a word in the name) and gives the action.
  // The controller's own scenarios ("scenes") stay supported for a channel that can run them.
  // "setAside": items left out of every group and moment for now (e.g. a switch that has lost its link), still controllable one by one.
  const aside = new Set(cfg.setAside ?? []);
  const pick = (d: { kinds?: string[]; name?: string; floor?: string }) => all.filter(it => !aside.has(it.id) && (d.kinds ?? []).includes(it.kind) && (!d.name || it.name.includes(d.name)) && (!d.floor || floorOf(it) === d.floor));
  const groupItems = (n: string) => { const seen = new Set<string>(); return ((cfg.groups ?? []).find(g => g.name === n)?.match ?? []).flatMap(pick).filter(it => !seen.has(it.id) && seen.add(it.id)); };
  const stepItems = (d: MStep) => d.group ? groupItems(d.group) : d.item ? all.filter(it => it.name.trim() === d.item!.trim()) : pick(d);
  const moments = (cfg.moments ?? []).map(m => ({ name: m.name, icon: m.icon ?? '',
    steps: m.do ? m.do.flatMap(d => stepItems(d).map(it => ({ it, action: d.action })))
      : (m.scenes ?? []).map(n => ({ it: scenes.find(s => s.name.trim() === n.trim()), action: 'run' })) }))
    .filter(m => m.steps.length && m.steps.every(s => s.it && can(s.it))).map(m => ({ ...m, steps: m.steps.map(s => ({ id: s.it!.id, action: s.action })) }));
  // A group is a named set of items ("אורות חוץ") that the timetable can switch in one go. Its members are worked out
  // each time, so an item added later is included.
  const groups = (cfg.groups ?? []).map(g => { const items = groupItems(g.name);
    return { name: g.name, kind: items.length && items.every(it => it.kind === 'blind') ? 'blindgroup' : 'group', ids: items.map(it => it.id) }; }).filter(g => g.ids.length);
  return { spaces: withEmpty ? out : out.filter(s => s.items.length), moments, groups };
};
// What people see: names and notes from data/labels.json. Matching inside the hub stays on the original names.
const labelled = (r: ReturnType<typeof spacesFor>) => ({
  spaces: r.spaces.map(s => ({ ...s, items: s.items.map(it => ({ ...it, name: labels.name(it.id, it.name), orig: it.name, note: labels.note(it.id) })) })),
  moments: r.moments.map(m => ({ ...m, name: labels.moment(m.name), orig: m.name })),
});
type Sp = { name: string; floor?: string; fav?: boolean; rooms?: string[]; items?: string[] };
const houseEdit = (op: string, b: Record<string, unknown>): void => {
  const spaces: Sp[] = JSON.parse(readFileSync(existsSync(houseFile) ? houseFile : join(configDir, 'spaces.json'), 'utf8')).spaces ?? [];
  const name = String(b.name ?? '').trim().slice(0, 30), floor = String(b.floor ?? '').trim().slice(0, 30);
  const sp = op === 'add' ? undefined : spaces.find(s => s.name === String(b.space ?? ''));
  if (op !== 'add' && !sp) throw new Error('המרחב לא נמצא');
  const free = () => { if (!name) throw new Error('חסר שם'); if (spaces.some(s => s.name === name && s !== sp)) throw new Error('כבר יש מרחב בשם הזה'); };
  switch (op) {
    case 'rename': free(); sp!.name = name; break;
    case 'floor': if (!floor) throw new Error('חסרה קומה'); sp!.floor = floor; break;
    case 'add': free(); if (!floor) throw new Error('חסרה קומה'); spaces.push({ name, floor, items: [] }); break;
    case 'remove':
      if (spacesFor(() => true, true).spaces.find(s => s.name === sp!.name)?.items.length) throw new Error('אפשר למחוק רק מרחב ריק');
      spaces.splice(spaces.indexOf(sp!), 1); break;
    case 'move': {
      const item = String(b.item ?? '').trim();
      if (!catalog().some(i => i.name.trim() === item)) throw new Error('הפריט לא נמצא');
      for (const s of spaces) if (s.items) s.items = s.items.filter(n => n.trim() !== item);
      (sp!.items ??= []).push(item); break;
    }
    default: throw new Error('פעולה לא מוכרת');
  }
  writeFileSync(houseFile + '.tmp', JSON.stringify({ version: 1, spaces }, null, 2));
  renameSync(houseFile + '.tmp', houseFile);
  ctx.log('info', 'hub', `מבנה הבית עודכן · ${{ rename: 'שינוי שם', floor: 'שינוי קומה', add: 'מרחב חדש', remove: 'מחיקת מרחב', move: 'העברת פריט' }[op]}: ${String(b.item ?? b.space ?? name)}`);
};
// ---- the moment builder (parents): name, icon and steps; saved for everyone ----
const MICONS = ['moon', 'bed', 'door', 'blind', 'ac', 'light', 'sun', 'sofa', 'film', 'glass', 'star', 'boiler', 'fan', 'bell', 'power'];
const KINDHE: Record<string, string> = { light: 'אורות', blind: 'תריסים', button: 'מתגים', boiler: 'דוד', fan: 'מאווררים', switch: 'מפסקים' };
const actsFor = (kind: string) => kind === 'blind' || kind === 'blindgroup' ? ['close', 'open'] : ['off', 'on'];
const momentsRaw = (): Mo[] => JSON.parse(readFileSync(existsSync(momentsFile) ? momentsFile : join(configDir, 'spaces.json'), 'utf8')).moments ?? [];
const groupsCfg = (): { name: string; match: unknown[] }[] => JSON.parse(readFileSync(join(configDir, 'spaces.json'), 'utf8')).groups ?? [];
const momentsInfo = () => {
  const sp = spacesFor(() => true, true), gcfg = groupsCfg();
  const items = sp.spaces.flatMap(s => s.items.map(it => ({ name: it.name, shown: labels.name(it.id, it.name), kind: it.kind, space: s.name, acts: actsFor(it.kind) })));
  // the older steps (by kind / word / floor) are shown as the group that means the same, when there is one
  const asGroup = (d: MStep) => { if (d.group || d.item) return d; const k = JSON.stringify({ kinds: d.kinds, name: d.name, floor: d.floor });
    const g = gcfg.find(g => g.match.length === 1 && JSON.stringify({ kinds: (g.match[0] as MStep).kinds, name: (g.match[0] as MStep).name, floor: (g.match[0] as MStep).floor }) === k); return g ? { group: g.name, action: d.action } : d; };
  const label = (d: MStep) => d.group ? d.group : d.item ? (items.find(i => i.name.trim() === d.item!.trim())?.shown ?? d.item) : [d.name ? d.name + 'ים' : KINDHE[(d.kinds ?? [])[0]] ?? 'פריטים', d.floor].filter(Boolean).join(' · ');
  return {
    moments: momentsRaw().map(m => ({ name: m.name, shown: labels.moment(m.name), icon: m.icon ?? '', fixed: !m.do, used: schedules.usedBy(MOMENT + m.name),
      steps: (m.do ?? []).map(asGroup).map(d => ({ ...d, label: label(d), acts: d.group ? actsFor(sp.groups.find(g => g.name === d.group)?.kind ?? 'group') : d.item ? actsFor(items.find(i => i.name.trim() === d.item!.trim())?.kind ?? '') : actsFor((d.kinds ?? [])[0] ?? '') })) })),
    groups: sp.groups.map(g => ({ name: g.name, count: g.ids.length, acts: actsFor(g.kind) })),
    items, icons: MICONS,
  };
};
const momentEdit = (op: string, b: Record<string, unknown>): void => {
  const list = momentsRaw(), orig = String(b.orig ?? '');
  const m = orig ? list.find(x => x.name === orig) : undefined;
  if (orig && !m) throw new Error('הרגע לא נמצא');
  if (op === 'remove') {
    if (!m) throw new Error('הרגע לא נמצא');
    const used = schedules.usedBy(MOMENT + m.name);
    if (used.length) throw new Error('הרגע מופעל בתזמון "' + used[0] + '". קודם משנים או מוחקים את התזמון.');
    list.splice(list.indexOf(m), 1);
  } else if (op === 'save') {
    const typed = String(b.name ?? '').trim().slice(0, 30);
    if (!typed) throw new Error('חסר שם לרגע');
    // the name field shows what people see; if it was not changed, the moment keeps its inner name
    const name = m && typed === labels.moment(m.name) ? m.name : typed;
    if (list.some(x => x !== m && (x.name === name || labels.moment(x.name) === name))) throw new Error('כבר יש רגע בשם הזה');
    const icon = MICONS.includes(String(b.icon)) ? String(b.icon) : 'star';
    const gnames = new Set(groupsCfg().map(g => g.name)), cat = catalog();
    const raw = Array.isArray(b.steps) ? b.steps as MStep[] : [];
    if (!raw.length) throw new Error('צריך לפחות פעולה אחת');
    if (raw.length > 20) throw new Error('עד 20 פעולות ברגע');
    const steps: MStep[] = raw.map(s => {
      const action = String(s?.action ?? '');
      if (s?.group) { if (!gnames.has(String(s.group))) throw new Error('הקבוצה "' + s.group + '" לא נמצאה'); const gk = spacesFor(() => true, true).groups.find(g => g.name === String(s.group))?.kind ?? ''; if (!actsFor(gk).includes(action)) throw new Error('פעולה לא מתאימה ל' + s.group); return { group: String(s.group), action }; }
      if (s?.item) { const it = cat.find(i => i.name.trim() === String(s.item).trim()); if (!it) throw new Error('הפריט "' + s.item + '" לא נמצא'); if (!actsFor(it.kind).includes(action)) throw new Error('פעולה לא מתאימה ל' + it.name); return { item: it.name, action }; }
      if (Array.isArray(s?.kinds) && s.kinds.length && s.kinds.every(k => KINDHE[k])) { if (!actsFor(String(s.kinds[0])).includes(action)) throw new Error('פעולה לא מתאימה'); return { kinds: s.kinds.map(String), ...(s.name ? { name: String(s.name) } : {}), ...(s.floor ? { floor: String(s.floor) } : {}), action }; }
      throw new Error('פעולה לא מוכרת ברגע');
    });
    if (steps.some(s => !['on', 'off', 'open', 'close'].includes(s.action))) throw new Error('פעולה לא מוכרת');
    const next: Mo = { name, icon, do: steps };
    if (m) {
      list[list.indexOf(m)] = next;
      if (name !== m.name) { schedules.retarget(MOMENT + m.name, MOMENT + name); if (labels.moment(m.name) !== m.name) labels.edit('moment', { from: m.name, to: '' }); }
    } else list.push(next);
  } else throw new Error('פעולה לא מוכרת');
  writeFileSync(momentsFile + '.tmp', JSON.stringify({ version: 1, moments: list }, null, 2));
  renameSync(momentsFile + '.tmp', momentsFile);
  ctx.log('info', 'hub', `רגעים עודכנו · ${op === 'remove' ? 'מחיקה' : orig ? 'שינוי' : 'רגע חדש'}: ${String(b.name ?? orig)}`);
  broadcast('labels', {});
};
const inventory = new Inventory(dataDir, secretsPath, devices);
inventory.overlay(devices);

let vitrea: VitreaAdapter | undefined;
const byDevice = new Map<string, PollAdapter>();
let onlineFn: (person: string) => number = () => 0;
// What parents see about each phone's use of the app. Local only (data/home.db, data/watch.json).
const activity = new Activity(dataDir, db, { online: id => onlineFn(id), warn: msg => ctx.log('warn', 'family', msg) });
// The family photo library: files on the photos drive, index in home.db. Built here, no outside app.
const photos = new Photos(dataDir, db.db, process.env.HOME_PHOTOS ?? config.photos?.root ?? '/srv/photos/library', (level, msg) => ctx.log(level, 'photos', msg),
  process.env.HOME_ARCHIVE ?? config.photos?.archive ?? '/mnt/toshiba');
// Notifications to the family's iPhones (Web Push, built here). Only a short, chosen list of alerts goes out; see notify().
const push = new Push(dataDir, (level, msg) => ctx.log(level, 'push', msg));
// Household shopping: shared list, pantry, public price files of the chains, basket comparison, receipts. The hub never pays or logs in to a shop.
const shopping = new Shopping(dataDir, db.db, family, (level, msg) => ctx.log(level, 'shopping', msg), (title, body) => alert('shop', 'shop', 60, title, body));
const { broadcast, online } = startServer({
  host: config.server?.host ?? '127.0.0.1', port: config.server?.port ?? 8787,
  appDir: join(root, 'app'), state, db, family, inventory, started, controlEnabled: !!config.control?.enabled,
  phone: id => phoneSetup(dataDir, id),
  // a monitored device was renamed, moved to another address, added or removed: start afresh (the supervisor brings the hub back)
  restart: () => { ctx.log('info', 'hub', 'רישום הציוד השתנה · המערכת עולה מחדש'); setTimeout(() => process.exit(0), 500); },
  command: (entity, action, value, who) => runCommand(entity, action, value, who),
  schedules: () => schedules,
  shabbat: () => shabbat,
  today: can => today.get(new Date(), can),
  activity,
  spaces: can => labelled(spacesFor(can)),
  house: { get: () => labelled(spacesFor(() => true, true)).spaces, edit: houseEdit },
  moments: { get: momentsInfo, edit: momentEdit },
  labels,
  photos,
  push,
  shopping,
  relabel: r => {
    const e = r.id ? state.entities.get(r.id) : undefined;
    if (e) broadcast('entity', labels.present(e));
    broadcast('labels', {});
    ctx.log('info', 'hub', 'שינוי טקסט באפליקציה · ' + r.what);
  },
  setup: {
    // Entered by the user on the hub PC. Tested against the controller first; saved locally only on success.
    vitrea: async (user, password) => {
      if (!vitrea) return { ok: false, error: 'Vitrea לא מוגדר ב-home.json' };
      const res = await vitrea.useCredentials(user, password);
      if (res.ok) {
        const cur = existsSync(secretsPath) ? JSON.parse(readFileSync(secretsPath, 'utf8')) : {};
        cur.vitrea = { user, password };
        writeFileSync(secretsPath, JSON.stringify(cur, null, 2));
        ctx.log('info', 'vitrea', `משתמש האפליקציה הוגדר (${user}) והחיבור נבדק בהצלחה`);
      } else ctx.log('warn', 'vitrea', `ניסיון הגדרת משתמש נכשל: ${res.error}`);
      return res;
    },
  }
});

// Control is opened per device in home.json (control.devices). Every command is written to the event log.
async function runCommand(entity: string, action: string, value: number | undefined, who: string, fromShabbatClock = false): Promise<{ ok: boolean; error?: string }> {
    // On Shabbat and festivals only the Shabbat clock's own programme acts; the app is closed.
    const holy = fromShabbatClock ? null : shabbat.locked();
    if (holy) return { ok: false, error: `${holy.title} · השליטה מהאפליקציה סגורה עד ${holy.end.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}` };
    const dev = entity.split('.')[0];
    if (!(config.control?.devices ?? []).includes(dev)) return { ok: false, error: `השליטה ב-${dev} עוד לא נפתחה` };
    const name = labels.name(entity, state.entities.get(entity)?.name ?? entity);
    let res: { ok: boolean; error?: string };
    try {
      const pa = byDevice.get(dev);
      if (dev === 'vitrea' && vitrea) res = await vitrea.command(entity, action, value);
      else if (pa) { await pa.command(action, value); res = { ok: true }; }
      else res = { ok: false, error: 'אין שליטה במכשיר הזה' };
    } catch (e) { res = { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    ctx.log(res.ok ? 'info' : 'warn', dev, `${who}: ${name} · ${said(action, value)}${res.ok ? '' : ' · נכשל: ' + res.error}`);
    return res;
}

// The console is a pipe to the supervisor's log file. If the supervisor is gone the pipe breaks; a failed
// write must never come back as an error (on 6.12.2026 that loop wrote 1.9M log rows in 45 minutes).
let consoleOk = true;
process.stdout.on('error', () => { consoleOk = false; });
process.stderr.on('error', () => { consoleOk = false; });
const say = (line: string) => { if (!consoleOk) return; try { console.log(line); } catch { consoleOk = false; } };

onlineFn = online;
const ctx: HubContext = {
  update: (id, patch) => state.upsert(id, patch),
  log: (level, source, msg) => { const row = db.addLog(level, source, msg); broadcast('log', row); say(`[${level}] ${source}: ${msg}`); notify(level, source, msg); },
  secrets,
  dataDir,
  seenHost: (mac, ip, baseline) => db.seenHost(mac, ip, baseline),
  hostCount: () => db.hostCount(),
  hostsSince: () => db.hostsSince(),
};

state.on('change', (next, prev) => {
  db.addHistory(next);
  broadcast('entity', labels.present(next));
  // Alert when a device goes offline / comes back. Media devices sleep, so only "critical" ones are warnings.
  if (prev && prev.online !== next.online && next.kind === 'device') {
    const lvl = critical.has(next.device) && !next.online ? 'warn' : 'info';
    ctx.log(lvl, next.device, next.online ? `${labels.name(next.id, next.name)} חזר לפעול` : `${labels.name(next.id, next.name)} לא מגיב`);
    // a critical device that is still silent 3 minutes later goes to the parents' phones (a short blink does not)
    if (lvl === 'warn') setTimeout(() => {
      if (state.entities.get(next.id)?.online === false) alert('down', `down:${next.id}`, 6 * 60, 'משהו בבית לא מגיב', `${labels.name(next.id, next.name)} לא מגיב כבר כמה דקות`);
    }, 3 * 60000);
  }
  followLinks(next, prev);
});

// ---- What goes to the phones. Each person gets only the kinds a parent chose for them (admin screen); never on Shabbat or a festival; each kind at most once in its quiet time.
// Deliberately NOT every warning: the log also holds switch retries, TV failures and login noise (decided 12.12.2026).
function alert(topic: string, tag: string, quietMin: number, title: string, body: string): void {
  try {
    if (shabbat.status()?.active) return;
    const to = family.people.filter(p => family.wants(p, topic)).map(p => p.id);
    if (to.length) void push.send(to, { title, body, url: './', tag }, quietMin);
  } catch { /* still starting up */ }
}
function notify(level: string, source: string, msg: string): void {
  if (source === 'push') return;
  if (source === 'internet' && msg.startsWith('האינטרנט חזר')) {
    const sec = Number(/(\d+) שניות/.exec(msg)?.[1] ?? 0);
    if (sec >= 180) alert('internet', 'internet', 60, 'האינטרנט נפל וחזר', `לא היה אינטרנט בבית כ-${Math.round(sec / 60)} דקות. עכשיו הוא חזר.`);
    return;
  }
  if (level !== 'warn') return;
  if (/^(יורד|צפוי) גשם/.test(msg)) alert('rain', 'rain', 6 * 60, 'גשם', msg);
  else if (msg.includes('לא בוצע היום')) alert('sched', 'sched:' + msg, 12 * 60, 'תזמון לא בוצע', msg);
}

// Linked lights (home.json "links": [{ from, to }]): when "from" goes on or off, "to" follows it.
// Only a real change counts: not the first report after a restart, not a light with no radio contact.
const links: { from: string; to: string }[] = Array.isArray(config.links) ? config.links : [];
function followLinks(next: Entity, prev: Entity | undefined): void {
  if (!prev || prev.state.unknown || next.state.unknown || next.state.noLink) return;
  const on = next.state.on, was = prev.state.on;
  if (typeof on !== 'boolean' || typeof was !== 'boolean' || on === was) return;
  for (const l of links) {
    if (l.from !== next.id) continue;
    if (state.entities.get(l.to)?.state.on === on) continue;   // already where it should be
    void runCommand(l.to, on ? 'on' : 'off', undefined, `קישור מ${next.name}`);
  }
}

const factories: Record<string, (d: DeviceConfig) => Adapter> = {
  host: d => new HostAdapter(d),
  marantz: d => new MarantzAdapter(d),
  pioneer: d => new PioneerAdapter(d),
  samsung: d => new SamsungAdapter(d, secretsPath),
  cast: d => new CastAdapter(d),
  rti: d => new RtiAdapter(d),
  ipp: d => new IppAdapter(d),
  vitrea: d => (vitrea = new VitreaAdapter(d)),
};

const adapters: Adapter[] = [new InternetAdapter(), new LanScanAdapter(devices, hosts => {
  const moved = inventory.follow(hosts);
  for (const m of moved) ctx.log('info', 'network', `מכשיר קיבל כתובת חדשה, הרישום עודכן · ${m}`);
  if (inventory.takeRestart()) { ctx.log('info', 'hub', 'כתובת של מכשיר מנוטר השתנתה · המערכת עולה מחדש'); setTimeout(() => process.exit(0), 500); }
})];
if (existsSync(join(dataDir, 'wireguard', 'index.json'))) adapters.push(new RemoteAdapter(dataDir));
for (const d of devices) {
  const f = factories[d.type];
  if (!f) { ctx.log('warn', 'hub', `no adapter for type ${d.type} (${d.id})`); continue; }
  const a = f(d);
  if (a instanceof PollAdapter) byDevice.set(d.id, a);
  adapters.push(a);
}

// The house timetable. The location is only used to work out sunrise and sunset (home.json: location.lat / lon).
// Where the house stands is kept in data/location.json (local only, not in the repo); without it, the centre of the country.
const locFile = join(dataDir, 'location.json');
const loc = existsSync(locFile) ? JSON.parse(readFileSync(locFile, 'utf8')) : (config.location ?? {});
const place = { lat: Number(loc.lat ?? 32.08), lon: Number(loc.lon ?? 34.78) };
const targets = () => [
  ...catalog().map(i => ({ id: i.id, name: labels.name(i.id, i.name), room: i.kind === 'scene' ? 'רגעים' : i.room, kind: i.kind })),
  ...devices.filter(d => ['marantz', 'pioneer', 'samsung'].includes(d.type)).map(d => ({ id: d.id, name: d.name, room: 'מדיה', kind: d.type === 'marantz' ? 'receiver' : 'media' })),
];
const shabbat = new Shabbat(dataDir, place, {
  targets,
  run: (e, a, v, who) => runCommand(e, a, v, who, true),
  log: (level, msg) => ctx.log(level as 'info' | 'warn' | 'error', 'shabbat', msg),
});
// The top of the home screen: dates, what is coming up, the weather outside, and what has been left running.
const today = new Today(place, {
  shabbat: () => shabbat,
  people: () => family.people,
  running: () => state.list().filter(e => e.id.startsWith('vitrea.') && e.online !== false && (e.state as { on?: boolean })?.on)
    .map(e => ({ id: e.id, name: e.name, kind: e.kind, room: e.room ?? 'ללא חדר', since: e.changed })),
  open: () => state.list().filter(e => ['blind', 'curtain'].includes(e.kind) && e.online !== false && ((e.state as { position?: number })?.position ?? 0) > 0)
    .map(e => ({ id: e.id, name: e.name, kind: e.kind, room: e.room ?? 'ללא חדר' })),
  net: () => {
    const e = state.list().find(x => x.id === 'internet');
    return e ? { online: e.online !== false, ms: (e.state as { latencyMs?: number | null })?.latencyMs ?? null, since: e.changed } : null;
  },
  log: (level, msg) => ctx.log(level, 'hub', msg),
});
// The timetable may also carry out a whole moment ("כיבוי מזגנים" = every AC in the house): its steps are worked out
// again at the hour, so an item added later is included.
const MOMENT = 'moment:';
const momentNamed = (name: string) => spacesFor(() => true).moments.find(m => m.name === name);
const GROUP = 'group:';
const groupNamed = (name: string) => spacesFor(() => true).groups.find(g => g.name === name);
// On Shabbat and festivals the weekday timetable rests altogether (Schedules' paused, decided 12.12.2026). This guard
// stays as a second line: an item the Shabbat clock's programme handles is never touched by the timetable then.
const shabbatHolds = (): Set<string> => shabbat.active() ? new Set(shabbat.s.steps.map(st => st.entity)) : new Set();
const runOne = async (entity: string, action: string, value: number | undefined, who: string, held: Set<string>) => {
  if (held.has(entity)) { ctx.log('info', 'schedule', `${who} · ${labels.name(entity, entity)} דולג: שעון השבת קובע עבורו`); return { ok: true }; }
  return runCommand(entity, action, value, who, true);      // the timetable is not the app: the Shabbat lock on the app does not stop it
};
// A group that partly failed is tried again every half minute, but only for the members still missing: the ones that
// already went through are not sent again, and a member the controller has no radio link with is given up for the
// day (sending it again only floods the controller). On 2026-12-11 the whole house was re-sent ~20 times in 10 minutes.
const groupDone = new Map<string, Set<string>>();
const NO_LINK = /אין קשר/;
const runSteps = async (tag: string, steps: { id: string; action: string; value?: number }[], who: string, held = shabbatHolds()) => {
    const day = new Date().toLocaleDateString('sv');
    for (const k of groupDone.keys()) if (!k.startsWith(day)) groupDone.delete(k);
    const key = `${day}|${tag}|${who}`;
    const done = groupDone.get(key) ?? new Set<string>(); groupDone.set(key, done);
    let failed = 0, lost = 0;
    for (const st of steps) {
      if (done.has(st.id)) continue;
      const r = await runOne(st.id, st.action, st.value, who, held) as { ok: boolean; error?: string };
      if (r.ok) done.add(st.id);
      else if (NO_LINK.test(r.error ?? '')) { done.add(st.id); lost++; }
      else failed++;
    }
    if (lost) ctx.log('warn', 'schedule', `${who} · ${lost} פריטים בלי קשר לבקר - לא ננסה שוב היום`);
    return failed ? { ok: false, error: `${failed} מתוך ${steps.length} לא בוצעו` } : { ok: true };
};
// a rule of several things: a group among them stands for its members
const runMany = async (tag: string, steps: { id: string; action: string; value: number | undefined }[], who: string) =>
  runSteps(tag, steps.flatMap(st => {
    if (!st.id.startsWith(GROUP)) return [st];
    return (groupNamed(st.id.slice(GROUP.length))?.ids ?? []).map(id => ({ id, action: st.action, value: undefined }));
  }), who);
const runScheduled = async (entity: string, action: string, value: number | undefined, who: string) => {
  const held = shabbatHolds();
  const many = (steps: { id: string; action: string }[]) => runSteps(`${entity}|${action}`, steps, who, held);
  if (entity.startsWith(GROUP)) {
    const g = groupNamed(entity.slice(GROUP.length));
    if (!g) return { ok: false, error: 'הקבוצה לא נמצאה' };
    return many(g.ids.map(id => ({ id, action })));
  }
  if (!entity.startsWith(MOMENT)) return runOne(entity, action, value, who, held);
  const m = momentNamed(entity.slice(MOMENT.length));
  if (!m) return { ok: false, error: 'הרגע לא נמצא' };
  return many(m.steps);
};
const schedules = new Schedules(dataDir, place, {
  targets: () => { const sp = spacesFor(() => true); return [...targets(),
    ...sp.groups.map(g => ({ id: GROUP + g.name, name: `${g.name} (${g.ids.length})`, room: 'קבוצות', kind: g.kind, members: g.ids })),
    ...sp.moments.map(m => ({ id: MOMENT + m.name, name: labels.moment(m.name), room: 'רגעים', kind: 'moment' }))]; },
  run: runScheduled, runMany,
  paused: () => !!shabbat.active(),     // on Shabbat and festivals the weekday timetable rests (decided 12.12.2026)
  isOn: id => { const st = state.entities.get(id)?.state as Record<string, unknown> | undefined; return st ? (id.startsWith('vitrea.') ? !!st.on : st.power === 'on') : undefined; },
  log: (level, msg) => ctx.log(level as 'info' | 'warn' | 'error', 'schedule', msg),
});
schedules.start();
shabbat.start();
// The server's own automatic updates must not restart the hub on Shabbat or a festival (on 2026-12-12 one did, at
// 06:39 on Saturday). From 24 hours before a stretch until it ends the hub keeps a flag file, and the server's update
// job (systemd ExecCondition on apt-daily-upgrade.service) does not run while it is there. See docs/decisions.md.
const UPGRADE_HOLD = join(dataDir, 'upgrade-hold');
const holdUpgrades = () => {
  const w = shabbat.next();
  const hold = !!w && w.start.getTime() - Date.now() < 24 * 3600_000;
  try {
    if (hold && !existsSync(UPGRADE_HOLD)) writeFileSync(UPGRADE_HOLD, `עד ${w!.end.toISOString()}\n`);
    else if (!hold && existsSync(UPGRADE_HOLD)) unlinkSync(UPGRADE_HOLD);
  } catch (e) { ctx.log('warn', 'hub', `קובץ עצירת העדכונים: ${e instanceof Error ? e.message : e}`); }
};
holdUpgrades();
setInterval(holdUpgrades, 5 * 60_000);
// Shopping: once an hour add what is due, the Shabbat list and the weekly reminder; the price files once a day after 05:00. Rests on Shabbat.
const shopTick = () => { if (shabbat.active()) return; try { shopping.tick(); shopping.dailyPrices(); } catch (e) { ctx.log('warn', 'shopping', String(e instanceof Error ? e.message : e)); } };
setTimeout(shopTick, 2 * 60_000);
setInterval(shopTick, 3600_000);

for (const a of adapters) {
  try { a.start(ctx); } catch (e) { ctx.log('error', a.name, `failed to start: ${e instanceof Error ? e.message : e}`); }
}
ctx.log('info', 'hub', `המערכת עלתה · ${adapters.length} מתאמים · http://${config.server?.host ?? '127.0.0.1'}:${config.server?.port ?? 8787}`);

const shutdown = () => { for (const a of adapters) { try { a.stop(); } catch { /* ignore */ } } process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
let lastCrash = '', crashAt = 0;
process.on('uncaughtException', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EPIPE') { consoleOk = false; return; }
  if (e.code === 'EADDRINUSE') { say('another hub is already running on this port - exiting'); process.exit(2); }
  if (e.message === lastCrash && Date.now() - crashAt < 60_000) return;      // never flood the log with one repeating error
  lastCrash = e.message; crashAt = Date.now();
  ctx.log('error', 'hub', `uncaught: ${e.message}`);
});
process.on('unhandledRejection', e => ctx.log('error', 'hub', `unhandled: ${e instanceof Error ? e.message : e}`));
