import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

// The house's own timetable (data/schedules.json). Three kinds of rule:
//   time            - at a fixed hour on chosen weekdays
//   sunrise/sunset  - at the sun's hour for the house's location, with an offset in minutes
// A clock rule may also carry an "end": a second hour on the same days that does the opposite (on -> off,
// open -> close), so "on at 17:00 and off at 23:00" is one rule. An end earlier than the start falls on the next day.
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
  end?: string;          // HH:MM of the opposite action, '' = none
  lastEnd?: string;      // local date of the last end run
  custom?: boolean; // the name was typed by the family, not made by the hub
  items?: string[];      // two or more things done together by one rule (entity is then the first of them)
};
export type Target = { id: string; name: string; room: string; kind: string; members?: string[] };
export type Step = { id: string; action: string; value: number | undefined };
// a moment or a scene is carried out on its own; everything else can share a rule with other things
const ALONE = new Set(['scene', 'moment']);

// what may be asked of each kind of thing, and the words shown for it
export const ACTIONS: Record<string, Record<string, string>> = {
  light: { on: 'הדלקה', off: 'כיבוי' }, switch: { on: 'הדלקה', off: 'כיבוי' }, fan: { on: 'הדלקה', off: 'כיבוי' },
  boiler: { on: 'הדלקה', off: 'כיבוי' }, button: { on: 'הדלקה', off: 'כיבוי' },
  blind: { open: 'פתיחה', close: 'סגירה' },
  scene: { run: 'הפעלה' },
  media: { on: 'הדלקה', off: 'כיבוי' },
  receiver: { on: 'הדלקה', off: 'כיבוי', z2off: 'כיבוי אזור 2' },
  moment: { run: 'הפעלה' },
  group: { on: 'הדלקה', off: 'כיבוי' },          // a group of lights or devices, worked out again at the hour
  blindgroup: { open: 'פתיחה', close: 'סגירה' },
};
// the action that undoes another, for a rule's end hour
export const OPPOSITE: Record<string, string> = { on: 'off', open: 'close' };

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
    runMany: (key: string, steps: Step[], who: string) => Promise<{ ok: boolean; error?: string }>;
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
  // when the rule's end (the opposite action) is due on the given day
  dueEnd(r: Rule, day: Date): Date | null {
    if (!r.end || r.trigger === 'after-on' || !OPPOSITE[r.action]) return null;
    const [h, m] = r.end.split(':').map(Number);
    const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
    const start = this.due({ ...r, days: [] }, day);
    const startDay = start && t.getTime() <= start.getTime() ? new Date(day.getFullYear(), day.getMonth(), day.getDate() - 1) : day;
    if (r.days.length && !r.days.includes(startDay.getDay())) return null;
    return t;
  }
  next(r: Rule, now = new Date(), end = false): Date | null {
    for (let i = 0; i < 8; i++) {
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
      const t = end ? this.dueEnd(r, day) : this.due(r, day);
      if (t && t.getTime() > now.getTime() && !(i === 0 && (end ? r.lastEnd : r.last) === dayKey(now))) return t;
    }
    return null;
  }

  // the command that a rule's action stands for
  private command(r: Rule, entity = r.entity): [string, number | undefined] {
    // a boiler switched on by the timetable runs for the rule's own minutes and then switches itself off
    if (r.trigger !== 'after-on' && r.action === 'on' && this.deps.targets().find(t => t.id === entity)?.kind === 'boiler') return ['on', r.minutes];
    if (entity.startsWith('group:')) return [r.action, undefined];
    if (entity.startsWith('vitrea.')) return [r.action === 'run' ? 'on' : r.trigger === 'after-on' ? 'off' : r.action, undefined];
    if (r.action === 'z2off') return ['z2power', 0];
    return ['power', r.trigger === 'after-on' || r.action === 'off' ? 0 : 1];
  }
  private endCommand(r: Rule, entity = r.entity): [string, number | undefined] {
    const opp = OPPOSITE[r.action];
    return entity.startsWith('vitrea.') || entity.startsWith('group:') ? [opp, undefined] : ['power', 0];
  }
  // a rule of several things: one step per thing
  private steps(r: Rule, end: boolean): Step[] {
    return (r.items ?? [r.entity]).map(id => { const [action, value] = end ? this.endCommand(r, id) : this.command(r, id); return { id, action, value }; });
  }

  async tick(now = new Date()): Promise<void> {
    if (this.deps.paused?.()) {
      // Shabbat and festivals: the Shabbat clock alone runs the house (decided 12.12.2026). A weekday item that falls
      // due now is marked done for today, so it is neither carried out late after Shabbat nor reported as missed.
      this.onSince.clear(); this.offDone.clear();
      const today = dayKey(now);
      let changed = false;
      for (const r of this.rules) {
        if (!r.enabled || r.trigger === 'after-on') continue;
        for (const [t, key] of [[this.due(r, now), 'last'], [this.dueEnd(r, now), 'lastEnd']] as [Date | null, 'last' | 'lastEnd'][]) {
          if (!t || r[key] === today || now.getTime() < t.getTime()) continue;
          r[key] = today; changed = true;
          this.deps.log('info', `התזמון "${r.name}" דולג: שבת או חג`);
        }
      }
      if (changed) this.save();
      return;
    }
    for (const r of this.rules) {
      if (!r.enabled) continue;
      if (r.trigger === 'after-on') {
        const [action, value] = this.command(r);
        const on = this.deps.isOn(r.entity);
        if (!on) { this.onSince.delete(r.entity); this.offDone.delete(r.id); continue; }
        if (!this.onSince.has(r.entity)) this.onSince.set(r.entity, now.getTime());
        if (this.offDone.has(r.id) || now.getTime() - this.onSince.get(r.entity)! < r.minutes * 60000) continue;
        const res = await this.deps.run(r.entity, action, value, `תזמון · ${r.name}`);
        if (res.ok) this.offDone.add(r.id);
        continue;
      }
      const today = dayKey(now);
      const jobs: [Date | null, 'last' | 'lastEnd'][] = [[this.due(r, now), 'last'], [this.dueEnd(r, now), 'lastEnd']];
      for (const [t, key] of jobs) {
        if (!t || r[key] === today || now.getTime() < t.getTime()) continue;
        if (now.getTime() - t.getTime() > LATE_MS) {
          if (!this.complained.has(r.id + key + today)) { this.complained.add(r.id + key + today); r[key] = today; this.save(); this.deps.log('warn', `התזמון "${r.name}" לא בוצע היום (המערכת או הבקר לא היו זמינים בזמן)`); }
          continue;
        }
        const who = `תזמון · ${r.name}`;
        const res = r.items?.length ? await this.deps.runMany(`${r.id}|${key}`, this.steps(r, key === 'lastEnd'), who)
          : await this.deps.run(r.entity, ...(key === 'lastEnd' ? this.endCommand(r) : this.command(r)), who);
        if (res.ok) { r[key] = today; this.save(); }      // on failure it is tried again every half minute, for 10 minutes
      }
    }
  }
  start(): void { this.timer = setInterval(() => { void this.tick().catch(() => {}); }, 30000); }
  stop(): void { if (this.timer) clearInterval(this.timer); }

  list(): unknown {
    const now = new Date(), s = sun(now, this.loc.lat, this.loc.lon);
    return {
      rules: this.rules.map(r => ({ ...r, end: r.end ?? '', next: this.next(r, now)?.getTime() ?? null, nextEnd: this.next(r, now, true)?.getTime() ?? null })),
      sun: { sunrise: s.sunrise.getTime(), sunset: s.sunset.getTime() },
      targets: this.deps.targets(), actions: ACTIONS,
    };
  }
  upsert(b: Record<string, unknown>): Rule {
    const all = this.deps.targets();
    // one thing (entity) or several things done together (items)
    const ids = [...new Set((Array.isArray(b.items) && b.items.length ? b.items : [b.entity]).map(String))];
    const picked = ids.map(id => all.find(t => t.id === id));
    if (!picked.length || picked.some(t => !t)) throw new Error('בוחרים מה להפעיל');
    const list = picked as Target[], target = list[0];
    if (list.length > 1 && list.some(t => ALONE.has(t.kind))) throw new Error('רגע או תרחיש מתוזמנים לבד, לא יחד עם דברים אחרים');
    const trigger = String(b.trigger) as Rule['trigger'];
    if (!['time', 'sunrise', 'sunset', 'after-on'].includes(trigger)) throw new Error('בוחרים מתי');
    if (trigger === 'after-on' && list.length > 1) throw new Error('כיבוי אוטומטי נקבע לכל פריט בנפרד');
    const allowed = ACTIONS[target.kind] ?? {};
    let action = String(b.action ?? '');
    if (trigger === 'after-on') {
      if (target.kind === 'scene' || target.kind === 'blind' || target.kind === 'moment' || target.kind === 'group' || target.kind === 'blindgroup') throw new Error('כיבוי אוטומטי מתאים רק למה שנדלק ונכבה');
      action = 'off';
    } else if (!allowed[action]) throw new Error('הפעולה לא מתאימה לפריט הזה');
    const misfit = list.find(t => !ACTIONS[t.kind]?.[action]);
    if (misfit) throw new Error(`"${misfit.name}" לא יכול ${allowed[action]}. מוציאים אותו או מוסיפים תזמון נפרד`);
    const time = String(b.time ?? '');
    const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (trigger === 'time' && !hhmm.test(time)) throw new Error('חסרה שעה');
    // the end hour: only for an action that has an opposite; a boiler already runs for its own minutes
    let end = b.pair === '' || b.pair === false ? '' : String(b.end ?? '');
    if (trigger === 'after-on' || !OPPOSITE[action] || (target.kind === 'boiler' && action === 'on')) end = '';
    if (end && !hhmm.test(end)) throw new Error(`חסרה שעת ${allowed[OPPOSITE[action]] ?? 'סיום'}`);
    if (end && trigger === 'time' && end === time) throw new Error('שתי השעות זהות');
    const num = (v: unknown, lo: number, hi: number, def: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def; };
    const minutes = target.kind === 'boiler' && trigger !== 'after-on' ? num(b.minutes, 5, 240, 60) : num(b.minutes, 1, 720, 60), offset = num(b.offset, -180, 180, 0);
    const days = Array.isArray(b.days) ? [...new Set(b.days.map(Number).filter(d => d >= 0 && d <= 6))].sort() : [];
    let r = b.id ? this.rules.find(x => x.id === b.id) : undefined;
    if (!r) { r = { id: 's' + randomBytes(4).toString('hex'), name: '', enabled: true, entity: '', action: '', trigger, time: '', offset: 0, minutes: 60, days: [], last: '' }; this.rules.push(r); }
    const label = list.length > 1 ? `${target.name} ועוד ${list.length - 1}` : target.name;
    const what = trigger === 'after-on' ? `${label} · כיבוי אוטומטי` : `${label} · ${allowed[action]}${end ? ' ו' + allowed[OPPOSITE[action]] : ''}${target.kind === 'boiler' && action === 'on' ? ` ל-${minutes} דק׳` : ''}`;
    if (list.length > 1) r.items = list.map(t => t.id); else delete r.items;
    // a name the family typed stays; a name the hub made follows what the rule does (e.g. after an item is taken out)
    const given = String(b.name ?? '').trim().slice(0, 60);
    const custom = !!given && (given !== r.name || !!r.custom);
    if (custom) r.custom = true; else delete r.custom;
    Object.assign(r, { entity: target.id, action, trigger, time: trigger === 'time' ? time : '', offset, minutes, days: days.length === 7 ? [] : days,
      name: custom ? given : what, enabled: b.enabled === undefined ? r.enabled : !!b.enabled, last: '', end, lastEnd: '' });
    // a rule saved after today's hour has passed starts tomorrow, not immediately
    const t = this.due(r, new Date()), te = this.dueEnd(r, new Date());
    if (t && t.getTime() <= Date.now()) r.last = dayKey(new Date());
    if (te && te.getTime() <= Date.now()) r.lastEnd = dayKey(new Date());
    this.save();
    return r;
  }
  toggle(id: string, enabled: boolean): void {
    const r = this.rules.find(x => x.id === id);
    if (!r) throw new Error('תזמון לא קיים');
    r.enabled = enabled; this.save();
  }
  /** a moment was renamed: rules that run it follow the new name */
  retarget(from: string, to: string): void {
    let n = 0;
    for (const r of this.rules) {
      if (r.entity === from) { r.entity = to; n++; }
      if (r.items?.includes(from)) { r.items = r.items.map(x => x === from ? to : x); n++; }
    }
    if (n) this.save();
  }
  /** names of the rules that run this entity */
  usedBy(entity: string): string[] { return this.rules.filter(r => r.entity === entity || r.items?.includes(entity)).map(r => r.name); }
  remove(id: string): void { this.rules = this.rules.filter(x => x.id !== id); this.save(); }
}
