// Vitrea VBox lab tool (config port 11501, "VTU" frames).
// One command per run. Takes a read-only snapshot before and after, and appends everything to data/vitrea-lab/log.jsonl.
// Approved by the home owners on 2026-12-07 for the home box (it is already empty). Rules: no loops, no scans.
//
//   node ops/vitrea-lab.mjs snapshot
//   node ops/vitrea-lab.mjs send <opHex> [dataHex] [--login] [--note "why"]
//   node ops/vitrea-lab.mjs login-test                      (login only, then snapshot + gated reads)
//
// --login uses vitreaAdmin.user / vitreaAdmin.password from config/secrets.local.json (typed there by the owners).
import { Socket } from 'node:net';
import { readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const HOST = '10.0.0.136', PORT = 11501;
const logDir = join(root, 'data', 'vitrea-lab'); mkdirSync(logDir, { recursive: true });
const ACK = { 0: 'ACK', 1: 'NACK', 2: 'ERROR', 3: 'IN_USE', 4: 'NOT_AVAILABLE' };
// Reads that returned data with an empty payload on 6.12 before the wipe, and left the box running.
const SNAP = [0x0a, 0x0c, 0x12, 0x13, 0x15, 0x1c, 0x1d, 0x24, 0x33, 0x35, 0x3f];
const hex = b => Buffer.from(b).toString('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function build(cmd, id, data = []) {
  const len = data.length + 2;
  const b = [0x56, 0x54, 0x55, 0x3e, cmd, (len >> 8) & 0xff, len & 0xff, id & 0xff, ...data];
  b.push(b.reduce((a, c) => (a + c) & 0xff, 0));
  return Buffer.from(b);
}

class Box {
  buf = Buffer.alloc(0); frames = []; id = 1; closed = false;
  connect() {
    return new Promise((res, rej) => {
      this.s = new Socket();
      this.s.setTimeout(20000);
      this.s.on('data', c => { this.buf = Buffer.concat([this.buf, c]); this.parse(); });
      this.s.on('error', e => { this.closed = true; this.err = e.message; rej(e); });
      this.s.on('close', () => { this.closed = true; });
      this.s.connect(PORT, HOST, res);
    });
  }
  parse() {
    let i = 0;
    while (i + 7 <= this.buf.length) {
      if (this.buf[i] === 0x56 && this.buf[i + 1] === 0x54 && this.buf[i + 2] === 0x55 && this.buf[i + 3] === 0x3c) {
        const len = (this.buf[i + 5] << 8) | this.buf[i + 6], size = 7 + len;
        if (i + size > this.buf.length) break;
        const f = this.buf.subarray(i, i + size);
        this.frames.push({ t: Date.now(), cmd: f[4], id: f[7], data: Buffer.from(f.subarray(8, size - 1)) });
        i += size;
      } else i++;
    }
    this.buf = this.buf.subarray(i);
  }
  // Send one frame and collect every frame that arrives in the wait window.
  async tx(cmd, data = [], wait = 1500) {
    const id = this.id++, from = this.frames.length;
    this.s.write(build(cmd, id, data));
    await sleep(wait);
    return this.frames.slice(from).map(f => ({
      cmd: '0x' + f.cmd.toString(16).padStart(2, '0'), id: f.id, mine: f.id === id,
      ack: f.cmd === 0 ? (ACK[f.data[0]] ?? f.data[0]) : undefined, data: hex(f.data),
    }));
  }
  async snapshot() {
    const out = {};
    for (const op of SNAP) {
      const r = await this.tx(op, [], 450);
      const k = '0x' + op.toString(16).padStart(2, '0');
      out[k] = r.filter(x => x.mine).map(x => x.ack ? 'ACK:' + x.ack : x.data).join(' | ') || '(no reply)';
    }
    return out;
  }
  end() { try { this.s.destroy(); } catch { /* closed */ } }
}

function secrets(which = 'admin') {
  const s = JSON.parse(readFileSync(join(root, 'config', 'secrets.local.json'), 'utf8'));
  // which='app' reuses the app credentials the owner already stored (no new password needed).
  const cred = which === 'app' ? s.vitrea : s.vitreaAdmin;
  // Owner-friendly fallback for the admin login: instead of editing JSON, the owner may paste
  // ONLY the password into a plain text file (config/vitrea-admin-pass.txt). User defaults to "admin".
  if (which !== 'app' && !cred?.password) {
    try {
      const pw = readFileSync(join(root, 'config', 'vitrea-admin-pass.txt'), 'utf8').trim();
      if (pw) return { user: (cred?.user) || 'admin', password: pw };
    } catch { /* no plain-text password file yet */ }
  }
  if (!cred?.user || !cred?.password) throw new Error(`credentials for "${which}" missing in config/secrets.local.json`);
  return cred;
}
function loginData({ user, password }) {
  const u = Buffer.from(user, 'utf16le'), p = Buffer.from(password, 'utf16le');
  return [u.length, ...u, p.length, ...p];
}
const record = o => { appendFileSync(join(logDir, 'log.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...o }) + '\n'); console.log(JSON.stringify(o, null, 1)); };
const diff = (a, b) => Object.fromEntries(Object.keys(a).filter(k => a[k] !== b[k]).map(k => [k, { before: a[k], after: b[k] }]));

const [mode, ...rest] = process.argv.slice(2);
const flag = n => rest.includes(n);
const note = rest.includes('--note') ? rest[rest.indexOf('--note') + 1] : '';
const box = new Box();
try {
  await box.connect();
  if (mode === 'snapshot') {
    record({ mode, note, snapshot: await box.snapshot() });
  } else if (mode === 'login-test') {
    const which = rest[0] === 'app' ? 'app' : 'admin';
    const before = await box.snapshot();
    const login = await box.tx(0x01, loginData(secrets(which)), 2500);
    const gated = {};
    for (const [name, op, data] of [['room0', 0x1a, [0]], ['node1', 0x1f, [1]], ['key1.1', 0x2b, [1, 1]], ['units', 0x60, []]]) gated[name] = await box.tx(op, data, 900);
    const after = await box.snapshot();
    record({ mode, note, login, gated, changed: diff(before, after), after });
  } else if (mode === 'send') {
    const op = parseInt(rest[0], 16);
    const data = rest[1] && !rest[1].startsWith('--') ? [...Buffer.from(rest[1], 'hex')] : [];
    if (!Number.isInteger(op)) throw new Error('usage: send <opHex> [dataHex] [--login]');
    const before = await box.snapshot();
    const login = flag('--login') ? await box.tx(0x01, loginData(secrets()), 2500) : undefined;
    const reply = await box.tx(op, data, 4000);
    const stillOpen = !box.closed;
    const after = stillOpen ? await box.snapshot() : null;
    record({ mode, note, op: '0x' + op.toString(16).padStart(2, '0'), data: hex(data), login, reply, stillOpen, changed: after ? diff(before, after) : 'connection closed', before });
  } else if (mode === 'recon') {
    // Authenticated READ-ONLY reconnaissance. No writes. 0x0a guarded before/after.
    const before = await box.snapshot();
    const login = await box.tx(0x01, loginData(secrets('admin')), 2500);
    const reads = {};
    for (const [name, op, data] of [['roomCount', 0x1d, []], ['nodeCount', 0x24, []], ['nodeExistence', 0xc8, []], ['units', 0x60, []]]) {
      reads[name] = await box.tx(op, data, 1200);
      if (box.closed) { reads[name + '_note'] = 'connection closed after this op — STOPPING'; break; }
    }
    const after = box.closed ? null : await box.snapshot();
    const radioIntact = after ? before['0x0a'] === after['0x0a'] : 'unknown (conn closed)';
    record({ mode, note, login, reads, radioIdentityIntact: radioIntact, changed: after ? diff(before, after) : 'connection closed', after });
  } else throw new Error('modes: snapshot | login-test | send | recon');
} catch (e) {
  record({ mode, note, error: e.message });
} finally { box.end(); }
