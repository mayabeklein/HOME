import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { sun, ACTIONS, toCommand, type Target } from './schedules.ts';
import { parasha } from './parasha.ts';

// The house's Shabbat clock (data/shabbat.json).
// It knows by itself when Shabbat and the festivals come in and go out (Hebrew calendar and the sun, both
// worked out on this PC), runs a programme set once in relation to those hours, and for the whole time
// wins over the ordinary timetable (which skips every item the programme handles) and - if chosen - refuses
// commands from the app.
// The hours follow the family's own custom: minutes before sunset for coming in, and for going out either
// the sun's depth below the horizon or a fixed number of minutes after sunset.

export type Step = { id: string; entity: string; action: string; anchor: 'start' | 'end' | 'time'; offset: number; time: string };
export type Settings = { enabled: boolean; candleMin: number; exitMode: 'degrees' | 'minutes'; exitDegrees: number; exitMin: number; lock: boolean; steps: Step[]; fired: string[]; override: number };
export type Window = { start: Date; end: Date; title: string };

// The weekly portion of the Shabbat inside a window (null on a festival Shabbat or a window with no Shabbat).
export function weekly(w: Window): string | null {
  for (let d = new Date(w.start); d <= w.end; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) if (d.getDay() === 6) return parasha(d);
  return null;
}

const heb = new Intl.DateTimeFormat('en-u-ca-hebrew', { day: 'numeric', month: 'long' });
// Festival days on which work stops, as kept in Israel.
const FEST: Record<string, string> = {
  'Tishri 1': 'ראש השנה', 'Tishri 2': 'ראש השנה', 'Tishri 10': 'יום כיפור', 'Tishri 15': 'סוכות', 'Tishri 22': 'שמיני עצרת',
  'Nisan 15': 'פסח', 'Nisan 21': 'שביעי של פסח', 'Sivan 6': 'שבועות',
};
export function holy(day: Date): string | null {
  const p = Object.fromEntries(heb.formatToParts(new Date(day.getFullYear(), day.getMonth(), day.getDate(), 12)).map(x => [x.type, x.value]));
  const fest = FEST[`${p.month} ${p.day}`];
  if (day.getDay() === 6) return fest ? `שבת ו${fest}` : 'שבת';
  return fest ?? null;
}

const LATE_MS = 10 * 60000;
const num = (v: unknown, lo: number, hi: number, def: number) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def; };

export class Shabbat {
  s: Settings = { enabled: false, candleMin: 20, exitMode: 'degrees', exitDegrees: 8.5, exitMin: 40, lock: true, steps: [], fired: [], override: 0 };
  private file: string;
  private loc: { lat: number; lon: number };
  private timer: NodeJS.Timeout | undefined;
  private deps: { targets: () => Target[]; run: (entity: string, action: string, value: number | undefined, who: string) => Promise<{ ok: boolean; error?: string }>; log: (level: string, msg: string) => void };

