import { Socket } from 'node:net';
import { readFileSync, existsSync, statSync } from 'node:fs';

// Vitrea VBox - admin channel on TCP 11501 ("VTU" framing): live state, and on/off for single keys.
// Frame: 56 54 55 3E|3C, opcode, len hi, len lo (= payload + 2), msgId, payload..., checksum (sum & 0xFF).
// This channel can also erase and rewrite the controller, so this file can send nothing but the
// opcodes in ALLOWED (login and plain reads) and the single control opcode SET_KEY (a key on or off).
// Nothing that changes the controller's configuration exists here.
const OP = { ACK: 0x00, LOGIN: 0x01, ROOM: 0x1a, ROOMS: 0x1d, NODES: 0x24, SET_KEY: 0x28, KEY_STATUS: 0x29, KEY: 0x2b };
const ALLOWED = new Set([OP.LOGIN, OP.ROOM, OP.ROOMS, OP.NODES, OP.KEY_STATUS, OP.KEY]);
const MAX_KEYS = 16;
const NO_LINK = 255;          // line quality when the controller has no radio contact with the switch
const ROUND_MS = 3000;        // the box drops an admin session that is idle for a few seconds
const SESSION_GAP_MS = 30000; // and needs about 30 s between sessions

export type AdminKey = { node: number; akey: number; used: boolean; category: number; room: number; name: string };
export type AdminRoom = { id: number; name: string };
export type AdminStatus = { node: number; akey: number; status: number; ratio: number; timer: number; quality: number };
type Frame = { op: number; id: number; data: Buffer };

export type ReaderEvents = {
  onLayout(keys: AdminKey[], rooms: AdminRoom[]): void;
  onStatus(s: AdminStatus): void;
  onState(s: { status: 'connected' | 'error' | 'login-failed' | 'paused'; error?: string }): void;
  log(level: 'info' | 'warn', msg: string): void;
};

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const str = (s: string): number[] => { const b = Buffer.from(s, 'utf16le'); return [b.length, ...b]; };

export function vtuFrame(op: number, id: number, payload: number[] = []): Buffer {
  const len = payload.length + 2;
  const f = [0x56, 0x54, 0x55, 0x3e, op, len >> 8, len & 0xff, id, ...payload];
  return Buffer.from([...f, f.reduce((a, b) => (a + b) & 0xff, 0)]);
}

class VtuClient {
  sock = new Socket();
  buf = Buffer.alloc(0);
  id = 0;
  chain: Promise<unknown> = Promise.resolve();
  waiting = new Map<number, (f: Frame | null) => void>();
  onPush: (f: Frame) => void = () => {};
  closed = false;

  connect(ip: string, port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.sock.setTimeout(6000, () => this.sock.destroy(new Error('connect timeout')));
      this.sock.once('error', reject);
      this.sock.connect(port, ip, () => { this.sock.setTimeout(0); this.sock.removeListener('error', reject); this.sock.on('error', () => {}); resolve(); });
      this.sock.on('data', c => this.onData(c));
      this.sock.on('close', () => { this.closed = true; for (const w of this.waiting.values()) w(null); this.waiting.clear(); });
    });
  }

  onData(chunk: Buffer): void {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const s = this.buf.indexOf(Buffer.from([0x56, 0x54, 0x55, 0x3c]));
      if (s < 0) { this.buf = this.buf.subarray(Math.max(0, this.buf.length - 3)); return; }
      this.buf = this.buf.subarray(s);
      if (this.buf.length < 9) return;
      const total = 7 + ((this.buf[5] << 8) | this.buf[6]);
      if (total < 9 || total > 4096) { this.buf = this.buf.subarray(4); continue; }
      if (this.buf.length < total) return;
      const f = this.buf.subarray(0, total);
      this.buf = this.buf.subarray(total);
      let sum = 0; for (let i = 0; i < total - 1; i++) sum = (sum + f[i]) & 0xff;
      if (sum !== f[total - 1]) continue;
      const fr: Frame = { op: f[4], id: f[7], data: Buffer.from(f.subarray(8, total - 1)) };
      const w = this.waiting.get(fr.id);
      if (w) { this.waiting.delete(fr.id); w(fr); } else this.onPush(fr);
    }
  }

  // One request at a time. Resolves null on timeout or when the socket closed.
  request(op: number, payload: number[] = [], ms = 4000, control = false): Promise<Frame | null> {
    if (!ALLOWED.has(op) && !(control && op === OP.SET_KEY)) return Promise.reject(new Error(`opcode 0x${op.toString(16)} is not allowed on the admin channel`));
    const p = this.chain.then(() => new Promise<Frame | null>(resolve => {
      if (this.closed) return resolve(null);
      this.id = (this.id % 255) + 1;
      const id = this.id;
      const t = setTimeout(() => { this.waiting.delete(id); resolve(null); }, ms);
      this.waiting.set(id, f => { clearTimeout(t); resolve(f); });
      this.sock.write(vtuFrame(op, id, payload));
    }));
    this.chain = p.then(() => sleep(8));
    return p;
  }
}

