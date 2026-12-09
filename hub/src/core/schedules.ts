import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

// The house's own timetable (data/schedules.json). Three kinds of rule:
//   time            - at a fixed hour on chosen weekdays
//   sunrise/sunset  - at the sun's hour for the house's location, with an offset in minutes
//   after-on        - switch something off a set number of minutes after it was switched on (by anyone,
//                     also from the wall). This is the safety net for boilers.
// Everything is calculated on this PC; no outside service is asked for the time or for the sun.

export type Rule = {
  id: string; name: string; enabled: boolean;
  entity: string; action: string;
  trigger: 'time' | 'sunrise' | 'sunset' | 'after-on';
  time: string;          // HH:MM, for 'time'
  offset: number;        // minutes before (-) or after (+) the sun, for sunrise/sunset
  minutes: number;       // for 'after-on'
  days: number[];        // 0 = Sunday ... 6 = Saturday; empty = every day
  last: string;          // local date (YYYY-MM-DD) of the last run, so a rule runs once a day
};
export type Target = { id: string; name: string; room: string; kind: string };

// what may be asked of each kind of thing, and the words shown for it
export const ACTIONS: Record<string, Record<string, string>> = {
  light: { on: 'הדלקה', off: 'כיבוי' }, switch: { on: 'הדלקה', off: 'כיבוי' }, fan: { on: 'הדלקה', off: 'כיבוי' },
  boiler: { on: 'הדלקה', off: 'כיבוי' }, button: { on: 'הדלקה', off: 'כיבוי' },
  blind: { open: 'פתיחה', close: 'סגירה' },
  scene: { run: 'הפעלה' },
  media: { on: 'הדלקה', off: 'כיבוי' },
  receiver: { on: 'הדלקה', off: 'כיבוי', z2off: 'כיבוי אזור 2' },
};

const rad = Math.PI / 180;
// Sunrise and sunset for a date and place (NOAA's short method; good to about a minute).
// zenith: 90.833 is the visible sunrise/sunset; a larger angle gives the moment the sun is that deep below the horizon.
export function sun(date: Date, lat: number, lon: number, zenith = 90.833): { sunrise: Date; sunset: Date } {
  const y = date.getFullYear(), m = date.getMonth(), d = date.getDate();
  const day = Math.round((Date.UTC(y, m, d) - Date.UTC(y, 0, 0)) / 864e5);
  const g = (2 * Math.PI / 365) * (day - 1 + 0.5);
  const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const ha = Math.acos(Math.cos(zenith * rad) / (Math.cos(lat * rad) * Math.cos(decl)) - Math.tan(lat * rad) * Math.tan(decl)) / rad;
  const at = (min: number) => new Date(Date.UTC(y, m, d) + min * 60000);
  return { sunrise: at(720 - 4 * (lon + ha) - eq), sunset: at(720 - 4 * (lon - ha) - eq) };
}

// the command that an action on the timetable stands for
export function toCommand(entity: string, action: string): [string, number | undefined] {
  if (entity.startsWith('vitrea.')) return [action === 'run' ? 'on' : action, undefined];
  if (action === 'z2off') return ['z2power', 0];
  return ['power', action === 'off' ? 0 : 1];
}

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const LATE_MS = 10 * 60000;      // a rule that could not run within 10 minutes of its hour is skipped for the day

export class Schedules {
  rules: Rule[] = [];
  private file: string;
  private onSince = new Map<string, number>();
  private offDone = new Set<string>();
  private complained = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private loc: { lat: number; lon: number };
  private deps: {
    targets: () => Target[];
    run: (entity: string, action: string, value: number | undefined, who: string) => Promise<{ ok: boolean; error?: string }>;
    isOn: (entity: string) => boolean | undefined;
    paused?: () => boolean;      // true on Shabbat and festivals: the ordinary timetable rests
    log: (level: string, msg: string) => void;
  };

