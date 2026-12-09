import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { Entity, LogLevel } from '../types.ts';

// History, event log and the list of hosts ever seen on the network. One file: data/home.db
export class Db {
  db: DatabaseSync;

  constructor(dataDir: string) {
    this.db = new DatabaseSync(join(dataDir, 'home.db'));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS history (ts INTEGER NOT NULL, entity TEXT NOT NULL, online INTEGER NOT NULL, state TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS history_entity_ts ON history(entity, ts);
      CREATE TABLE IF NOT EXISTS log (ts INTEGER NOT NULL, level TEXT NOT NULL, source TEXT NOT NULL, msg TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS log_ts ON log(ts);
      CREATE TABLE IF NOT EXISTS hosts (mac TEXT PRIMARY KEY, ip TEXT, first_seen INTEGER, last_seen INTEGER, known INTEGER DEFAULT 0, label TEXT);
    `);
  }

  addHistory(e: Entity): void {
    if ((e.state as { unknown?: boolean }).unknown) return;   // not read yet: no history row, or every restart would look like an off/on
    this.db.prepare('INSERT INTO history (ts, entity, online, state) VALUES (?, ?, ?, ?)').run(e.changed, e.id, e.online ? 1 : 0, JSON.stringify(e.state));
  }

  history(entity: string, limit = 200): unknown[] {
    return this.db.prepare('SELECT ts, online, state FROM history WHERE entity = ? ORDER BY ts DESC LIMIT ?').all(entity, limit)
      .map((r: any) => ({ ts: r.ts, online: !!r.online, state: JSON.parse(r.state) }));
  }

  addLog(level: LogLevel, source: string, msg: string): { ts: number; level: LogLevel; source: string; msg: string } {
    const row = { ts: Date.now(), level, source, msg };
    this.db.prepare('INSERT INTO log (ts, level, source, msg) VALUES (?, ?, ?, ?)').run(row.ts, level, source, msg);
    return row;
  }

  logs(limit = 200): unknown[] {
    return this.db.prepare('SELECT ts, level, source, msg FROM log ORDER BY ts DESC LIMIT ?').all(limit);
  }

  hostCount(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM hosts').get() as any).n;
  }

  // When the network inventory started (first host ever recorded), or null.
  hostsSince(): number | null {
    return (this.db.prepare('SELECT MIN(first_seen) AS t FROM hosts').get() as any).t ?? null;
  }

  // Returns true when this MAC was never seen before.
  seenHost(mac: string, ip: string, known: boolean): boolean {
    const now = Date.now();
    const row = this.db.prepare('SELECT mac FROM hosts WHERE mac = ?').get(mac);
    if (row) {
      this.db.prepare('UPDATE hosts SET ip = ?, last_seen = ? WHERE mac = ?').run(ip, now, mac);
      return false;
    }
    this.db.prepare('INSERT INTO hosts (mac, ip, first_seen, last_seen, known) VALUES (?, ?, ?, ?, ?)').run(mac, ip, now, now, known ? 1 : 0);
    return true;
  }

  hosts(): unknown[] {
    return this.db.prepare('SELECT mac, ip, first_seen, last_seen, known, label FROM hosts ORDER BY last_seen DESC').all();
  }
}