const isAck = (f: Frame | null) => !!f && f.op === OP.ACK && f.data[0] === 0;
const parseStatus = (d: Buffer): AdminStatus | null =>
  d.length >= 7 ? { node: d[0], akey: d[1], status: d[2], ratio: d[3], timer: (d[4] << 8) | d[5], quality: d[6] } : null;

// Keeps one admin session open, reads the layout once, then reads every used key in rounds.
// A rejected login is never retried on its own: a locked admin user would cost us the backup / restore path.
export class VtuReader {
  stopped = false;
  client: VtuClient | null = null;
  keys: AdminKey[] = [];
  rejectedFor = -1;   // mtime of the password file whose password the box rejected

  ip: string; port: number; passFile: string; pauseFile: string; ev: ReaderEvents;
  constructor(ip: string, port: number, passFile: string, pauseFile: string, ev: ReaderEvents) {
    this.ip = ip; this.port = port; this.passFile = passFile; this.pauseFile = pauseFile; this.ev = ev;
  }

  start(): void { void this.loop(); }
  stop(): void { this.stopped = true; this.client?.sock.destroy(); }

  // Standing rule for every panel and every kind of schedule (Shabbat or not), decided 12.12.2026:
  // commands to the same switch (node) go one after the other with a gap, each one is read back,
  // and an on/off that did not take is sent again (up to 2 more times). Two ONs to one panel in the
  // same second lost one of them on Friday 11.12.2026.
  nodeChain = new Map<number, Promise<unknown>>();
  latest = new Map<string, number>();   // newest command per key: an older one is never re-sent over it
  seq = 0;

  // Switches one key on or off (status letter 'O' / 'F'). Only from the adapter's command().
  // Resolves with the controller's first answer; the read-back and any re-send carry on in the node's queue.
  setKey(node: number, akey: number, on: boolean, ratio = 0, timer = 0, verify = true): Promise<{ ok: boolean; error?: string }> {
    const k = this.keys.find(x => x.used && x.node === node && x.akey === akey);
    if (!this.client || this.client.closed || !k) return Promise.resolve({ ok: false, error: 'הבקר לא מחובר כרגע' });
    const id = `${node}.${akey}`, mine = ++this.seq;
    this.latest.set(id, mine);
    const name = k.name || id;
    let answer!: (r: { ok: boolean; error?: string }) => void;
    const first = new Promise<{ ok: boolean; error?: string }>(r => { answer = r; });
    const job = async () => {
      for (let attempt = 0; attempt <= 2; attempt++) {
        if (attempt > 0 && this.latest.get(id) !== mine) return;          // a newer command for this key took over
        const c = this.client;
        if (!c || c.closed) { if (!attempt) answer({ ok: false, error: 'הבקר לא מחובר כרגע' }); return; }
        const r = await c.request(OP.SET_KEY, [node & 0xff, akey & 0xff, on ? 0x4f : 0x46, ratio & 0xff, (timer >> 8) & 0xff, timer & 0xff], 4000, true);
        if (!attempt) answer(!r ? { ok: false, error: 'הבקר לא ענה' } : isAck(r) ? { ok: true } : { ok: false, error: `הבקר דחה את הפקודה (קוד ${r.data[0]})` });
        if (!r || !isAck(r)) { if (attempt) this.ev.log('warn', `${name}: שליחה חוזרת נכשלה`); return; }
        await sleep(700);
        const s = await c.request(OP.KEY_STATUS, [node, akey], 3000).catch(() => null);
        const p = s?.op === OP.KEY_STATUS ? parseStatus(s.data) : null;
        if (p) this.ev.onStatus(p);
        if (!verify || !p || p.quality === NO_LINK) return;
        if ((p.status === 0x4f) === on) { if (attempt) this.ev.log('info', `${name}: נקלט בניסיון ${attempt + 1}`); return; }
        if (attempt < 2) this.ev.log('warn', `${name}: לא נקלט (${on ? 'הדלקה' : 'כיבוי'}) - שולח שוב`);
        else this.ev.log('warn', `${name}: לא נקלט גם אחרי 3 ניסיונות (${on ? 'הדלקה' : 'כיבוי'})`);
      }
    };
    const prev = this.nodeChain.get(node) ?? Promise.resolve();
    const next = prev.then(job).catch(() => answer({ ok: false, error: 'שגיאה בשליחה לבקר' })).then(() => sleep(400));
    this.nodeChain.set(node, next);
    void next.then(() => { if (this.nodeChain.get(node) === next) this.nodeChain.delete(node); });
    return first;
  }

