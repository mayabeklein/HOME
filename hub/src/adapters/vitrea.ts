import { Socket } from 'node:net';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Adapter, DeviceConfig, HubContext } from '../types.ts';
import { tcpCheck, errMsg } from '../core/net.ts';
import { VtuReader, NO_LINK, type AdminKey, type AdminRoom, type AdminStatus } from './vitrea-admin.ts';

// Vitrea VBox - mobile-app protocol on TCP 11503 ("VTP" framing), the same one the official phone app uses.
// Frame: 56 54 50 3E|3C, opcode, len(=payload+2), msgId, payload..., checksum (sum of previous bytes & 0xFF).
// Framing and login verified live 6.12.2026. Command layouts from codecrumb/vitrea-ha (reverse-engineered
// from the Android app com.vitrea.v7), cross-checked with bdsoha/vitrea-client.
type BlindMove = { open: boolean; close: boolean; since: number; from: number; pos: number; closeEnded: number; last?: { open?: string; close?: string }; pending?: ReturnType<typeof setTimeout>; safety?: ReturnType<typeof setTimeout> };

const OP = {
  ACK: 0x00, LOGIN: 0x01, LOGOUT: 0x02, KEEPALIVE: 0x03, VERSION: 0x04, SUPER: 0x05,
  ROOMS: 0x14, ROOM: 0x15, NODES: 0x1e, NODE: 0x1f, KEY: 0x28,
  SET_KEY: 0x32, KEY_STATUS: 0x33, ALL_KEYS: 0x34,
  SCENES: 0x3c, SCENE: 0x3d, RUN_SCENE: 0x3e, SCENES_STATUS: 0x42,
};
const READ_OPS = new Set([OP.LOGIN, OP.LOGOUT, OP.KEEPALIVE, OP.VERSION, OP.SUPER, OP.ROOMS, OP.ROOM, OP.NODES, OP.NODE, OP.KEY, OP.KEY_STATUS, OP.ALL_KEYS, OP.SCENES, OP.SCENE, OP.SCENES_STATUS]);
const CONTROL_OPS = new Set([OP.SET_KEY, OP.RUN_SCENE]);   // only through command(), only when control is enabled
const ON = 0x4f, OFF = 0x46;

// Key category byte from key params (0x28) -> what it is in the house.
const CATEGORY: Record<number, { kind: string; dimmable?: boolean }> = {
  // Values seen on the real box (2026-12-06): 1 = on/off light, 2 = dimmer (dimmer nodes 73-75),
  // 3 = blind/curtain, 4 = AC / fireplace contact, 5 = bathroom heater, 7 = boiler.
  1: { kind: 'light' }, 2: { kind: 'light', dimmable: true },
  3: { kind: 'blind' }, 4: { kind: 'button' }, 5: { kind: 'switch' }, 7: { kind: 'boiler' },
  // From the open-source client, not seen here:
  10: { kind: 'light', dimmable: true }, 11: { kind: 'blind' }, 13: { kind: 'light' }, 14: { kind: 'light' },
  15: { kind: 'boiler' }, 18: { kind: 'fan' },
};

export const SCENES_ROOM = 'תרחישים';
const BOILER_DEFAULT_MIN = 60, BOILER_MAX_MIN = 240;

export type CatalogItem = { id: string; name: string; kind: string; room: string; dimmable: boolean };
const usableKey = (k: { cls: number; category: number; name: string }) =>
  k.cls === 255 && k.category !== 0 && !/^N\d+-\d+( Pair)?$|^NA$/.test((k.name ?? '').trim());

// Everything the house map offers (keys + scenarios), with the ids the app uses.
// Also used by the family/permissions screen, so it works while the controller is disconnected.
export function mapCatalog(map: { rooms: { id: number; name: string }[]; nodes: { id: number; room: number | null; keys: { key: number; name: string; category: number; cls: number; room: number | null }[] }[]; scenes: { id: number; name: string }[] }, names: Record<string, string> = {}): CatalogItem[] {
  const out: CatalogItem[] = [];
  const roomName = new Map(map.rooms.map(r => [r.id, r.name]));
  for (const node of map.nodes) {
    for (const k of node.keys) {
      const own = names[`${node.id}.${k.key}`]?.trim();   // a name given in KLEIN also brings in a key the controller left with its factory name
      if (!usableKey(own ? { ...k, name: own } : k)) continue;
      const cat = CATEGORY[k.category] ?? { kind: 'switch' };
      const room = (k.room && roomName.get(k.room)) || (node.room !== null && roomName.get(node.room)) || 'ללא חדר';
      out.push({ id: `vitrea.${node.id}.${k.key}`, kind: cat.kind, room, name: names[`${node.id}.${k.key}`]?.trim() || k.name || `מפסק ${node.id}/${k.key + 1}`, dimmable: !!cat.dimmable });
    }
  }
  for (const s of map.scenes) out.push({ id: `vitrea.scene.${s.id}`, kind: 'scene', room: SCENES_ROOM, name: s.name || `תרחיש ${s.id}`, dimmable: false });
  return out;
}

