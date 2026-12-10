import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// What the family calls things, edited by a parent from the app (data/labels.json, local only).
// The system keeps every original name inside (spaces, permissions, schedules and links match by it);
// a label changes only what people see.
type Data = { names: Record<string, string>; notes: Record<string, string>; moments: Record<string, string>; texts: Record<string, string> };
const LIMIT = { name: 40, note: 80, text: 200 };
const clean = (s: unknown, max: number) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

export class Labels {
  private file: string;
  private d: Data = { names: {}, notes: {}, moments: {}, texts: {} };

  constructor(dataDir: string) {
    this.file = join(dataDir, 'labels.json');
    if (existsSync(this.file)) {
      try { this.d = { ...this.d, ...JSON.parse(readFileSync(this.file, 'utf8')) }; } catch { /* a broken file never stops the hub */ }
    }
  }

  private save() {
    writeFileSync(this.file + '.tmp', JSON.stringify({ version: 1, ...this.d }, null, 2));
    renameSync(this.file + '.tmp', this.file);
  }

  name(id: string, orig: string): string { return this.d.names[id] ?? orig; }
  note(id: string): string | undefined { return this.d.notes[id]; }
  moment(orig: string): string { return this.d.moments[orig] ?? orig; }
  texts() { return this.d.texts; }

  /** An entity as people should see it. */
  present<T extends { id: string; name: string }>(e: T): T & { note?: string; orig?: string } {
    const name = this.d.names[e.id], note = this.d.notes[e.id];
    return name === undefined && note === undefined ? e : { ...e, name: name ?? e.name, ...(name !== undefined ? { orig: e.name } : {}), ...(note ? { note } : {}) };
  }

  /** op: name | note | moment | text. An empty value goes back to the original. Returns what changed, for the log. */
  edit(op: string, b: Record<string, unknown>): { id?: string; what: string } {
    const set = (map: Record<string, string>, key: string, val: string, orig?: string) => {
      if (!key) throw new Error('חסר מה לשנות');
      if (!val || val === orig) delete map[key]; else map[key] = val;
    };
    let out: { id?: string; what: string };
    switch (op) {
      case 'name': { const id = clean(b.id, 120); set(this.d.names, id, clean(b.name, LIMIT.name), clean(b.orig, 200)); out = { id, what: `שם: ${clean(b.name, LIMIT.name) || 'חזרה לשם המקורי'}` }; break; }
      case 'note': { const id = clean(b.id, 120); set(this.d.notes, id, clean(b.note, LIMIT.note)); out = { id, what: `הערה: ${clean(b.note, LIMIT.note) || 'נמחקה'}` }; break; }
      case 'moment': { const from = clean(b.from, 200); set(this.d.moments, from, clean(b.to, LIMIT.name), from); out = { what: `רגע: ${from} ← ${clean(b.to, LIMIT.name) || 'חזרה לשם המקורי'}` }; break; }
      case 'text': { const from = clean(b.from, LIMIT.text); set(this.d.texts, from, clean(b.to, LIMIT.text), from); out = { what: `טקסט: ${from} ← ${clean(b.to, LIMIT.text) || 'חזרה למקור'}` }; break; }
      default: throw new Error('פעולה לא מוכרת');
    }
    this.save();
    return out;
  }
}
