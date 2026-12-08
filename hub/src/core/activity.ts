import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import type { Db } from './db.ts';
import type { Person } from './family.ts';

// What the parents can see about how each family member uses the house app:
// when a phone is connected, what was operated from it, what was refused, whether the phone is at home,
// and - only when a phone is set up to send them - battery and place reports.
// Everything stays on the hub PC: rows in data/home.db, settings in data/watch.json (never in the repo).

export type Kind = 'open' | 'command' | 'blocked' | 'report';
export type Report = { ts: number; battery?: number; charging?: boolean; lat?: number; lon?: number; acc?: number; wifi?: string; note?: string };
type Watch = { mac?: string; quiet?: { from: string; to: string } | null; keyHash?: string; last?: Report };

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const HOME_WINDOW = 12 * 60_000;      // the network is scanned every 5 minutes
const KEEP_DAYS = 90;

export class Activity {
  private file: string;
  private watch: Record<string, Watch> = {};
  private lastOpen = new Map<string, number>();
  private lastQuiet = new Map<string, number>();
  private badKeys: number[] = [];
  private db: Db;
  private deps: { online: (person: string) => number; warn: (msg: string) => void };

  constructor(dataDir: string, db: Db, deps: { online: (person: string) => number; warn: (msg: string) => void }) {
    this.db = db; this.deps = deps;
    this.file = join(dataDir, 'watch.json');
    if (existsSync(this.file)) { try { this.watch = JSON.parse(readFileSync(this.file, 'utf8')).people ?? {}; } catch { this.watch = {}; } }
    db.db.exec(`
      CREATE TABLE IF NOT EXISTS activity (ts INTEGER NOT NULL, person TEXT NOT NULL, kind TEXT NOT NULL, entity TEXT, detail TEXT);
      CREATE INDEX IF NOT EXISTS activity_person_ts ON activity(person, ts);
    `);
    db.db.prepare('DELETE FROM activity WHERE ts < ?').run(Date.now() - KEEP_DAYS * 86_400_000);
  }

