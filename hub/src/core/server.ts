import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
import type { State } from './state.ts';
import type { Db } from './db.ts';
import type { Family, Viewer } from './family.ts';
import type { Entity } from '../types.ts';
import type { Inventory } from './inventory.ts';
import type { Schedules } from './schedules.ts';
import type { Shabbat } from './shabbat.ts';
import type { Activity } from './activity.ts';
import type { Labels } from './labels.ts';
import type { Photos } from './photos.ts';
import type { Push } from './push.ts';
import type { Shopping } from './shopping.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ttf': 'font/ttf',
};

// HTTP API + live updates (Server-Sent Events) + the app's static files.
// Who is asking: the hub PC itself is always a parent (admin). Any other device must be a phone that was
// paired to a family member; it sees and controls only what that person is allowed to.
export type CommandHandler = (entity: string, action: string, value: number | undefined, who: string) => Promise<{ ok: boolean; error?: string }>;
export type SetupHandlers = { vitrea?: (user: string, password: string) => Promise<{ ok: boolean; error?: string }> };

const isLoopback = (a: string | undefined) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
const COOKIE = 'klein_device';

function readJson(req: IncomingMessage, max = 4096): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', c => { body += c; if (body.length > max) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}

export function startServer(opts: { host: string; port: number; appDir: string; state: State; db: Db; family: Family; inventory: Inventory; started: number; controlEnabled: boolean; setup?: SetupHandlers; command?: CommandHandler; phone?: (person: string) => { rows: string[]; hub: string }; restart?: () => void; schedules?: () => Schedules; shabbat?: () => Shabbat; today?: (can: (it: { id: string; name: string; kind: string; room: string }) => boolean) => unknown; activity?: Activity; house?: { get: () => unknown; edit: (op: string, b: Record<string, unknown>) => void }; moments?: { get: () => unknown; edit: (op: string, b: Record<string, unknown>) => void }; spaces?: (can: (it: { id: string; name: string; kind: string; room: string }) => boolean) => unknown; labels?: Labels; photos?: Photos; push?: Push; shopping?: Shopping; relabel?: (r: { id?: string; what: string }) => void }) {
  const { state, db, family, activity } = opts;
  const clients = new Map<ServerResponse, Viewer>();
  // phones of this person with the app open right now (the hub PC's own preview does not count)
  const online = (person: string) => { let n = 0; for (const v of clients.values()) if (!v.local && v.person?.id === person) n++; return n; };

  const send = (res: ServerResponse, code: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };

  // `as` lets a parent on the hub PC preview the house exactly as one family member sees it.
  const viewer = (req: IncomingMessage, as?: string | null): Viewer | null => {
    // The HTTPS front door (Caddy) runs on this same machine, so its requests also come from 127.0.0.1.
    // It always adds X-Forwarded-For: such a request is a phone, never the hub's own screen.
    const local = isLoopback(req.socket.remoteAddress) && !req.headers['x-forwarded-for'];
    if (local) {
      const p = as ? family.get(as) : undefined;
      return p ? { admin: p.role === 'admin', local, person: p } : { admin: true, local, person: null };
    }
    const m = /(?:^|;\s*)klein_device=([0-9a-f]{64})/.exec(req.headers.cookie ?? '');
    const p = family.byToken(m?.[1]);
    return p ? { admin: p.role === 'admin', local, person: p } : null;
  };

  const visible = (v: Viewer, e: Entity): boolean => {
    if (v.admin) return true;
    if (e.id.startsWith('vitrea.')) return family.can(v.person, false, e);
    if (e.id === 'vitrea' || e.kind === 'internet') return true;            // needed to explain "the house is not answering"
    if (e.group === 'media') return family.section(v.person, false, 'media');
    return false;
  };
  const show = (e: Entity) => opts.labels ? opts.labels.present(e) : e;
  const snapshot = (v: Viewer) => state.list().filter(e => visible(v, e)).map(show);

  const broadcast = (event: string, data: unknown) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const [c, v] of clients) {
      if (event === 'log' && !v.admin) continue;
      if (event === 'entity' && !visible(v, data as Entity)) continue;
      c.write(msg);
    }
  };
  // Permissions or profiles changed: everyone gets a fresh picture of what they may see.
  family.on('change', () => {
    for (const [c, v] of clients) {
      const p = v.person ? family.get(v.person.id) ?? null : null;
      if (v.person && !p) { c.end(); clients.delete(c); continue; }
      const nv: Viewer = v.person ? { admin: p!.role === 'admin', local: v.local, person: p } : v;
      clients.set(c, nv);
      c.write(`event: snapshot\ndata: ${JSON.stringify(snapshot(nv))}\n\n`);
      c.write(`event: family\ndata: {}\n\n`);
    }
  });

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const p = url.pathname;
    try {
      if (p.startsWith('/api/')) {
        // ---- open to everyone: pairing a phone, and "who am I" ----
        if (p === '/api/pair' && req.method === 'POST') {
          const b = await readJson(req);
          const r = family.redeem(String(b.code ?? '').replace(/\D/g, ''), String(b.label ?? ''));
          if (!r) return send(res, 400, { ok: false, error: 'הקוד שגוי או שפג תוקפו' });
          return send(res, 200, { ok: true, person: family.publicPerson(r.person) },
            { 'set-cookie': `${COOKIE}=${r.token}; Path=/; Max-Age=63072000; HttpOnly; SameSite=Lax` });
        }
        // A phone's own automation reporting battery / place. No cookie there, so it carries a private key in the body.
        if (p === '/api/report' && req.method === 'POST') {
          if (!activity) return send(res, 404, { ok: false, error: 'not available' });
          const b = await readJson(req);
          const r = activity.report(String(b.key ?? ''), b, family.people);
          return send(res, r.ok ? 200 : 403, r);
        }
        const v = viewer(req, url.searchParams.get('as'));
        if (p === '/api/me') return send(res, 200, v
          ? { paired: true, lan: !isLoopback(opts.host) && opts.host !== 'localhost', admin: v.admin, local: v.local, person: family.publicPerson(v.person), media: family.section(v.person, v.admin, 'media'), shopping: family.section(v.person, v.admin, 'shopping'),push: family.pushTopics(v.person), told: v.person && !v.admin && activity ? activity.told(v.person) : null, shabbat: opts.shabbat?.().status() ?? null }
          : { paired: false });
        // Photos: the phone's Shortcut uploads with a personal key (no cookie); the app uses the cookie.
        if (opts.photos && p.startsWith('/api/photos') && await opts.photos.handle(req, res, p, url, v, send, family.people)) return;
        if (!v) return send(res, 401, { ok: false, error: 'המכשיר הזה עוד לא צורף לבית' });
        // Notifications to this person's own phone (turn on / off / test). Who gets which alert is decided in main.ts.
        if (opts.push && await opts.push.handle(req, res, p, v, send, readJson)) return;
        // Household shopping (list, pantry, prices, orders, receipts). Needs the 'shopping' section; details in shopping.ts.
        if (opts.shopping && await opts.shopping.handle(req, res, p, v, send, readJson)) return;

        if (p === '/api/events') {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
          res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot(v))}\n\n`);
          clients.set(res, v);
          if (!v.local && v.person) activity?.record(v.person, 'open');
          req.on('close', () => clients.delete(res));
          return;
        }
        if (p === '/api/entities') return send(res, 200, snapshot(v));
        if (p === '/api/labels') return send(res, 200, { texts: opts.labels?.texts() ?? {} });
        if (p === '/api/today' && req.method === 'GET') return send(res, 200, opts.today?.(it => family.can(v.person, v.admin, it)) ?? null);
        if (p === '/api/spaces') return send(res, 200, opts.spaces?.(it => family.can(v.person, v.admin, it)) ?? { spaces: [], moments: [] });
        if (p === '/api/health') return send(res, 200, { ok: true, started: opts.started, uptimeSec: Math.round(process.uptime()), entities: state.entities.size, control: opts.controlEnabled });
        if (p === '/api/command') {
          if (!opts.controlEnabled || !opts.command) return send(res, 403, { ok: false, error: 'השליטה כבויה בהגדרות (control.enabled)' });
          if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
          const b = await readJson(req);
          const id = String(b.entity ?? '');
          const act = v.local && b.as ? viewer(req, String(b.as)) ?? v : v;
          const e = state.entities.get(id);
          const phone = !v.local && v.person ? v.person : null;       // a real phone, not a parent's preview on the hub PC
          if (!act.admin && !(e && visible(act, e))) {
            if (phone) activity?.record(phone, 'blocked', id, `${e?.name ?? id} · ${String(b.action ?? '')}`);
            return send(res, 403, { ok: false, error: 'אין לך הרשאה לפריט הזה' });
          }
          const out = await opts.command(id, String(b.action ?? ''), b.value === undefined ? undefined : Number(b.value), act.person?.name ?? 'מחשב הבית');
          if (phone) activity?.record(phone, 'command', id, `${e?.name ?? id} · ${String(b.action ?? '')}${b.value === undefined ? '' : ' ' + Number(b.value)}${out.ok ? '' : ' · נכשל'}`);
          return send(res, 200, out);
        }

        // ---- parents only from here ----
        if (!v.admin) return send(res, 403, { ok: false, error: 'להורים בלבד' });
        if (p === '/api/house') return send(res, 200, { spaces: opts.house?.get() ?? [] });
        if (p.startsWith('/api/house/') && req.method === 'POST') {
          const b = await readJson(req);
          try { opts.house!.edit(p.slice('/api/house/'.length), b); return send(res, 200, { ok: true }); }
          catch (e) { return send(res, 400, { ok: false, error: (e as Error).message }); }
        }
        if (p === '/api/moments') return send(res, 200, opts.moments?.get() ?? {});
        if (p.startsWith('/api/moments/') && req.method === 'POST') {
          const b = await readJson(req);
          try { opts.moments!.edit(p.slice('/api/moments/'.length), b); return send(res, 200, { ok: true }); }
          catch (e) { return send(res, 400, { ok: false, error: (e as Error).message }); }
        }
        // a parent renames a switch, a device or a moment, adds a note, or changes a text in the app: everyone sees it at once
        if (p.startsWith('/api/labels/') && req.method === 'POST') {
          if (!opts.labels) return send(res, 404, { ok: false, error: 'not available' });
          const b = await readJson(req);
          try { const r = opts.labels.edit(p.slice('/api/labels/'.length), b); opts.relabel?.(r); return send(res, 200, { ok: true }); }
          catch (e) { return send(res, 400, { ok: false, error: (e as Error).message }); }
        }
        if (p === '/api/log') return send(res, 200, db.logs(Number(url.searchParams.get('limit') ?? 200)));
        if (p === '/api/hosts') return send(res, 200, db.hosts());
        if (p === '/api/history') return send(res, 200, db.history(String(url.searchParams.get('entity')), Number(url.searchParams.get('limit') ?? 200)));
        if (p === '/api/family' && req.method === 'GET') return send(res, 200, { ...(family.admin() as object), watch: activity ? Object.fromEntries(family.people.map(x => [x.id, activity.brief(x)])) : {} });
        if (p === '/api/family/activity' && req.method === 'GET') {
          const who = family.get(String(url.searchParams.get('person')));
          if (!who || !activity) return send(res, 404, { ok: false, error: 'בן משפחה לא קיים' });
          return send(res, 200, { ok: true, ...(activity.detail(who) as object) });
        }
        if (p.startsWith('/api/family/') && req.method === 'POST') {
          const b = await readJson(req);
          const who = String(b.person ?? '');
          try {
            switch (p.slice('/api/family/'.length)) {
              case 'person': return send(res, 200, { ok: true, id: family.upsert(b).id });
              case 'remove': family.remove(who); activity?.forget(who); return send(res, 200, { ok: true });
              case 'watch': if (!family.get(who) || !activity) break; activity.set(who, b); return send(res, 200, { ok: true });
              // the key is shown once, and only on the hub PC's own screen
              case 'reportkey': if (!family.get(who) || !activity) break;
                if (!v.local) return send(res, 403, { ok: false, error: 'מפתח הדיווח מוצג רק במחשב הבית' });
                return send(res, 200, { ok: true, key: activity.newKey(who), hub: (() => { try { return opts.phone?.(who).hub ?? ''; } catch { return ''; } })() });
              case 'reportkey-drop': if (!family.get(who) || !activity) break; activity.dropKey(who); return send(res, 200, { ok: true });
              case 'perm':
                if (b.room !== undefined) family.setRoom(who, String(b.room), !!b.allow);
                else if (b.item !== undefined) family.setItem(who, String(b.item), !!b.allow);
                else if (b.section !== undefined) family.setSection(who, String(b.section), !!b.allow);
                else if (b.push !== undefined) family.setPush(who, String(b.push), !!b.allow);
                else return send(res, 400, { ok: false, error: 'חסר מה לשנות' });
                return send(res, 200, { ok: true });
              case 'pair': return send(res, 200, { ok: true, ...family.pairCode(who) });
              case 'unpair': family.unpair(who, String(b.device ?? '')); return send(res, 200, { ok: true });
            }
          } catch (e) { return send(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) }); }
          return send(res, 404, { ok: false, error: 'not found' });
        }
        // ---- the Shabbat clock ----
        if (p === '/api/shabbat' && req.method === 'GET') return send(res, 200, opts.shabbat?.().list() ?? {});
        if (p.startsWith('/api/shabbat/') && req.method === 'POST') {
          const sh = opts.shabbat?.();
          if (!sh) return send(res, 404, { ok: false, error: 'not available' });
          const b = await readJson(req, 16384);
          try {
            switch (p.slice('/api/shabbat/'.length)) {
              case 'settings': sh.set(b); return send(res, 200, { ok: true });
              case 'step': return send(res, 200, { ok: true, id: sh.step(b).id });
              case 'step-remove': sh.removeStep(String(b.id ?? '')); return send(res, 200, { ok: true });
              case 'override': sh.override(!!b.on); return send(res, 200, { ok: true });
            }
          } catch (e) { return send(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) }); }
          return send(res, 404, { ok: false, error: 'not found' });
        }
        // ---- the house timetable ----
        if (p === '/api/schedules' && req.method === 'GET') return send(res, 200, opts.schedules?.().list() ?? { rules: [], targets: [], actions: {} });
        if (p.startsWith('/api/schedules/') && req.method === 'POST') {
          const sc = opts.schedules?.();
          if (!sc) return send(res, 404, { ok: false, error: 'not available' });
          const b = await readJson(req, 16384);
          try {
            switch (p.slice('/api/schedules/'.length)) {
              case 'save': return send(res, 200, { ok: true, id: sc.upsert(b).id });
              case 'toggle': sc.toggle(String(b.id ?? ''), !!b.enabled); return send(res, 200, { ok: true });
              case 'remove': sc.remove(String(b.id ?? '')); return send(res, 200, { ok: true });
            }
          } catch (e) { return send(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) }); }
          return send(res, 404, { ok: false, error: 'not found' });
        }
        // ---- joining a phone to the tunnel: shown only on the hub PC's own screen ----
        if (p === '/api/remote/phone' && req.method === 'GET') {
          if (!v.local) return send(res, 403, { ok: false, error: 'קוד החיבור מוצג רק במחשב הבית' });
          if (!opts.phone) return send(res, 404, { ok: false, error: 'הגישה מחוץ לבית עוד לא הוקמה' });
          const who = family.get(String(url.searchParams.get('person')));
          if (!who) return send(res, 400, { ok: false, error: 'בן משפחה לא קיים' });
          try { return send(res, 200, { ok: true, ...opts.phone(who.id) }); }
          catch (e) { return send(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) }); }
        }
        // ---- equipment register ----
        if (p === '/api/inventory' && req.method === 'GET') return send(res, 200, opts.inventory.list());
        if (p === '/api/inventory/access' && req.method === 'GET') {
          if (!v.local) return send(res, 403, { ok: false, error: 'פרטי גישה מוצגים רק במחשב הבית' });
          return send(res, 200, { ok: true, text: opts.inventory.getAccess(String(url.searchParams.get('id'))) });
        }
        if (p.startsWith('/api/inventory/') && req.method === 'POST') {
          const b = await readJson(req, 16384);
          try {
            switch (p.slice('/api/inventory/'.length)) {
              case 'item': case 'remove': {
                const id = p.endsWith('item') ? opts.inventory.upsert(b).id : (opts.inventory.remove(String(b.id ?? '')), '');
                const restart = opts.inventory.takeRestart();
                send(res, 200, { ok: true, id, restart });
                if (restart) opts.restart?.();
                return;
              }
              case 'access':
                if (!v.local) return send(res, 403, { ok: false, error: 'פרטי גישה נשמרים רק ממחשב הבית' });
                opts.inventory.setAccess(String(b.id ?? ''), String(b.text ?? '')); return send(res, 200, { ok: true });
            }
          } catch (e) { return send(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) }); }
          return send(res, 404, { ok: false, error: 'not found' });
        }
        if (p === '/api/setup/vitrea' && req.method === 'POST') {
          // Credentials can be entered only on the hub PC itself, never from another device on the network.
          if (!v.local) return send(res, 403, { ok: false, error: 'אפשר להגדיר רק מהמחשב של השרת' });
          if (!opts.setup?.vitrea) return send(res, 404, { ok: false, error: 'not available' });
          const b = await readJson(req);
          const user = String(b.user ?? '').trim(), password = String(b.password ?? '');
          if (!user || !password) return send(res, 400, { ok: false, error: 'חסר שם משתמש או סיסמה' });
          return send(res, 200, await opts.setup.vitrea(user, password));
        }
        return send(res, 404, { ok: false, error: 'not found' });
      }
      // static app files
      const rel = p === '/' ? 'index.html' : p.slice(1);
      const file = normalize(join(opts.appDir, rel));
      if (!file.startsWith(normalize(opts.appDir))) return send(res, 403, { error: 'forbidden' });
      const body = await readFile(file).catch(() => null);
      if (!body) return send(res, 404, { error: 'not found' });
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(body);
    } catch (e) {
      send(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  });

  // keep SSE connections alive through proxies/sleepy browsers
  setInterval(() => { for (const c of clients.keys()) c.write(': ping\n\n'); }, 25000).unref();

  server.requestTimeout = 60 * 60_000;   // a long video upload from a phone
  server.listen(opts.port, opts.host);
  return { server, broadcast, online };
}
