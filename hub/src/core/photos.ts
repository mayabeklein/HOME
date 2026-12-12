import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync, statSync, statfsSync, createReadStream, createWriteStream, openSync, readSync, closeSync, readdirSync } from 'node:fs';
import { join, extname, resolve, sep } from 'node:path';
import { DatabaseSync as Sqlite } from 'node:sqlite';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import type { Viewer, Person } from './family.ts';

// The family's own photo library. No third-party app: each phone sends its new photos and videos here
// (an iPhone Shortcut at night, or the app's upload button), the hub keeps one copy of each file
// (same bytes = same file, by SHA-256) on the photos drive, and the app shows them.
// Files: <root>/YYYY/MM/<id>.<ext>; small previews made by the phone itself: <root>/.thumbs/<id>.jpg
// Index: table `photos` in data/home.db. Keys for the Shortcut: data/photos-keys.json (hashes only).

const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', heic: 'image/heic', heif: 'image/heif', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  dng: 'image/x-adobe-dng', mov: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/x-m4v',
};
const VIDEO = new Set(['mov', 'mp4', 'm4v']);
// extra kinds that only the old archive has (shown as-is; the browser plays what it can)
const ARCHIVE_MIME: Record<string, string> = {
  bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', avi: 'video/x-msvideo', '3gp': 'video/3gpp', mts: 'video/mp2t', m2ts: 'video/mp2t',
  mkv: 'video/x-matroska', wmv: 'video/x-ms-wmv', mpg: 'video/mpeg', mpeg: 'video/mpeg',
};
const MAX_FILE = 8 * 1024 ** 3;           // one video can be big; nothing in a phone is larger than this
const MIN_FREE = 2 * 1024 ** 3;           // stop taking files before the drive is full
const MAX_THUMB = 1024 * 1024;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

type Send = (res: ServerResponse, code: number, body: unknown, headers?: Record<string, string>) => void;
type Row = { id: string; hash: string; person: string; name: string; ext: string; kind: string; size: number; taken: number; added: number; lat: number | null; lon: number | null; path: string; thumb: number; shared: number; trashed: number | null };

// ---- capture date from the file itself (EXIF for photos, mvhd for videos), used when the sender gave none ----
function readHead(file: string, n = 512 * 1024): Buffer {
  const fd = openSync(file, 'r');
  try { const b = Buffer.alloc(n); const got = readSync(fd, b, 0, n, 0); return b.subarray(0, got); } finally { closeSync(fd); }
}
function exifDate(b: Buffer): number | null {
  const at = b.indexOf('Exif\0\0', 0, 'latin1');
  if (at >= 0) {
    const t = at + 6;
    const le = b.toString('latin1', t, t + 2) === 'II';
    const u16 = (o: number) => le ? b.readUInt16LE(t + o) : b.readUInt16BE(t + o);
    const u32 = (o: number) => le ? b.readUInt32LE(t + o) : b.readUInt32BE(t + o);
    const ifd = (off: number, want: number): number | null => {
      if (t + off + 2 > b.length) return null;
      const n = u16(off);
      for (let i = 0; i < n; i++) {
        const e = off + 2 + i * 12;
        if (t + e + 12 > b.length) return null;
        if (u16(e) === want) return u32(e + 8);
      }
      return null;
    };
    try {
      const ifd0 = u32(4);
      const sub = ifd(ifd0, 0x8769);                      // the Exif sub-directory
      const str = sub !== null ? ifd(sub, 0x9003) : null; // DateTimeOriginal
      if (str !== null && t + str + 19 <= b.length) {
        const d = parseExif(b.toString('latin1', t + str, t + str + 19));
        if (d) return d;
      }
    } catch { /* fall through to the plain scan */ }
  }
  const m = /(19|20)\d\d:[01]\d:[0-3]\d [0-2]\d:[0-5]\d:[0-5]\d/.exec(b.toString('latin1'));
  return m ? parseExif(m[0]) : null;
}
// EXIF dates carry no zone: they are the phone's local time, which is the house's time.
function parseExif(s: string): number | null {
  const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(s);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  return Number.isFinite(d) && +m[1] > 1990 ? d : null;
}
function videoDate(b: Buffer): number | null {
  const at = b.indexOf('mvhd', 0, 'latin1');
  if (at < 0 || at + 16 > b.length) return null;
  const ver = b[at + 4];
  const secs = ver === 1 ? Number(b.readBigUInt64BE(at + 8)) : b.readUInt32BE(at + 8);
  const ms = (secs - 2082844800) * 1000;                  // QuickTime counts from 1904
  return ms > Date.UTC(1995, 0, 1) && ms < Date.now() + 86400_000 ? ms : null;
}
function takenFrom(file: string, kind: string): number | null {
  try { const b = readHead(file); return kind === 'video' ? videoDate(b) : exifDate(b); } catch { return null; }
}

