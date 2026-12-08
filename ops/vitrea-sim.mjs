// Vitrea VBox SIMULATOR — a safe local sandbox that speaks the VTU config protocol
// (the one the real controller uses on TCP 11501: frames 56 54 55 3E request / 3C reply).
//
// Why it exists: the real controller's provisioning/write opcodes are the one thing we do
// not yet know, and probing them live risks the switches. This simulator lets us build and
// FULLY test KLEIN's own restore tool with zero risk. It models two things we proved on the
// real box: (a) node/room reads and writes are rejected with ERROR(02) until authenticated,
// and (b) writes are rejected until a "config mode" is entered (why our first room-write failed).
//
// The write half of the protocol is a HYPOTHESIS (opcodes marked "HYP_" below). When we learn
// the real write opcodes (from a captured VBox Pro Manager session), only those constants change;
// the whole restore tool stays the same.
//
// SECURITY: this is a sandbox. It stores NO real secrets — not the real radio identity and not
// any real password. It accepts any non-empty credentials, and serves a clearly fake identity.
//
//   node ops/vitrea-sim.mjs [port]      # default 11511
//
import { createServer } from 'node:net';

const PORT = Number(process.argv[2]) || 11511;

// ---- opcodes (reads/control = PROVEN from live box + open-source clients) ----
const ACKOP = 0x00, LOGIN = 0x01, IDENT = 0x0a, ROOMMETA = 0x1a, ROOMCOUNT = 0x1d,
      NODEMETA = 0x1f, NODECOUNT = 0x24, KEYPARAMS = 0x2b, UNITS = 0x60;
// ---- REAL config-write opcodes — extracted statically from VConnect.dll (VBoxManager 6.6.1.0) ----
// Rooms/floors/flash are byte-exact (constructor IL read). Node/key/scene opcodes are confirmed from
// the opcode map; their payload layout is modeled as raw-by-id until each is byte-extracted.
const DEFINE_FLOOR = 0x16,   // [floorNo, nameLen, utf16name]
      DELETE_FLOOR = 0x18,   // [floorNo]
      DEFINE_ROOM  = 0x19,   // [roomNo, floorNo, nameLen, utf16name]
      DELETE_ROOM  = 0x1b,   // [roomNo]
      SET_NODE     = 0x26,   // SetNodeGeneralParameters (payload modeled)
      SET_KEY      = 0x2c,   // SetKeyOnlineParameters   (payload modeled)
      SET_SCENE    = 0x32,   // SetScenarioParameters    (payload modeled)
      SAVE_FLASH   = 0x8c;   // [saveOption]  Rooms=2 Nodes=3 Scenarios=8 All=0xff
// ---- native flash image stream (byte-exact from VConnect.dll; backup side verified live) ----
const HEARTBEAT_TOGGLE = 0x08, BACKUP_REQ = 0x78, BACKUP_DATA = 0x79, BACKUP_FIN = 0x7a,
      RESTORE_REQ = 0x82, RESTORE_DATA = 0x83, RESTORE_FIN = 0x84, RESET = 0x96;
const PAGE = 256, PAGES = 1888;
// Fault injection for testing the restore tool: SIM_DROP_AT=<page> closes the socket once at that page.
let dropAt = process.env.SIM_DROP_AT === undefined ? -1 : Number(process.env.SIM_DROP_AT);
const ERR = { OK: 0, ERROR: 2 };

// A deliberately FAKE identity — the real controller's identity never lives in the repo.
const IDENTITY = Buffer.from('53494d554c41544f52000000000000000000000000000000', 'hex'); // "SIMULATOR" + padding

const u16 = s => { const b = Buffer.from(s, 'utf16le'); return [b.length, ...b]; };
const reply = (cmd, id, data = []) => {
  const len = data.length + 2;
  const b = [0x56, 0x54, 0x55, 0x3c, cmd, (len >> 8) & 0xff, len & 0xff, id & 0xff, ...data];
  b.push(b.reduce((a, c) => (a + c) & 0xff, 0));
  return Buffer.from(b);
};
const ack = (id, status = ERR.OK) => reply(ACKOP, id, [status]);

// Fresh empty box, exactly like ours after the wipe.
const box = { rooms: new Map(), nodes: new Map(), keys: new Map(), scenes: new Map(), restoring: false, resets: 0 };
// A fake flash: deterministic pseudo-random content with some empty pages, like a real image.
box.flash = Buffer.alloc(PAGE * PAGES, 0xff);
for (let p = 0, x = 12345; p < PAGES; p++) if (p % 3) for (let i = 0; i < PAGE; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; box.flash[p * PAGE + i] = x >> 16 & 0xff; }