type Frame = { op: number; data: Buffer };
type MapKey = { key: number; name: string; category: number; cls: number; room: number | null; raw: string };
type VitreaMap = {
  version: 2; built: string;
  rooms: { id: number; name: string }[];
  nodes: { id: number; type: number | null; room: number | null; keys: MapKey[]; raw: string }[];
  scenes: { id: number; name: string }[];
};

export function frame(op: number, id: number, payload: number[] = []): Buffer {
  const f = [0x56, 0x54, 0x50, 0x3e, op, payload.length + 2, id, ...payload];
  return Buffer.from([...f, f.reduce((a, b) => (a + b) & 0xff, 0)]);
}

const str = (s: string): number[] => { const b = Buffer.from(s, 'utf16le'); if (b.length > 255) throw new Error('too long'); return [b.length, ...b]; };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

class VtpClient {
  sock = new Socket();
  buf = Buffer.alloc(0);
  id = 0;
  lastIo = Date.now();
  chain: Promise<unknown> = Promise.resolve();
  pending: { op: number; resolve: (f: Frame) => void; reject: (e: Error) => void; timer: NodeJS.Timeout } | null = null;
  onPush: (f: Frame) => void = () => {};
  onClose: () => void = () => {};

  connect(ip: string, port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.sock.setTimeout(5000, () => this.sock.destroy(new Error('connect timeout')));
      this.sock.once('error', reject);
      this.sock.connect(port, ip, () => { this.sock.setTimeout(0); this.sock.removeListener('error', reject); this.sock.on('error', () => {}); resolve(); });
      this.sock.on('data', c => this.onData(c));
      this.sock.on('close', () => { this.pending?.reject(new Error('closed')); this.pending = null; this.onClose(); });
    });
  }

  onData(chunk: Buffer): void {
    this.lastIo = Date.now();
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      let s = 0;
      while (s + 4 <= this.buf.length && !(this.buf[s] === 0x56 && this.buf[s + 1] === 0x54 && this.buf[s + 2] === 0x50 && this.buf[s + 3] === 0x3c)) s++;
      this.buf = this.buf.subarray(s);
      if (this.buf.length < 6) return;
      const total = 6 + this.buf[5];
      if (this.buf.length < total) return;
      const f = this.buf.subarray(0, total);
      this.buf = this.buf.subarray(total);
      let sum = 0; for (let i = 0; i < total - 1; i++) sum = (sum + f[i]) & 0xff;
      if (sum !== f[total - 1]) continue;
      const fr: Frame = { op: f[4], data: Buffer.from(f.subarray(7, total - 1)) };
      // The box does not echo msgId reliably: replies are matched by opcode (or ACK/NACK = op 0).
      if (this.pending && (fr.op === this.pending.op || fr.op === OP.ACK)) {
        const p = this.pending; this.pending = null; clearTimeout(p.timer); p.resolve(fr);
      } else this.onPush(fr);
    }
  }

  // One request in flight at a time, paced: the controller stops answering under bursts.
  request(op: number, payload: number[] = [], ms = 2500, control = false): Promise<Frame> {
    if (!READ_OPS.has(op) && !(control && CONTROL_OPS.has(op))) return Promise.reject(new Error(`opcode 0x${op.toString(16)} not allowed`));
    const p = this.chain.then(() => new Promise<Frame>((resolve, reject) => {
      this.id = (this.id % 255) + 1;
      const timer = setTimeout(() => { this.pending = null; reject(new Error(`timeout 0x${op.toString(16)}`)); }, ms);
      this.pending = { op, resolve, reject, timer };
      this.lastIo = Date.now();
      this.sock.write(frame(op, this.id, payload));
    }));
    this.chain = p.catch(() => {}).then(() => sleep(60));
    return p;
  }

  close(): void {
    try { this.sock.write(frame(OP.LOGOUT, (this.id % 255) + 1)); } catch { /* ignore */ }
    setTimeout(() => this.sock.destroy(), 200);
  }
}

type LoginResult = { ok: boolean; error?: string };

export class VitreaAdapter implements Adapter {
  name = 'vitrea';
  d: DeviceConfig;
  ctx: HubContext | undefined;
  client: VtpClient | null = null;
  timers: NodeJS.Timeout[] = [];
  stopped = false;
  map: VitreaMap | null = null;
  gen = 0;   // bumped on every reset, so callbacks of an old connection never act
  lastLogin = 0;
  // Admin channel (11501), read only: live state without the app user. See vitrea-admin.ts.
  reader: VtuReader | null = null;
  adminIndex = new Map<string, { node: number; key: number }>();   // "node:adminKey" on the controller -> node and key index used in entity ids
  adminInfo = { status: '', error: '', silent: 0 };
  noLink = new Set<string>();               // entity ids whose switch the controller cannot hear

  constructor(d: DeviceConfig) { this.d = d; }

  dev(online: boolean, state: Record<string, unknown>): void {
    this.ctx?.update(this.d.id, { device: this.d.id, kind: 'device', name: this.d.name, group: this.d.group, online, state });
  }

