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
// ---- HYPOTHESIZED config-write protocol (the single unknown; swap when captured) ----
const HYP_BEGIN = 0x50, HYP_SET_ROOM = 0x51, HYP_SET_NODE = 0x52, HYP_SET_KEY = 0x53,
      HYP_SET_SCENE = 0x54, HYP_APPLY = 0x55, HYP_WIPE = 0x5f;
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
const box = { rooms: new Map(), nodes: new Map(), keys: new Map(), scenes: new Map() };

function handle(cmd, id, data, sess) {
  const needAuth = () => (sess.auth ? null : ack(id, ERR.ERROR));
  const needConfig = () => ((sess.auth && sess.config) ? null : ack(id, ERR.ERROR));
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

    // ---- writes (modeled): rejected until authenticated AND in config mode ----
    case HYP_BEGIN: { if (!sess.auth) return ack(id, ERR.ERROR); sess.config = true; return ack(id, ERR.OK); }
    case HYP_WIPE: { const e = needConfig(); if (e) return e; box.rooms.clear(); box.nodes.clear(); box.keys.clear(); box.scenes.clear(); return ack(id, ERR.OK); }
    case HYP_SET_ROOM: { const e = needConfig(); if (e) return e;
      const roomId = data[0]; const nameLen = data[2] ?? 0; const name = data.subarray(3, 3 + nameLen).toString('utf16le');
      box.rooms.set(roomId, name); return ack(id, ERR.OK); }
    case HYP_SET_NODE: { const e = needConfig(); if (e) return e;
      box.nodes.set(data[0], { raw: Buffer.from(data).toString('hex') }); return ack(id, ERR.OK); }
    case HYP_SET_KEY: { const e = needConfig(); if (e) return e;
      box.keys.set(`${data[0]}.${data[1]}`, { raw: Buffer.from(data).toString('hex') }); return ack(id, ERR.OK); }
    case HYP_SET_SCENE: { const e = needConfig(); if (e) return e;
      const sceneId = data[0]; const nameLen = data[1] ?? 0; const name = data.subarray(2, 2 + nameLen).toString('utf16le');
      box.scenes.set(sceneId, name); return ack(id, ERR.OK); }
    case HYP_APPLY: { const e = needConfig(); if (e) return e; return ack(id, ERR.OK); }  // real box saves + reboots here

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
      sock.write(handle(cmd, id, data, sess));
    }
  });
  sock.on('error', () => {});
});
server.listen(PORT, '127.0.0.1', () => console.log(`vitrea-sim listening on 127.0.0.1:${PORT} (empty box, like after the wipe)`));
