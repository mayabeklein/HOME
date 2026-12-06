import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

// The house's equipment register: every box, cable-end and program we own, in one place.
// This is the official record (data/inventory.json, local only). Access details such as passwords are kept
// apart, in config/secrets.local.json, and are shown only on the hub PC itself.

export type Asset = {
  id: string; name: string; category: string; location: string;
  vendor: string; model: string; serial: string; ip: string; mac: string; adminUrl: string;
  notes: string; device: string;      // device = id of the live-monitored device in home.json, when there is one
  watch?: boolean;                    // an item added from the screen that the hub also checks is answering
  updated: number;
};
export const CATEGORIES = ['רשת', 'בית חכם', 'מדיה', 'מחשוב', 'אחר'];
const FIELDS = ['name', 'category', 'location', 'vendor', 'model', 'serial', 'ip', 'mac', 'adminUrl', 'notes'] as const;
const clean = (v: unknown, max = 200) => String(v ?? '').trim().slice(0, max);
const IP = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;

export class Inventory {
  items: Asset[] = [];
  private file: string;
  private secretsPath: string;
  private restart = false;

  constructor(dataDir: string, secretsPath: string, seed: { id: string; name: string; ip: string; group: string }[]) {
    this.file = join(dataDir, 'inventory.json');
    this.secretsPath = secretsPath;
    if (existsSync(this.file)) this.items = JSON.parse(readFileSync(this.file, 'utf8')).items ?? [];
    // every monitored device always has a record
    const cat: Record<string, string> = { net: 'רשת', smart: 'בית חכם', media: 'מדיה' };
    let added = false;
    for (const d of seed) {
      if (this.items.some(a => a.device === d.id)) continue;
      this.items.push({ id: d.id, name: d.name, category: cat[d.group] ?? 'אחר', location: '', vendor: '', model: '', serial: '', ip: d.ip, mac: '', adminUrl: '', notes: '', device: d.id, updated: Date.now() });
      added = true;
    }
    if (added) this.save();
  }

  private save(): void {
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify({ version: 1, items: this.items }, null, 2));
    renameSync(tmp, this.file);
  }
  private secrets(): Record<string, any> { return existsSync(this.secretsPath) ? JSON.parse(readFileSync(this.secretsPath, 'utf8')) : {}; }

  list(): unknown[] {
    const has = this.secrets().assets ?? {};
    return this.items.map(a => ({ ...a, hasAccess: !!has[a.id] }));
  }
  upsert(b: Record<string, unknown>): Asset {
    let a = b.id ? this.items.find(x => x.id === b.id) : undefined;
    if (!a) {
      if (!clean(b.name)) throw new Error('חסר שם');
      a = { id: 'a' + randomBytes(4).toString('hex'), name: '', category: 'אחר', location: '', vendor: '', model: '', serial: '', ip: '', mac: '', adminUrl: '', notes: '', device: '', updated: 0 };
      this.items.push(a);
    }
    const key = () => JSON.stringify([a!.name, a!.ip, !!a!.watch, a!.adminUrl]);
    const before = key(), wasWatched = !!a.watch;
    for (const f of FIELDS) if (b[f] !== undefined) a[f] = clean(b[f], f === 'notes' ? 2000 : 200);
    if (b.watch !== undefined && !a.device) a.watch = b.watch === true || b.watch === 'true';
    if (!a.name) throw new Error('חסר שם');
    if (!CATEGORIES.includes(a.category)) a.category = 'אחר';
    if (a.adminUrl && !/^https?:\/\//i.test(a.adminUrl)) a.adminUrl = 'http://' + a.adminUrl;
    const live = !!a.device || !!a.watch;
    if (live && !IP.test(a.ip)) {
      if (!a.updated) this.items = this.items.filter(x => x !== a); else this.items = JSON.parse(readFileSync(this.file, 'utf8')).items;   // nothing half-saved stays in memory
      throw new Error('למעקב חי צריך כתובת IP תקינה');
    }
    if ((live || wasWatched) && before !== key()) this.restart = true;
    a.updated = Date.now();
    this.save();
    return a;
  }
  remove(id: string): void {
    const a = this.items.find(x => x.id === id);
    if (!a) throw new Error('פריט לא קיים');
    if (a.device) throw new Error('המכשיר הזה מנוטר על ידי המערכת ואי אפשר למחוק אותו מכאן');
    if (a.watch) this.restart = true;
    this.items = this.items.filter(x => x.id !== id);
    this.save();
    this.setAccess(id, '');
  }

  // The register is the official record: the name and address written here are what the hub monitors with,
  // and items marked "watch" are monitored too. Called once at start, on the list read from home.json.
  overlay<D extends { id: string; name: string; type: string; ip: string; port: number; group: string }>(devices: D[]): void {
    const group: Record<string, string> = { 'רשת': 'net', 'בית חכם': 'smart', 'מדיה': 'media' };
    for (const d of devices) {
      const a = this.items.find(x => x.device === d.id);
      if (a) { d.name = a.name || d.name; if (IP.test(a.ip)) d.ip = a.ip; }
    }
    for (const a of this.items) {
      if (!a.watch || a.device || !IP.test(a.ip)) continue;
      const port = Number(/^https?:\/\/[^/:]+:(\d+)/i.exec(a.adminUrl)?.[1] ?? (a.adminUrl.startsWith('https') ? 443 : 80));
      devices.push({ id: a.id, name: a.name, type: 'host', ip: a.ip, port, group: group[a.category] ?? 'other' } as D);
    }
  }
  // The router hands out addresses and sometimes changes them. A device's MAC never changes, so when a
  // registered device shows up at a new address the register follows it. Returns what moved.
  follow(hosts: { ip: string; mac: string }[]): string[] {
    const norm = (m: string) => m.toLowerCase().replace(/[^0-9a-f]/g, '');
    const at = new Map(hosts.map(h => [norm(h.mac), h.ip]));
    const moved: string[] = [];
    for (const a of this.items) {
      const ip = a.mac && norm(a.mac).length === 12 ? at.get(norm(a.mac)) : undefined;
      if (!ip || ip === a.ip) continue;
      moved.push(`${a.name}: ${a.ip || '–'} ← ${ip}`);
      a.ip = ip; a.updated = Date.now();
      if (a.adminUrl) a.adminUrl = a.adminUrl.replace(new RegExp('://[0-9]+[.][0-9]+[.][0-9]+[.][0-9]+'), '://' + ip);
      if (a.device || a.watch) this.restart = true;
    }
    if (moved.length) this.save();
    return moved;
  }
  // true once after a change that the running monitors only pick up on a fresh start
  takeRestart(): boolean { const r = this.restart; this.restart = false; return r; }

  // Access details (user names, passwords, Wi-Fi keys). Local file, hub PC only.
  getAccess(id: string): string { return String(this.secrets().assets?.[id] ?? ''); }
  setAccess(id: string, text: string): void {
    const s = this.secrets();
    s.assets = s.assets ?? {};
    if (text.trim()) s.assets[id] = text.slice(0, 2000); else delete s.assets[id];
    writeFileSync(this.secretsPath, JSON.stringify(s, null, 2));
  }
}
