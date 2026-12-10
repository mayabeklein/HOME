import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { sun, ACTIONS, toCommand, type Target } from './schedules.ts';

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

  private comesIn(eve: Date): Date { return new Date(sun(eve, this.loc.lat, this.loc.lon).sunset.getTime() - this.s.candleMin * 60000); }
  private goesOut(day: Date): Date {
    return this.s.exitMode === 'minutes'
      ? new Date(sun(day, this.loc.lat, this.loc.lon).sunset.getTime() + this.s.exitMin * 60000)
      : sun(day, this.loc.lat, this.loc.lon, 90 + this.s.exitDegrees).sunset;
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

  async tick(now = new Date()): Promise<void> {
    if (!this.s.enabled) return;
    const span = 4 * 3600_000;
    for (const w of this.windows(now)) {
      if (now.getTime() < w.start.getTime() - span || now.getTime() > w.end.getTime() + span) continue;
      for (const st of this.s.steps) for (const t of this.times(st, w)) {
        const key = `${st.id}@${t.getTime()}`;
        if (now.getTime() < t.getTime() || now.getTime() - t.getTime() > LATE_MS || this.s.fired.includes(key)) continue;
        const [action, value] = toCommand(st.entity, st.action);
        const res = await this.deps.run(st.entity, action, value, `שעון שבת · ${w.title}`);
        if (res.ok) { this.s.fired = [...this.s.fired, key].slice(-300); this.save(); }
      }
    }
  }
  start(): void { this.timer = setInterval(() => { void this.tick().catch(() => {}); }, 30000); }
  stop(): void { if (this.timer) clearInterval(this.timer); }

  status(now = new Date()): { locked: boolean; active: boolean; title: string; end: number } | null {
    const w = this.active(now);
    return w ? { active: true, locked: !!this.locked(now), title: w.title, end: w.end.getTime() } : null;
  }
  list(now = new Date()): unknown {
    const w = this.next(now), targets = this.deps.targets();
    const name = (id: string) => targets.find(t => t.id === id)?.name ?? id;
    const kind = (id: string) => targets.find(t => t.id === id)?.kind ?? '';
    const plan = w ? this.s.steps.flatMap(st => this.times(st, w).map(t => ({ step: st.id, t: t.getTime(), text: `${name(st.entity)} · ${ACTIONS[kind(st.entity)]?.[st.action] ?? st.action}` }))).sort((a, b) => a.t - b.t) : [];
    const { fired: _f, ...settings } = this.s;
    return { settings, window: w ? { start: w.start.getTime(), end: w.end.getTime(), title: w.title } : null, status: this.status(now), plan, targets, actions: ACTIONS };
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
