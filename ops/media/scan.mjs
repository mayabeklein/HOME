// Read-only media scan of an archive drive (the TOSHIBA family backup).
// Never writes, moves or deletes anything under <root>: it only opens files for reading.
// For every photo/video it records path, size, mtime and the sha256 of the content
// (the same hash the photo service uses), so exact duplicates are proven by content, not by name.
// Resumable: a file already hashed with the same size+mtime is skipped on the next run.
// At the end it writes a plain report: data/media-scan-report.json.
//
// Run on the server (low priority, survives the ssh session):
//   sudo systemd-run --unit=klein-media-scan --uid=klein --nice=15 -p IOSchedulingClass=idle \
//     node ~/HomeHub/ops/media/scan.mjs /mnt/toshiba ~/HomeHub/data
import { createReadStream, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, extname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = process.argv[2] ?? '/mnt/toshiba';
const dataDir = process.argv[3] ?? join(process.env.HOME ?? '.', 'HomeHub', 'data');

const PHOTO = new Set(['jpg', 'jpeg', 'png', 'heic', 'heif', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'nef', 'cr2', 'cr3', 'arw', 'dng']);
const VIDEO = new Set(['mp4', 'mov', 'm4v', 'avi', '3gp', 'mts', 'm2ts', 'mkv', 'wmv', 'mpg', 'mpeg']);
// System folders of old Windows installs: never family media.
const SKIP_TOP = new Set(['Windows', 'Program Files', 'Program Files (x86)', '$RECYCLE.BIN', 'RECYCLER', 'System Volume Information', 'ventoy', 'Bootstrap win11']);
const SKIP_ANY = new Set(['AppData', 'node_modules', '.git']);

const db = new DatabaseSync(join(dataDir, 'media-scan.db'));
db.exec(`CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY, top TEXT NOT NULL, ext TEXT NOT NULL, kind TEXT NOT NULL,
  size INTEGER NOT NULL, mtime INTEGER NOT NULL, hash TEXT, seen INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS files_hash ON files(hash);
  CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);`);
const setMeta = db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
const getFile = db.prepare('SELECT size, mtime, hash FROM files WHERE path = ?');
const upsert = db.prepare(`INSERT INTO files (path, top, ext, kind, size, mtime, hash, seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(path) DO UPDATE SET size = excluded.size, mtime = excluded.mtime, hash = excluded.hash, seen = excluded.seen`);

const runId = Date.now();
setMeta.run('started', String(runId));
setMeta.run('root', root);

// 1) list every media file
const list = [];
function walk(dir, rel) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if ((!rel && SKIP_TOP.has(e.name)) || SKIP_ANY.has(e.name)) continue;
      walk(join(dir, e.name), r);
    } else if (e.isFile()) {
      const ext = extname(e.name).slice(1).toLowerCase();
      if (PHOTO.has(ext) || VIDEO.has(ext)) list.push({ rel: r, ext, kind: VIDEO.has(ext) ? 'video' : 'photo' });
    }
  }
}
walk(root, '');
const total = list.length;
console.log(`media files: ${total}`);
setMeta.run('total', String(total));

// 2) hash, one file at a time (a single USB disk is fastest read sequentially)
function sha256(file) {
  return new Promise((ok, fail) => {
    const h = createHash('sha256');
    createReadStream(file, { highWaterMark: 1 << 20 }).on('data', (c) => h.update(c)).on('end', () => ok(h.digest('hex'))).on('error', fail);
  });
}
let done = 0, bytes = 0, errors = 0, last = 0;
for (const f of list) {
  const abs = join(root, f.rel);
  try {
    const st = statSync(abs);
    const mtime = Math.round(st.mtimeMs);
    const old = getFile.get(f.rel);
    const hash = old && old.hash && old.size === st.size && old.mtime === mtime ? old.hash : await sha256(abs);
    upsert.run(f.rel, f.rel.split('/')[0], f.ext, f.kind, st.size, mtime, hash, runId);
    bytes += st.size;
  } catch { errors++; }
  done++;
  if (Date.now() - last > 30_000) {
    last = Date.now();
    setMeta.run('progress', JSON.stringify({ done, total, gb: +(bytes / 1e9).toFixed(1), errors, at: last }));
    console.log(`progress ${done}/${total} ${(bytes / 1e9).toFixed(1)}GB errors=${errors}`);
  }
}
db.prepare('DELETE FROM files WHERE seen <> ?').run(runId); // files gone from the drive since the last run

// 3) report: proven duplicates (same sha256)
const q = (sql, ...a) => db.prepare(sql).all(...a);
const sum = q(`SELECT COUNT(*) n, SUM(size) b, COUNT(DISTINCT hash) u FROM files WHERE hash IS NOT NULL`)[0];
const uniq = q(`SELECT SUM(size) b FROM (SELECT MAX(size) size FROM files WHERE hash IS NOT NULL GROUP BY hash)`)[0];
// space each top folder would free if its copies were the ones removed (only copies that also exist elsewhere)
const byTop = q(`SELECT f.top, COUNT(*) n, SUM(f.size) b FROM files f
  WHERE EXISTS (SELECT 1 FROM files g WHERE g.hash = f.hash AND g.path <> f.path) GROUP BY f.top ORDER BY b DESC`);
// whole folders that are a full copy of another folder (every file in A also exists in B)
const dirOf = (p) => p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
const dirs = new Map();
for (const r of q('SELECT path, hash, size FROM files WHERE hash IS NOT NULL')) {
  const d = dirOf(r.path); if (!dirs.has(d)) dirs.set(d, { hashes: new Set(), size: 0, n: 0 });
  const x = dirs.get(d); x.hashes.add(r.hash); x.size += r.size; x.n++;
}
const where = new Map(); // hash -> set of dirs
for (const [d, x] of dirs) for (const h of x.hashes) { if (!where.has(h)) where.set(h, new Set()); where.get(h).add(d); }
const copies = [];
for (const [d, x] of dirs) {
  if (x.n < 5) continue;
  let cand = null;
  for (const h of x.hashes) {
    const others = new Set([...where.get(h)].filter((o) => o !== d));
    cand = cand === null ? others : new Set([...cand].filter((o) => others.has(o)));
    if (cand.size === 0) break;
  }
  if (cand && cand.size) copies.push({ folder: d, files: x.n, gb: +(x.size / 1e9).toFixed(2), alsoIn: [...cand].slice(0, 3) });
}
copies.sort((a, b) => b.gb - a.gb);
const report = {
  root, finished: Date.now(), files: sum.n, gb: +(sum.b / 1e9).toFixed(1), unique: sum.u,
  uniqueGb: +(uniq.b / 1e9).toFixed(1), duplicateFiles: sum.n - sum.u, duplicateGb: +((sum.b - uniq.b) / 1e9).toFixed(1), errors,
  byTop: byTop.map((r) => ({ top: r.top, filesWithCopyElsewhere: r.n, gb: +(r.b / 1e9).toFixed(1) })),
  fullCopyFolders: copies.slice(0, 300),
};
writeFileSync(join(dataDir, 'media-scan-report.json'), JSON.stringify(report, null, 1));
setMeta.run('finished', String(report.finished));
console.log(`done: ${report.files} files, unique ${report.unique}, duplicates ${report.duplicateFiles} (${report.duplicateGb}GB), errors ${errors}`);