  start(ctx: HubContext): void {
    this.ctx = ctx;
    const file = join(ctx.dataDir, 'vitrea-map.json');
    // The controller's scenarios cannot be run over the admin channel, so they are not offered there (moments are KLEIN's own).
    this.noScenes = !!this.d.adminPort && existsSync(join(ctx.dataDir, '..', 'config', 'vitrea-admin-pass.txt'));
    if (existsSync(file)) {
      try { const m = JSON.parse(readFileSync(file, 'utf8')); if (m.version === 2) { this.map = m; this.publish(); } } catch { /* rebuilt on the next connection */ }
    }
    const passFile = join(ctx.dataDir, '..', 'config', 'vitrea-admin-pass.txt');
    if (this.d.adminPort && existsSync(passFile)) {
      // With the admin channel the hub no longer logs in to the app channel on its own
      // (every rejected login there extends the lock). The setup page can still try a user.
      this.reader = new VtuReader(this.d.ip, this.d.adminPort, passFile, join(ctx.dataDir, 'vitrea-admin.pause'), {
        onLayout: (keys, rooms) => this.adminLayout(keys, rooms),
        onStatus: s => this.adminStatus(s),
        onState: s => { this.adminInfo.status = s.status; this.adminInfo.error = s.error ?? ''; this.adminDev(); },
        log: (level, msg) => ctx.log(level, 'vitrea', msg),
      });
      this.reader.start();
      return;
    }
    const cred = ctx.secrets?.vitrea;
    if (cred?.user && cred?.password) void this.session(cred.user, cred.password, this.gen);
    else this.waitForCredentials();
  }

  // ---------- admin channel (read only) ----------
  // Entity ids keep the numbering of the app channel: key index = position among the node's keys that are in use.
  adminLayout(keys: AdminKey[], rooms: AdminRoom[]): void {
    const ctx = this.ctx!;
    const byNode = new Map<number, AdminKey[]>();
    for (const k of keys) if (k.used) byNode.set(k.node, [...(byNode.get(k.node) ?? []), k]);
    if (!this.map) {
      // No map yet: build it from the controller itself (scenarios are not read on this channel).
      this.map = {
        version: 2, built: new Date().toISOString(), rooms, scenes: [],
        nodes: [...byNode].map(([id, ks]) => ({ id, type: null, room: ks[0].room, raw: '', keys: ks.map((k, i) => ({ key: i, name: k.name, category: k.category, cls: 255, room: k.room, raw: '' })) })),
      };
      try { writeFileSync(join(ctx.dataDir, 'vitrea-map.json'), JSON.stringify(this.map, null, 2)); } catch { /* kept in memory */ }
      this.publish();
    }
    this.adminIndex.clear();
    const clean = (s: string) => (s ?? '').replace(/\s+/g, ' ').trim();
    const skipped: string[] = [];   // "node:reason", so the log says which switch to look at
    for (const [id, ks] of byNode) {
      const node = this.map.nodes.find(n => n.id === id);
      // A node is followed only when the controller and the map agree on it, key by key: a wrong match would show one lamp's state on another.
      if (!node && !ks.some(k => usableKey({ cls: 255, category: k.category, name: k.name }))) continue;   // a switch with factory key names only: nothing to show
      if (!node) { skipped.push(`${id}:חדש`); continue; }
      if (node.keys.length !== ks.length) { skipped.push(`${id}:${node.keys.length}→${ks.length} מקשים`); continue; }
      const diff = node.keys.findIndex((k, i) => clean(k.name) !== clean(ks[i].name));
      if (diff >= 0) { skipped.push(`${id}.${diff}:"${clean(node.keys[diff].name)}"→"${clean(ks[diff].name)}"`); continue; }
      // A switch that was replaced on the wall: the names stay on the old node, the live keys are on the new one (same model, same slots).
      const now = this.d.replaced?.[String(id)];
      if (now !== undefined && !ks.every(k => keys.some(x => x.node === now && x.akey === k.akey))) { skipped.push(`${id}→${now}: בבקר ${keys.filter(x => x.node === now).map(x => x.akey).join('/') || 'אין מקשים'} · צריך ${ks.map(k => k.akey).join('/')}`); continue; }
      ks.forEach((k, i) => this.adminIndex.set(`${now ?? id}:${k.akey}`, { node: id, key: i }));
    }
    const told = `${this.adminIndex.size}/${skipped.join(',')}`;
    const fresh = told !== this.toldLayout; this.toldLayout = told;
    if (fresh) ctx.log(skipped.length ? 'warn' : 'info', 'vitrea', `ערוץ הניהול: ${this.adminIndex.size} מקשים במעקב${skipped.length ? ` · ${skipped.length} מתגים לא תואמים למפה ולא מוצגים (${skipped.join(' · ')})` : ''}`);
  }

