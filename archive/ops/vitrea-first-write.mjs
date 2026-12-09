// KLEIN — first REAL, SAFE, REVERSIBLE write to the Vitrea controller.
//
// Proves the whole write path end-to-end on the live box WITHOUT any risk to the radio identity:
//   login -> read 0x0a baseline -> DefineRoom(0x19) one throwaway room -> verify RoomCount 0->1 and
//   the name round-trips -> SaveDataToFlash(Rooms) -> DeleteRoom(0x1b) -> verify RoomCount back to 0
//   -> SaveDataToFlash(Rooms). The box is left byte-for-byte as it started (empty).
//
// Every single step re-reads the radio identity (frame 0x0a). If it EVER differs from the baseline the
// run aborts immediately and prints the before/after — the one irreversible asset is watched continuously.
// DefineRoom / DeleteRoom / SaveDataToFlash are all DB-only opcodes; none can touch RF pairing.
//
//   node ops/vitrea-first-write.mjs                      # simulator (127.0.0.1:11511)
//   node ops/vitrea-first-write.mjs --host 10.0.0.136 --port 11501   # the real box
//
import { Socket } from 'node:net';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };

const HOST = opt('--host', '127.0.0.1');
const PORT = Number(opt('--port', '11511'));
const isSim = HOST === '127.0.0.1' || HOST === 'localhost';

const ACKOP = 0x00, LOGIN = 0x01, IDENT = 0x0a, ROOMMETA = 0x1a, ROOMCOUNT = 0x1d,
      DEFINE_FLOOR = 0x16, DELETE_FLOOR = 0x18, DEFINE_ROOM = 0x19, DELETE_ROOM = 0x1b,
      SAVE_FLASH = 0x8c, SAVE_ROOMS = 0x02;

// A wiped box has no floors; DefineRoom dereferences the room's floor, so a floor must exist first.
// Room ids must be low (the box rejects out-of-range ids such as 250). We create a throwaway floor
// and room, verify, then delete both and flash — leaving the box exactly as it started.
const TEST_FLOOR_ID = 0, TEST_ROOM_ID = 1, TEST_ROOM_NAME = 'KLEIN-TEST';

const hex = b => Buffer.from(b).toString('hex');
const u16 = s => { const b = Buffer.from(s, 'utf16le'); return [b.length, ...b]; };
const ACKNAME = { 0: 'ACK', 1: 'NACK', 2: 'ERROR', 3: 'IN_USE', 4: 'NOT_AVAIL' };

function creds() {
  const user = opt('--user', 'admin');
  let pass = opt('--pass', null);
  // local-only, never in the repo; HomeHub is the real location, HOME/config a fallback
  const candidates = ['C:/Users/Emmak/HomeHub/config/vitrea-admin-pass.txt', join(root, 'config', 'vitrea-admin-pass.txt')];
  if (!pass) for (const f of candidates) { if (existsSync(f)) { pass = readFileSync(f, 'utf8').trim(); break; } }
  if (!pass) pass = isSim ? 'sim' : '';
  return { user, pass };
}

