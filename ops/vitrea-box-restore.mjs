// KLEIN native flash-image RESTORE for the Vitrea VBox - the write half of vitrea-box-image.mjs.
//
// Flow is the vendor tool's own (read statically from VConnect.dll, VBoxClient.DoRestore):
//   ToggleHeartbeat 0x08 [0,0]            (vendor silences the heartbeat first)
//   RestoreRequest  0x82          -> 0x82 [pageSize hi,lo]   (up to 120 s - the box prepares its flash)
//   RestoreSendData 0x83 [page hi,lo][pageSize bytes] -> ACK, for EVERY page 0..N-1
//   RestoreFinish   0x84          -> ACK
//   ResetController 0x96 [0]      -> box restarts.   NEVER [1]: that is "restore factory defaults".
//
// Safety rules built in:
//   - default is a DRY RUN: login, read 0x0a, read the whole flash, compare with the file, stop.
//   - a write needs --live. Without --allow-different the file must be byte-identical to what
//     the box holds right now (the harmless "write your own image back" protocol test).
//   - one login per session, never a loop; a rejected login ends the run.
//   - after RestoreFinish the flash is read back and compared; the box is only restarted when
//     the read-back equals the file. On any failure the tool does NOT restart the box and says so:
//     keep the controller powered and re-run - a restart with a half-written flash is the one
//     thing to avoid.
//   - the radio identity (0x0a) is read before and after and must not change. 0x14 is never sent.
//
//   node ops/vitrea-box-restore.mjs <image.bin> [--live] [--allow-different] [--no-reset] [--host H] [--port P]
//
import { Socket } from 'node:net';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const has = f => process.argv.includes(f);
const arg = (f, d) => (has(f) ? process.argv[process.argv.indexOf(f) + 1] : d);
const LIVE = has('--live'), ALLOW_DIFF = has('--allow-different'), NO_RESET = has('--no-reset');
const file = process.argv[2];
if (!file || file.startsWith('--')) { console.error('usage: node ops/vitrea-box-restore.mjs <image.bin> [--live]'); process.exit(1); }

function resolveHost() {
  const cli = arg('--host', null); if (cli) return cli;
  if (process.env.VBOX_HOST) return process.env.VBOX_HOST;
  try {
    const cfg = JSON.parse(readFileSync(join(root, 'config', 'home.json'), 'utf8'));
    let ip = null;
    const walk = o => { if (!o || typeof o !== 'object') return;
      if (Array.isArray(o)) return o.forEach(walk);
      if (o.id === 'vitrea' && o.ip) ip = o.ip;
      for (const v of Object.values(o)) walk(v); };
    walk(cfg); if (ip) return ip;
  } catch { /* fall through */ }
  throw new Error('no host: pass --host <ip>, set VBOX_HOST, or add a vitrea device to config/home.json');
}
const HOST = resolveHost();
const PORT = Number(arg('--port', 11501));
const passFile = arg('--pass-file', 'C:/Users/Emmak/HomeHub/config/vitrea-admin-pass.txt');
const pass = readFileSync(passFile, 'utf8').trim();

