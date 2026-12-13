// KLEIN: re-join switches that were replaced on the wall, then save the controller's RAM to flash.
//
// Why: on 9.12.2026 the join window brought the replaced switches in (nodes 39/38), but no
// SaveDataToFlash followed. After the controller dropped on 12.12 the new nodes had no keys.
//
//   ToggleNodeRegistration 0x14 [1]  -> join window open (reply 0x14 [state,0], not an ACK)
//   NodeCount 0x24 every 2 s         -> new node numbers are printed with label/type/keys
//   0x14 [0]                          -> window closed (retried on a new session if needed)
//   SaveDataToFlash 0x8c [0xff]       -> RAM saved to flash, so a restart keeps the join
//
// Rules: run only after an explicit decision; take a flash image first (vitrea-box-image.mjs);
// put data/vitrea-admin.pause in place so the hub releases the channel; one login per session,
// a rejected login ends the run; ~34 s before the first session. 0x0a is compared, never printed.
//
//   node ops/vitrea-rejoin.mjs [windowSeconds=120] [--no-save] [--pass-file F]
import { readFileSync } from 'node:fs';
import { Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (f, d) => (process.argv.includes(f) ? process.argv[process.argv.indexOf(f) + 1] : d);
const cfg = JSON.parse(readFileSync(join(root, 'config', 'home.json'), 'utf8'));
const host = cfg.devices.find(d => d.id === 'vitrea').ip;
const pass = readFileSync(arg('--pass-file', join(root, 'config', 'vitrea-admin-pass.txt')), 'utf8').trim();
const secs = Number(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 120);
const SAVE = !process.argv.includes('--no-save');
const u16 = s => { const b = Buffer.from(s, 'utf16le'); return [b.length, ...b]; };
const ts = () => new Date().toTimeString().slice(0, 8);
const sleep = ms => new Promise(r => setTimeout(r, ms));

let s, buf, id = 0, w = new Map();
const tx = (c, d = [], to = 3000) => { id = id % 255 + 1; const mid = id; const l = d.length + 2; const b = [0x56, 0x54, 0x55, 0x3e, c, l >> 8, l & 255, mid, ...d]; b.push(b.reduce((a, x) => (a + x) & 255, 0)); return new Promise(r => { const t = setTimeout(() => { w.delete(mid); r(null); }, to); w.set(mid, { c: c === 0x01 ? 0 : c, r: v => { clearTimeout(t); r(v); } }); s.write(Buffer.from(b)); }); };
async function open() {
  s = new Socket(); buf = Buffer.alloc(0); w = new Map();
  s.on('data', c => { buf = Buffer.concat([buf, c]); for (;;) { const i = buf.indexOf(Buffer.from([0x56, 0x54, 0x55, 0x3c])); if (i < 0) return; buf = buf.subarray(i); if (buf.length < 7) return; const l = (buf[5] << 8) | buf[6], tot = 7 + l; if (buf.length < tot) return; const f = { cmd: buf[4], mid: buf[7], data: Buffer.from(buf.subarray(8, tot - 1)) }; buf = buf.subarray(tot); const h = w.get(f.mid); if (h && (f.cmd === h.c || f.cmd === 0)) { w.delete(f.mid); h.r(f); } else if (f.cmd === 0xc8) console.log(ts(), 'JOIN announce node', f.data[1]); } });
  s.on('error', () => {});
  await new Promise((res, rej) => { s.once('error', rej); s.connect(11501, host, res); });
  const lg = await tx(0x01, [...u16('admin'), ...u16(pass)]);
  if (!(lg && lg.cmd === 0 && lg.data[0] === 0)) { console.log(ts(), 'login not accepted - stopping'); process.exit(1); }
}
const nodeList = async () => { const r = await tx(0x24); return r && r.cmd === 0x24 ? [...r.data].slice(1) : null; };
const ident = async () => { const r = await tx(0x0a); return r && r.cmd === 0x0a ? r.data.toString('hex') : null; };
const describe = async n => { const p = await tx(0x1f, [n]); if (p && p.cmd === 0x1f) console.log(ts(), 'node', n, 'type', p.data[10], 'keys', p.data[11]); };

await sleep(34000); await open();
const id0 = await ident();
const before = await nodeList(); console.log(ts(), 'nodes before', before && before.length, '| 38/39 listed:', before && before.includes(38), before && before.includes(39));
for (const n of [38, 39]) if (before && before.includes(n)) await describe(n);
let opened = false, closed = false;
const close = async () => { const r = await tx(0x14, [0]); closed = !!(r && (r.cmd === 0x14 || (r.cmd === 0 && r.data[0] === 0))); console.log(ts(), 'CLOSE reply', r ? 'cmd=0x' + r.cmd.toString(16) + ' data=' + [...r.data] : 'none'); };
try {
  const r = await tx(0x14, [1]); console.log(ts(), 'OPEN reply', r ? 'cmd=0x' + r.cmd.toString(16) + ' data=' + [...r.data] : 'none');
  opened = true;
  const end = Date.now() + secs * 1000; let known = before || [];
  while (Date.now() < end) {
    if (s.destroyed) throw new Error('connection dropped');
    const now = await nodeList();
    if (now) { const add = now.filter(n => !known.includes(n)); if (add.length) { console.log(ts(), 'NEW NODE NUMBERS', add.join(',')); for (const n of add) await describe(n); known = now; } }
    await sleep(2000);
  }
} catch (e) { console.log(ts(), 'ERROR', e.message); }
if (opened) {
  if (!s.destroyed) await close();
  for (let i = 0; i < 3 && !closed; i++) { console.log(ts(), 'reconnecting to close the window'); s.destroy(); await sleep(34000); try { await open(); await close(); } catch (e) { console.log(ts(), 'retry failed', e.message); } }
}
if (!s.destroyed) {
  const after = await nodeList(); console.log(ts(), 'nodes after', after && after.length, 'added', after && after.filter(n => !(before || []).includes(n)).join(','));
  for (const n of [38, 39]) if (after && after.includes(n)) await describe(n);
  if (SAVE && closed) { const r = await tx(0x8c, [0xff], 20000); console.log(ts(), 'SAVE TO FLASH reply', r ? 'cmd=0x' + r.cmd.toString(16) + ' data=' + [...r.data] : 'none'); await sleep(3000); }
  console.log(ts(), '0x0a unchanged:', id0 !== null && id0 === await ident());
}
console.log(ts(), 'WINDOW CLOSED:', closed); s.destroy(); process.exit(0);
