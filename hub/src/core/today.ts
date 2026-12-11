import { weekly, type Shabbat } from './shabbat.ts';

// "What's ahead" for the top of the home screen: today's Hebrew date, the next Shabbat or festival, the
// smaller days of the year (Hanukkah, Purim...), the family's birthdays, the weather outside, and a gentle
// word when something has been left running for long. Everything is worked out here in the hub; the app only shows it.

const DAY = 86400000;
const en = new Intl.DateTimeFormat('en-u-ca-hebrew', { day: 'numeric', month: 'long', year: 'numeric' });
const he = new Intl.DateTimeFormat('he-u-ca-hebrew', { day: 'numeric', month: 'long', year: 'numeric' });
const WEEKDAY = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const noon = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12);
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 12);
const parts = (f: Intl.DateTimeFormat, d: Date) => Object.fromEntries(f.formatToParts(noon(d)).map(x => [x.type, x.value]));

// Hebrew numerals (כ״א, ט״ו, תשפ״ז)
export function gematria(n: number): string {
  const U = ['', 'א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט'], T = ['', 'י', 'כ', 'ל', 'מ', 'נ', 'ס', 'ע', 'פ', 'צ'], H = ['', 'ק', 'ר', 'ש', 'ת'];
  let s = '', h = Math.floor(n / 100) % 10;
  while (h > 4) { s += 'ת'; h -= 4; }
  s += H[h];
  const r = n % 100;
  s += r === 15 ? 'טו' : r === 16 ? 'טז' : T[Math.floor(r / 10)] + U[r % 10];
  return s.length > 1 ? s.slice(0, -1) + '״' + s.slice(-1) : s + '׳';
}
export function hebrewDate(d: Date): string {
  const p = parts(he, d);
  return `${gematria(Number(p.day))} ב${p.month} ${gematria(Number(p.year) % 1000)}`;
}

// The smaller days of the year (no Shabbat rules, but worth knowing they are coming).
function minor(d: Date): string | null {
  const p = parts(en, d), key = `${p.month} ${p.day}`;
  // Hanukkah: eight days from 25 Kislev
  for (let i = 0; i < 8; i++) if (parts(en, addDays(d, -i)).month === 'Kislev' && parts(en, addDays(d, -i)).day === '25') return `חנוכה · יום ${i + 1}`;
  if (key === 'Shevat 15') return 'ט״ו בשבט';
  if (key === 'Adar 14' || key === 'Adar II 14') return 'פורים';
  if (key === 'Iyar 18') return 'ל״ג בעומר';
  if (key === 'Av 9' && d.getDay() !== 6) return 'תשעה באב';
  if (key === 'Av 10' && d.getDay() === 0) return 'תשעה באב';
  if (key === 'Av 15') return 'ט״ו באב';
  // Independence Day: 5 Iyar, moved earlier when it falls on Friday or Shabbat and later when it falls on Monday
  const iyar = (n: number) => { const q = parts(en, addDays(d, n)); return q.month === 'Iyar' && q.day === '5'; };
  const dow = d.getDay();
  if ((iyar(0) && dow >= 2 && dow <= 4) || (dow === 4 && (iyar(1) || iyar(2))) || (dow === 2 && iyar(-1))) return 'יום העצמאות';
  return null;
}

type Person = { name: string; birth: string };
type Upcoming = { kind: 'shabbat' | 'holiday' | 'minor' | 'birthday'; title: string; at: number; end?: number; now?: boolean; days: number; detail?: string };

// Short Hebrew words for the World Meteorological Organization weather codes used by Open-Meteo.
const SKY: [number, string, string][] = [
  [0, 'בהיר', 'sun'], [1, 'בהיר ברובו', 'sun'], [2, 'מעונן חלקית', 'partly'], [3, 'מעונן', 'cloud'],
  [48, 'ערפל', 'fog'], [57, 'טפטוף', 'rain'], [67, 'גשם', 'rain'], [77, 'שלג', 'snow'], [82, 'ממטרים', 'rain'],
  [86, 'שלג', 'snow'], [99, 'סופת רעמים', 'storm'],
];
const sky = (code: number) => SKY.find(([c]) => code <= c) ?? SKY[SKY.length - 1];