  adminStatus(s: AdminStatus): void {
    const at = this.adminIndex.get(`${s.node}:${s.akey}`);
    if (!at) return;
    const { node, key } = at;
    const { k } = this.info(node, key);
    // A blind's second relay ("Pair") drives it closed: the controller reports a close only on that key.
    if (k && k.category === 3 && /Pair$/.test(k.name.trim())) {
      const main = this.info(node, key - 1).k;
      if (main && this.usable(main) && s.quality !== NO_LINK) this.blindRelay(node, key - 1, 'close', s.status, s.ratio);
      return;
    }
    if (!k || !this.usable(k)) return;
    const id = this.keyId(node, key);
    // No radio contact: the controller's stored state is stale, so show "no contact" instead of a guess.
    if (s.quality === NO_LINK) this.noLink.add(id); else this.noLink.delete(id);
    if (s.quality === NO_LINK) { this.known.add(id); this.ctx!.update(id, { online: false, state: { on: false, moving: false, noLink: true, unknown: false } }); }
    else {
      this.setKey(node, key, s.status, s.ratio);
      // A boiler counts its timer down in seconds; the app shows whole minutes left.
      const boiler = this.info(node, key).cat.kind === 'boiler';
      this.ctx!.update(id, { state: boiler ? { noLink: false, minutesLeft: s.status === ON ? Math.ceil(s.timer / 60) : 0 } : { noLink: false } });
    }
  }

  // Commands follow what the vendor tool sends per key type: on/off for plain keys, ON + level for dimmers,
  // ON + position for blinds (255 = stop), ON + seconds for boilers. Scenarios are not on this channel yet.
  async adminCommand(entity: string, action: string, value?: number): Promise<{ ok: boolean; error?: string }> {
    const parts = entity.split('.');
    const node = Number(parts[1]), key = Number(parts[2]);
    const { k, cat } = this.info(node, key);
    if (parts[1] === 'scene') return { ok: false, error: 'תרחישים עוד לא זמינים מהאפליקציה' };
    if (!k || !this.usable(k)) return { ok: false, error: 'מפסק לא קיים' };
    const where = [...this.adminIndex].find(([, v]) => v.node === node && v.key === key)?.[0].split(':').map(Number);
    if (!where) return { ok: false, error: 'המתג הזה לא במעקב' };
    if (this.noLink.has(entity)) return { ok: false, error: 'לבקר אין קשר עם המתג הזה' };
    const v = Math.max(0, Math.min(100, Math.round(Number(value ?? 0))));
    // Blinds are spaced like everything else but not re-sent: their read-back shows motion, not a final on/off.
    const send = (on: boolean, ratio = 0, timer = 0) => this.reader!.setKey(where[0], where[1], on, ratio, timer, cat.kind !== 'blind');
    if (cat.kind === 'blind') {
      if (action === 'open') return send(true, 100);
      if (action === 'close') return send(true, 0);
      if (action === 'stop') return send(true, 255);
      if (action === 'position') return send(true, v);
      return { ok: false, error: 'פעולה לא מוכרת לתריס' };
    }
    if (action === 'off') return send(false);
    if (cat.kind === 'boiler') {
      // Never without a timer: a boiler that is switched on from the app always switches itself off.
      const minutes = Math.max(5, Math.min(BOILER_MAX_MIN, Math.round(Number(value ?? BOILER_DEFAULT_MIN)) || BOILER_DEFAULT_MIN));
      return action === 'on' ? send(true, 0, minutes * 60) : { ok: false, error: 'פעולה לא מוכרת' };
    }
    if (cat.dimmable) {
      if (action === 'on') return send(true, 100);          // full level, as the app channel did
      if (action === 'level') return v === 0 ? send(false) : send(true, v);
      return { ok: false, error: 'פעולה לא מוכרת' };
    }
    return action === 'on' ? send(true) : { ok: false, error: 'פעולה לא מוכרת' };
  }

  adminDev(): void {
    if (this.client) return;   // an app-channel session is active and reports the device itself
    const a = this.adminInfo, m = this.map;
    if (a.status === 'connected' && m) {
      const keys = m.nodes.reduce((n, x) => n + x.keys.filter(k => this.usable(k)).length, 0);
      this.dev(true, { status: 'connected', readOnly: false, rooms: m.rooms.length, keys, scenes: m.scenes.length, mapBuilt: m.built, error: null });
    } else if (a.status === 'login-failed') this.dev(true, { status: 'login-failed', readOnly: true, error: a.error });
    else if (a.status === 'paused') this.dev(true, { status: 'reconnecting', readOnly: true, error: null });
    else this.dev(false, { status: 'error', readOnly: true, error: a.error });
  }

  waitForCredentials(): void {
    const g = this.gen;
    const check = async () => {
      let up = false;
      for (let i = 0; i < 3 && !up; i++) { up = await tcpCheck(this.d.ip, this.d.port); if (!up) await sleep(5000); }
      if (g === this.gen) this.dev(up, { status: 'no-credentials' });
    };
    void check();
    this.timers.push(setInterval(check, 60000));
  }

  reset(): void {
    this.gen++;
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    this.client?.close();
    this.client = null;
  }