const parseTime = (s: string | string[] | undefined): number | null => {
  if (typeof s !== 'string' || !s.trim()) return null;
  const t = Date.parse(s.trim());
  return Number.isFinite(t) && t > Date.UTC(1980, 0, 1) && t < Date.now() + 86400_000 ? t : null;
};
const num = (s: string | string[] | undefined): number | null => {
  const n = typeof s === 'string' ? Number(s) : NaN;
  return Number.isFinite(n) && n !== 0 ? n : null;
};
const head = (req: IncomingMessage, k: string) => { const v = req.headers[k]; return Array.isArray(v) ? v[0] : v; };
const cleanName = (s: string) => {
  let n = s; try { n = decodeURIComponent(s); } catch { /* keep raw */ }
  return n.replace(/[\\/\0\r\n]/g, '_').slice(0, 200);
};

export class Photos {
  private keys: Record<string, string> = {};
  private badKeys: number[] = [];
  private keysFile: string;
  private db: DatabaseSync;
  readonly root: string;
  private log: (level: 'info' | 'warn', msg: string) => void;

  // ---- the old family archive (the TOSHIBA backup drive), read-only; indexed by ops/media/archive.mjs. Parents only. ----
  private archiveRoot: string | null;
  private archiveFile: string;
  private archiveThumbs: string;
  private adb: DatabaseSync | null = null;
  private yearsCache: { at: number; v: unknown } | null = null;

  constructor(dataDir: string, db: DatabaseSync, root: string, log: (level: 'info' | 'warn', msg: string) => void, archiveRoot: string | null = null) {
    this.db = db; this.root = root; this.log = log;
    this.archiveRoot = archiveRoot ? resolve(archiveRoot) : null;
    this.archiveFile = join(dataDir, 'archive.db');
    this.archiveThumbs = join(dataDir, 'archive-thumbs');
    this.keysFile = join(dataDir, 'photos-keys.json');
    if (existsSync(this.keysFile)) this.keys = JSON.parse(readFileSync(this.keysFile, 'utf8'));
    db.exec(`
      CREATE TABLE IF NOT EXISTS photos (
        id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, person TEXT NOT NULL, name TEXT NOT NULL, ext TEXT NOT NULL, kind TEXT NOT NULL,
        size INTEGER NOT NULL, taken INTEGER NOT NULL, added INTEGER NOT NULL, lat REAL, lon REAL, path TEXT NOT NULL,
        thumb INTEGER NOT NULL DEFAULT 0, shared INTEGER NOT NULL DEFAULT 0, trashed INTEGER, received INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS photos_taken ON photos(taken);
      CREATE INDEX IF NOT EXISTS photos_person_added ON photos(person, added);
    `);
    // half-received files from a cut connection
    try { for (const f of readdirSync(join(root, '.incoming'))) unlinkSync(join(root, '.incoming', f)); } catch { /* drive not there yet */ }
  }

  ready(): boolean { return existsSync(this.root) && statSync(this.root).isDirectory(); }

  status(person: string | null) {
    const ready = this.ready();
    let free = 0, total = 0;
    if (ready) { const s = statfsSync(this.root); free = s.bavail * s.bsize; total = s.blocks * s.bsize; }
    const all = this.db.prepare('SELECT COUNT(*) n, COALESCE(SUM(size),0) bytes FROM photos WHERE trashed IS NULL').get() as { n: number; bytes: number };
    const mine = person ? this.db.prepare('SELECT COUNT(*) n, MAX(received) last FROM photos WHERE person = ? AND trashed IS NULL').get(person) as { n: number; last: number | null } : null;
    return { ready, free, total, count: all.n, bytes: all.bytes, mine: mine ? { count: mine.n, last: mine.last } : null, hasKey: person ? !!this.keys[person] : false };
  }