  async loop(): Promise<void> {
    let first = true;
    while (!this.stopped) {
      if (!first) await sleep(SESSION_GAP_MS);
      first = false;
      if (this.stopped) return;
      if (existsSync(this.pauseFile)) { this.ev.onState({ status: 'paused' }); continue; }   // a backup / restore tool is using the channel
      let pass = '', mtime = 0;
      try { pass = readFileSync(this.passFile, 'utf8').trim(); mtime = statSync(this.passFile).mtimeMs; } catch { /* no file */ }
      if (!pass || mtime === this.rejectedFor) continue;
      try { await this.session(pass, mtime); }
      catch (e) { this.ev.onState({ status: 'error', error: e instanceof Error ? e.message : String(e) }); }
      this.client?.sock.destroy();
      this.client = null;
    }
  }

  async session(pass: string, mtime: number): Promise<void> {
    const c = new VtuClient();
    this.client = c;
    await c.connect(this.ip, this.port);
    const lg = await c.request(OP.LOGIN, [...str('admin'), ...str(pass)], 6000);
    if (!lg) throw new Error('אין תשובה לכניסה');
    if (!isAck(lg)) {
      this.rejectedFor = mtime;
      this.ev.onState({ status: 'login-failed', error: 'הבקר דחה את סיסמת הניהול. לא יהיה ניסיון נוסף עד שהקובץ יתעדכן.' });
      this.ev.log('warn', 'סיסמת הניהול נדחתה · אין ניסיונות נוספים עד עדכון הקובץ');
      return;
    }
    c.onPush = f => { if (f.op === OP.KEY_STATUS) { const s = parseStatus(f.data); if (s) this.ev.onStatus(s); } };
    if (!this.keys.length) {
      const layout = await this.readLayout(c);
      if (!layout) throw new Error('קריאת המבנה מהבקר נכשלה');
      this.keys = layout.keys;
      this.ev.onLayout(layout.keys, layout.rooms);
    }
    const used = this.keys.filter(k => k.used);
    this.ev.onState({ status: 'connected' });
    while (!this.stopped && !c.closed && !existsSync(this.pauseFile)) {
      const t0 = Date.now();
      let answered = 0;
      for (const k of used) {
        const r = await c.request(OP.KEY_STATUS, [k.node, k.akey], 3000);
        if (c.closed) break;
        if (r?.op === OP.KEY_STATUS) { const s = parseStatus(r.data); if (s) { answered++; this.ev.onStatus(s); } }
      }
      if (!answered) throw new Error('הבקר הפסיק לענות');
      await sleep(Math.max(200, ROUND_MS - (Date.now() - t0)));
    }
    if (c.closed && !this.stopped) throw new Error('החיבור לבקר נסגר');
  }

  async readLayout(c: VtuClient): Promise<{ keys: AdminKey[]; rooms: AdminRoom[] } | null> {
    const name = (d: Buffer, at: number) => { const L = d[at] ?? 0; return L ? d.subarray(at + 1, at + 1 + L).toString('utf16le').trim() : ''; };
    const rooms: AdminRoom[] = [];
    const rl = await c.request(OP.ROOMS);
    if (rl?.op !== OP.ROOMS) return null;
    for (const id of rl.data.subarray(1, 1 + rl.data[0])) {
      const r = await c.request(OP.ROOM, [id]);                       // [room, floor, nameLen, name]
      rooms.push({ id, name: r?.op === OP.ROOM ? name(r.data, 2) : '' });
    }
    const nl = await c.request(OP.NODES);
    if (nl?.op !== OP.NODES) return null;
    const keys: AdminKey[] = [];
    for (const node of nl.data.subarray(1, 1 + nl.data[0])) {
      for (let k = 0; k < MAX_KEYS; k++) {
        let r = await c.request(OP.KEY, [node, k]);                   // [node, key, class, category, room, 7 bytes, nameLen, name]
        // A refusal on the very first key is usually a busy controller, not an empty switch: ask again twice.
        for (let t = 0; k === 0 && r && r.op !== OP.KEY && t < 2; t++) { await sleep(400); r = await c.request(OP.KEY, [node, k]); }
        if (!r) return null;
        if (k === 0 && r.op !== OP.KEY) this.ev.log('warn', `ערוץ הניהול: מתג ${node} לא החזיר מקשים`);
        if (r.op !== OP.KEY) break;                                   // ERROR = past the last key of this node
        const d = r.data;
        keys.push({ node, akey: k, used: d[2] === 255, category: d[3] ?? 0, room: d[4] ?? 0, name: name(d, 12) });
      }
    }
    return { keys, rooms };
  }
}

export { NO_LINK };