  static loginMessage(code: number): string {
    return code === 2 ? 'הכניסה נדחתה: סיסמה שגויה, או שהמשתמש ננעל זמנית אחרי יותר מדי ניסיונות כניסה'
      : `הכניסה נדחתה (קוד ${code}) · אולי המשתמש כבר מחובר ממכשיר אחר. לאפליקציה צריך משתמש משלה.`;
  }

  // Login cool-down, kept on disk (see session()).
  authFile(): string { return join(this.ctx!.dataDir, 'vitrea-auth.json'); }
  authState(): { fails: number; notBefore: number } {
    try {
      const s = JSON.parse(readFileSync(this.authFile(), 'utf8'));
      return { fails: Number(s.fails) || 0, notBefore: Number(s.notBefore) || 0 };
    } catch { return { fails: 0, notBefore: 0 }; }
  }
  saveAuthState(s: { fails: number; notBefore: number }): void {
    try { writeFileSync(this.authFile(), JSON.stringify(s)); } catch { /* the cool-down still holds in memory for this run */ }
  }

  // From the app's setup page: reconnect with the new user and report the login result.
  // On failure the previous connection (if any) is restored. Saving is done by the caller on success.
  useCredentials(user: string, pass: string): Promise<LoginResult> {
    const prev = this.ctx!.secrets?.vitrea;
    this.reset();
    return new Promise(resolve => {
      void this.session(user, pass, this.gen, res => {
        if (res.ok) this.ctx!.secrets.vitrea = { user, password: pass };
        else {
          this.reset();
          if (this.reader) this.adminDev();
          else if (prev?.user && prev?.password) void this.session(prev.user, prev.password, this.gen);
          else this.waitForCredentials();
        }
        resolve(res);
      });
    });
  }

  async session(user: string, pass: string, g: number, report?: (r: LoginResult) => void): Promise<void> {
    const ctx = this.ctx!;
    let retryMs = 6000;
    let reported = false;
    let authRejected = false;
    const done = (r: LoginResult) => { if (report && !reported) { reported = true; report(r); } };
    try {
      // After a rejected login the box locks the user, and every further attempt restarts the lock.
      // The cool-down is kept on disk so a hub restart cannot send an early login either.
      // A login the user starts from the setup page (report) goes out right away.
      const hold = report ? 0 : this.authState().notBefore - Date.now();
      if (hold > 0) {
        this.dev(true, { status: 'login-failed', error: VitreaAdapter.loginMessage(2), retryAt: new Date(Date.now() + hold).toISOString() });
        await sleep(hold);
        if (g !== this.gen || this.stopped) return;
      }
      const wait = this.lastLogin + 5000 - Date.now();   // the box needs >= 5s between logins
      if (wait > 0) await sleep(wait);
      if (g !== this.gen) return;
      const c = new VtpClient();
      this.client = c;
      await c.connect(this.d.ip, this.d.port);
      this.lastLogin = Date.now();
      const r = await c.request(OP.LOGIN, [...str(user), ...str(pass)], 4000);
      if (g !== this.gen) { c.sock.destroy(); return; }
      // Success is either an echo of LOGIN, or an ACK with status 0 (how the real box replies).
      const loginOk = r.op === OP.LOGIN || (r.op === OP.ACK && (r.data[0] ?? -1) === 0);
      if (!loginOk) {
        const msg = VitreaAdapter.loginMessage(r.data[0] ?? -1);
        const fails = this.authState().fails + 1;
        retryMs = Math.min(20 * 60_000 * 2 ** (fails - 1), 2 * 60 * 60_000);   // 20, 40, 80, 120 minutes
        this.saveAuthState({ fails, notBefore: Date.now() + retryMs });
        authRejected = true;
        this.dev(true, { status: 'login-failed', error: msg, retryAt: new Date(Date.now() + retryMs).toISOString() });
        ctx.log('warn', 'vitrea', `${msg} · ניסיון הבא בעוד ${Math.round(retryMs / 60_000)} דקות`);
        done({ ok: false, error: msg });
        c.sock.destroy();
        throw new Error(msg);
      }
      this.saveAuthState({ fails: 0, notBefore: 0 });
      done({ ok: true });
      // same handshake as the official app
      await c.request(OP.VERSION).catch(() => null);
      await c.request(OP.SUPER).catch(() => null);
      c.onPush = f => this.onPush(f);
      c.onClose = () => {
        if (this.stopped || g !== this.gen) return;
        this.dev(false, { status: 'reconnecting' });
        this.timers.push(setTimeout(() => void this.session(user, pass, g), 6000));
      };
      // The box drops quiet mobile sessions within ~10s: ping whenever idle for 5s.
      this.timers.push(setInterval(() => {
        if (Date.now() - c.lastIo > 5000) void c.request(OP.KEEPALIVE, [], 3000).catch(() => c.sock.destroy());
      }, 3000));
      if (!this.map) this.map = await this.loadMap(c);
      this.publish();
      await this.refreshAll(c);
      const keys = this.map.nodes.reduce((n, x) => n + x.keys.filter(k => this.usable(k)).length, 0);
      this.dev(true, { status: 'connected', rooms: this.map.rooms.length, keys, scenes: this.map.scenes.length, mapBuilt: this.map.built, error: null });
      ctx.log('info', 'vitrea', `מחובר · ${this.map.rooms.length} חדרים · ${keys} מפסקים · ${this.map.scenes.length} תרחישים`);
      this.timers.push(setInterval(() => void this.refreshAll(c).catch(() => {}), 60000));
    } catch (e) {
      done({ ok: false, error: `אין תקשורת עם הבקר: ${errMsg(e)}` });
      if (!this.stopped && g === this.gen) {
        if (!authRejected) this.dev(await tcpCheck(this.d.ip, this.d.port), { status: 'error', error: errMsg(e) });
        this.client?.sock.destroy();
        this.client = null;
        this.timers.push(setTimeout(() => void this.session(user, pass, g), retryMs));
      }
    }
  }