  constructor(dataDir: string, loc: { lat: number; lon: number }, deps: Shabbat['deps']) {
    this.file = join(dataDir, 'shabbat.json');
    this.loc = loc; this.deps = deps;
    if (existsSync(this.file)) this.s = { ...this.s, ...JSON.parse(readFileSync(this.file, 'utf8')) };
  }
  private save(): void {
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify(this.s, null, 2));
    renameSync(tmp, this.file);
  }

  // Whole minutes, on the careful side as the printed calendars do: coming in is rounded down (earlier), going out up (later).
  private comesIn(eve: Date): Date { return new Date(Math.floor((sun(eve, this.loc.lat, this.loc.lon).sunset.getTime() - this.s.candleMin * 60000) / 60000) * 60000); }
  private goesOut(day: Date): Date {
    const t = this.s.exitMode === 'minutes'
      ? sun(day, this.loc.lat, this.loc.lon).sunset.getTime() + this.s.exitMin * 60000
      : sun(day, this.loc.lat, this.loc.lon, 90 + this.s.exitDegrees).sunset.getTime();
    return new Date(Math.ceil(t / 60000) * 60000);
  }
  // Shabbat and festival stretches around a date: holy days that touch each other form one stretch.
  windows(now = new Date(), ahead = 16): Window[] {
    const out: Window[] = [];
    const at = (i: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    for (let i = -4; i <= ahead; i++) {
      const name = holy(at(i));
      if (!name || holy(at(i - 1))) continue;
      const names = [name];
      let j = i;
      while (holy(at(j + 1))) { j++; names.push(holy(at(j))!); }
      out.push({ start: this.comesIn(at(i - 1)), end: this.goesOut(at(j)), title: [...new Set(names.flatMap(n => n.split(' ו')))].join(' ו') });
    }
    return out;
  }
  next(now = new Date()): Window | null { return this.windows(now).find(w => w.end.getTime() > now.getTime()) ?? null; }
  active(now = new Date()): Window | null {
    if (!this.s.enabled) return null;
    return this.windows(now).find(w => w.start.getTime() <= now.getTime() && now.getTime() < w.end.getTime()) ?? null;
  }
  // true while commands from the app are refused
  locked(now = new Date()): Window | null {
    const w = this.active(now);
    return w && this.s.lock && this.s.override !== w.end.getTime() ? w : null;
  }

  // every moment a step is due for one stretch
  times(st: Step, w: Window): Date[] {
    if (st.anchor === 'start') return [new Date(w.start.getTime() + st.offset * 60000)];
    if (st.anchor === 'end') return [new Date(w.end.getTime() + st.offset * 60000)];
    const [h, m] = st.time.split(':').map(Number), out: Date[] = [];
    for (let d = new Date(w.start.getFullYear(), w.start.getMonth(), w.start.getDate()); d.getTime() <= w.end.getTime(); d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
      const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m);
      if (t.getTime() > w.start.getTime() && t.getTime() < w.end.getTime()) out.push(t);
    }
    return out;
  }

  // Works on state, not on the passing moment: whatever is due and not yet done is done now, so a programme step
  // missed while the hub was off or restarting is caught up as soon as it is back (a known weak spot of
  // transition-based home automations on Shabbat). For each thing only its latest due step counts - an older one
  // it overtook is not replayed. After the stretch is over nothing missed is replayed (the family is back in charge).
  private tries = new Map<string, number>();
  private busy = false;
  async tick(now = new Date()): Promise<void> {
    if (!this.s.enabled || this.busy) return;
    this.busy = true;
    try { await this.pass(now); } finally { this.busy = false; }
  }
  private async pass(now: Date): Promise<void> {
    const span = 4 * 3600_000, n = now.getTime();
    for (const w of this.windows(now)) {
      if (n < w.start.getTime() - span || n > w.end.getTime() + span) continue;
      const due = new Map<string, { st: Step; t: number; key: string }[]>();
      for (const st of this.s.steps) for (const d of this.times(st, w)) {
        const t = d.getTime(), key = `${st.id}@${t}`;
        if (t > n || this.s.fired.includes(key)) continue;
        due.set(st.entity, [...(due.get(st.entity) ?? []), { st, t, key }]);
      }
      for (const list of due.values()) {
        list.sort((a, b) => a.t - b.t);
        const last = list[list.length - 1], keys = list.map(x => x.key);
        const done = () => { this.s.fired = [...this.s.fired, ...keys].slice(-300); this.save(); keys.forEach(k => this.tries.delete(k)); };
        const late = n - last.t > LATE_MS;
        if (late && n > w.end.getTime() + LATE_MS) { done(); continue; }
        const tried = this.tries.get(last.key) ?? 0;
        if (tried >= 5) { this.deps.log('error', `שעון השבת ויתר אחרי 5 ניסיונות: ${last.st.entity} · ${last.st.action}`); done(); continue; }
        const [action, value] = toCommand(last.st.entity, last.st.action);
        const res = await this.deps.run(last.st.entity, action, value, `שעון שבת · ${w.title}${late ? ' (השלמה)' : ''}`);
        if (res.ok) { if (late) this.deps.log('warn', `שעון השבת השלים פעולה שהוחמצה: ${last.st.entity} · ${last.st.action}`); done(); }
        else this.tries.set(last.key, tried + 1);
      }
    }
  }
  start(): void {
    const go = () => { void this.tick().catch(e => this.deps.log('error', `שעון השבת: ${(e as Error).message}`)); };
    setTimeout(go, 20000);                                  // right after a restart: catch up what was missed
    this.timer = setInterval(go, 30000);
  }
  stop(): void { if (this.timer) clearInterval(this.timer); }

  status(now = new Date()): { locked: boolean; active: boolean; title: string; end: number; parasha: string | null } | null {
    const w = this.active(now);
    return w ? { active: true, locked: !!this.locked(now), title: w.title, end: w.end.getTime(), parasha: weekly(w) } : null;
  }
  list(now = new Date()): unknown {
    const w = this.next(now), targets = this.deps.targets();
    const name = (id: string) => targets.find(t => t.id === id)?.name ?? id;
    const kind = (id: string) => targets.find(t => t.id === id)?.kind ?? '';
    const plan = w ? this.s.steps.flatMap(st => this.times(st, w).map(t => ({ step: st.id, t: t.getTime(), text: `${name(st.entity)} · ${ACTIONS[kind(st.entity)]?.[st.action] ?? st.action}` }))).sort((a, b) => a.t - b.t) : [];
    const { fired: _f, ...settings } = this.s;
    return { settings, window: w ? { start: w.start.getTime(), end: w.end.getTime(), title: w.title, parasha: weekly(w) } : null, status: this.status(now), plan, targets, actions: ACTIONS };
  }

  set(b: Record<string, unknown>): void {
    if (b.enabled !== undefined) this.s.enabled = !!b.enabled;
    if (b.lock !== undefined) this.s.lock = !!b.lock;
    if (b.candleMin !== undefined) this.s.candleMin = Math.round(num(b.candleMin, 0, 90, 20));
    if (b.exitMode !== undefined) this.s.exitMode = b.exitMode === 'minutes' ? 'minutes' : 'degrees';
    if (b.exitDegrees !== undefined) this.s.exitDegrees = num(b.exitDegrees, 3, 20, 8.5);
    if (b.exitMin !== undefined) this.s.exitMin = Math.round(num(b.exitMin, 10, 120, 40));
    this.save();
  }
  step(b: Record<string, unknown>): Step {
    const target = this.deps.targets().find(t => t.id === b.entity);
    if (!target) throw new Error('בוחרים מה להפעיל');
    const action = String(b.action ?? '');
    if (!ACTIONS[target.kind]?.[action]) throw new Error('הפעולה לא מתאימה לפריט הזה');
    const anchor = String(b.anchor) as Step['anchor'];
    if (!['start', 'end', 'time'].includes(anchor)) throw new Error('בוחרים מתי');
    const time = String(b.time ?? '');
    if (anchor === 'time' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('חסרה שעה');
    let st = b.id ? this.s.steps.find(x => x.id === b.id) : undefined;
    if (!st) { st = { id: 'h' + randomBytes(4).toString('hex'), entity: '', action: '', anchor, offset: 0, time: '' }; this.s.steps.push(st); }
    Object.assign(st, { entity: target.id, action, anchor, offset: anchor === 'time' ? 0 : Math.round(num(b.offset, -180, 180, 0)), time: anchor === 'time' ? time : '' });
    this.save();
    return st;
  }
  removeStep(id: string): void { this.s.steps = this.s.steps.filter(x => x.id !== id); this.save(); }
  // For an emergency: opens the app for the rest of this Shabbat. The programme itself keeps running.
  override(on: boolean): void {
    const w = this.active();
    this.s.override = on && w ? w.end.getTime() : 0;
    this.save();
    this.deps.log('warn', on ? 'נעילת השבת בוטלה ידנית עד צאת השבת' : 'נעילת השבת הוחזרה');
  }
}