  // ---- the Shortcut's key: one per family member, shown once ----
  newKey(person: string): string {
    const key = randomBytes(18).toString('hex');
    this.keys[person] = sha(key);
    this.saveKeys();
    return key;
  }
  dropKey(person: string): void { delete this.keys[person]; this.saveKeys(); }
  private saveKeys() { const tmp = this.keysFile + '.tmp'; writeFileSync(tmp, JSON.stringify(this.keys, null, 2)); renameSync(tmp, this.keysFile); }
  private byKey(key: string | undefined): string | null | 'limited' {
    const now = Date.now();
    this.badKeys = this.badKeys.filter(t => now - t < 10 * 60_000);
    if (this.badKeys.length >= 20) return 'limited';
    const h = key && /^[0-9a-f]{36}$/.test(key) ? sha(key) : '';
    const who = h ? Object.keys(this.keys).find(p => this.keys[p] === h) : undefined;
    if (!who) { this.badKeys.push(now); return null; }
    return who;
  }

  // ---- receive one file, streamed straight to the drive ----
  async receive(req: IncomingMessage, person: string, shared: boolean): Promise<{ code: number; body: Record<string, unknown> }> {
    if (!this.ready()) return { code: 503, body: { ok: false, error: 'כונן התמונות לא מחובר' } };
    const s = statfsSync(this.root);
    if (s.bavail * s.bsize < MIN_FREE) return { code: 507, body: { ok: false, error: 'הכונן כמעט מלא' } };
    const len = Number(head(req, 'content-length') ?? NaN);
    if (len > MAX_FILE) return { code: 413, body: { ok: false, error: 'הקובץ גדול מדי' } };
    const name = cleanName(String(head(req, 'x-file-name') ?? 'photo'));
    let ext = extname(name).slice(1).toLowerCase();
    if (!MIME[ext]) {
      const ct = String(head(req, 'content-type') ?? '').split(';')[0].trim();
      ext = Object.keys(MIME).find(k => MIME[k] === ct) ?? '';
    }
    if (!MIME[ext]) return { code: 415, body: { ok: false, error: 'סוג קובץ לא נתמך: ' + (extname(name) || 'ללא סיומת') } };
    if (ext === 'jpeg') ext = 'jpg';

    const inc = join(this.root, '.incoming');
    mkdirSync(inc, { recursive: true });
    const tmp = join(inc, randomBytes(8).toString('hex'));
    const hash = createHash('sha256');
    let size = 0;
    const tap = new Transform({ transform(chunk, _e, cb) {
      size += chunk.length;
      if (size > MAX_FILE) return cb(new Error('too large'));
      hash.update(chunk); cb(null, chunk);
    } });
    try { await pipeline(req, tap, createWriteStream(tmp)); }
    catch (e) { try { unlinkSync(tmp); } catch { /* gone */ } throw e; }
    if (!size) { unlinkSync(tmp); return { code: 400, body: { ok: false, error: 'קובץ ריק' } }; }
    if (Number.isFinite(len) && len !== size) { unlinkSync(tmp); return { code: 400, body: { ok: false, error: 'הקובץ לא הגיע בשלמותו' } }; }

    const h = hash.digest('hex');
    const dup = this.db.prepare('SELECT id, trashed FROM photos WHERE hash = ?').get(h) as { id: string; trashed: number | null } | undefined;
    if (dup) {
      unlinkSync(tmp);
      if (dup.trashed) this.db.prepare('UPDATE photos SET trashed = NULL WHERE id = ?').run(dup.id);   // sent again on purpose: bring it back
      return { code: 200, body: { ok: true, id: dup.id, dup: true } };
    }
    const kind = VIDEO.has(ext) ? 'video' : 'image';
    const now = Date.now();
    const taken = parseTime(head(req, 'x-taken')) ?? takenFrom(tmp, kind) ?? now;
    const added = parseTime(head(req, 'x-added')) ?? now;
    const id = h.slice(0, 16);
    const d = new Date(taken);
    const dir = join(String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'));
    mkdirSync(join(this.root, dir), { recursive: true });
    const rel = join(dir, `${id}.${ext}`);
    renameSync(tmp, join(this.root, rel));
    this.db.prepare(`INSERT INTO photos (id, hash, person, name, ext, kind, size, taken, added, lat, lon, path, shared, received)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, h, person, name, ext, kind, size, taken, added, num(head(req, 'x-lat')), num(head(req, 'x-lon')), rel, shared ? 1 : 0, now);
    return { code: 200, body: { ok: true, id, dup: false } };
  }

  // the newest "date added" this person already sent; the Shortcut asks for photos added after it
  since(person: string): string {
    const r = this.db.prepare('SELECT MAX(added) t FROM photos WHERE person = ?').get(person) as { t: number | null };
    return new Date(r.t ?? Date.now() - 30 * 86400_000).toISOString();
  }

  private sees(v: Viewer, r: Row) { return (v.local && !v.person) || r.person === v.person?.id || r.shared === 1; }
  private row(id: string): Row | undefined { return /^[0-9a-f]{16}$/.test(id) ? this.db.prepare('SELECT * FROM photos WHERE id = ?').get(id) as Row | undefined : undefined; }
  private pub = (r: Row) => ({ id: r.id, person: r.person, name: r.name, kind: r.kind, ext: r.ext, size: r.size, taken: r.taken, thumb: !!r.thumb, shared: !!r.shared });

  list(v: Viewer, before: number, limit: number, album: string) {
    const all = v.local && !v.person;
    const me = v.person?.id ?? '';
    // every branch names @me: node:sqlite refuses a named value the query does not use
    const where = album === 'family' ? '(shared = 1 AND @me = @me)' : album === 'mine' ? 'person = @me' : all ? '(@me = @me)' : '(person = @me OR shared = 1)';
    const rows = this.db.prepare(`SELECT * FROM photos WHERE trashed IS NULL AND ${where} AND taken < @before ORDER BY taken DESC, id DESC LIMIT @limit`)
      .all({ me, before, limit }) as Row[];
    return rows.map(this.pub);
  }
  onThisDay(v: Viewer) {
    const md = (() => { const d = new Date(); return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
    const year = String(new Date().getFullYear());
    const rows = this.db.prepare(`SELECT * FROM photos WHERE trashed IS NULL
      AND strftime('%m-%d', taken / 1000, 'unixepoch', 'localtime') = ? AND strftime('%Y', taken / 1000, 'unixepoch', 'localtime') < ?
      ORDER BY taken DESC LIMIT 200`).all(md, year) as Row[];
    return rows.filter(r => this.sees(v, r)).slice(0, 60).map(this.pub);
  }

  private serveFile(req: IncomingMessage, res: ServerResponse, file: string, type: string) {
    const st = statSync(file);
    const base = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=31536000, immutable' };
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    if (m && (m[1] || m[2])) {
      let start = m[1] ? Number(m[1]) : st.size - Number(m[2]);
      let end = m[1] && m[2] ? Number(m[2]) : st.size - 1;
      start = Math.max(0, start); end = Math.min(end, st.size - 1);
      if (start > end) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...base, 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${st.size}` });
      createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, { ...base, 'content-length': String(st.size) });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).pipe(res);
  }

  // ---- archive ----
  private archiveDb(): DatabaseSync | null {
    if (this.adb) return this.adb;
    if (!this.archiveRoot || !existsSync(this.archiveFile)) return null;
    try { this.adb = new Sqlite(this.archiveFile, { readOnly: true }); } catch { return null; }
    return this.adb;
  }
  private archiveStatus() {
    const a = this.archiveDb();
    if (!a) return { ready: false };
    const m = Object.fromEntries((a.prepare('SELECT k, v FROM meta').all() as { k: string; v: string }[]).map(r => [r.k, r.v]));
    const c = a.prepare('SELECT COUNT(*) n FROM items WHERE thumb = 1').get() as { n: number };
    let progress: unknown = null; try { progress = m.progress ? JSON.parse(m.progress) : null; } catch { /* keep null */ }
    return { ready: true, count: c.n, total: Number(m.total ?? 0), finished: !!m.finished && Number(m.finished) >= Number(m.started ?? 0), progress };
  }
  private archiveYears() {
    if (this.yearsCache && Date.now() - this.yearsCache.at < 60_000) return this.yearsCache.v;
    const a = this.archiveDb();
    const v = a ? a.prepare(`SELECT CAST(strftime('%Y', taken / 1000, 'unixepoch', 'localtime') AS INTEGER) year, COUNT(*) n
      FROM items WHERE thumb = 1 GROUP BY year ORDER BY year DESC`).all() : [];
    this.yearsCache = { at: Date.now(), v };
    return v;
  }
  private archiveList(year: number, before: number, limit: number) {
    const a = this.archiveDb();
    if (!a) return [];
    const from = new Date(year, 0, 1).getTime(), to = Math.min(new Date(year + 1, 0, 1).getTime(), before);
    return a.prepare(`SELECT id, kind, ext, taken FROM items WHERE thumb = 1 AND taken >= ? AND taken < ? ORDER BY taken DESC, id DESC LIMIT ?`)
      .all(from, to, limit);
  }
  private async archiveRoute(req: IncomingMessage, res: ServerResponse, p: string, url: URL, v: Viewer, send: Send): Promise<void> {
    if (!(v.admin || (v.local && !v.person))) { send(res, 403, { ok: false, error: 'הארכיון פתוח להורים בלבד' }); return; }
    if (p === '/api/photos/archive/status') { send(res, 200, { ok: true, ...this.archiveStatus() }); return; }
    if (p === '/api/photos/archive/years') { send(res, 200, { ok: true, years: this.archiveYears() }); return; }
    if (p === '/api/photos/archive') {
      const year = Number(url.searchParams.get('year'));
      if (!Number.isInteger(year) || year < 1900 || year > 3000) { send(res, 400, { ok: false, error: 'year' }); return; }
      const before = Number(url.searchParams.get('before')) || Date.now() + 86400_000;
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 60, 1), 300);
      send(res, 200, { ok: true, items: this.archiveList(year, before, limit) }); return;
    }
    const m = /^\/api\/photos\/archive\/(file|thumb)\/([0-9a-f]{16})$/.exec(p);
    const a = this.archiveDb();
    const r = m && a ? a.prepare('SELECT path, ext, thumb FROM items WHERE id = ?').get(m[2]) as { path: string; ext: string; thumb: number } | undefined : undefined;
    if (!m || !r || req.method === 'POST') { send(res, 404, { ok: false, error: 'not found' }); return; }
    if (m[1] === 'thumb') {
      const f = join(this.archiveThumbs, `${m[2]}.jpg`);
      if (r.thumb !== 1 || !existsSync(f)) { send(res, 404, { ok: false, error: 'no thumb' }); return; }
      this.serveFile(req, res, f, 'image/jpeg'); return;
    }
    const root = this.archiveRoot!;
    const file = resolve(root, r.path);
    if (!file.startsWith(root + sep)) { send(res, 404, { ok: false, error: 'not found' }); return; }
    if (!existsSync(file)) { send(res, 503, { ok: false, error: 'כונן הארכיון לא מחובר' }); return; }
    this.serveFile(req, res, file, ARCHIVE_MIME[r.ext] ?? MIME[r.ext] ?? 'application/octet-stream');
  }

  private async readBody(req: IncomingMessage, max: number): Promise<Buffer | null> {
    const parts: Buffer[] = []; let n = 0;
    for await (const c of req) { n += (c as Buffer).length; if (n > max) return null; parts.push(c as Buffer); }
    return Buffer.concat(parts);
  }
  private async json(req: IncomingMessage): Promise<Record<string, unknown>> {
    const b = await this.readBody(req, 4096);
    try { return b ? JSON.parse(b.toString('utf8') || '{}') : {}; } catch { return {}; }
  }

  // All /api/photos routes. Called before the "who are you" check, because the phone's Shortcut has no cookie, only its key.
  async handle(req: IncomingMessage, res: ServerResponse, p: string, url: URL, v: Viewer | null, send: Send, people: Person[]): Promise<boolean> {
    if (p !== '/api/photos' && !p.startsWith('/api/photos/')) return false;
    const key = head(req, 'x-klein-key');
    // ---- the Shortcut: key in a header ----
    if (key !== undefined && (p === '/api/photos/upload' || p === '/api/photos/since')) {
      const who = this.byKey(key);
      if (who === 'limited') { send(res, 429, { ok: false, error: 'יותר מדי ניסיונות' }); return true; }
      if (!who || !people.some(x => x.id === who)) { send(res, 403, { ok: false, error: 'מפתח לא מוכר' }); return true; }
      if (p === '/api/photos/since') { send(res, 200, { ok: true, since: this.since(who), ready: this.ready() }); return true; }
      if (req.method !== 'POST') { send(res, 405, { ok: false, error: 'POST only' }); return true; }
      const r = await this.receive(req, who, false);
      send(res, r.code, r.body); return true;
    }
    if (!v) { send(res, 401, { ok: false, error: 'המכשיר הזה עוד לא צורף לבית' }); return true; }
    const me = v.person?.id ?? null;

    if ((p === '/api/photos/archive' || p.startsWith('/api/photos/archive/')) && req.method !== 'POST') {
      await this.archiveRoute(req, res, p, url, v, send); return true;
    }
    if (p === '/api/photos/upload' && req.method === 'POST') {
      // from the app. The server's own screen has no person: those go straight to the family album (the old library's import).
      const r = await this.receive(req, me ?? 'family', !me || url.searchParams.get('shared') === '1');
      send(res, r.code, r.body); return true;
    }
    if (p === '/api/photos' && req.method === 'GET') {
      const before = Number(url.searchParams.get('before')) || Date.now() + 86400_000;
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 60, 1), 300);
      send(res, 200, { ok: true, items: this.list(v, before, limit, String(url.searchParams.get('album') ?? '')), me }); return true;
    }
    if (p === '/api/photos/status') { send(res, 200, { ok: true, ...this.status(me) }); return true; }
    if (p === '/api/photos/onthisday') { send(res, 200, { ok: true, items: this.onThisDay(v) }); return true; }
    if (p === '/api/photos/mykey' && req.method === 'POST') {
      if (!me) { send(res, 400, { ok: false, error: 'רק מטלפון של בן משפחה' }); return true; }
      send(res, 200, { ok: true, key: this.newKey(me) }); return true;
    }
    if (p === '/api/photos/mykey-drop' && req.method === 'POST') {
      if (me) this.dropKey(me);
      send(res, 200, { ok: true }); return true;
    }
    const m = /^\/api\/photos\/(file|thumb)\/([0-9a-f]{16})$/.exec(p);
    if (m) {
      const r = this.row(m[2]);
      if (!r || r.trashed || !this.sees(v, r)) { send(res, 404, { ok: false, error: 'not found' }); return true; }
      if (!this.ready()) { send(res, 503, { ok: false, error: 'כונן התמונות לא מחובר' }); return true; }
      const thumbFile = join(this.root, '.thumbs', `${r.id}.jpg`);
      if (m[1] === 'file' && req.method !== 'POST') { this.serveFile(req, res, join(this.root, r.path), MIME[r.ext] ?? 'application/octet-stream'); return true; }
      if (m[1] === 'thumb' && req.method === 'GET') {
        if (!r.thumb || !existsSync(thumbFile)) { send(res, 404, { ok: false, error: 'no thumb' }); return true; }
        this.serveFile(req, res, thumbFile, 'image/jpeg'); return true;
      }
      if (m[1] === 'thumb' && req.method === 'POST') {
        // a small JPEG the phone drew from the photo; first one wins
        if (r.thumb) { send(res, 200, { ok: true }); return true; }
        const b = await this.readBody(req, MAX_THUMB);
        if (!b || b.length < 100 || b[0] !== 0xff || b[1] !== 0xd8) { send(res, 400, { ok: false, error: 'bad thumb' }); return true; }
        mkdirSync(join(this.root, '.thumbs'), { recursive: true });
        writeFileSync(thumbFile, b);
        this.db.prepare('UPDATE photos SET thumb = 1 WHERE id = ?').run(r.id);
        send(res, 200, { ok: true }); return true;
      }
    }
    if ((p === '/api/photos/share' || p === '/api/photos/trash') && req.method === 'POST') {
      const b = await this.json(req);
      const r = this.row(String(b.id ?? ''));
      if (!r || !this.sees(v, r)) { send(res, 404, { ok: false, error: 'not found' }); return true; }
      if (r.person !== me && !v.admin) { send(res, 403, { ok: false, error: 'רק מי שצילם או הורה' }); return true; }
      if (p.endsWith('share')) this.db.prepare('UPDATE photos SET shared = ? WHERE id = ?').run(b.shared ? 1 : 0, r.id);
      else this.db.prepare('UPDATE photos SET trashed = ? WHERE id = ?').run(Date.now(), r.id);   // kept on the drive; only hidden
      this.log('info', `תמונות · ${p.endsWith('share') ? (b.shared ? 'שותפה לאלבום המשפחה' : 'הוצאה מאלבום המשפחה') : 'הועברה לסל'} · ${r.name}`);
      send(res, 200, { ok: true }); return true;
    }
    send(res, 404, { ok: false, error: 'not found' }); return true;
  }
}