  async loadMap(c: VtpClient): Promise<VitreaMap> {
    const file = join(this.ctx!.dataDir, 'vitrea-map.json');
    if (existsSync(file)) {
      const m = JSON.parse(readFileSync(file, 'utf8'));
      if (m.version === 2) return m;
    }
    const utf16 = (b: Buffer, lenAt: number) => { const L = b[lenAt] ?? 0; return L > 0 ? b.subarray(lenAt + 1, lenAt + 1 + L).toString('utf16le').trim() : ''; };
    const rooms: VitreaMap['rooms'] = [];
    const r = await c.request(OP.ROOMS);
    if (r.op === OP.ROOMS && r.data.length >= 1) {
      for (const rid of r.data.subarray(1, 1 + r.data[0])) {
        const p = await c.request(OP.ROOM, [rid]);                   // [room, floor, nameLen, name]
        rooms.push({ id: rid, name: p.op === OP.ROOM ? utf16(p.data, 2) : '' });
      }
    }
    const nodes: VitreaMap['nodes'] = [];
    const n = await c.request(OP.NODES);
    if (n.op === OP.NODES && n.data.length >= 1) {
      for (const nid of n.data.subarray(1, 1 + n.data[0])) {
        const p = await c.request(OP.NODE, [nid]);                   // [node, type, numKeys, ?, ?, room]
        const ok = p.op === OP.NODE && p.data.length >= 6;
        const keys: MapKey[] = [];
        for (let k = 0; k < (ok ? p.data[2] : 0); k++) {
          const kp = await c.request(OP.KEY, [nid, k + 1]);          // [node, key, type, class, category, room, nameLen, name]
          const kd = kp.op === OP.KEY ? kp.data : Buffer.alloc(0);
          keys.push({ key: k, name: utf16(kd, 6), category: kd[4] ?? 0, cls: kd[3] ?? 0, room: kd.length > 5 ? kd[5] : null, raw: kd.toString('hex') });
        }
        nodes.push({ id: nid, type: ok ? p.data[1] : null, room: ok ? p.data[5] : null, keys, raw: p.data.toString('hex') });
      }
    }
    // Scenarios: 0x3C sometimes omits some, so take the union with 0x42.
    const ids = new Set<number>();
    const s1 = await c.request(OP.SCENES).catch(() => null);
    if (s1?.op === OP.SCENES) for (const id of s1.data.subarray(1, 1 + s1.data[0])) ids.add(id);
    const s2 = await c.request(OP.SCENES_STATUS).catch(() => null);
    if (s2?.op === OP.SCENES_STATUS) for (let i = 0; i < s2.data[0]; i++) { const id = s2.data[1 + 2 * i]; if (id !== undefined) ids.add(id); }
    const scenes: VitreaMap['scenes'] = [];
    for (const id of [...ids].sort((a, b) => a - b)) {
      const p = await c.request(OP.SCENE, [id]).catch(() => null);  // [number, nameLen, name]
      scenes.push({ id, name: p?.op === OP.SCENE ? utf16(p.data, 1) : '' });
    }
    const map: VitreaMap = { version: 2, built: new Date().toISOString(), rooms, nodes, scenes };
    writeFileSync(file, JSON.stringify(map, null, 2));
    return map;
  }

  // Physical keys only (class 255); category 0 = not in use.
  // "N3-1 Pair" = the second relay of a blind (driven through its partner key); "NA" = unused.
  usable(k: MapKey): boolean {
    if (usableKey(k)) return true;
    const node = this.map?.nodes.find(n => n.keys.includes(k));
    const own = node && this.d.names?.[`${node.id}.${k.key}`]?.trim();
    return !!own && usableKey({ ...k, name: own });
  }
  keyId(node: number, key: number): string { return `vitrea.${node}.${key}`; }
  info(node: number, key: number) {
    const k = this.map?.nodes.find(n => n.id === node)?.keys.find(x => x.key === key);
    return { k, cat: CATEGORY[k?.category ?? -1] ?? { kind: 'switch' } };
  }

