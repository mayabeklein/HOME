import { Socket } from 'node:net';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Adapter, DeviceConfig, HubContext } from '../types.ts';
import { tcpCheck, errMsg } from '../core/net.ts';

// Vitrea VBox - mobile-app protocol on TCP 11503 ("VTP" framing). READ-ONLY.
// Frame: 56 54 50 3E|3C, opcode, len(=payload+2), msgId, payload..., checksum (sum of previous bytes & 0xFF).
// Framing verified live 6.12.2026. Write opcodes (0x32 set key, 0x3E run scenario) are not in the allow-list.
const READ_OPS = new Set([0x01, 0x02, 0x03, 0x04, 0x05, 0x14, 0x15, 0x1e, 0x1f, 0x28, 0x33, 0x34, 0x3c, 0x3d, 0x42]);
const OP = { LOGIN: 0x01, LOGOUT: 0x02, KEEPALIVE: 0x03, ROOMS: 0x14, ROOM: 0x15, NODES: 0x1e, NODE: 0x1f, KEY: 0x28, KEY_STATUS: 0x33, ALL_KEYS: 0x34 };

type Frame = { op: number; data: Buffer };
type VitreaMap = { built: string; rooms: { id: number; name: string }[]; nodes: { id: number; type: number | null; room: number | null; keys: { key: number; name: string; raw: string }[]; raw: string }[] };

export function frame(op: number, id: number, payload: number[] = []): Buffer {
  const f = [0x56, 0x54, 0x50, 0x3e, op, payload.length + 2, id, ...payload];
  return Buffer.from([...f, f.reduce((a, b) => (a + b) & 0xff, 0)]);
}

const str = (s: string): number[] => { const b = Buffer.from(s, 'utf16le'); if (b.length > 255) throw new Error('too long'); return [b.length, ...b]; };

// Longest plausible [byteLength][UTF-16LE] string inside a payload (key names).
export function utf16Name(d: Buffer): string {
  let best = '';
  for (let i = 0; i < d.length; i++) {
    const L = d[i];
    if (L >= 2 && L % 2 === 0 && i + 1 + L <= d.length) {
      const s = d.subarray(i + 1, i + 1 + L).toString('utf16le');
      if (/^[\p{L}\p{N} .\-_/()'"+]+$/u.test(s) && s.length > best.length) best = s.trim();
    }
  }
  return best;
}

class VtpClient {
  sock = new Socket();
  buf = Buffer.alloc(0);
  id = 0;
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
      if (this.pending && (fr.op === this.pending.op || fr.op === 0)) {
        const p = this.pending; this.pending = null; clearTimeout(p.timer); p.resolve(fr);
      } else this.onPush(fr);
    }
  }

  request(op: number, payload: number[] = [], ms = 2500): Promise<Frame> {
    if (!READ_OPS.has(op)) return Promise.reject(new Error(`opcode 0x${op.toString(16)} not allowed (read-only)`));
    const p = this.chain.then(() => new Promise<Frame>((resolve, reject) => {
      this.id = (this.id % 255) + 1;
      const timer = setTimeout(() => { this.pending = null; reject(new Error(`timeout 0x${op.toString(16)}`)); }, ms);
      this.pending = { op, resolve, reject, timer };
      this.sock.write(frame(op, this.id, payload));
    }));
    this.chain = p.catch(() => {});
    return p;
  }

  close(): void {
    try { this.sock.write(frame(OP.LOGOUT, (this.id % 255) + 1)); } catch { /* ignore */ }
    setTimeout(() => this.sock.destroy(), 200);
  }
}

export class VitreaAdapter implements Adapter {
  name = 'vitrea';
  d: DeviceConfig;
  ctx: HubContext | undefined;
  client: VtpClient | null = null;
  timers: NodeJS.Timeout[] = [];
  stopped = false;
  map: VitreaMap | null = null;

  constructor(d: DeviceConfig) { this.d = d; }

  dev(online: boolean, state: Record<string, unknown>): void {
    this.ctx?.update(this.d.id, { device: this.d.id, kind: 'device', name: this.d.name, group: this.d.group, online, state });
  }

  start(ctx: HubContext): void {
    this.ctx = ctx;
    const cred = ctx.secrets?.vitrea;
    if (!cred?.user || !cred?.password) {
      const check = async () => {
        let up = false;
        for (let i = 0; i < 3 && !up; i++) { up = await tcpCheck(this.d.ip, this.d.port); if (!up) await new Promise(r => setTimeout(r, 5000)); }
        this.dev(up, { status: 'no-credentials' });
      };
      void check();
      this.timers.push(setInterval(check, 60000));
      return;
    }
    void this.session(cred.user, cred.password);
  }

