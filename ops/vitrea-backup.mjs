// KLEIN config backup/restore safeguard for the Vitrea VBox.
//
// Why this exists: in Dec 2026 the box's database was wiped and the whole house
// configuration was almost lost for good. KLEIN is the single source of truth, so it
// must keep its own versioned backups of the full house map - locally (every change)
// and a git-tracked "known-good" copy that survives even a disk loss.
//
// This tool never talks to the box. It versions the map that the hub already reads
// (data/vitrea-map.json), so there is no protocol duplication and nothing to break.
//
//   node ops/vitrea-backup.mjs snapshot [file]     # version a map (default: data/vitrea-map.json) if it changed
//   node ops/vitrea-backup.mjs seed <file>         # store an external map (e.g. the recovered map) as a backup
//   node ops/vitrea-backup.mjs list                # list stored backups, newest first
//   node ops/vitrea-backup.mjs show <id|latest>    # print one backup's meta + counts
//   node ops/vitrea-backup.mjs diff <a> <b>        # a,b = backup ids or 'latest' / a map file path
//   node ops/vitrea-backup.mjs export-canonical <id|latest>   # copy into recovery/ (git-tracked known-good)
//
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, copyFileSync } from 'node:fs';
import { join, dirname, basename, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const liveMap = join(root, 'data', 'vitrea-map.json');
const store = join(root, 'data', 'vitrea-recovery', 'backups');   // gitignored (runtime)
const canonicalDir = join(root, 'recovery');                      // git-tracked
mkdirSync(store, { recursive: true });

const counts = m => ({
  rooms: m.rooms?.length ?? 0,
  nodes: m.nodes?.length ?? 0,
  keys: (m.nodes ?? []).reduce((a, n) => a + (n.keys?.length ?? 0), 0),
  scenes: m.scenes?.length ?? 0,
  scenesNamed: (m.scenes ?? []).filter(s => s.name).length,
});
const hashOf = m => createHash('sha256').update(JSON.stringify({ rooms: m.rooms, nodes: m.nodes, scenes: m.scenes })).digest('hex');
const readMap = p => JSON.parse(readFileSync(p, 'utf8'));

function backups() {
  return readdirSync(store).filter(f => f.endsWith('.json') && f !== 'index.json')
    .map(f => { try { return { file: f, ...JSON.parse(readFileSync(join(store, f), 'utf8')) }; } catch { return null; } })
    .filter(Boolean)
    .sort((a, b) => (a.meta.at < b.meta.at ? 1 : -1));   // newest first
}
function latest() { return backups()[0] || null; }
function pick(idOrLatest) {
  if (idOrLatest === 'latest') return latest();
  const all = backups();
  return all.find(b => b.meta.id === idOrLatest || b.file === idOrLatest || b.file === idOrLatest + '.json') || null;
}

function store_backup(map, source) {
  const h = hashOf(map);
  const last = latest();
  if (last && last.meta.hash === h) { console.log('no change since latest backup (' + last.meta.id + ') - nothing stored'); return last; }
  const id = new Date().toISOString().replace(/[:.]/g, '-');
  const meta = { id, at: new Date().toISOString(), source, hash: h, counts: counts(map) };
  const rec = { meta, map };
  const file = 'map-' + id + '.json';
  writeFileSync(join(store, file), JSON.stringify(rec, null, 2));
  console.log('stored backup ' + id + '  ', JSON.stringify(meta.counts));
  return { file, ...rec };
}

const [mode, ...rest] = process.argv.slice(2);
try {
  if (mode === 'snapshot') {
    const p = rest[0] ? (isAbsolute(rest[0]) ? rest[0] : join(root, rest[0])) : liveMap;
    if (!existsSync(p)) { console.log('no map at ' + p + ' (hub has not read the box yet) - nothing to back up'); process.exit(0); }
    store_backup(readMap(p), 'snapshot:' + basename(p));
  } else if (mode === 'seed') {
    if (!rest[0]) throw new Error('usage: seed <file>');
    const p = isAbsolute(rest[0]) ? rest[0] : join(root, rest[0]);
    store_backup(readMap(p), 'seed:' + basename(p));
  } else if (mode === 'list') {
    const all = backups();
    if (!all.length) { console.log('(no backups yet)'); process.exit(0); }
    for (const b of all) console.log(`${b === all[0] ? '* ' : '  '}${b.meta.id}  ${b.meta.source.padEnd(28)}  ` +
      `rooms=${b.meta.counts.rooms} nodes=${b.meta.counts.nodes} keys=${b.meta.counts.keys} scenes=${b.meta.counts.scenes}`);
    console.log(`\n${all.length} backup(s). * = latest.`);
  } else if (mode === 'show') {
    const b = pick(rest[0] || 'latest');
    if (!b) throw new Error('backup not found: ' + rest[0]);
    console.log(JSON.stringify(b.meta, null, 2));
  } else if (mode === 'diff') {
    const load = k => {
      if (!k) throw new Error('usage: diff <a> <b>');
      if (k === 'latest' || pick(k)) return pick(k).map;
      const p = isAbsolute(k) ? k : join(root, k);
      const m = readMap(p); return m.map ? m.map : m;   // accept a backup record or a bare map
    };
    const A = load(rest[0]), B = load(rest[1]);
    const keyset = m => new Set((m.nodes ?? []).flatMap(n => (n.keys ?? []).map(k => `${n.id}.${k.key}=${k.name || ''}`)));
    const scenes = m => new Set((m.scenes ?? []).map(s => `${s.id}=${s.name || ''}`));
    const ka = keyset(A), kb = keyset(B), sa = scenes(A), sb = scenes(B);
    const minus = (x, y) => [...x].filter(v => !y.has(v));
    console.log('keys removed (in A, not B):', minus(ka, kb).length, minus(ka, kb).slice(0, 40));
    console.log('keys added   (in B, not A):', minus(kb, ka).length, minus(kb, ka).slice(0, 40));
    console.log('scenes removed:', minus(sa, sb).length, minus(sa, sb).slice(0, 40));
    console.log('scenes added:  ', minus(sb, sa).length, minus(sb, sa).slice(0, 40));
    console.log('counts A', JSON.stringify(counts(A)), '\ncounts B', JSON.stringify(counts(B)));
  } else if (mode === 'export-canonical') {
    const b = pick(rest[0] || 'latest');
    if (!b) throw new Error('backup not found: ' + rest[0]);
    mkdirSync(canonicalDir, { recursive: true });
    const out = join(canonicalDir, 'vitrea-map.known-good.json');
    writeFileSync(out, JSON.stringify(b.map, null, 2));
    writeFileSync(join(canonicalDir, 'vitrea-map.known-good.meta.json'), JSON.stringify(b.meta, null, 2));
    console.log('exported known-good map -> recovery/vitrea-map.known-good.json  ', JSON.stringify(b.meta.counts));
  } else {
    console.log('modes: snapshot | seed <file> | list | show <id|latest> | diff <a> <b> | export-canonical <id|latest>');
  }
} catch (e) {
  console.error('error:', e.message);
  process.exit(1);
}