  noScenes = false;
  known = new Set<string>();   // switches the controller has reported since the hub started
  toldLayout = '';
  publish(): void {
    for (const it of mapCatalog(this.map!, this.d.names)) {
      if (it.kind === 'scene' && this.noScenes) continue;
      this.ctx!.update(it.id, it.kind === 'scene'
        ? { device: 'vitrea', kind: 'scene', group: 'scenes', online: true, room: it.room, name: it.name, state: {} }
        : { device: 'vitrea', kind: it.kind, group: 'lights', online: true, room: it.room, name: it.name, state: this.known.has(it.id) ? { dimmable: it.dimmable } : { dimmable: it.dimmable, unknown: true } });   // 'unknown' until the controller reports it, so a restart does not read as switched off
    }
  }

  // Each blind has two relays: open (its own key) and close (the "Pair" key after it).
  // Learned at the wall (2026-12-09), the controller re-reports the same values on every poll, so only changes count:
  //  - the Pair key is ON exactly while the blind closes, and reports the final position when it stops;
  //  - the main key goes ON when opening starts and OFF with the position when it ends, but it can also go ON about
  //    a second before a close and stay ON after it. So a main ON counts as opening only if no close starts within
  //    2 s and it is not the echo of a close that just ended.
  // While moving, the app estimates the bar from 'since', 'from' and 'travelSec' (no position arrives mid-move).
  blindMove = new Map<string, BlindMove>();
  blindTravel = new Map<string, number>();   // seconds for a full run, learned from end-to-end moves
  blindRelay(node: number, key: number, relay: 'open' | 'close', status: number, ratio: number): void {
    const id = this.keyId(node, key);
    let m = this.blindMove.get(id);
    if (!m) { m = { open: false, close: false, since: 0, from: ratio, pos: ratio, closeEnded: 0 }; this.blindMove.set(id, m); }
    const v = `${status} ${ratio}`, on = status === ON, now = Date.now();
    const first = m.last?.[relay] === undefined;
    if (!first && m.last![relay] === v) return;
    m.last = { ...m.last, [relay]: v };
    this.known.add(id);
    if (first) {                                   // start-up: take the position, never infer a movement
      if (!on) m.pos = ratio;
      return this.blindPublish(id, m);
    }
    if (relay === 'close') {
      if (on) { clearTimeout(m.pending); m.pending = undefined; if (!m.close) this.blindStart(id, m, now); m.close = true; m.open = false; }
      else if (m.close) { m.closeEnded = now; m.close = m.open = false; m.pos = ratio; }
      else if (!m.open && !m.pending) m.pos = ratio;   // at rest; mid-opening values are not positions
    } else if (!on) {
      clearTimeout(m.pending); m.pending = undefined;
      m.open = false;
      if (!m.close) m.pos = ratio;
    } else if (!m.close && !m.open && !m.pending && now - m.closeEnded > 5000) {
      m.pending = setTimeout(() => { m.pending = undefined; if (!m.close && !m.open) { this.blindStart(id, m, now); m.open = true; this.blindPublish(id, m); } }, 2000);
      return;
    } else return;
    this.blindPublish(id, m);
  }
  blindStart(id: string, m: BlindMove, now: number): void {
    m.since = now; m.from = m.pos;
    clearTimeout(m.safety);
    // Safety net: if no stop ever arrives, do not show "moving" forever.
    m.safety = setTimeout(() => { if (m.open || m.close) { m.open = m.close = false; this.blindPublish(id, m); } }, 120_000);
  }
  blindPublish(id: string, m: BlindMove): void {
    const moving = m.open || m.close;
    if (!moving && m.since) {                      // a move just ended: learn how long a full run takes
      clearTimeout(m.safety);
      const secs = (Date.now() - m.since) / 1000;
      if (Math.abs(m.pos - m.from) >= 95 && secs > 10 && secs < 120) this.blindTravel.set(id, Math.round(secs));
      m.since = 0;
    }
    this.ctx!.update(id, { online: true, state: moving
      ? { moving: true, direction: m.close ? 'close' : 'open', since: m.since, from: m.from, travelSec: this.blindTravel.get(id) ?? 40, unknown: false }
      : { moving: false, direction: undefined, since: undefined, position: m.pos, unknown: false } });
  }

  setKey(node: number, key: number, status: number, ratio: number): void {
    const { k, cat } = this.info(node, key);
    if (!k || !this.usable(k)) return;
    const id = this.keyId(node, key);
    if (cat.kind === 'blind') {
      // The main relay drives the blind open; its "Pair" relay drives it closed (see adminStatus).
      this.blindRelay(node, key, 'open', status, ratio);
    } else {
      this.known.add(id);
      this.ctx!.update(id, { online: true, state: { on: status === ON, level: cat.dimmable ? ratio : undefined, unknown: false } });
    }
  }

  async refreshAll(c: VtpClient): Promise<void> {
    for (const node of this.map!.nodes) {
      if (!node.keys.some(k => this.usable(k))) continue;
      const r = await c.request(OP.ALL_KEYS, [node.id]);            // [node, count, (status, ratio, tHi, tLo)*]
      if (r.op !== OP.ALL_KEYS || r.data.length < 2) continue;
      for (let k = 0; k < r.data[1]; k++) {
        const o = 2 + 4 * k;
        if (o + 1 >= r.data.length) break;
        this.setKey(node.id, k, r.data[o], r.data[o + 1]);
      }
    }
  }

