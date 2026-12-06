// Home hub - entry point.  Run:  node hub/src/main.ts
// Reads config/home.json and config/secrets.local.json (local only, never committed).
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { State } from './core/state.ts';
import { Db } from './core/db.ts';
import { startServer } from './core/server.ts';
import type { Adapter, DeviceConfig, HubContext } from './types.ts';
import { HostAdapter } from './adapters/host.ts';
import { InternetAdapter } from './adapters/internet.ts';
import { LanScanAdapter } from './adapters/lanscan.ts';
import { MarantzAdapter } from './adapters/marantz.ts';
import { PioneerAdapter } from './adapters/pioneer.ts';
import { SamsungAdapter } from './adapters/samsung.ts';
import { CastAdapter } from './adapters/cast.ts';
import { RtiAdapter } from './adapters/rti.ts';
import { IppAdapter } from './adapters/ipp.ts';
import { VitreaAdapter } from './adapters/vitrea.ts';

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

let vitrea: VitreaAdapter | undefined;
const { broadcast } = startServer({
  host: config.server?.host ?? '127.0.0.1', port: config.server?.port ?? 8787,
  appDir: join(root, 'app'), state, db, started, controlEnabled: !!config.control?.enabled,
  // Control is opened per device in home.json (control.devices). Every command is written to the event log.
  command: async (entity, action, value) => {
    const dev = entity.split('.')[0];
    if (!(config.control?.devices ?? []).includes(dev)) return { ok: false, error: `השליטה ב-${dev} עוד לא נפתחה` };
    const name = state.entities.get(entity)?.name ?? entity;
    let res: { ok: boolean; error?: string };
    try {
      res = dev === 'vitrea' && vitrea ? await vitrea.command(entity, action, value) : { ok: false, error: 'אין שליטה במכשיר הזה' };
    } catch (e) { res = { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    ctx.log(res.ok ? 'info' : 'warn', dev, `פקודה: ${name} · ${action}${value !== undefined ? ' ' + value : ''}${res.ok ? '' : ' · נכשל: ' + res.error}`);
    return res;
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
  },
});

const ctx: HubContext = {
  update: (id, patch) => state.upsert(id, patch),
  log: (level, source, msg) => { const row = db.addLog(level, source, msg); broadcast('log', row); console.log(`[${level}] ${source}: ${msg}`); },
  secrets,
  dataDir,
  seenHost: (mac, ip, baseline) => db.seenHost(mac, ip, baseline),
  hostCount: () => db.hostCount(),
  hostsSince: () => db.hostsSince(),
};

state.on('change', (next, prev) => {
  db.addHistory(next);
  broadcast('entity', next);
  // Alert when a device goes offline / comes back. Media devices sleep, so only "critical" ones are warnings.
  if (prev && prev.online !== next.online && next.kind === 'device') {
    const lvl = critical.has(next.device) && !next.online ? 'warn' : 'info';
    ctx.log(lvl, next.device, next.online ? `${next.name} חזר לפעול` : `${next.name} לא מגיב`);
  }
});

const factories: Record<string, (d: DeviceConfig) => Adapter> = {
  host: d => new HostAdapter(d),
  marantz: d => new MarantzAdapter(d),
  pioneer: d => new PioneerAdapter(d),
  samsung: d => new SamsungAdapter(d),
  cast: d => new CastAdapter(d),
  rti: d => new RtiAdapter(d),
  ipp: d => new IppAdapter(d),
  vitrea: d => (vitrea = new VitreaAdapter(d)),
};

const adapters: Adapter[] = [new InternetAdapter(), new LanScanAdapter(devices)];
for (const d of devices) {
  const f = factories[d.type];
  if (!f) { ctx.log('warn', 'hub', `no adapter for type ${d.type} (${d.id})`); continue; }
  adapters.push(f(d));
}

for (const a of adapters) {
  try { a.start(ctx); } catch (e) { ctx.log('error', a.name, `failed to start: ${e instanceof Error ? e.message : e}`); }
}
ctx.log('info', 'hub', `המערכת עלתה · ${adapters.length} מתאמים · http://${config.server?.host ?? '127.0.0.1'}:${config.server?.port ?? 8787}`);

const shutdown = () => { for (const a of adapters) { try { a.stop(); } catch { /* ignore */ } } process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('uncaughtException', e => ctx.log('error', 'hub', `uncaught: ${e.message}`));
process.on('unhandledRejection', e => ctx.log('error', 'hub', `unhandled: ${e instanceof Error ? e.message : e}`));
