import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { Family, Viewer } from './family.ts';
import { fetchChain, DEFAULT_CHAINS, CHAIN_SITES, type Chain } from './prices.ts';

// The family shopping: one shared list, the products we buy, how fast we use them, what every chain charges,
// and what we actually paid. Everything lives here on the hub (data/home.db + data/shopping.json).
// The server compares, suggests and prepares. A person logs in to the chain's site and pays. Never the server.
// Plan: docs/plan/shopping.md

type Send = (res: ServerResponse, code: number, body: unknown) => void;
type Log = (level: 'info' | 'warn', msg: string) => void;
type Settings = { budget: number; split: number; chains: Chain[]; lastFetch: number; shabbatWeek: string; reminded: string };

const DAY = 86_400_000;
const clean = (s: unknown, max = 60) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const num = (s: unknown) => { const n = parseFloat(String(s ?? '').replace(',', '.')); return Number.isFinite(n) && n > 0 ? n : 1; };
const words = (s: string) => s.replace(/["'׳״%.,()\-]/g, ' ').split(/\s+/).filter(w => w.length > 1);

export class Shopping {
  private db: DatabaseSync;
  private file: string;
  private s: Settings;
  private fetching = false;
  private family: Family;
  private log: Log;
  private alert: (title: string, body: string) => void;

  constructor(dataDir: string, db: DatabaseSync, family: Family, log: Log, alert: (title: string, body: string) => void = () => {}) {
    this.db = db; this.family = family; this.log = log; this.alert = alert;
    this.file = join(dataDir, 'shopping.json');
    const saved = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {};
    this.s = { budget: 0, split: 60, lastFetch: 0, shabbatWeek: '', reminded: '', ...saved, chains: saved.chains ?? DEFAULT_CHAINS };
    db.exec(`
      CREATE TABLE IF NOT EXISTS shop_catalog (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, code TEXT, grp TEXT DEFAULT '',
        shabbat INTEGER DEFAULT 0, shabbat_qty TEXT DEFAULT '', stock TEXT DEFAULT '', auto INTEGER DEFAULT 1, created INTEGER);
      CREATE TABLE IF NOT EXISTS shop_list (id INTEGER PRIMARY KEY, cat INTEGER NOT NULL, qty TEXT DEFAULT '', note TEXT DEFAULT '',
        who TEXT DEFAULT '', status TEXT NOT NULL, source TEXT DEFAULT '', added INTEGER, done INTEGER);
      CREATE INDEX IF NOT EXISTS shop_list_status ON shop_list(status);
      CREATE TABLE IF NOT EXISTS shop_buys (ts INTEGER NOT NULL, cat INTEGER NOT NULL, qty REAL, price REAL, chain TEXT);
      CREATE INDEX IF NOT EXISTS shop_buys_cat ON shop_buys(cat, ts);
      CREATE TABLE IF NOT EXISTS shop_prices (chain TEXT NOT NULL, code TEXT NOT NULL, name TEXT, maker TEXT, price REAL, unit_price REAL, unit TEXT, qty TEXT,
        weighted INTEGER, ts INTEGER, PRIMARY KEY (chain, code));
      CREATE TABLE IF NOT EXISTS shop_price_hist (chain TEXT NOT NULL, code TEXT NOT NULL, day TEXT NOT NULL, price REAL, PRIMARY KEY (chain, code, day));
      CREATE TABLE IF NOT EXISTS shop_orders (id INTEGER PRIMARY KEY, ts INTEGER, chain TEXT, estimate REAL, lines TEXT, status TEXT, total REAL, note TEXT, who TEXT, done INTEGER);
    `);
  }

  private save(): void {
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify(this.s, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  // ---------- catalog and list ----------
  private catId(name: string): number {
    const row = this.db.prepare('SELECT id FROM shop_catalog WHERE name = ?').get(name) as { id: number } | undefined;
    if (row) return row.id;
    return Number(this.db.prepare('INSERT INTO shop_catalog (name, created) VALUES (?, ?)').run(name, Date.now()).lastInsertRowid);
  }
  private onList(cat: number): boolean {
    return !!this.db.prepare("SELECT 1 FROM shop_list WHERE cat = ? AND status IN ('open','request')").get(cat);
  }
  add(name: string, o: { qty?: string; note?: string; who?: string; request?: boolean; source?: string } = {}): number | null {
    name = clean(name); if (!name) throw new Error('חסר שם מוצר');
    const cat = this.catId(name);
    if (this.onList(cat)) return null;
    return Number(this.db.prepare('INSERT INTO shop_list (cat, qty, note, who, status, source, added) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(cat, clean(o.qty, 20), clean(o.note, 80), o.who ?? '', o.request ? 'request' : 'open', o.source ?? '', Date.now()).lastInsertRowid);
  }
  private bought(id: number, chain = '', price: number | null = null): void {
    const r = this.db.prepare('SELECT cat, qty FROM shop_list WHERE id = ?').get(id) as { cat: number; qty: string } | undefined;
    if (!r) return;
    this.db.prepare("UPDATE shop_list SET status = 'bought', done = ? WHERE id = ?").run(Date.now(), id);
    this.db.prepare('INSERT INTO shop_buys (ts, cat, qty, price, chain) VALUES (?, ?, ?, ?, ?)').run(Date.now(), r.cat, num(r.qty), price, chain);
    this.db.prepare("UPDATE shop_catalog SET stock = 'ok' WHERE id = ?").run(r.cat);
  }
  list(): any[] {
    return this.db.prepare(`SELECT l.id, l.cat, c.name, l.qty, l.note, l.who, l.status, l.source, l.added, c.code, c.grp
      FROM shop_list l JOIN shop_catalog c ON c.id = l.cat WHERE l.status IN ('open','request') ORDER BY c.grp, c.name`).all();
  }
  catalog(): any[] {
    const rows = this.db.prepare('SELECT id, name, code, grp, shabbat, shabbat_qty, stock, auto FROM shop_catalog ORDER BY name').all() as any[];
    for (const r of rows) { const k = this.rhythm(r.id); r.every = k.every; r.due = k.due; r.buys = k.buys; r.last = k.last; }
    return rows;
  }

  // ---------- consumption rhythm ----------
  // From at least 3 purchases: the median days between them. "Due" = that many days have passed since the last one.
  private rhythm(cat: number): { every: number | null; due: boolean; buys: number; last: number | null } {
    const ts = (this.db.prepare('SELECT ts FROM shop_buys WHERE cat = ? ORDER BY ts DESC LIMIT 12').all(cat) as { ts: number }[]).map(r => r.ts);
    // purchases on the same day count once
    const days = [...new Set(ts.map(t => Math.floor(t / DAY)))];
    if (days.length < 3) return { every: null, due: false, buys: days.length, last: ts[0] ?? null };
    const gaps = days.slice(0, -1).map((d, i) => d - days[i + 1]).sort((a, b) => a - b);
    const every = Math.max(1, gaps[Math.floor(gaps.length / 2)]);
    return { every, due: Date.now() - ts[0] >= every * DAY * 0.9, buys: days.length, last: ts[0] };
  }

  // Runs on the hub's clock (never on Shabbat). Level 3: adds to the list by itself, and says so.
  tick(now = new Date()): void {
    const added: string[] = [];
    for (const c of this.db.prepare("SELECT id, name, auto FROM shop_catalog WHERE auto = 1").all() as any[]) {
      if (this.rhythm(c.id).due && this.add(c.name, { who: 'KLEIN', source: 'rhythm', note: 'לפי קצב הצריכה' })) added.push(c.name);
    }
    // the Shabbat list goes in every Tuesday, so a delivery can arrive by Thursday
    const week = isoWeek(now);
    if (now.getDay() >= 2 && now.getDay() <= 4 && this.s.shabbatWeek !== week) {
      for (const c of this.db.prepare('SELECT name, shabbat_qty FROM shop_catalog WHERE shabbat = 1').all() as any[])
        if (this.add(c.name, { who: 'KLEIN', source: 'shabbat', qty: c.shabbat_qty, note: 'רשימת שבת' })) added.push(c.name);
      this.s.shabbatWeek = week; this.save();
    }
    if (added.length) this.log('info', `נוספו לרשימת הקניות לבד: ${added.slice(0, 8).join(', ')}${added.length > 8 ? ' ועוד ' + (added.length - 8) : ''}`);
    // Wednesday morning: a reminder to order for Shabbat (the server reminds, it does not order)
    const open = this.list().filter(x => x.status === 'open').length;
    if (now.getDay() === 3 && now.getHours() >= 9 && this.s.reminded !== week && open) {
      this.s.reminded = week; this.save();
      this.alert('הזמנה לשבת', `ברשימה ${open} מוצרים. כדאי להזמין היום כדי שהמשלוח יגיע עד חמישי.`);
    }
  }

  // ---------- prices ----------
  async fetchPrices(): Promise<string> {
    if (this.fetching) return 'כבר מוריד';
    this.fetching = true;
    const done: string[] = [];
    try {
      for (const c of this.s.chains.filter(c => c.enabled)) {
        try {
          const r = await fetchChain(c);
          const now = Date.now(); const day = new Date().toISOString().slice(0, 10);
          const up = this.db.prepare(`INSERT INTO shop_prices (chain, code, name, maker, price, unit_price, unit, qty, weighted, ts) VALUES (?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(chain, code) DO UPDATE SET name=excluded.name, maker=excluded.maker, price=excluded.price, unit_price=excluded.unit_price,
            unit=excluded.unit, qty=excluded.qty, weighted=excluded.weighted, ts=excluded.ts`);
          const hist = this.db.prepare('INSERT OR REPLACE INTO shop_price_hist (chain, code, day, price) VALUES (?,?,?,?)');
          this.db.exec('BEGIN');
          for (const p of r.rows) { up.run(c.id, p.code, p.name, p.maker, p.price, p.unitPrice, p.unit, p.qty, p.weighted ? 1 : 0, now); hist.run(c.id, p.code, day, p.price); }
          this.db.prepare('DELETE FROM shop_prices WHERE chain = ? AND ts < ?').run(c.id, now);   // gone from the store
          this.db.exec('COMMIT');
          if (!c.store) c.store = r.store;
          done.push(`${c.name} ${r.rows.length}`);
        } catch (e) {
          try { this.db.exec('ROLLBACK'); } catch { /* no transaction */ }
          this.log('warn', `מחירי ${c.name} לא ירדו: ${(e as Error).message}`);
        }
      }
      this.db.prepare('DELETE FROM shop_price_hist WHERE day < ?').run(new Date(Date.now() - 400 * DAY).toISOString().slice(0, 10));
      this.s.lastFetch = Date.now(); this.save();
      if (done.length) this.log('info', 'מחירי הרשתות עודכנו: ' + done.join(' · '));
      return done.join(' · ') || 'לא ירד כלום';
    } finally { this.fetching = false; }
  }
  // Once a day, after 05:00 (the chains publish overnight). Called every hour by the hub; skipped on Shabbat by the caller.
  dailyPrices(now = new Date()): void {
    if (now.getHours() >= 5 && Date.now() - this.s.lastFetch > 20 * 3600_000) void this.fetchPrices();
  }

  // Products whose name contains every word. Ranked: in more chains first, then name starting with the first word, then shorter.
  search(q: string, limit = 30): any[] {
    const w = words(clean(q)); if (!w.length) return [];
    const where = w.map(() => 'name LIKE ?').join(' AND ');
    const rows = this.db.prepare(`SELECT chain, code, name, maker, price, unit_price, unit, qty, weighted FROM shop_prices WHERE ${where} LIMIT 600`)
      .all(...w.map(x => `%${x}%`)) as any[];
    const by = new Map<string, any>();
    for (const r of rows) {
      const g = by.get(r.code) ?? { code: r.code, name: r.name, maker: r.maker, unit: r.unit, qty: r.qty, weighted: !!r.weighted, prices: {} as Record<string, number> };
      g.prices[r.chain] = r.price; by.set(r.code, g);
    }
    const score = (g: any) => Object.keys(g.prices).length * 10 + (g.name.startsWith(w[0]) ? 5 : 0) - g.name.length / 20;
    return [...by.values()].sort((a, b) => score(b) - score(a)).slice(0, limit);
  }
  // One product per catalog item: its own barcode, or the best match by name (kept, so every chain is compared on the same barcode).
  private product(cat: { id: number; name: string; code: string | null }): { code: string | null; guessed: boolean } {
    if (cat.code) return { code: cat.code, guessed: false };
    const best = this.search(cat.name, 1)[0];
    return { code: best?.code ?? null, guessed: true };
  }

  // The basket in every chain: same barcodes where possible, the closest name where the chain does not sell that barcode.
  compare(): any {
    const items = this.list().filter(x => x.status === 'open');
    const chains = this.s.chains.filter(c => c.enabled);
    const lines = items.map(it => {
      const p = this.product({ id: it.cat, name: it.name, code: it.code });
      const per: Record<string, { price: number; name: string; code: string; sub: boolean } | null> = {};
      for (const c of chains) {
        let r = p.code ? this.db.prepare('SELECT code, name, price FROM shop_prices WHERE chain = ? AND code = ?').get(c.id, p.code) as any : undefined;
        let sub = false;
        if (!r) {
          const w = words(it.name);
          if (w.length) {
            const cand = this.db.prepare(`SELECT code, name, price FROM shop_prices WHERE chain = ? AND ${w.map(() => 'name LIKE ?').join(' AND ')} LIMIT 200`)
              .all(c.id, ...w.map(x => `%${x}%`)) as any[];
            r = cand.sort((a, b) => (b.name.startsWith(w[0]) ? 1 : 0) - (a.name.startsWith(w[0]) ? 1 : 0) || a.name.length - b.name.length)[0];
            sub = !!r;
          }
        }
        per[c.id] = r ? { price: Math.round(r.price * num(it.qty) * 100) / 100, name: r.name, code: r.code, sub } : null;
      }
      return { id: it.id, name: it.name, qty: it.qty, code: p.code, guessed: p.guessed, per };
    });
    const totals = chains.map(c => {
      const found = lines.filter(l => l.per[c.id]);
      const sum = found.reduce((a, l) => a + l.per[c.id]!.price, 0);
      const fee = c.delivery == null ? null : (c.free != null && sum >= c.free ? 0 : c.delivery);
      return { chain: c.id, name: c.name, store: c.store ?? '', sum: r2(sum), fee, total: r2(sum + (fee ?? 0)), missing: lines.length - found.length,
        belowMin: c.min != null && sum < c.min, search: c.search ?? '' };
    });
    // fair comparison: only the items every chain has
    const common = lines.filter(l => chains.every(c => l.per[c.id]));
    const commonSum = Object.fromEntries(chains.map(c => [c.id, r2(common.reduce((a, l) => a + l.per[c.id]!.price, 0))]));
    const ranked = [...chains].sort((a, b) => commonSum[a.id] - commonSum[b.id]);
    let advice = '';
    if (lines.length && common.length && ranked.length > 1) {
      const best = ranked[0], usual = chains.find(c => c.id === 'osherad') ?? ranked[1];
      const save = r2(commonSum[usual.id] - commonSum[best.id]);
      advice = best.id === usual.id ? `${best.name} הכי זול השבוע (${common.length} מוצרים שיש בכל הרשתות).`
        : `${best.name} זול מ${usual.name} ב-${save} ₪ על ${common.length} מוצרים שיש בכל הרשתות.`;
      // a split between two chains only pays if it saves more than the threshold (time + a second delivery)
      let split = 0;
      for (const l of common) split += Math.min(...chains.map(c => l.per[c.id]!.price));
      const gain = r2(commonSum[best.id] - split - (chains.find(c => c.id !== best.id)?.delivery ?? 0));
      if (gain > this.s.split) advice += ` פיצול בין שתי רשתות יחסוך עוד כ-${gain} ₪.`;
    }
    return { lines, totals, common: common.length, commonSum, advice, lastFetch: this.s.lastFetch };
  }

  // ---------- order (level 2: prepared here, a person orders and pays on the chain's site) ----------
  prepare(chainId: string, who: string): any {
    const c = this.s.chains.find(x => x.id === chainId); if (!c) throw new Error('רשת לא מוכרת');
    const cmp = this.compare();
    const lines = cmp.lines.map((l: any) => ({ id: l.id, name: l.name, qty: l.qty, product: l.per[c.id]?.name ?? null, code: l.per[c.id]?.code ?? null,
      price: l.per[c.id]?.price ?? null, sub: l.per[c.id]?.sub ?? false,
      link: c.search ? c.search.replace('{q}', encodeURIComponent(l.per[c.id]?.name ?? l.name)) : '' }));
    const estimate = r2(lines.reduce((a: number, l: any) => a + (l.price ?? 0), 0));
    const id = Number(this.db.prepare("INSERT INTO shop_orders (ts, chain, estimate, lines, status, who) VALUES (?, ?, ?, ?, 'prepared', ?)")
      .run(Date.now(), c.id, estimate, JSON.stringify(lines), who).lastInsertRowid);
    this.log('info', `${who} הכין/ה הזמנה ב${c.name}: ${lines.length} מוצרים, הערכה ${estimate} ₪`);
    return { id, chain: c.id, name: c.name, estimate, lines };
  }
  // The receipt: what was paid. Items in the order become "bought", pantry and rhythm learn from it, the budget counts it.
  receive(b: { order?: number; chain?: string; total?: number; note?: string; missing?: number[] }, who: string): any {
    const total = Number(b.total); if (!(total > 0)) throw new Error('חסר סכום');
    let est: number | null = null; let chain = clean(b.chain, 20);
    if (b.order) {
      const o = this.db.prepare('SELECT * FROM shop_orders WHERE id = ?').get(b.order) as any; if (!o) throw new Error('הזמנה לא קיימת');
      chain = o.chain; est = o.estimate;
      const missing = new Set((b.missing ?? []).map(Number));
      for (const l of JSON.parse(o.lines)) if (!missing.has(l.id)) this.bought(l.id, chain, l.price);
      this.db.prepare("UPDATE shop_orders SET status = 'received', total = ?, note = ?, done = ? WHERE id = ?").run(total, clean(b.note, 120), Date.now(), o.id);
    } else {
      this.db.prepare("INSERT INTO shop_orders (ts, chain, estimate, lines, status, total, note, who, done) VALUES (?, ?, NULL, '[]', 'received', ?, ?, ?, ?)")
        .run(Date.now(), chain, total, clean(b.note, 120), who, Date.now());
    }
    const diff = est == null ? null : r2(total - est);
    this.log('info', `${who} רשם/ה קבלה: ${total} ₪${chain ? ' ב' + (this.s.chains.find(c => c.id === chain)?.name ?? chain) : ''}${diff ? ` (הפרש מההערכה ${diff} ₪)` : ''}`);
    return { ok: true, diff };
  }
  budget(): any {
    const now = new Date(); const m0 = new Date(now.getFullYear(), now.getMonth(), 1).getTime(); const p0 = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
    const sum = (a: number, b: number) => r2((this.db.prepare("SELECT COALESCE(SUM(total),0) s FROM shop_orders WHERE status = 'received' AND done >= ? AND done < ?").get(a, b) as any).s);
    return { target: this.s.budget, month: sum(m0, Date.now() + 1), last: sum(p0, m0),
      orders: this.db.prepare("SELECT id, ts, chain, estimate, status, total, note FROM shop_orders ORDER BY ts DESC LIMIT 12").all() };
  }

  // ---------- HTTP: /api/shopping/* ----------
  async handle(req: IncomingMessage, res: ServerResponse, p: string, v: Viewer, send: Send, readJson: (req: IncomingMessage, max?: number) => Promise<any>): Promise<boolean> {
    if (p !== '/api/shopping' && !p.startsWith('/api/shopping/')) return false;
    if (!this.family.section(v.person, v.admin, 'shopping')) { send(res, 403, { ok: false, error: 'אין הרשאה לקניות' }); return true; }
    const who = v.person?.name ?? 'מחשב הבית';
    const me = v.person?.id ?? '';
    try {
      if (req.method === 'GET') {
        if (p === '/api/shopping') {
          const list = this.list().map(x => ({ ...x, mine: x.who === me }));
          const names = new Map(this.family.people.map(x => [x.id, x.name]));
          for (const x of list) x.whoName = names.get(x.who) ?? x.who;
          if (!v.admin) { send(res, 200, { ok: true, admin: false, list }); return true; }
          send(res, 200, { ok: true, admin: true, list, budget: this.budget(), chains: this.s.chains.map(c => ({ ...c, site: CHAIN_SITES[c.id] ?? '' })),
            // no delivery account yet: the hub recommends the family's usual chain
            recommend: this.s.chains.some(c => c.account) ? '' : 'osherad', split: this.s.split, lastFetch: this.s.lastFetch, fetching: this.fetching });
          return true;
        }
        if (!v.admin) { send(res, 403, { ok: false, error: 'להורים בלבד' }); return true; }
        if (p === '/api/shopping/catalog') { send(res, 200, { ok: true, catalog: this.catalog() }); return true; }
        if (p === '/api/shopping/compare') { send(res, 200, { ok: true, ...this.compare() }); return true; }
        send(res, 404, { ok: false, error: 'לא נמצא' }); return true;
      }
      if (req.method !== 'POST') { send(res, 405, { ok: false, error: 'POST only' }); return true; }
      let b: any;
      try { b = await readJson(req, 65536); } catch { send(res, 400, { ok: false, error: 'בקשה לא תקינה' }); return true; }
      if (p === '/api/shopping/add') {
        // a child's addition is a request until a parent approves it
        const id = this.add(b.name, { qty: b.qty, note: b.note, who: me, request: !v.admin, source: 'app' });
        if (id && !v.admin) this.alert('בקשה לקניות', `${who} ביקש/ה: ${clean(b.name)}`);
        send(res, 200, { ok: true, id, already: id === null }); return true;
      }
      if (p === '/api/shopping/out') {
        // "נגמר": anyone with the shopping permission. Marks the pantry and puts it on the list.
        const name = clean(b.name); const cat = this.catId(name);
        this.db.prepare("UPDATE shop_catalog SET stock = 'out' WHERE id = ?").run(cat);
        const id = this.add(name, { who: me, request: !v.admin, source: 'out', note: 'נגמר בבית' });
        send(res, 200, { ok: true, id }); return true;
      }
      if (!v.admin) { send(res, 403, { ok: false, error: 'להורים בלבד' }); return true; }
      if (p === '/api/shopping/item') {
        const id = Number(b.id); const a = String(b.action);
        if (a === 'approve') this.db.prepare("UPDATE shop_list SET status = 'open' WHERE id = ? AND status = 'request'").run(id);
        else if (a === 'reject' || a === 'remove') this.db.prepare("UPDATE shop_list SET status = ?, done = ? WHERE id = ?").run(a === 'reject' ? 'rejected' : 'removed', Date.now(), id);
        else if (a === 'bought') this.bought(id);
        else if (a === 'edit') this.db.prepare('UPDATE shop_list SET qty = ?, note = ? WHERE id = ?').run(clean(b.qty, 20), clean(b.note, 80), id);
        else throw new Error('פעולה לא מוכרת');
        send(res, 200, { ok: true }); return true;
      }
      if (p === '/api/shopping/catalog') {
        const id = Number(b.id);
        if (!this.db.prepare('SELECT 1 FROM shop_catalog WHERE id = ?').get(id)) throw new Error('מוצר לא קיים');
        if ('code' in b) this.db.prepare('UPDATE shop_catalog SET code = ? WHERE id = ?').run(clean(b.code, 20).replace(/^0+/, '') || null, id);
        if ('grp' in b) this.db.prepare('UPDATE shop_catalog SET grp = ? WHERE id = ?').run(clean(b.grp, 30), id);
        if ('shabbat' in b) this.db.prepare('UPDATE shop_catalog SET shabbat = ?, shabbat_qty = ? WHERE id = ?').run(b.shabbat ? 1 : 0, clean(b.shabbat_qty, 20), id);
        if ('auto' in b) this.db.prepare('UPDATE shop_catalog SET auto = ? WHERE id = ?').run(b.auto ? 1 : 0, id);
        if ('stock' in b) this.db.prepare('UPDATE shop_catalog SET stock = ? WHERE id = ?').run(['ok', 'low', 'out', ''].includes(b.stock) ? b.stock : '', id);
        send(res, 200, { ok: true }); return true;
      }
      if (p === '/api/shopping/search') { send(res, 200, { ok: true, results: this.search(String(b.q ?? '')) }); return true; }
      if (p === '/api/shopping/prepare') { send(res, 200, { ok: true, order: this.prepare(String(b.chain), who) }); return true; }
      if (p === '/api/shopping/receive') { send(res, 200, this.receive(b, who)); return true; }
      if (p === '/api/shopping/fetch') { void this.fetchPrices(); send(res, 200, { ok: true, started: true }); return true; }
      if (p === '/api/shopping/settings') {
        if (b.budget != null) this.s.budget = Math.max(0, Math.round(Number(b.budget) || 0));
        if (b.split != null) this.s.split = Math.max(0, Math.round(Number(b.split) || 0));
        for (const u of Array.isArray(b.chains) ? b.chains : []) {
          const c = this.s.chains.find(x => x.id === u.id); if (!c) continue;
          for (const k of ['delivery', 'min', 'free'] as const) if (k in u) c[k] = u[k] === '' || u[k] == null ? null : Math.max(0, Number(u[k]) || 0);
          if ('enabled' in u) c.enabled = !!u.enabled;
          if ('account' in u) { c.account = !!u.account; this.log('info', `${who} סימן/ה: ${c.account ? 'יש' : 'אין'} חשבון משלוחים ב${c.name}`); }
          if ('store' in u) c.store = clean(u.store, 6).replace(/\D/g, '') || undefined;
        }
        this.save(); this.log('info', `${who} עדכן/ה הגדרות קניות`);
        send(res, 200, { ok: true }); return true;
      }
      send(res, 404, { ok: false, error: 'לא נמצא' }); return true;
    } catch (e) { send(res, 400, { ok: false, error: (e as Error).message }); return true; }
  }
}

const r2 = (n: number) => Math.round(n * 100) / 100;
function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const y = t.getUTCFullYear();
  return `${y}-${Math.ceil(((t.getTime() - Date.UTC(y, 0, 1)) / DAY + 1) / 7)}`;
}
