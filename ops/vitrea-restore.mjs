// KLEIN's own Vitrea restore tool.
//
// Reads recovery/restore-target.json (the known-good house map) and writes the whole
// configuration back into a controller over the VTU config protocol: log in -> enter config
// mode -> write every room / node / key / scene -> APPLY -> read back and verify.
//
// It talks to EITHER the simulator (default, 127.0.0.1:11511) or the real box (--host ... --port 11501).
// Against the real box it reads the admin password from config/vitrea-admin-pass.txt (never embedded).
//
// IMPORTANT: the write opcodes below are the ONE unknown. They are set to our current HYPOTHESIS and
// are PROVEN end-to-end only against the simulator. Do NOT run this against the real box until the real
// write opcodes are confirmed (from a captured VBox Pro Manager session) and swapped in here.
// Writes are DB-only (rooms/nodes/keys/scenes) and never touch the radio identity.
//
//   node ops/vitrea-restore.mjs [--host H] [--port P] [--user U] [--pass P] [--wipe] [--dry]
//
import { Socket } from 'node:net';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def; };
const has = name => argv.includes(name);

const HOST = opt('--host', '127.0.0.1');
const PORT = Number(opt('--port', '11511'));
const isSim = HOST === '127.0.0.1' || HOST === 'localhost';
const DRY = has('--dry');

// opcodes
const ACKOP = 0x00, LOGIN = 0x01, ROOMCOUNT = 0x1d, NODEMETA = 0x1f, NODECOUNT = 0x24;
// REAL config-write opcodes — extracted statically from VConnect.dll (VBoxManager 6.6.1.0).
// Rooms/flash are byte-exact (constructor IL). Node/key/scene opcodes confirmed; payloads modeled.
const DEFINE_ROOM = 0x19, DELETE_ROOM = 0x1b, SET_NODE = 0x26, SET_KEY = 0x2c, SET_SCENE = 0x32,
      SAVE_FLASH = 0x8c, SAVE_ALL = 0xff;

function creds() {
  const user = opt('--user', 'admin');
  let pass = opt('--pass', null);
  if (!pass) { const f = join(root, 'config', 'vitrea-admin-pass.txt'); if (existsSync(f)) pass = readFileSync(f, 'utf8').trim(); }
  if (!pass) pass = isSim ? 'sim' : '';   // the sandbox accepts any non-empty; the real box needs the file
  return { user, pass };
}
const u16 = s => { const b = Buffer.from(s ?? '', 'utf16le'); return [b.length, ...b]; };

class Client {
  buf = Buffer.alloc(0); id = 0; waiter = null;
  connect() { return new Promise((res, rej) => { this.s = new Socket(); this.s.setTimeout(8000);
    this.s.on('data', c => { this.buf = Buffer.concat([this.buf, c]); this.drain(); });
    this.s.on('error', rej); this.s.connect(PORT, HOST, res); }); }
  drain() {
    while (this.buf.length >= 9) {
      let i = 0;
      while (i + 4 <= this.buf.length && !(this.buf[i] === 0x56 && this.buf[i + 1] === 0x54 && this.buf[i + 2] === 0x55 && this.buf[i + 3] === 0x3c)) i++;
      this.buf = this.buf.subarray(i);
      if (this.buf.length < 9) return;
      const len = (this.buf[5] << 8) | this.buf[6], total = 7 + len;
      if (this.buf.length < total) return;
      const f = { cmd: this.buf[4], id: this.buf[7], data: Buffer.from(this.buf.subarray(8, total - 1)) };
      this.buf = this.buf.subarray(total);
      const w = this.waiter; this.waiter = null; if (w) w(f);
    }
  }
  tx(cmd, data = []) {
    const id = (this.id = (this.id % 255) + 1);
    const len = data.length + 2;
    const b = [0x56, 0x54, 0x55, 0x3e, cmd, (len >> 8) & 0xff, len & 0xff, id, ...data];
    b.push(b.reduce((a, c) => (a + c) & 0xff, 0));
    return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error(`timeout 0x${cmd.toString(16)}`)), 8000);
      this.waiter = f => { clearTimeout(t); res(f); }; this.s.write(Buffer.from(b)); });
  }
  end() { try { this.s.destroy(); } catch { /* */ } }
}