function handle(cmd, id, data, sess) {
  const needAuth = () => (sess.auth ? null : ack(id, ERR.ERROR));
  switch (cmd) {
    case LOGIN: {
      // data = [uLen, user.., pLen, pass..]; sandbox accepts any non-empty credentials.
      const uLen = data[0] ?? 0; const pLen = data[1 + uLen] ?? 0;
      sess.auth = uLen > 0 && pLen > 0;
      return ack(id, sess.auth ? ERR.OK : ERR.ERROR);
    }
    case IDENT: return reply(IDENT, id, [...IDENTITY]);          // always readable, always constant
    case ROOMCOUNT: return reply(ROOMCOUNT, id, [box.rooms.size]);
    case NODECOUNT: return reply(NODECOUNT, id, [box.nodes.size]);
    case UNITS: return reply(UNITS, id, [0xff, 0, 0, 0, 0, 0]);
    case ROOMMETA: { const e = needAuth(); if (e) return e;
      const r = box.rooms.get(data[0]); return (r !== undefined) ? reply(ROOMMETA, id, [data[0], 0, ...u16(r)]) : ack(id, ERR.ERROR); }
    case NODEMETA: { const e = needAuth(); if (e) return e;
      const n = box.nodes.get(data[0]); return n ? reply(NODEMETA, id, [...Buffer.from(n.raw, 'hex')]) : ack(id, ERR.ERROR); }
    case KEYPARAMS: { const e = needAuth(); if (e) return e;
      const k = box.keys.get(`${data[0]}.${data[1]}`); return k ? reply(KEYPARAMS, id, [...Buffer.from(k.raw, 'hex')]) : ack(id, ERR.ERROR); }

    // ---- writes: the real box rejects these with ERROR(02) until authenticated (no separate config mode) ----
    case DEFINE_FLOOR: { const e = needAuth(); if (e) return e;
      const floorNo = data[0]; const nameLen = data[1] ?? 0; const name = data.subarray(2, 2 + nameLen).toString('utf16le');
      box.floors ??= new Map(); box.floors.set(floorNo, name); return ack(id, ERR.OK); }
    case DEFINE_ROOM: { const e = needAuth(); if (e) return e;
      // [roomNo, floorNo, nameLen, utf16name]  (byte-exact from DefineRoomCommand IL)
      const roomId = data[0]; const nameLen = data[2] ?? 0; const name = data.subarray(3, 3 + nameLen).toString('utf16le');
      box.rooms.set(roomId, name); return ack(id, ERR.OK); }
    case DELETE_ROOM: { const e = needAuth(); if (e) return e;
      box.rooms.delete(data[0]); return ack(id, ERR.OK); }
    case DELETE_FLOOR: { const e = needAuth(); if (e) return e;
      box.floors?.delete(data[0]); return ack(id, ERR.OK); }
    case SET_NODE: { const e = needAuth(); if (e) return e;
      box.nodes.set(data[0], { raw: Buffer.from(data).toString('hex') }); return ack(id, ERR.OK); }
    case SET_KEY: { const e = needAuth(); if (e) return e;
      box.keys.set(`${data[0]}.${data[1]}`, { raw: Buffer.from(data).toString('hex') }); return ack(id, ERR.OK); }
    case SET_SCENE: { const e = needAuth(); if (e) return e;
      const sceneId = data[0]; const nameLen = data[1] ?? 0; const name = data.subarray(2, 2 + nameLen).toString('utf16le');
      box.scenes.set(sceneId, name); return ack(id, ERR.OK); }
    case SAVE_FLASH: { const e = needAuth(); if (e) return e; return ack(id, ERR.OK); }  // real box persists to flash here

    case HEARTBEAT_TOGGLE: { const e = needAuth(); if (e) return e; return ack(id, ERR.OK); }
    case BACKUP_REQ: { const e = needAuth(); if (e) return e; return reply(BACKUP_REQ, id, [PAGE >> 8, PAGE & 0xff, PAGES >> 8, PAGES & 0xff]); }
    case BACKUP_DATA: { const e = needAuth(); if (e) return e;
      const p = (data[0] << 8) | data[1]; if (p >= PAGES) return ack(id, ERR.ERROR);
      return reply(BACKUP_DATA, id, [data[0], data[1], ...box.flash.subarray(p * PAGE, p * PAGE + PAGE)]); }
    case BACKUP_FIN: { const e = needAuth(); if (e) return e; return ack(id, ERR.OK); }
    // Worst-case model of the real box: RestoreRequest ERASES the whole flash before any page arrives.
    case RESTORE_REQ: { const e = needAuth(); if (e) return e;
      box.flash.fill(0xff); box.restoring = true; return reply(RESTORE_REQ, id, [PAGE >> 8, PAGE & 0xff]); }
    case RESTORE_DATA: { const e = needAuth(); if (e) return e;
      const p = (data[0] << 8) | data[1];
      if (!box.restoring || p >= PAGES || data.length !== PAGE + 2) return ack(id, ERR.ERROR);
      if (p === dropAt) { dropAt = -1; return null; }                       // simulated stream loss
      data.subarray(2).copy(box.flash, p * PAGE); return ack(id, ERR.OK); }
    case RESTORE_FIN: { const e = needAuth(); if (e) return e; box.restoring = false; return ack(id, ERR.OK); }
    case RESET: { const e = needAuth(); if (e) return e;
      if (data[0] !== 0) { console.log('SIM: FACTORY-DEFAULT RESET REQUESTED - a real box would be wiped'); box.flash.fill(0xff); }
      box.resets++; console.log('SIM: reset #' + box.resets); return ack(id, ERR.OK); }

    default: return ack(id, ERR.ERROR);   // unknown opcode -> ERROR, like the real box
  }
}

const server = createServer(sock => {
  const sess = { auth: false, config: false };
  let buf = Buffer.alloc(0);
  sock.on('data', c => {
    buf = Buffer.concat([buf, c]);
    while (buf.length >= 9) {
      let i = 0;
      while (i + 4 <= buf.length && !(buf[i] === 0x56 && buf[i + 1] === 0x54 && buf[i + 2] === 0x55 && buf[i + 3] === 0x3e)) i++;
      buf = buf.subarray(i);
      if (buf.length < 9) break;
      const len = (buf[5] << 8) | buf[6], total = 7 + len;
      if (buf.length < total) break;
      const cmd = buf[4], id = buf[7], data = Buffer.from(buf.subarray(8, total - 1));
      buf = buf.subarray(total);
      const out = handle(cmd, id, data, sess);
      if (out === null) { sock.destroy(); return; }
      sock.write(out);
    }
  });
  sock.on('error', () => {});
});
server.listen(PORT, '127.0.0.1', () => console.log(`vitrea-sim listening on 127.0.0.1:${PORT} (empty box, like after the wipe)`));