type Deps = {
  shabbat: () => Shabbat;
  people: () => Person[];
  running: () => { id: string; name: string; kind: string; room: string; since: number }[];
  // blinds and curtains that are open now (read from the house state, nothing is moved)
  open: () => { id: string; name: string; kind: string; room: string }[];
  // the internet check the hub already runs every 30 seconds
  net: () => { online: boolean; ms: number | null; since: number } | null;
  log: (level: 'info' | 'warn', msg: string) => void;
};

const SLOW_MS = 600;           // a plain connection to 1.1.1.1 normally takes a few tens of milliseconds
const RAIN_CHANCE = 50;        // percent, in the next three hours

export class Today {
  private weather: Record<string, unknown> | null = null;
  private fetched = 0;
  private rainSoon = 0;         // highest chance of rain in the next three hours, and whether it is raining now
  private rainNow = false;
  private rainWarned = 0;
  private place: { lat: number; lon: number };
  private deps: Deps;

  constructor(place: { lat: number; lon: number }, deps: Deps) {
    this.deps = deps;
    // Only a rough spot (about 10 km) leaves the house: the exact address stays in data/location.json.
    this.place = { lat: Math.round(place.lat * 10) / 10, lon: Math.round(place.lon * 10) / 10 };
    void this.refresh();
    setInterval(() => void this.refresh(), 30 * 60000).unref();
    // Rain on the way with blinds open: one line in the log (once per rain spell), the home screen shows it too.
    setInterval(() => this.watchRain(), 5 * 60000).unref();
  }

  private rain(can: (it: { id: string; name: string; kind: string; room: string }) => boolean = () => true) {
    if (!this.weather || Date.now() - this.fetched > 2 * 3600000) return null;
    if (!this.rainNow && this.rainSoon < RAIN_CHANCE) return null;
    const open = this.deps.open().filter(can);
    return { now: this.rainNow, chance: this.rainSoon, open: open.map(o => ({ name: o.name, room: o.room })) };
  }

  private watchRain(): void {
    const r = this.rain();
    if (!r || !r.open.length) return;
    if (Date.now() - this.rainWarned < 6 * 3600000) return;
    this.rainWarned = Date.now();
    this.deps.log('warn', `${r.now ? 'יורד גשם' : `צפוי גשם (${r.chance}%)`} ויש ${r.open.length} תריסים/וילונות פתוחים: ${r.open.map(o => o.name).join(', ')}`);
  }

