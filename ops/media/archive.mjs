// Builds the in-app view of the TOSHIBA family archive, from the duplicate scan's results.
// Read-only toward the drive: it only reads files under <root>. Everything it makes goes to <data>:
//   data/archive.db          one row per unique photo/video (same content = one row), with its capture date
//   data/archive-thumbs/     a small JPEG preview per row (<id>.jpg)
// It waits for scan.mjs to finish first (both read the same disk; one at a time is faster).
// Resumable: rows already done are skipped. Re-run it after a new scan to pick up new files.
//
// Run on the server (low priority, survives the ssh session):
//   sudo systemd-run --unit=klein-media-archive --uid=klein --nice=15 -p IOSchedulingClass=idle \
//     node ~/HomeHub/ops/media/archive.mjs /mnt/toshiba ~/HomeHub/data
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';

const root = process.argv[2] ?? '/mnt/toshiba';
const dataDir = process.argv[3] ?? join(process.env.HOME ?? '.', 'HomeHub', 'data');
const thumbs = join(dataDir, 'archive-thumbs');
mkdirSync(thumbs, { recursive: true });

const RAW = new Set(['nef', 'cr2', 'cr3', 'arw', 'dng']);   // camera originals: their JPEG twin is shown instead
const MIN_PHOTO = 100 * 1024;                                // smaller "photos" are icons and web leftovers
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// 1) wait for the scan to finish
const scanFile = join(dataDir, 'media-scan.db');
for (;;) {
  if (existsSync(scanFile)) {
    const s = new DatabaseSync(scanFile, { readOnly: true });
    const m = Object.fromEntries(s.prepare('SELECT k, v FROM meta').all().map((r) => [r.k, r.v]));
    s.close();
    if (m.finished && Number(m.finished) >= Number(m.started ?? 0)) break;
  }
  console.log('waiting for the scan to finish…');
  await sleep(5 * 60_000);
}

// 2) the unique files
const scan = new DatabaseSync(scanFile, { readOnly: true });
const files = scan.prepare(`SELECT hash, MIN(path) path, MAX(top) top, MAX(ext) ext, MAX(kind) kind, MAX(size) size, MAX(mtime) mtime
  FROM files WHERE hash IS NOT NULL GROUP BY hash`).all()
  .filter((f) => !RAW.has(f.ext) && (f.kind === 'video' || f.size >= MIN_PHOTO));
scan.close();

const db = new DatabaseSync(join(dataDir, 'archive.db'));
db.exec(`PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY, hash TEXT NOT NULL, path TEXT NOT NULL, top TEXT NOT NULL, kind TEXT NOT NULL, ext TEXT NOT NULL,
    size INTEGER NOT NULL, taken INTEGER NOT NULL, dated INTEGER NOT NULL, thumb INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS items_taken ON items(taken);
  CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);`);
const setMeta = db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
const insert = db.prepare(`INSERT OR REPLACE INTO items (id, hash, path, top, kind, ext, size, taken, dated, thumb) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const done = new Set(db.prepare('SELECT id FROM items').all().map((r) => r.id));
const todo = files.filter((f) => !done.has(f.hash.slice(0, 16)));
const total = files.length;
console.log(`unique media: ${total}, to do: ${todo.length}`);
setMeta.run('total', String(total));
setMeta.run('started', String(Date.now()));

// 3) capture dates, in batches, from the files themselves
const LOW = Date.UTC(1995, 0, 1);
function parseDate(s) {
  const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(String(s ?? ''));
  if (!m) return null;
  const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  return Number.isFinite(t) && t > LOW && t < Date.now() + 86400_000 ? t : null;
}
function dates(batch) {
  const arg = join(tmpdir(), `klein-archive-${process.pid}.args`);
  writeFileSync(arg, batch.map((f) => join(root, f.path)).join('\n') + '\n');
  const r = spawnSync('exiftool', ['-j', '-n', '-fast2', '-q', '-q', '-api', 'QuickTimeUTC', '-charset', 'filename=utf8',
    '-DateTimeOriginal', '-CreateDate', '-MediaCreateDate', '-@', arg], { encoding: 'utf8', maxBuffer: 64 << 20, timeout: 600_000 });
  try { unlinkSync(arg); } catch { /* gone */ }
  const out = new Map();
  try {
    for (const x of JSON.parse(r.stdout || '[]')) {
      const t = parseDate(x.DateTimeOriginal) ?? parseDate(x.CreateDate) ?? parseDate(x.MediaCreateDate);
      if (t) out.set(x.SourceFile, t);
    }
  } catch { /* no dates from this batch: file times are used */ }
  return out;
}

// 4) a small preview per file
const run = (cmd, args, ms) => spawnSync(cmd, args, { stdio: 'ignore', timeout: ms }).status === 0;
function thumb(f, out) {
  const src = join(root, f.path);
  if (f.kind === 'video') {
    for (const at of ['1', '0']) {
      if (run('ffmpeg', ['-nostdin', '-v', 'error', '-ss', at, '-i', src, '-frames:v', '1', '-vf', 'scale=400:-2', '-q:v', '5', '-y', out], 120_000)
        && existsSync(out) && statSync(out).size > 0) return true;
    }
    return false;
  }
  if (run('vipsthumbnail', [src, '--size', '400x400', '-o', `${out}[Q=75,strip]`], 60_000) && existsSync(out)) return true;
  if (f.ext === 'heic' || f.ext === 'heif') {
    const tmp = join(tmpdir(), `klein-archive-${process.pid}.jpg`);
    const ok = run('heif-convert', ['-q', '85', src, tmp], 60_000) && run('vipsthumbnail', [tmp, '--size', '400x400', '-o', `${out}[Q=75,strip]`], 60_000);
    try { unlinkSync(tmp); } catch { /* gone */ }
    if (ok && existsSync(out)) return true;
  }
  return run('ffmpeg', ['-nostdin', '-v', 'error', '-i', src, '-frames:v', '1', '-vf', 'scale=400:400:force_original_aspect_ratio=decrease', '-q:v', '5', '-y', out], 60_000)
    && existsSync(out);
}

let n = 0, ok = 0, bad = 0, last = 0;
for (let i = 0; i < todo.length; i += 200) {
  let mounted = false; try { mounted = readdirSync(root).length > 0; } catch { /* not there */ }
  if (!mounted) { console.log('drive not mounted: stopping'); process.exit(1); }
  const batch = todo.slice(i, i + 200);
  const dt = dates(batch);
  for (const f of batch) {
    const id = f.hash.slice(0, 16);
    const fromFile = dt.get(join(root, f.path));
    const taken = fromFile ?? f.mtime;
    const t = thumb(f, join(thumbs, `${id}.jpg`));
    insert.run(id, f.hash, f.path, f.top, f.kind, f.ext, f.size, taken, fromFile ? 1 : 0, t ? 1 : -1);
    t ? ok++ : bad++; n++;
  }
  if (Date.now() - last > 30_000) {
    last = Date.now();
    setMeta.run('progress', JSON.stringify({ done: done.size + n, total, ok, bad, at: last }));
    console.log(`progress ${done.size + n}/${total} thumbs ok=${ok} failed=${bad}`);
  }
}
setMeta.run('progress', JSON.stringify({ done: done.size + n, total, ok, bad, at: Date.now() }));
setMeta.run('finished', String(Date.now()));
console.log(`done: ${n} new, thumbs ok=${ok} failed=${bad}`);
