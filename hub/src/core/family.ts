import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { EventEmitter } from 'node:events';

// The family: who lives in the house, what each one may control, and which phones belong to whom.
// Stored locally in data/family.json (never in the repo). Emits 'change' after every edit.

export type Item = { id: string; name: string; kind: string; room: string };
export type PhoneDevice = { id: string; label: string; hash: string; created: number; lastSeen: number };
export type Perm = { rooms: string[]; items: Record<string, boolean>; sections: Record<string, boolean>; push?: Record<string, boolean> };
export type Person = {
  id: string; name: string; role: 'admin' | 'child'; birth: string; initial: string; color: string;
  perm: Perm; devices: PhoneDevice[];
};
export type Viewer = { admin: boolean; local: boolean; person: Person | null };

const SHARED = ['מטבח', 'קיר קמין', 'סלון אחורי', 'מעבר קרקע', 'מדרגות ביניים', 'מדרגות קומת חדרים', 'מדרגות מרתף'];
const SEED: { id: string; name: string; role: 'admin' | 'child'; color: string; rooms: string[] }[] = [
  { id: 'maya', name: 'מיה', role: 'admin', color: '#7C4A55', rooms: [] },
  { id: 'eyal', name: 'אייל', role: 'admin', color: '#3F5568', rooms: [] },
  { id: 'daniel', name: 'דניאל', role: 'child', color: '#4F5B45', rooms: ['דניאל כניסה', 'דניאל מקלחת', 'מקלחת ילדים'] },
  { id: 'emma', name: 'אמה', role: 'child', color: '#8A5A3C', rooms: ['חדר אמה', 'מקלחת ילדים'] },
  { id: 'kai', name: 'קאי', role: 'child', color: '#5B4B6E', rooms: ['חדר קאי', 'מקלחת ילדים'] },
];
export const COLORS = ['#7C4A55', '#3F5568', '#4F5B45', '#8A5A3C', '#5B4B6E', '#6B5A2E', '#3E5A57', '#7A2A3A'];
const SECTIONS = ['media', 'shopping'];
// Kinds of phone notifications. A parent chooses per person which kinds reach their phone (default: parents all, children none).
export const PUSH_TOPICS: Record<string, string> = { internet: 'נפילת אינטרנט', down: 'מכשיר שלא עונה', rain: 'גשם', sched: 'תזמון שלא בוצע', shop: 'קניות' };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export class Family extends EventEmitter {
  people: Person[] = [];
  private file: string;
  private catalog: () => Item[];
  private codes = new Map<string, { person: string; expires: number }>();
  private badTries: number[] = [];

  constructor(dataDir: string, catalog: () => Item[]) {
    super();
    this.file = join(dataDir, 'family.json');
    this.catalog = catalog;
    if (existsSync(this.file)) this.people = JSON.parse(readFileSync(this.file, 'utf8')).people ?? [];
    else { this.people = this.seed(); this.save(); }
  }

  private seed(): Person[] {
    const items = this.catalog();
    return SEED.map(s => {
      const own: Record<string, boolean> = {};
      // each child starts with their own "all off" moment
      if (s.role === 'child') for (const it of items) if (it.kind === 'scene' && it.name.trim() === `כיבוי ${s.name}`) own[it.id] = true;
      // ...and what belongs to the children's floor but sits in another controller room: their own AC, the family AC, the kids' boiler
      if (s.role === 'child') for (const it of items) if ([`מזגן ${s.name}`, 'מזגן משפחה', 'דוד שמש ילדים'].includes(it.name.trim())) own[it.id] = true;
      return { id: s.id, name: s.name, role: s.role, birth: '', initial: s.name[0], color: s.color,
        perm: { rooms: s.role === 'child' ? [...s.rooms, ...SHARED] : [], items: own, sections: { media: false, shopping: false } }, devices: [] };
    });
  }

  private save(): void {
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify({ version: 1, people: this.people }, null, 2));
    renameSync(tmp, this.file);
    this.emit('change');
  }

  get(id: string): Person | undefined { return this.people.find(p => p.id === id); }

  // ---- permissions ----
  can(p: Person | null, admin: boolean, it: { id: string; kind: string; room?: string }): boolean {
    if (admin) return true;
    if (!p) return false;
    const o = p.perm.items[it.id];
    if (o !== undefined) return o;
    if (it.kind === 'scene' || it.kind === 'boiler') return false;      // only when granted one by one
    return !!it.room && p.perm.rooms.includes(it.room);
  }
  section(p: Person | null, admin: boolean, name: string): boolean { return admin || !!p?.perm.sections[name]; }

  wants(p: Person, topic: string): boolean { return p.perm.push?.[topic] ?? p.role === 'admin'; }
  pushTopics(p: Person | null): string[] { return p ? Object.keys(PUSH_TOPICS).filter(t => this.wants(p, t)) : []; }
  setPush(id: string, topic: string, allow: boolean): void {
    if (!(topic in PUSH_TOPICS)) throw new Error('סוג התראה לא קיים');
    (this.must(id).perm.push ??= {})[topic] = allow;
    this.save();
  }

  setRoom(id: string, room: string, allow: boolean): void {
    const p = this.must(id);
    p.perm.rooms = p.perm.rooms.filter(r => r !== room);
    if (allow) p.perm.rooms.push(room);
    for (const it of this.catalog()) if (it.room === room) delete p.perm.items[it.id];   // the room switch resets its items
    this.save();
  }
  setItem(id: string, item: string, allow: boolean): void {
    const p = this.must(id);
    const it = this.catalog().find(x => x.id === item);
    if (!it) throw new Error('פריט לא קיים');
    delete p.perm.items[item];
    if (this.can(p, false, it) !== allow) p.perm.items[item] = allow;   // keep only real exceptions
    this.save();
  }
  setSection(id: string, name: string, allow: boolean): void {
    if (!SECTIONS.includes(name)) throw new Error('אזור לא קיים');
    this.must(id).perm.sections[name] = allow;
    this.save();
  }

  // ---- profiles ----
  upsert(b: { id?: string; name?: string; role?: string; birth?: string; initial?: string; color?: string }): Person {
    const name = String(b.name ?? '').trim().slice(0, 30);
    const role = b.role === 'admin' ? 'admin' : 'child';
    const birth = /^\d{4}-\d{2}-\d{2}$/.test(String(b.birth ?? '')) ? String(b.birth) : '';
    const color = /^#[0-9a-fA-F]{6}$/.test(String(b.color ?? '')) ? String(b.color) : COLORS[this.people.length % COLORS.length];
    let p = b.id ? this.get(b.id) : undefined;
    if (!p) {
      if (!name) throw new Error('חסר שם');
      p = { id: 'p' + randomBytes(4).toString('hex'), name, role, birth, initial: name[0], color,
        perm: { rooms: role === 'child' ? [...SHARED] : [], items: {}, sections: { media: false, shopping: false } }, devices: [] };
      this.people.push(p);
    } else {
      if (p.role === 'admin' && role !== 'admin' && this.people.filter(x => x.role === 'admin').length <= 1) throw new Error('חייב להישאר לפחות הורה אחד');
      if (name) p.name = name;
      p.role = role; p.birth = birth; p.color = color;
    }
    p.initial = (String(b.initial ?? '').trim() || p.name)[0];
    this.save();
    return p;
  }
  remove(id: string): void {
    const p = this.must(id);
    if (p.role === 'admin' && this.people.filter(x => x.role === 'admin').length <= 1) throw new Error('חייב להישאר לפחות הורה אחד');
    this.people = this.people.filter(x => x.id !== id);
    this.save();
  }
  private must(id: string): Person { const p = this.get(id); if (!p) throw new Error('בן משפחה לא קיים'); return p; }

  // ---- phones ----
  // A short one-time code the parent reads out; the phone trades it for a long private key kept in a cookie.
  pairCode(id: string): { code: string; expires: number } {
    this.must(id);
    for (const [c, v] of this.codes) if (v.person === id || v.expires < Date.now()) this.codes.delete(c);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expires = Date.now() + 10 * 60_000;
    this.codes.set(code, { person: id, expires });
    return { code, expires };
  }
  redeem(code: string, label: string): { token: string; person: Person } | null {
    const now = Date.now();
    this.badTries = this.badTries.filter(t => now - t < 10 * 60_000);
    if (this.badTries.length >= 8) throw new Error('יותר מדי ניסיונות. נסו שוב בעוד כמה דקות');
    const c = this.codes.get(code);
    const p = c && c.expires > now ? this.get(c.person) : undefined;
    if (!p) { this.badTries.push(now); return null; }
    this.codes.delete(code);
    const token = randomBytes(32).toString('hex');
    p.devices.push({ id: 'd' + randomBytes(4).toString('hex'), label: label.trim().slice(0, 40) || 'נייד', hash: sha(token), created: now, lastSeen: now });
    this.save();
    return { token, person: p };
  }
  byToken(token: string | undefined): Person | null {
    if (!token) return null;
    const h = sha(token);
    for (const p of this.people) {
      const d = p.devices.find(x => x.hash === h);
      if (d) { if (Date.now() - d.lastSeen > 3_600_000) { d.lastSeen = Date.now(); try { writeFileSync(this.file, JSON.stringify({ version: 1, people: this.people }, null, 2)); } catch { /* next save */ } } return p; }
    }
    return null;
  }
  unpair(id: string, device: string): void {
    const p = this.must(id);
    p.devices = p.devices.filter(d => d.id !== device);
    this.save();
  }

  // What the admin screen needs. Never includes the phones' keys.
  admin(): unknown {
    const items = this.catalog();
    const rooms: { name: string; items: Item[] }[] = [];
    for (const it of items) { let r = rooms.find(x => x.name === it.room); if (!r) rooms.push(r = { name: it.room, items: [] }); r.items.push(it); }
    return {
      colors: COLORS, rooms, topics: PUSH_TOPICS,
      people: this.people.map(p => ({
        id: p.id, name: p.name, role: p.role, birth: p.birth, initial: p.initial, color: p.color,
        rooms: p.perm.rooms, sections: p.perm.sections, push: this.pushTopics(p),
        allowed: p.role === 'admin' ? null : items.filter(it => this.can(p, false, it)).map(it => it.id),
        devices: p.devices.map(d => ({ id: d.id, label: d.label, created: d.created, lastSeen: d.lastSeen })),
      })),
    };
  }
  publicPerson(p: Person | null): unknown { return p && { id: p.id, name: p.name, role: p.role, initial: p.initial, color: p.color }; }
}