  constructor(dataDir: string, loc: { lat: number; lon: number }, deps: Schedules['deps']) {
    this.file = join(dataDir, 'schedules.json');
    this.loc = loc; this.deps = deps;
    if (existsSync(this.file)) this.rules = JSON.parse(readFileSync(this.file, 'utf8')).rules ?? [];
  }
  private save(): void {
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify({ version: 1, rules: this.rules }, null, 2));
    renameSync(tmp, this.file);
  }

  // when the rule is due on the given day (null: not that day, or not a clock rule)
  due(r: Rule, day: Date): Date | null {
    if (r.trigger === 'after-on') return null;
    if (r.days.length && !r.days.includes(day.getDay())) return null;
    if (r.trigger === 'time') {
      const [h, m] = r.time.split(':').map(Number);
      return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
    }
    const s = sun(day, this.loc.lat, this.loc.lon);
    return new Date((r.trigger === 'sunrise' ? s.sunrise : s.sunset).getTime() + r.offset * 60000);
  }
  next(r: Rule, now = new Date()): Date | null {
    for (let i = 0; i < 8; i++) {
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
      const t = this.due(r, day);
      if (t && t.getTime() > now.getTime() && !(i === 0 && r.last === dayKey(now))) return t;
    }
    return null;
  }

  // the command that a rule's action stands for
  private command(r: Rule): [string, number | undefined] {
    // a boiler switched on by the timetable runs for the rule's own minutes and then switches itself off
    if (r.trigger !== 'after-on' && r.action === 'on' && this.deps.targets().find(t => t.id === r.entity)?.kind === 'boiler') return ['on', r.minutes];
    if (r.entity.startsWith('vitrea.')) return [r.action === 'run' ? 'on' : r.trigger === 'after-on' ? 'off' : r.action, undefined];
    if (r.action === 'z2off') return ['z2power', 0];
    return ['power', r.trigger === 'after-on' || r.action === 'off' ? 0 : 1];
  }

  async tick(now = new Date()): Promise<void> {
    if (this.deps.paused?.()) { this.onSince.clear(); this.offDone.clear(); return; }
    for (const r of this.rules) {
      if (!r.enabled) continue;
      const [action, value] = this.command(r);
      if (r.trigger === 'after-on') {
        const on = this.deps.isOn(r.entity);
        if (!on) { this.onSince.delete(r.entity); this.offDone.delete(r.id); continue; }
        if (!this.onSince.has(r.entity)) this.onSince.set(r.entity, now.getTime());
        if (this.offDone.has(r.id) || now.getTime() - this.onSince.get(r.entity)! < r.minutes * 60000) continue;
        const res = await this.deps.run(r.entity, action, value, `תזמון · ${r.name}`);
        if (res.ok) this.offDone.add(r.id);
        continue;
      }
      const t = this.due(r, now), today = dayKey(now);
      if (!t || r.last === today || now.getTime() < t.getTime()) continue;
      if (now.getTime() - t.getTime() > LATE_MS) {
        if (!this.complained.has(r.id + today)) { this.complained.add(r.id + today); r.last = today; this.save(); this.deps.log('warn', `התזמון "${r.name}" לא בוצע היום (המערכת או הבקר לא היו זמינים בזמן)`); }
        continue;
      }
      const res = await this.deps.run(r.entity, action, value, `תזמון · ${r.name}`);
      if (res.ok) { r.last = today; this.save(); }      // on failure it is tried again every half minute, for 10 minutes
    }
  }
  start(): void { this.timer = setInterval(() => { void this.tick().catch(() => {}); }, 30000); }
  stop(): void { if (this.timer) clearInterval(this.timer); }

  list(): unknown {
    const now = new Date(), s = sun(now, this.loc.lat, this.loc.lon);
    return {
      rules: this.rules.map(r => ({ ...r, next: this.next(r, now)?.getTime() ?? null })),
      sun: { sunrise: s.sunrise.getTime(), sunset: s.sunset.getTime() },
      targets: this.deps.targets(), actions: ACTIONS,
    };
  }
  upsert(b: Record<string, unknown>): Rule {
    const target = this.deps.targets().find(t => t.id === b.entity);
    if (!target) throw new Error('בוחרים מה להפעיל');
    const trigger = String(b.trigger) as Rule['trigger'];
    if (!['time', 'sunrise', 'sunset', 'after-on'].includes(trigger)) throw new Error('בוחרים מתי');
    const allowed = ACTIONS[target.kind] ?? {};
    let action = String(b.action ?? '');
    if (trigger === 'after-on') {
      if (target.kind === 'scene' || target.kind === 'blind') throw new Error('כיבוי אוטומטי מתאים רק למה שנדלק ונכבה');
      action = 'off';
    } else if (!allowed[action]) throw new Error('הפעולה לא מתאימה לפריט הזה');
    const time = String(b.time ?? '');
    if (trigger === 'time' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('חסרה שעה');
    const num = (v: unknown, lo: number, hi: number, def: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def; };
    const minutes = target.kind === 'boiler' && trigger !== 'after-on' ? num(b.minutes, 5, 240, 60) : num(b.minutes, 1, 720, 60), offset = num(b.offset, -180, 180, 0);
    const days = Array.isArray(b.days) ? [...new Set(b.days.map(Number).filter(d => d >= 0 && d <= 6))].sort() : [];
    let r = b.id ? this.rules.find(x => x.id === b.id) : undefined;
    if (!r) { r = { id: 's' + randomBytes(4).toString('hex'), name: '', enabled: true, entity: '', action: '', trigger, time: '', offset: 0, minutes: 60, days: [], last: '' }; this.rules.push(r); }
    const what = trigger === 'after-on' ? `${target.name} · כיבוי אוטומטי` : `${target.name} · ${allowed[action]}${target.kind === 'boiler' && action === 'on' ? ` ל-${minutes} דק׳` : ''}`;
    Object.assign(r, { entity: target.id, action, trigger, time: trigger === 'time' ? time : '', offset, minutes, days: days.length === 7 ? [] : days,
      name: String(b.name ?? '').trim().slice(0, 60) || what, enabled: b.enabled === undefined ? r.enabled : !!b.enabled, last: '' });
    // a rule saved after today's hour has passed starts tomorrow, not immediately
    const t = this.due(r, new Date());
    if (t && t.getTime() <= Date.now()) r.last = dayKey(new Date());
    this.save();
    return r;
  }
  toggle(id: string, enabled: boolean): void {
    const r = this.rules.find(x => x.id === id);
    if (!r) throw new Error('תזמון לא קיים');
    r.enabled = enabled; this.save();
  }
  remove(id: string): void { this.rules = this.rules.filter(x => x.id !== id); this.save(); }
}