  private save(): void {
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify({ version: 1, people: this.watch }, null, 2));
    renameSync(tmp, this.file);
  }
  private w(id: string): Watch { return (this.watch[id] ??= {}); }

  // ---- recording ----
  record(p: Person, kind: Kind, entity = '', detail = ''): void {
    const now = Date.now();
    if (kind === 'open') {                         // one "opened the app" row per 10 minutes is enough
      if (now - (this.lastOpen.get(p.id) ?? 0) < 10 * 60_000) return;
      this.lastOpen.set(p.id, now);
    }
    this.db.db.prepare('INSERT INTO activity (ts, person, kind, entity, detail) VALUES (?, ?, ?, ?, ?)').run(now, p.id, kind, entity, detail.slice(0, 300));
    if (kind !== 'report' && p.role === 'child' && this.inQuiet(p.id, new Date(now)) && now - (this.lastQuiet.get(p.id) ?? 0) > 30 * 60_000) {
      this.lastQuiet.set(p.id, now);
      this.deps.warn(`${p.name} · שימוש באפליקציה בשעות השקט (${new Date(now).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })})`);
    }
  }
  private inQuiet(id: string, d: Date): boolean {
    const q = this.watch[id]?.quiet;
    if (!q) return false;
    const m = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
    const now = d.getHours() * 60 + d.getMinutes(), a = m(q.from), b = m(q.to);
    return a <= b ? now >= a && now < b : now >= a || now < b;       // a window may cross midnight
  }

  // ---- settings (parents) ----
  set(id: string, b: { mac?: unknown; quietFrom?: unknown; quietTo?: unknown }): void {
    const w = this.w(id);
    if (b.mac !== undefined) {
      const mac = String(b.mac).toLowerCase();
      if (mac && !/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(mac)) throw new Error('כתובת מכשיר לא תקינה');
      if (mac) w.mac = mac; else delete w.mac;
    }
    if (b.quietFrom !== undefined || b.quietTo !== undefined) {
      const from = String(b.quietFrom ?? ''), to = String(b.quietTo ?? '');
      if (!from && !to) w.quiet = null;
      else if (HHMM.test(from) && HHMM.test(to) && from !== to) w.quiet = { from, to };
      else throw new Error('שעות השקט לא תקינות');
    }
    this.save();
  }
  // A private key the phone's own automation sends with each report. Shown once; only its hash is kept.
  newKey(id: string): string {
    const key = randomBytes(18).toString('hex');
    this.w(id).keyHash = sha(key);
    this.save();
    return key;
  }
  dropKey(id: string): void { const w = this.w(id); delete w.keyHash; delete w.last; this.save(); }
  forget(id: string): void { delete this.watch[id]; this.save(); this.db.db.prepare('DELETE FROM activity WHERE person = ?').run(id); }

  // ---- reports from a phone (battery, place) ----
  report(key: string, b: Record<string, unknown>, people: Person[]): { ok: boolean; error?: string } {
    const now = Date.now();
    this.badKeys = this.badKeys.filter(t => now - t < 10 * 60_000);
    if (this.badKeys.length >= 20) return { ok: false, error: 'too many attempts' };
    const h = /^[0-9a-f]{36}$/.test(key) ? sha(key) : '';
    const p = h ? people.find(x => this.watch[x.id]?.keyHash === h) : undefined;
    if (!p) { this.badKeys.push(now); return { ok: false, error: 'unknown key' }; }
    const num = (v: unknown, lo: number, hi: number) => { const n = Number(v); return v !== undefined && v !== '' && Number.isFinite(n) && n >= lo && n <= hi ? n : undefined; };
    const bat = num(b.battery, 0, 100);
    const r: Report = { ts: now, battery: bat === undefined ? undefined : Math.round(bat), lat: num(b.lat, -90, 90), lon: num(b.lon, -180, 180), acc: num(b.acc, 0, 100000) };
    if (b.charging !== undefined) r.charging = b.charging === true || /^(1|true|yes|כן)$/i.test(String(b.charging));
    if (b.wifi) r.wifi = String(b.wifi).slice(0, 40);
    if (b.note) r.note = String(b.note).slice(0, 60);
    if (r.lat === undefined || r.lon === undefined) { delete r.lat; delete r.lon; delete r.acc; }
    const w = this.w(p.id);
    w.last = { ...w.last, ...JSON.parse(JSON.stringify(r)) };      // a battery-only report keeps the last known place
    this.save();
    this.record(p, 'report', '', JSON.stringify(r));
    return { ok: true };
  }

  // ---- what the admin screen shows ----
  private home(id: string): { set: boolean; home: boolean; seen: number | null } {
    const mac = this.watch[id]?.mac;
    if (!mac) return { set: false, home: false, seen: null };
    const row = this.db.db.prepare('SELECT last_seen FROM hosts WHERE mac = ?').get(mac) as { last_seen: number } | undefined;
    const seen = row?.last_seen ?? null;
    return { set: true, home: seen !== null && Date.now() - seen < HOME_WINDOW, seen };
  }
  brief(p: Person): unknown {
    const w = this.watch[p.id] ?? {};
    const h = this.home(p.id);
    return { online: this.deps.online(p.id) > 0, home: h.set ? h.home : null, battery: w.last?.battery ?? null, charging: w.last?.charging ?? null, reportAt: w.last?.ts ?? null };
  }
  detail(p: Person): unknown {
    const w = this.watch[p.id] ?? {};
    const week = Date.now() - 7 * 86_400_000;
    const q = (sql: string, ...a: (string | number)[]) => this.db.db.prepare(sql).all(...a) as Record<string, unknown>[];
    const recent = q(`SELECT ts, kind, entity, detail FROM activity WHERE person = ? AND kind != 'report' ORDER BY ts DESC LIMIT 40`, p.id);
    const hours = new Array(24).fill(0);
    for (const r of q(`SELECT ts FROM activity WHERE person = ? AND kind IN ('open','command') AND ts > ?`, p.id, week)) hours[new Date(Number(r.ts)).getHours()]++;
    const top = q(`SELECT detail AS name, COUNT(*) AS n FROM activity WHERE person = ? AND kind = 'command' AND ts > ? GROUP BY entity ORDER BY n DESC LIMIT 5`, p.id, week)
      .map(r => ({ name: String(r.name).split(' · ')[0], n: Number(r.n) }));
    const count = (kind: string) => Number(q('SELECT COUNT(*) AS n FROM activity WHERE person = ? AND kind = ? AND ts > ?', p.id, kind, week)[0].n);
    const places = q(`SELECT ts, detail FROM activity WHERE person = ? AND kind = 'report' ORDER BY ts DESC LIMIT 30`, p.id)
      .map(r => { try { return { ...JSON.parse(String(r.detail)), ts: Number(r.ts) } as Report; } catch { return null; } }).filter(Boolean).slice(0, 10);
    return {
      ...(this.brief(p) as object), presence: this.home(p.id), mac: w.mac ?? '', quiet: w.quiet ?? null, hasKey: !!w.keyHash, last: w.last ?? null,
      week: { commands: count('command'), opens: count('open'), blocked: count('blocked') }, hours, top, recent, reports: places,
    };
  }
  // What a family member is told about their own phone - nothing is watched silently.
  told(p: Person): { activity: true; presence: boolean; reports: boolean } {
    const w = this.watch[p.id] ?? {};
    return { activity: true, presence: !!w.mac, reports: !!w.keyHash };
  }
}