  // Open-Meteo: free, no account and no key. If the internet is down the last reading stays, marked with its time.
  private async refresh(): Promise<void> {
    try {
      const q = `latitude=${this.place.lat}&longitude=${this.place.lon}&current=temperature_2m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&hourly=precipitation_probability&forecast_hours=3&timezone=Asia%2FJerusalem&forecast_days=2`;
      const r = await fetch(`https://api.open-meteo.com/v1/forecast?${q}`, { signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json() as { current: { temperature_2m: number; weather_code: number }; hourly?: { precipitation_probability?: number[] }; daily: { weather_code: number[]; temperature_2m_max: number[]; temperature_2m_min: number[]; precipitation_probability_max: number[] } };
      this.rainSoon = Math.max(0, ...(j.hourly?.precipitation_probability ?? []).map(Number).filter(Number.isFinite));
      this.rainNow = j.current.weather_code >= 51 && j.current.weather_code !== 77;
      const day = (i: number) => ({ max: Math.round(j.daily.temperature_2m_max[i]), min: Math.round(j.daily.temperature_2m_min[i]), rain: j.daily.precipitation_probability_max[i] ?? 0, text: sky(j.daily.weather_code[i])[1], icon: sky(j.daily.weather_code[i])[2] });
      this.weather = { temp: Math.round(j.current.temperature_2m), text: sky(j.current.weather_code)[1], icon: sky(j.current.weather_code)[2], today: day(0), tomorrow: day(1) };
      this.fetched = Date.now();
    } catch (e) {
      if (!this.weather || Date.now() - this.fetched > 3 * 3600000) this.deps.log('warn', `מזג האוויר לא התקבל · ${(e as Error).message}`);
    }
  }

  get(now = new Date(), can: (it: { id: string; name: string; kind: string; room: string }) => boolean = () => true) {
    const today = noon(now), out: Upcoming[] = [];
    const days = (t: Date) => Math.round((noon(t).getTime() - today.getTime()) / DAY);
    const sh = this.deps.shabbat();
    // Shabbat and the festivals, with the hour they come in (the family's own custom)
    let shabbats = 0;
    for (const w of sh.windows(now, 40)) {
      if (w.end.getTime() <= now.getTime()) continue;
      const kind = w.title === 'שבת' ? 'shabbat' : 'holiday';
      if (kind === 'shabbat' && shabbats++) continue;     // only the coming Shabbat, not the ones after it
      const par = w.title === 'שבת' ? weekly(w) : null;
      // at = candle lighting (sunset less the family's minutes), end = when it goes out
      out.push({ kind, title: w.title, at: w.start.getTime(), end: w.end.getTime(), now: w.start.getTime() <= now.getTime(), days: days(w.start), detail: par ? `פרשת ${par}` : undefined });
    }
    // the smaller days, counted once per stretch (Hanukkah shows once, as the day it is now or the day it starts)
    let last = '';
    for (let i = 0; i <= 40; i++) {
      const d = addDays(now, i), m = minor(d);
      const base = m?.split(' · ')[0] ?? '';
      if (!m || base === last) { last = base; continue; }
      last = base;
      out.push({ kind: 'minor', title: base, at: d.getTime(), days: i, detail: base === 'חנוכה' && i === 0 ? m.split(' · ')[1] : undefined });
    }
    // birthdays (Gregorian date; the age they turn)
    for (const p of this.deps.people()) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(p.birth || '');
      if (!m) continue;
      let next = new Date(today.getFullYear(), Number(m[2]) - 1, Number(m[3]), 12);
      if (next.getTime() < today.getTime()) next = new Date(today.getFullYear() + 1, Number(m[2]) - 1, Number(m[3]), 12);
      const d = days(next);
      if (d <= 60) out.push({ kind: 'birthday', title: p.name, at: next.getTime(), days: d, detail: `${next.getFullYear() - Number(m[1])}` });
    }
    out.sort((a, b) => a.days - b.days || a.at - b.at);

    // Left running for a long while (boilers 2 hours, heaters 3 hours)
    const LIMIT: Record<string, number> = { boiler: 2, switch: 3, fan: 3 };
    const remind = this.deps.running()
      .filter(r => LIMIT[r.kind] && can(r) && now.getTime() - r.since >= LIMIT[r.kind] * 3600000)
      .map(r => ({ name: r.name, kind: r.kind, hours: Math.floor((now.getTime() - r.since) / 3600000) }));

    // The internet: a line only when it is down or slow
    const n = this.deps.net();
    const net = !n ? null : !n.online ? { down: true, since: n.since } : (n.ms ?? 0) > SLOW_MS ? { slow: true, ms: n.ms } : null;

    // Friday from noon (or a festival eve): what the Shabbat clock will turn on and off, hour by hour
    let plan: { t: number; text: string }[] | null = null;
    const first = sh.windows(now, 1)[0];
    if (sh.s.enabled && first && first.start.getTime() > now.getTime() && days(first.start) === 0 && now.getHours() >= 12) {
      const l = sh.list(now) as { plan: { t: number; text: string }[] };
      plan = l.plan.filter(p => p.t >= now.getTime()).map(p => ({ t: p.t, text: p.text }));
    }

    return {
      net,
      rain: this.rain(can),
      plan,
      weekday: WEEKDAY[now.getDay()],
      date: `${now.getDate()}.${now.getMonth() + 1}.${now.getFullYear()}`,
      hebrew: hebrewDate(now),
      upcoming: out.slice(0, 6),
      weather: this.weather ? { ...this.weather, at: this.fetched } : null,
      remind,
    };
  }
}
