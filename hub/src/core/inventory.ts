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
  updated: number;
};
export const CATEGORIES = ['רשת', 'בית חכם', 'מדיה', 'מחשוב', 'אחר'];
const FIELDS = ['name', 'category', 'location', 'vendor', 'model', 'serial', 'ip', 'mac', 'adminUrl', 'notes'] as const;
const clean = (v: unknown, max = 200) => String(v ?? '').trim().slice(0, max);

export class Inventory {
  items: Asset[] = [];
  private file: string;
  private secretsPath: string;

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
    for (const f of FIELDS) if (b[f] !== undefined) a[f] = clean(b[f], f === 'notes' ? 2000 : 200);
    if (!a.name) throw new Error('חסר שם');
    if (!CATEGORIES.includes(a.category)) a.category = 'אחר';
    if (a.adminUrl && !/^https?:\/\//i.test(a.adminUrl)) a.adminUrl = 'http://' + a.adminUrl;
    a.updated = Date.now();
    this.save();
    return a;
  }
  remove(id: string): void {
    const a = this.items.find(x => x.id === id);
    if (!a) throw new Error('פריט לא קיים');
    if (a.device) throw new Error('המכשיר הזה מנוטר על ידי המערכת ואי אפשר למחוק אותו מכאן');
    this.items = this.items.filter(x => x.id !== id);
    this.save();
    this.setAccess(id, '');
  }

  // Access details (user names, passwords, Wi-Fi keys). Local file, hub PC only.
  getAccess(id: string): string { return String(this.secrets().assets?.[id] ?? ''); }
  setAccess(id: string, text: string): void {
    const s = this.secrets();
    s.assets = s.assets ?? {};
    if (text.trim()) s.assets[id] = text.slice(0, 2000); else delete s.assets[id];
    writeFileSync(this.secretsPath, JSON.stringify(s, null, 2));
  }
}
