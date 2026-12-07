import { readFileSync, writeFileSync } from 'node:fs';
const f = 'C:/Users/Emmak/HomeHub/backups/vitrea-vbkp/EyalKlein-15102021-Pre.vbkp';
const b = readFileSync(f);

function isReadableU16(lo, hi) {
  if (hi === 0x00) return lo >= 0x20 && lo < 0x7f;
  if (hi === 0x05) return lo >= 0xb0 && lo <= 0xea;
  if (hi === 0x20) return lo === 0x0f || lo === 0x0e;
  return false;
}
// collect runs with offsets
const runs = [];
let i = 0;
while (i + 1 < b.length) {
  if (isReadableU16(b[i], b[i + 1])) {
    const start = i; let s = '';
    while (i + 1 < b.length && isReadableU16(b[i], b[i + 1])) { s += String.fromCharCode(b[i] | (b[i + 1] << 8)); i += 2; }
    if (s.trim().length >= 2) runs.push({ off: start, s: s.trim(), pre: b.subarray(Math.max(0, start - 8), start) });
  } else i++;
}
const at = (lo, hi) => runs.filter(r => r.off >= lo && r.off < hi).map(r => r.s);

// Header
const u16 = b.toString('utf16le');
const header = u16.slice(0, 38);

// Device type enum (@454900-455800)
const deviceTypes = runs.filter(r => r.off >= 454900 && r.off < 455800).map((r, idx) => ({ id: idx, name: r.s }));

// Users (@458800-460100)
const users = runs.filter(r => r.off >= 458800 && r.off < 460100).map(r => r.s);

// Zones/floors (first 3 after header @4000-4400)
const zones = runs.filter(r => r.off >= 4100 && r.off < 4400).map(r => ({ raw: r.s }));

// Rooms (@8200-9600): prefix [floor][id][len]
const rooms = runs.filter(r => r.off >= 8200 && r.off < 9600).map(r => {
  const p = r.pre; const floor = p[5], id = p[6];
  return { floor, id, name: r.s };
});

// Scenario catalog (@319000-360000): prefix ffffff 02 [idx] 01 [b] [len]
const scenarios = runs.filter(r => r.off >= 319000 && r.off < 360000).map(r => {
  const p = r.pre; // last 8 bytes before name
  const idx = p[3]; // ff ff ff 02 IDX 01 BB LEN -> p = [ff,ff,ff,02,idx,01,bb,len]
  return { idx, hex: Buffer.from(p).toString('hex'), name: r.s };
});

const out = { header, deviceTypes, users, zones, rooms, scenarios,
  counts: { deviceTypes: deviceTypes.length, users: users.length, rooms: rooms.length, scenarios: scenarios.length } };

writeFileSync('C:/Users/Emmak/AppData/Local/Temp/claude/s/553538842297/scratchpad/vbkp-recovered.json', JSON.stringify(out, null, 2));
console.log('HEADER:', header);
console.log('\nDEVICE TYPES:', deviceTypes.map(d => `${d.id}=${d.name}`).join(', '));
console.log('\nUSERS:', users.join(', '));
console.log('\nROOMS (' + rooms.length + '):');
for (const r of rooms) console.log(`  floor${r.floor} id${r.id}: ${r.name}`);
console.log('\nSCENARIOS (' + scenarios.length + '):');
for (const s of scenarios) console.log(`  [0x${s.idx.toString(16).padStart(2,'0')}] ${s.name}`);