class Client {
  buf = Buffer.alloc(0); id = 30; waiters = new Map();
  connect() { return new Promise((res, rej) => { this.s = new Socket(); this.s.setTimeout(12000);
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
      // Match the reply to its request by msgId; unsolicited/extra frames (e.g. SaveDataToFlash's
      // async response) have no waiter and are simply dropped instead of desyncing the stream.
      const w = this.waiters.get(f.id); if (w) { this.waiters.delete(f.id); w(f); }
    }
  }
  tx(cmd, data = []) {
    const id = (this.id = (this.id % 255) + 1);
    const len = data.length + 2;
    const b = [0x56, 0x54, 0x55, 0x3e, cmd, (len >> 8) & 0xff, len & 0xff, id, ...data];
    b.push(b.reduce((a, c) => (a + c) & 0xff, 0));
    return new Promise((res, rej) => { const t = setTimeout(() => { this.waiters.delete(id); rej(new Error(`timeout 0x${cmd.toString(16)}`)); }, 10000);
      this.waiters.set(id, f => { clearTimeout(t); res(f); }); this.s.write(Buffer.from(b)); });
  }
  end() { try { this.s.destroy(); } catch { /* */ } }
}

const okAck = f => f.cmd === ACKOP && f.data[0] === 0;
const ackStr = f => f.cmd === ACKOP ? (ACKNAME[f.data[0]] ?? f.data[0]) : `0x${f.cmd.toString(16)}`;

(async () => {
  console.log(`first-write target: ${HOST}:${PORT} ${isSim ? '(SIMULATOR)' : '(REAL BOX)'}`);
  const c = new Client();
  await c.connect();
  const { user, pass } = creds();
  let baseline = null;
  const checkRadio = async (where) => {
    const r = await c.tx(IDENT);
    const now = hex(r.data);
    if (baseline === null) { baseline = now; console.log(`  radio 0x0a baseline captured (${now.length / 2} bytes)`); return true; }
    if (now !== baseline) { console.error(`\n*** ABORT: radio identity 0x0a CHANGED at ${where} ***\n  baseline: ${baseline}\n  now:      ${now}`); throw new Error('radio identity changed'); }
    console.log(`  radio 0x0a intact @ ${where}`);
    return true;
  };

  try {
    if (!okAck(await c.tx(LOGIN, [...u16(user), ...u16(pass)]))) throw new Error('login failed');
    console.log('login OK');
    await checkRadio('post-login');

    const rc0 = (await c.tx(ROOMCOUNT)).data[0];
    console.log(`roomCount before: ${rc0}`);

    // --- a floor must exist before a room can be defined on it ---
    const ff = await c.tx(DEFINE_FLOOR, [TEST_FLOOR_ID, ...u16('KLEIN-TEST-FLOOR')]);
    console.log(`DefineFloor(0x16) id=${TEST_FLOOR_ID} -> ${ackStr(ff)}`);
    if (!okAck(ff)) throw new Error(`DefineFloor rejected: ${ackStr(ff)}`);
    await checkRadio('post-DefineFloor');

    // --- the write ---
    const w = await c.tx(DEFINE_ROOM, [TEST_ROOM_ID, TEST_FLOOR_ID, ...u16(TEST_ROOM_NAME)]);
    console.log(`DefineRoom(0x19) id=${TEST_ROOM_ID} "${TEST_ROOM_NAME}" -> ${ackStr(w)}`);
    if (!okAck(w)) throw new Error(`DefineRoom rejected: ${ackStr(w)}`);
    await checkRadio('post-DefineRoom');

    const rc1 = (await c.tx(ROOMCOUNT)).data[0];
    const meta = await c.tx(ROOMMETA, [TEST_ROOM_ID]);
    const name = meta.cmd === ROOMMETA ? meta.data.subarray(3, 3 + (meta.data[2] ?? 0)).toString('utf16le') : '(not readable)';
    console.log(`roomCount after write: ${rc1} (expected ${rc0 + 1}); readback name="${name}"`);

    const sf1 = await c.tx(SAVE_FLASH, [SAVE_ROOMS]);
    console.log(`SaveDataToFlash(Rooms) -> ${ackStr(sf1)}`);
    await checkRadio('post-SaveFlash');

    // --- the reversal ---
    const d = await c.tx(DELETE_ROOM, [TEST_ROOM_ID]);
    console.log(`DeleteRoom(0x1b) id=${TEST_ROOM_ID} -> ${ackStr(d)}`);
    if (!okAck(d)) throw new Error(`DeleteRoom rejected: ${ackStr(d)} — TEST ROOM LEFT ON BOX, remove manually`);
    await checkRadio('post-DeleteRoom');

    const rc2 = (await c.tx(ROOMCOUNT)).data[0];
    console.log(`roomCount after delete: ${rc2} (expected ${rc0})`);
    // remove the throwaway floor too, so the box is byte-for-byte back to empty
    const dfl = await c.tx(DELETE_FLOOR, [TEST_FLOOR_ID]);
    console.log(`DeleteFloor(0x18) id=${TEST_FLOOR_ID} -> ${ackStr(dfl)}`);
    const sf2 = await c.tx(SAVE_FLASH, [SAVE_ROOMS]);
    console.log(`SaveDataToFlash(Rooms) -> ${ackStr(sf2)}`);
    await checkRadio('final');

    const pass_ = okAck(w) && rc1 === rc0 + 1 && name === TEST_ROOM_NAME && okAck(d) && rc2 === rc0 && okAck(dfl);
    console.log('\n' + (pass_
      ? 'FIRST WRITE VERIFIED ✓ — write path proven end-to-end, radio identity untouched, box back to empty.'
      : 'FIRST WRITE INCOMPLETE ✗ — review the log above.'));
    process.exitCode = pass_ ? 0 : 1;
  } catch (e) {
    console.error('first-write error:', e.message);
    process.exitCode = 2;
  } finally { c.end(); }
})();