const u16 = s => { const b = Buffer.from(s, 'utf16le'); return [b.length, ...b]; };
const hilo = n => [(n >> 8) & 0xff, n & 0xff];
const sleep = ms => new Promise(res => setTimeout(res, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---- session ----
let s = null, alive = false, buf = Buffer.alloc(0), id = 0; const waiters = new Map();
const NONE = { cmd: -1, data: Buffer.alloc(0) };
function tx(c, d = [], to = 6000) {
  if (!alive) return Promise.resolve(NONE);
  id = (id % 255) + 1; const mid = id; const l = d.length + 2;
  const head = Buffer.from([0x56, 0x54, 0x55, 0x3e, c, (l >> 8) & 0xff, l & 0xff, mid]);
  const body = Buffer.concat([head, Buffer.from(d)]);
  let sum = 0; for (const x of body) sum = (sum + x) & 0xff;
  return new Promise(r => { const t = setTimeout(() => { waiters.delete(mid); r(NONE); }, to);
    waiters.set(mid, f => { clearTimeout(t); r(f); }); s.write(Buffer.concat([body, Buffer.from([sum])])); });
}
function onData(c) {
  buf = Buffer.concat([buf, c]);
  while (buf.length >= 9) {
    let i = 0; while (i + 4 <= buf.length && !(buf[i] === 0x56 && buf[i + 1] === 0x54 && buf[i + 2] === 0x55 && buf[i + 3] === 0x3c)) i++;
    buf = buf.subarray(i); if (buf.length < 9) return;
    const l = (buf[5] << 8) | buf[6], total = 7 + l; if (buf.length < total) return;
    const f = { cmd: buf[4], fid: buf[7], data: Buffer.from(buf.subarray(8, total - 1)) }; buf = buf.subarray(total);
    const w = waiters.get(f.fid); if (w) { waiters.delete(f.fid); w(f); }   // unsolicited frames are dropped
  }
}
const isAck = f => f.cmd === 0 && f.data[0] === 0;
async function openSession() {
  if (s) s.destroy();
  buf = Buffer.alloc(0); waiters.clear();
  s = new Socket(); s.on('data', onData);
  s.on('close', () => { alive = false; }); s.on('error', () => { alive = false; });
  await new Promise((res, rej) => { s.once('error', rej); s.setTimeout(8000, () => rej(new Error('connect timeout'))); s.connect(PORT, HOST, res); });
  s.setTimeout(0); alive = true;
  const login = await tx(0x01, [...u16('admin'), ...u16(pass)]);
  if (login.cmd === -1) throw new Error('no reply to login');
  if (!isAck(login)) { console.error('login rejected - stopping (no retry)'); process.exit(1); }
}
// The box sometimes answers the first read of a session late; a read is harmless, so try it a few times.
const identity = async () => {
  for (let a = 0; a < 4 && alive; a++) {
    const r = await tx(0x0a);
    if (r.cmd === 0x0a) return r.data.toString('hex');
    log(`  0x0a read attempt ${a + 1}: reply cmd=${r.cmd}`); await sleep(1500);
  }
  return null;
};

// Read the whole flash (0x78 / 0x79 / 0x7a). Returns null when the stream cannot be completed.
async function readFlash(label) {
  for (let session = 0; session < 4; session++) {
    if (!alive) { await sleep(2000); try { await openSession(); } catch { continue; } }
    const br = await tx(0x78, [], 15000);
    if (br.cmd !== 0x78 || br.data.length < 4) { alive = false; s.destroy(); continue; }
    const pageSize = (br.data[0] << 8) | br.data[1], numPages = (br.data[2] << 8) | br.data[3];
    const image = Buffer.alloc(pageSize * numPages, 0xff); let ok = true;
    for (let p = 0; p < numPages && ok; p++) {
      let r = null;
      for (let a = 0; a < 5 && alive; a++) { r = await tx(0x79, hilo(p), 4000); if (r.cmd === 0x79 && r.data.length === pageSize + 2 && ((r.data[0] << 8) | r.data[1]) === p) break; r = null; await sleep(150); }
      if (!r) { ok = false; break; }
      r.data.subarray(2).copy(image, p * pageSize);
      await sleep(8);
      if (p % 400 === 0) log(`  ${label}: page ${p}/${numPages}`);
    }
    if (ok) { await tx(0x7a); return { image, pageSize, numPages }; }
    log(`  ${label}: stream lost - new session`); alive = false; s.destroy();
  }
  return null;
}
const diffPages = (a, b, ps) => { const out = []; for (let p = 0; p * ps < a.length; p++) if (!a.subarray(p * ps, p * ps + ps).equals(b.subarray(p * ps, p * ps + ps))) out.push(p); return out; };

// One complete restore pass. Returns true when every page was ACKed and RestoreFinish was ACKed.
async function restorePass(img, pageSize, numPages) {
  const hb = await tx(0x08, [0, 0]);
  log('heartbeat off:', isAck(hb) ? 'ACK' : `reply cmd=${hb.cmd}`);
  log('RestoreRequest 0x82 (may take up to 2 minutes) ...');
  const rr = await tx(0x82, [], 120000);
  if (rr.cmd !== 0x82 || rr.data.length < 2) { log(`RestoreRequest not accepted (cmd=${rr.cmd}, data=${rr.data.toString('hex')})`); return { ok: false, started: false }; }
  const boxPage = (rr.data[0] << 8) | rr.data[1];
  if (boxPage !== pageSize) { log(`box page size ${boxPage} != image page size ${pageSize}`); await tx(0x84); return { ok: false, started: true }; }
  for (let p = 0; p < numPages; p++) {
    const payload = [...hilo(p), ...img.subarray(p * pageSize, p * pageSize + pageSize)];
    let done = false;
    for (let a = 0; a < 30 && alive && !done; a++) {
      const r = await tx(0x83, payload, 3000);
      if (isAck(r)) done = true; else { if (r.cmd !== -1) log(`  page ${p}: reply cmd=${r.cmd} data=${r.data.subarray(0, 4).toString('hex')} (attempt ${a + 1})`); await sleep(200); }
    }
    if (!done) { log(`  page ${p} was not accepted`); return { ok: false, started: true }; }
    if (p % 200 === 0) log(`  sent page ${p}/${numPages}`);
  }
  const fin = await tx(0x84, [], 30000);
  log('RestoreFinish 0x84:', isAck(fin) ? 'ACK' : `cmd=${fin.cmd} data=${fin.data.toString('hex')}`);
  return { ok: isAck(fin), started: true };
}

(async () => {
  const img = readFileSync(file);
  log(`image ${file} (${img.length} bytes) -> ${HOST}:${PORT}  mode=${LIVE ? 'LIVE WRITE' : 'dry run'}`);
  await openSession(); log('login OK');
  const base = await identity();
  if (!base) { console.error('cannot read 0x0a - stopping'); process.exit(1); }

  const before = await readFlash('pre-read');
  if (!before) { console.error('cannot read the flash - stopping, nothing written'); process.exit(1); }
  const { pageSize, numPages } = before;
  if (img.length !== pageSize * numPages) { console.error(`image size ${img.length} != box flash ${pageSize * numPages} - stopping`); process.exit(1); }
  const pre = diffPages(img, before.image, pageSize);
  log(`pre-check: file vs box - ${pre.length} page(s) differ; 0x0a readable: true`);
  if (pre.length && !ALLOW_DIFF) { console.error('file is not identical to the box and --allow-different was not given - stopping, nothing written'); process.exit(1); }
  if (!LIVE) { log('dry run complete - nothing written (add --live to write)'); s.destroy(); return; }

  let verified = false, started = false;
  for (let attempt = 1; attempt <= 3 && !verified; attempt++) {
    log(`--- restore pass ${attempt}/3 ---`);
    if (!alive) { await sleep(3000); try { await openSession(); log('session reopened'); } catch (e) { log('reconnect failed:', e.message); continue; } }
    const r = await restorePass(img, pageSize, numPages); started = started || r.started;
    if (!r.started) break;                       // box refused before anything was written
    if (!r.ok) { alive = false; s.destroy(); continue; }
    const after = await readFlash('verify');
    if (!after) { log('verify read failed'); continue; }
    const bad = diffPages(img, after.image, pageSize);
    log(`verify: ${bad.length} page(s) differ from the file`, bad.length ? bad.slice(0, 20) : '');
    verified = bad.length === 0;
  }
  if (!started) { console.error('RESULT: the box did not accept RestoreRequest - nothing was written.'); s.destroy(); process.exit(2); }
  if (!verified) {
    console.error('RESULT: RESTORE NOT VERIFIED. The box was NOT restarted. Keep the controller powered and re-run this tool with the same image.');
    s.destroy(); process.exit(3);
  }
  const mid = await identity();
  log('0x0a unchanged after write:', mid === base);
  if (mid !== base) { console.error('RESULT: radio identity read differs - stopping before restart.'); s.destroy(); process.exit(4); }
  if (NO_RESET) { log('RESULT: flash written and verified; restart skipped (--no-reset).'); s.destroy(); return; }

  const rs = await tx(0x96, [0], 8000);          // 0 = plain restart. 1 would be factory defaults - never sent.
  log('ResetController 0x96 [0]:', isAck(rs) ? 'ACK' : `cmd=${rs.cmd}`);
  s.destroy(); alive = false;
  log('waiting for the controller to come back ...');
  await sleep(20000);
  let back = false;
  for (let i = 0; i < 20 && !back; i++) { try { await openSession(); back = true; } catch { await sleep(10000); } }
  if (!back) { console.error('RESULT: flash verified, but the controller did not answer within ~4 minutes after restart.'); process.exit(5); }
  const end = await identity();
  log('controller is back; 0x0a unchanged after restart:', end === base);
  const fin = await readFlash('post-restart');
  const bad = fin ? diffPages(img, fin.image, pageSize) : null;
  log('post-restart flash vs file:', bad ? `${bad.length} page(s) differ` : 'could not read', bad && bad.length ? bad.slice(0, 20) : '');
  s.destroy();
  const good = end === base && bad && bad.length === 0;
  log(good ? 'RESULT: RESTORE VERIFIED END TO END.' : 'RESULT: restart done - see differences above.');
  process.exit(good ? 0 : 6);
})().catch(e => { console.error('error:', e.message, '- the box was NOT restarted by this tool'); process.exit(1); });
