// KLEIN native flash-image backup for the Vitrea VBox — true independence: KLEIN can capture the
// controller's entire configuration flash and (later) restore it, with no vendor tool.
//
// Protocol (extracted from VConnect.dll, verified live): BackupRequest 0x78 -> [PageSize, NumPages];
// per page BackupData 0x79 [pageNo hi,lo] -> [pageNo hi,lo][PageSize bytes]; BackupFinish 0x7a.
// READ-ONLY — it never writes to the box. The restore side (0x82/0x83/0x84) is a separate, gated tool.
//
//   node ops/vitrea-box-image.mjs backup [outfile]
//     default outfile: C:/Users/Emmak/HomeHub/backups/vitrea-image/vbox-image-<timestamp>.bin (local, non-git)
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

const pass = readFileSync('C:/Users/Emmak/HomeHub/config/vitrea-admin-pass.txt', 'utf8').trim();
const hex = b => Buffer.from(b).toString('hex');
const u16 = s => { const b = Buffer.from(s, 'utf16le'); return [b.length, ...b]; };
const hilo = n => [(n >> 8) & 0xff, n & 0xff];

const s = new Socket(); let buf = Buffer.alloc(0), id = 0; const waiters = new Map();
const tx = (c, d = [], to = 6000) => {
  id = (id % 255) + 1; const mid = id; const l = d.length + 2;
  const b = [0x56, 0x54, 0x55, 0x3e, c, (l >> 8) & 0xff, l & 0xff, mid, ...d]; b.push(b.reduce((a, x) => (a + x) & 0xff, 0));
  return new Promise(r => { const t = setTimeout(() => { waiters.delete(mid); r({ cmd: -1, data: Buffer.alloc(0) }); }, to);
    waiters.set(mid, f => { clearTimeout(t); r(f); }); s.write(Buffer.from(b)); });
};
s.on('data', c => { buf = Buffer.concat([buf, c]); while (buf.length >= 9) { let i = 0; while (i + 4 <= buf.length && !(buf[i] === 0x56 && buf[i + 1] === 0x54 && buf[i + 2] === 0x55 && buf[i + 3] === 0x3c)) i++; buf = buf.subarray(i); if (buf.length < 9) return; const l = (buf[5] << 8) | buf[6], total = 7 + l; if (buf.length < total) return; const f = { cmd: buf[4], fid: buf[7], data: Buffer.from(buf.subarray(8, total - 1)) }; buf = buf.subarray(total); const w = waiters.get(f.fid); if (w) { waiters.delete(f.fid); w(f); } } });

(async () => {
  await new Promise((res, rej) => { s.setTimeout(15000); s.on('error', rej); s.connect(PORT, HOST, res); });
  const login = await tx(0x01, [...u16('admin'), ...u16(pass)]);
  if (!(login.cmd === 0 && login.data[0] === 0)) { console.error('login failed'); process.exit(1); }
  console.log('login OK');
  const base = hex((await tx(0x0a)).data);

  const br = await tx(0x78, [], 15000);
  const pageSize = (br.data[0] << 8) | br.data[1];
  const numPages = (br.data[2] << 8) | br.data[3];
  console.log(`BackupRequest -> pageSize=${pageSize}, numPages=${numPages}, total=${pageSize * numPages} bytes`);
  if (!pageSize || !numPages) { console.error('bad backup header:', hex(br.data)); process.exit(1); }

  const image = Buffer.alloc(pageSize * numPages, 0xff);
  let got = 0, empty = 0; const skipped = [];
  for (let p = 0; p < numPages; p++) {
    let r = null;
    for (let attempt = 0; attempt < 10; attempt++) {
      r = await tx(0x79, hilo(p), 6000);
      if (r.cmd === 0x79 && r.data.length >= 2) break;
      r = null;
      await new Promise(res => setTimeout(res, 120));
    }
    if (!r) { skipped.push(p); if (p % 100 !== 0) process.stdout.write(`\r  page ${p}/${numPages} (skipped ${skipped.length})`); continue; }
    const pno = (r.data[0] << 8) | r.data[1];
    r.data.subarray(2).copy(image, pno * pageSize);
    got++;
    if (r.data.subarray(2).every(x => x === 0xff)) empty++;
    await new Promise(res => setTimeout(res, 8));        // light pacing keeps the box stream stable
    if (p % 100 === 0) process.stdout.write(`\r  page ${p}/${numPages}`);
  }
  if (skipped.length) console.log(`\n  ${skipped.length} page(s) skipped after retries:`, skipped.slice(0, 30), skipped.length > 30 ? '…' : '');
  process.stdout.write(`\r  pages read: ${got}/${numPages} (${empty} all-0xff)        \n`);
  await tx(0x7a);
  const now = hex((await tx(0x0a)).data);
  console.log('0x0a intact after backup:', now === base);
  s.destroy();

  const out = outArg || `C:/Users/Emmak/HomeHub/backups/vitrea-image/vbox-image-${new Date().toISOString().replace(/[:.]/g, '-')}.bin`;
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, image);
  console.log('wrote', out, `(${image.length} bytes)`);

  // identity-risk check: does the flash image embed the live radio identity (0x0a)?
  // Compared against the value read live from the box this run — no identity literal is
  // stored in this file, so the controller's EUI never lands in the repo.
  const inImage = base.length >= 12 && image.toString('hex').includes(base);
  console.log('flash image embeds the live 0x0a identity:', inImage);
})().catch(e => { console.error('error:', e.message); process.exit(1); });