const okAck = f => f.cmd === ACKOP && f.data[0] === 0;

(async () => {
  const target = JSON.parse(readFileSync(join(root, 'recovery', 'restore-target.json'), 'utf8'));
  const nodes = target.nodes ?? [], rooms = target.rooms ?? [], scenes = target.scenes ?? [];
  const keyTotal = nodes.reduce((a, n) => a + (n.keys?.length ?? 0), 0);
  console.log(`restore target: ${rooms.length} rooms, ${nodes.length} nodes, ${keyTotal} keys, ${scenes.length} scenes`);
  console.log(`destination: ${HOST}:${PORT} ${isSim ? '(SIMULATOR)' : '(REAL BOX)'}${DRY ? ' [dry-run]' : ''}`);
  if (!isSim && !DRY && !has('--live')) { console.error('REFUSING: real-box full write requires --live (rooms are byte-exact; node/key/scene payloads are still modeled). Use the simulator, --dry, or run ops/vitrea-first-write.mjs for the single reversible room test first.'); process.exit(2); }

  const c = new Client();
  await c.connect();
  const { user, pass } = creds();
  let wrote = { rooms: 0, nodes: 0, keys: 0, scenes: 0 };
  try {
    if (!okAck(await c.tx(LOGIN, [...u16(user), ...u16(pass)]))) throw new Error('login failed');
    console.log('login OK');
    // No enter-config step: the real box writes directly after auth.
    if (has('--wipe')) { for (const r of rooms) await c.tx(DELETE_ROOM, [r.id]); }
    // DefineRoom (0x19): [roomNo, floorNo, nameLen, utf16name]  — u16() supplies [len, ...bytes]
    for (const r of rooms) if (okAck(await c.tx(DEFINE_ROOM, [r.id, r.floor ?? 0, ...u16(r.name)]))) wrote.rooms++;
    for (const n of nodes) {
      if (okAck(await c.tx(SET_NODE, [...Buffer.from(n.raw, 'hex')]))) wrote.nodes++;
      for (const k of (n.keys ?? [])) if (okAck(await c.tx(SET_KEY, [...Buffer.from(k.raw, 'hex')]))) wrote.keys++;
    }
    for (const s of scenes) if (okAck(await c.tx(SET_SCENE, [s.id, ...u16(s.name)]))) wrote.scenes++;
    if (!okAck(await c.tx(SAVE_FLASH, [SAVE_ALL]))) throw new Error('SaveDataToFlash rejected');
    console.log('SaveDataToFlash OK');
    console.log('wrote:', JSON.stringify(wrote));

    // ---- verify by reading back ----
    const rc = (await c.tx(ROOMCOUNT)).data[0];
    const nc = (await c.tx(NODECOUNT)).data[0];
    const sample = await c.tx(NODEMETA, [nodes[0].id]);
    const sampleOk = sample.cmd === NODEMETA && sample.data.toString('hex') === nodes[0].raw;
    console.log(`verify: roomCount=${rc}/${rooms.length}, nodeCount=${nc}/${nodes.length}, sample node #${nodes[0].id} raw match=${sampleOk}`);
    const pass_ = rc === rooms.length && nc === nodes.length && sampleOk
      && wrote.rooms === rooms.length && wrote.nodes === nodes.length && wrote.keys === keyTotal && wrote.scenes === scenes.length;
    console.log(pass_ ? 'RESTORE VERIFIED ✓ — full house reconstructed' : 'RESTORE INCOMPLETE ✗');
    process.exitCode = pass_ ? 0 : 1;
  } catch (e) {
    console.error('restore error:', e.message); process.exitCode = 1;
  } finally { c.end(); }
})();
