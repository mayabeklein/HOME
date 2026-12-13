// KLEIN native flash-image backup for the Vitrea VBox — true independence: KLEIN can capture the
// controller's entire configuration flash and (later) restore it, with no vendor tool.
//
// Protocol (extracted from VConnect.dll, verified live): BackupRequest 0x78 -> [PageSize, NumPages];
// per page BackupData 0x79 [pageNo hi,lo] -> [pageNo hi,lo][PageSize bytes]; BackupFinish 0x7a.
// READ-ONLY — it never writes to the box. The restore side (0x82/0x83/0x84) is a separate, gated tool.
//
//   node ops/vitrea-box-image.mjs backup [outfile]
//     default outfile: data/vitrea-image/vbox-image-<timestamp>.bin (local, non-git); --pass-file overrides config/vitrea-admin-pass.txt
//
import { Socket } from 'node:net';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (f, d) => (process.argv.includes(f) ? process.argv[process.argv.indexOf(f) + 1] : d);

// Host is never hard-coded here: it comes from --host, the VBOX_HOST env var, or the
// device map in config/home.json (which already lists the controller). Keeps LAN layout
// in one place and this tool free of baked-in addresses.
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
const mode = process.argv[2] || 'backup';
const outArg = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : null;

const pass = readFileSync(arg('--pass-file', join(root, 'config', 'vitrea-admin-pass.txt')), 'utf8').trim();
const hex = b => Buffer.from(b).toString('hex');
const u16 = s => { const b = Buffer.from(s, 'utf16le'); return [b.length, ...b]; };
const hilo = n => [(n >> 8) & 0xff, n & 0xff];

let s = null, alive = false, buf = Buffer.alloc(0), id = 0; const waiters = new Map();
const tx = (c, d = [], to = 6000) => {
  if (!alive) return Promise.resolve({ cmd: -1, data: Buffer.alloc(0) });
  id = (id % 255) + 1; const mid = id; const l = d.length + 2;
  const b = [0x56, 0x54, 0x55, 0x3e, c, (l >> 8) & 0xff, l & 0xff, mid, ...d]; b.push(b.reduce((a, x) => (a + x) & 0xff, 0));
  return new Promise(r => { const t = setTimeout(() => { waiters.delete(mid); r({ cmd: -1, data: Buffer.alloc(0) }); }, to);
    waiters.set(mid, f => { clearTimeout(t); r(f); }); s.write(Buffer.from(b)); });
};
const onData = c => { buf = Buffer.concat([buf, c]); while (buf.length >= 9) { let i = 0; while (i + 4 <= buf.length && !(buf[i] === 0x56 && buf[i + 1] === 0x54 && buf[i + 2] === 0x55 && buf[i + 3] === 0x3c)) i++; buf = buf.subarray(i); if (buf.length < 9) return; const l = (buf[5] << 8) | buf[6], total = 7 + l; if (buf.length < total) return; const f = { cmd: buf[4], fid: buf[7], data: Buffer.from(buf.subarray(8, total - 1)) }; buf = buf.subarray(total); const w = waiters.get(f.fid); if (w) { waiters.delete(f.fid); w(f); } } };

const sleep = ms => new Promise(res => setTimeout(res, ms));
// One login attempt per session, never a loop: a rejected login ends the run.
async function openSession() {
  if (s) s.destroy();
  buf = Buffer.alloc(0); waiters.clear();
  s = new Socket(); s.on('data', onData);
  s.on('close', () => { alive = false; }); s.on('error', () => { alive = false; });
  await new Promise((res, rej) => { s.once('error', rej); s.connect(PORT, HOST, res); });
  alive = true;
  const login = await tx(0x01, [...u16('admin'), ...u16(pass)]);
  if (!(login.cmd === 0 && login.data[0] === 0)) { console.error('login rejected - stopping (no retry)'); process.exit(1); }
  const br = await tx(0x78, [], 15000);
  return { pageSize: (br.data[0] << 8) | br.data[1], numPages: (br.data[2] << 8) | br.data[3], raw: hex(br.data) };
}

(async () => {
  const { pageSize, numPages, raw } = await openSession();
  console.log('login OK');
  const base = hex((await tx(0x0a)).data);
  console.log(`BackupRequest -> pageSize=${pageSize}, numPages=${numPages}, total=${pageSize * numPages} bytes`);
  if (!pageSize || !numPages) { console.error('bad backup header:', raw); process.exit(1); }

  // The box drops the stream now and then. Three misses in a row means the session is gone:
  // open a fresh one and resume from the same page (at most MAX_RECONNECT times, then give up
  // and keep what was read - missing pages stay 0xff and are listed).
  const MAX_RECONNECT = 5;
  const image = Buffer.alloc(pageSize * numPages, 0xff);
  let got = 0, empty = 0, misses = 0, reconnects = 0; const skipped = [];
  for (let p = 0; p < numPages; p++) {
    let r = null;
    for (let attempt = 0; attempt < 3 && alive; attempt++) {
      r = await tx(0x79, hilo(p), 4000);
      if (r.cmd === 0x79 && r.data.length >= 2) break;
      r = null;
      await sleep(150);
    }
    if (!r) {
      misses++;
      if ((misses >= 3 || !alive) && reconnects < MAX_RECONNECT) {
        reconnects++; console.log(`  stream lost at page ${p} - reconnect ${reconnects}/${MAX_RECONNECT}`);
        await sleep(2000);
        try {
          await openSession();
          const back = misses - 1;                 // earlier misses of this streak were already listed
          if (back > 0) skipped.length -= back;
          p -= back + 1; misses = 0; continue;     // resume from the first page of the streak
        } catch { /* fall through to skip */ }
      }
      if (!alive && reconnects >= MAX_RECONNECT) { for (let q = p; q < numPages; q++) skipped.push(q); break; }
      skipped.push(p); continue;
    }
    misses = 0;
    const pno = (r.data[0] << 8) | r.data[1];
    r.data.subarray(2).copy(image, pno * pageSize);
    got++;
    if (r.data.subarray(2).every(x => x === 0xff)) empty++;
    await sleep(8);        // light pacing keeps the box stream stable
    if (p % 100 === 0) console.log(`  page ${p}/${numPages}`);
  }
  if (skipped.length) console.log(`  ${skipped.length} page(s) missing:`, skipped.slice(0, 30), skipped.length > 30 ? '…' : '');
  console.log(`  pages read: ${got}/${numPages} (${empty} all-0xff), reconnects: ${reconnects}`);
  await tx(0x7a);
  const now = hex((await tx(0x0a)).data);
  console.log('0x0a intact after backup:', now === base);
  s.destroy();

  const out = outArg || join(root, 'data', 'vitrea-image', `vbox-image-${new Date().toISOString().replace(/[:.]/g, '-')}.bin`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, image);
  console.log('wrote', out, `(${image.length} bytes)`);

  // identity-risk check: does the flash image embed the live radio identity (0x0a)?
  // Compared against the value read live from the box this run — no identity literal is
  // stored in this file, so the controller's EUI never lands in the repo.
  const inImage = base.length >= 12 && image.toString('hex').includes(base);
  console.log('flash image embeds the live 0x0a identity:', inImage);
})().catch(e => { console.error('error:', e.message); process.exit(1); });