  // The controller pushes 0x33 whenever a key changes (wall switch, other app, scenario).
  onPush(f: Frame): void {
    if (f.op === OP.KEY_STATUS && f.data.length >= 4) this.setKey(f.data[0], f.data[1] - 1, f.data[2], f.data[3]);
  }

  // ---------- control ----------
  // entity: vitrea.<node>.<key> or vitrea.scene.<n>; action per kind (see app).
  async command(entity: string, action: string, value?: number): Promise<{ ok: boolean; error?: string }> {
    const c = this.client;
    if (!c && this.reader) return this.adminCommand(entity, action, value);
    if (!c || !this.map) return { ok: false, error: 'הבקר לא מחובר' };
    const parts = entity.split('.');
    const check = (r: Frame, op: number) => r.op === op || (r.op === OP.ACK && r.data[0] === 0);
    if (parts[1] === 'scene') {
      const id = Number(parts[2]);
      if (!this.map.scenes.some(s => s.id === id)) return { ok: false, error: 'תרחיש לא קיים' };
      const r = await c.request(OP.RUN_SCENE, [id, 2], 3000, true);   // 2 = execute now
      return check(r, OP.RUN_SCENE) ? { ok: true } : { ok: false, error: `הבקר דחה (קוד ${r.data[0]})` };
    }
    const node = Number(parts[1]), key = Number(parts[2]);
    const { k, cat } = this.info(node, key);
    if (!k || !this.usable(k)) return { ok: false, error: 'מפסק לא קיים' };
    const v = Math.max(0, Math.min(100, Math.round(Number(value ?? 0))));
    let status = OFF, ratio = 0, timer = 0;
    if (cat.kind === 'blind') {
      if (action === 'open') { status = ON; ratio = 100; }
      else if (action === 'close') { status = ON; ratio = 0; }
      else if (action === 'stop') { status = OFF; ratio = 255; }
      else if (action === 'position') { status = ON; ratio = v; }
      else return { ok: false, error: 'פעולה לא מוכרת לתריס' };
    } else {
      if (action === 'on') { status = ON; ratio = 100; if (cat.kind === 'boiler') timer = 0xffff; }   // ON = full level (reliable on real hardware)
      else if (action === 'off') status = OFF;
      else if (action === 'level' && cat.dimmable) { if (v === 0) status = OFF; else { status = ON; ratio = v; } }
      else return { ok: false, error: 'פעולה לא מוכרת' };
    }
    // Same standing rule as the admin channel (see VtuReader.setKey): one command per switch at a time,
    // read back, and an on/off that did not take is sent again (up to 2 more times).
    const id = `${node}.${key}`, mine = ++this.appSeq, verify = cat.kind !== 'blind', name = this.info(node, key).k?.name ?? id;
    this.appLatest.set(id, mine);
    let answer!: (r: { ok: boolean; error?: string }) => void;
    const first = new Promise<{ ok: boolean; error?: string }>(r => { answer = r; });
    const job = async () => {
      for (let attempt = 0; attempt <= 2; attempt++) {
        if (attempt > 0 && this.appLatest.get(id) !== mine) return;
        const r = await c.request(OP.SET_KEY, [node, key + 1, status, ratio, (timer >> 8) & 0xff, timer & 0xff], 3000, true);
        if (!attempt) answer(check(r, OP.SET_KEY) ? { ok: true } : { ok: false, error: `הבקר דחה (קוד ${r.data[0]})` });
        if (!check(r, OP.SET_KEY)) return;
        await sleep(700);
        const s = await c.request(OP.KEY_STATUS, [node, key + 1]).catch(() => null);
        if (!s || s.op !== OP.KEY_STATUS || s.data.length < 4) return;
        this.setKey(s.data[0], s.data[1] - 1, s.data[2], s.data[3]);
        if (!verify || (s.data[2] === ON) === (status === ON)) { if (attempt) this.ctx!.log('info', 'vitrea', `${name}: נקלט בניסיון ${attempt + 1}`); return; }
        this.ctx!.log('warn', 'vitrea', attempt < 2 ? `${name}: לא נקלט - שולח שוב` : `${name}: לא נקלט גם אחרי 3 ניסיונות`);
      }
    };
    const prev = this.appChain.get(node) ?? Promise.resolve();
    const next = prev.then(job).catch(e => answer({ ok: false, error: errMsg(e) })).then(() => sleep(400));
    this.appChain.set(node, next);
    void next.then(() => { if (this.appChain.get(node) === next) this.appChain.delete(node); });
    return first;
  }
  appChain = new Map<number, Promise<unknown>>();
  appLatest = new Map<string, number>();
  appSeq = 0;

  stop(): void {
    this.stopped = true;
    this.reader?.stop();
    for (const t of this.timers) clearTimeout(t);
    this.client?.close();
  }
}