  async session(user: string, pass: string): Promise<void> {
    const ctx = this.ctx!;
    let retryMs = 10000;
    try {
      const c = new VtpClient();
      this.client = c;
      await c.connect(this.d.ip, this.d.port);
      const r = await c.request(OP.LOGIN, [...str(user), ...str(pass)]);
      if (r.op !== OP.LOGIN) {
        const code = r.data[0] ?? -1;
        const msg = code === 2 ? 'שם משתמש או סיסמה שגויים' : `הכניסה נדחתה (קוד ${code}) · אולי המשתמש מחובר ממכשיר אחר`;
        this.dev(true, { status: 'login-failed', error: msg });
        ctx.log('warn', 'vitrea', msg);
        c.sock.destroy();
        retryMs = 10 * 60 * 1000;           // do not hammer the controller with bad logins
        throw new Error(msg);
      }
      c.onPush = f => this.onPush(f);
      c.onClose = () => { if (!this.stopped) { this.dev(false, { status: 'reconnecting' }); this.timers.push(setTimeout(() => void this.session(user, pass), 10000)); } };
      this.map = await this.loadMap(c);
      this.publishKeys();
      await this.refreshAll(c);
      this.dev(true, { status: 'connected', rooms: this.map.rooms.length, keys: this.map.nodes.reduce((n, x) => n + x.keys.length, 0), mapBuilt: this.map.built, error: null });
      ctx.log('info', 'vitrea', `מחובר · ${this.map.rooms.length} חדרים · ${this.map.nodes.length} רכיבים`);
      this.timers.push(setInterval(() => void c.request(OP.KEEPALIVE).catch(() => c.sock.destroy()), 20000));
      this.timers.push(setInterval(() => void this.refreshAll(c).catch(() => {}), 60000));
    } catch (e) {
      if (!this.stopped && this.client) {
        const m = errMsg(e);
        if (retryMs === 10000) this.dev(await tcpCheck(this.d.ip, this.d.port), { status: 'error', error: m });
        this.client.sock.destroy();
        this.client = null;
        this.timers.push(setTimeout(() => void this.session(user, pass), retryMs));
      }
    }
  }

  async loadMap(c: VtpClient): Promise<VitreaMap> {
    const file = join(this.ctx!.dataDir, 'vitrea-map.json');
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
    const rooms: VitreaMap['rooms'] = [];
    const r = await c.request(OP.ROOMS);
    if (r.op === OP.ROOMS && r.data.length >= 2) {
      for (const rid of r.data.subarray(1, 1 + r.data[0])) {
        const p = await c.request(OP.ROOM, [rid]);
        const L = p.data[2] ?? 0;
        rooms.push({ id: rid, name: p.op === OP.ROOM && L > 0 ? p.data.subarray(3, 3 + L).toString('utf16le') : '' });
      }
    }
    const nodes: VitreaMap['nodes'] = [];
    const n = await c.request(OP.NODES);
    if (n.op === OP.NODES && n.data.length >= 2) {
      for (const nid of n.data.subarray(1, 1 + n.data[0])) {
        const p = await c.request(OP.NODE, [nid]);
        const ok = p.op === OP.NODE && p.data.length >= 6;
        const keys: VitreaMap['nodes'][number]['keys'] = [];
        const count = ok ? p.data[2] : 0;
        for (let k = 0; k < count; k++) {
          const kp = await c.request(OP.KEY, [nid, k + 1]);
          keys.push({ key: k, name: utf16Name(kp.data), raw: kp.data.toString('hex') });
        }
        nodes.push({ id: nid, type: ok ? p.data[1] : null, room: ok ? p.data[5] : null, keys, raw: p.data.toString('hex') });
      }
    }
    const map: VitreaMap = { built: new Date().toISOString(), rooms, nodes };
    writeFileSync(file, JSON.stringify(map, null, 2));
    return map;
  }

  keyId(node: number, key: number): string { return `vitrea.${node}.${key}`; }

  publishKeys(): void {
    const roomName = new Map(this.map!.rooms.map(r => [r.id, r.name]));
    for (const node of this.map!.nodes) {
      for (const k of node.keys) {
        this.ctx!.update(this.keyId(node.id, k.key), {
          device: 'vitrea', kind: 'light', group: 'lights', online: true,
          name: k.name || `מפסק ${node.id}/${k.key + 1}`, room: (node.room !== null && roomName.get(node.room)) || 'ללא חדר',
        });
      }
    }
  }

  setKey(node: number, key: number, status: number, ratio: number): void {
    this.ctx!.update(this.keyId(node, key), { online: true, state: { on: status === 0x4f, level: ratio } });
  }

  async refreshAll(c: VtpClient): Promise<void> {
    for (const node of this.map!.nodes) {
      const r = await c.request(OP.ALL_KEYS, [node.id]);
      if (r.op !== OP.ALL_KEYS || r.data.length < 2) continue;
      for (let k = 0; k < r.data[1]; k++) {
        const o = 2 + 4 * k;
        if (o + 1 >= r.data.length) break;
        this.setKey(node.id, k, r.data[o], r.data[o + 1]);
      }
    }
  }

  // The controller pushes 0x33 whenever a key changes (e.g. someone pressed a wall switch).
  onPush(f: Frame): void {
    if (f.op === OP.KEY_STATUS && f.data.length >= 4) this.setKey(f.data[0], f.data[1] - 1, f.data[2], f.data[3]);
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.client?.close();
  }
}
