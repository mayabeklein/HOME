// The weekly Torah portion read in Israel on a given Shabbat, worked out here from the Hebrew calendar alone.
// The year's portions are laid between fixed points: Bereshit right after Simchat Torah, Tzav (Metzora in a
// leap year) on the last Shabbat before Pesach, Bamidbar before Shavuot, Devarim on the Shabbat before Tisha
// B'Av, and Haazinu on the last Shabbat before Sukkot. Inside each stretch, when there are fewer Shabbatot than
// portions, the customary pairs are read together. Checked against Hebcal for many years (decisions.md).

export const PARASHOT = ['בראשית', 'נח', 'לך לך', 'וירא', 'חיי שרה', 'תולדות', 'ויצא', 'וישלח', 'וישב', 'מקץ', 'ויגש', 'ויחי',
  'שמות', 'וארא', 'בא', 'בשלח', 'יתרו', 'משפטים', 'תרומה', 'תצוה', 'כי תשא', 'ויקהל', 'פקודי',
  'ויקרא', 'צו', 'שמיני', 'תזריע', 'מצורע', 'אחרי מות', 'קדושים', 'אמור', 'בהר', 'בחוקותי',
  'במדבר', 'נשא', 'בהעלותך', 'שלח', 'קרח', 'חוקת', 'בלק', 'פינחס', 'מטות', 'מסעי',
  'דברים', 'ואתחנן', 'עקב', 'ראה', 'שופטים', 'כי תצא', 'כי תבוא', 'נצבים', 'וילך', 'האזינו'];

const MONTHS = ['Tishri', 'Heshvan', 'Kislev', 'Tevet', 'Shevat', 'Adar I', 'Adar', 'Adar II', 'Nisan', 'Iyar', 'Sivan', 'Tamuz', 'Av', 'Elul'];
const fmt = new Intl.DateTimeFormat('en-u-ca-hebrew', { day: 'numeric', month: 'long', year: 'numeric' });
type HD = { y: number; k: number };                       // k = month * 100 + day, in the order of the year from Tishri
function hd(d: Date): HD {
  const p = Object.fromEntries(fmt.formatToParts(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12)).map(x => [x.type, x.value]));
  return { y: Number(p.year), k: MONTHS.indexOf(p.month) * 100 + Number(p.day) };
}
const leap = (y: number) => (7 * y + 1) % 19 < 7;
const K = (month: string, day: number) => MONTHS.indexOf(month) * 100 + day;

// Shabbatot of Hebrew year y that have their own festival reading in Israel (no weekly portion).
function festive(k: number): boolean {
  return k === K('Tishri', 1) || k === K('Tishri', 2) || k === K('Tishri', 10) || (k >= K('Tishri', 15) && k <= K('Tishri', 22))
    || (k >= K('Nisan', 15) && k <= K('Nisan', 21)) || k === K('Sivan', 6);
}

// Lay portions [from..to] over the given number of Shabbatot, joining pairs in the given order when short.
function lay(from: number, to: number, slots: number, pairs: number[]): string[] {
  let need = to - from + 1 - slots;
  const join = new Set(pairs.filter(p => p >= from && p < to).filter(() => need-- > 0));
  const out: string[] = [];
  for (let i = from; i <= to; i++) { if (join.has(i)) { out.push(`${PARASHOT[i]}-${PARASHOT[i + 1]}`); i++; } else out.push(PARASHOT[i]); }
  return out;
}

export function parasha(day: Date): string | null {
  if (day.getDay() !== 6) return null;
  const me = hd(day);
  if (festive(me.k)) return null;
  // the cycle runs from Simchat Torah of year y to Sukkot of year y+1 (Pesach, Shavuot and Tisha B'Av are in y)
  const y = me.k > K('Tishri', 22) ? me.y : me.y - 1;
  // every Shabbat of the cycle with its place in it (hebrew year offset * 10000 + month/day)
  const pos = (h: HD) => (h.y - y) * 10000 + h.k;
  const sats: { t: number; p: number }[] = [];
  const first = new Date(day.getFullYear(), day.getMonth(), day.getDate() - 400);
  for (let d = first; d.getTime() <= day.getTime() + 60 * 86400000; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    if (d.getDay() !== 6) continue;
    const h = hd(d), p = pos(h);
    if (p > K('Tishri', 22) && p < 10000 + K('Tishri', 15) && !festive(h.k)) sats.push({ t: d.getTime(), p });
  }
  // [until (not included), usual last portion, pairs that may be joined, in order]. The usual last portion is
  // Tzav (Metzora in a leap year) before Pesach, Bamidbar before Shavuot, Devarim before Tisha B'Av, Haazinu
  // before Sukkot. When a stretch has more Shabbatot than portions, it simply reads on into the next one.
  const N = 10000;
  const stretches: [number, number, number[]][] = [
    [K('Nisan', 15), leap(y) ? 27 : 24, [21, 26]],
    [K('Sivan', 7), 33, [26, 28, 31]],
    [K('Av', 10), 43, [41, 38]],
    [N + K('Tishri', 15), 52, [50]],
  ];
  const today = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  let lo = 0, from = 0;
  for (const [hi, usual, pairs] of stretches) {
    const list = sats.filter(s => s.p >= lo && s.p < hi), to = Math.max(usual, from + list.length - 1);
    const i = list.findIndex(s => s.t === today);
    if (i >= 0) return lay(from, to, list.length, pairs)[i] ?? null;
    lo = hi; from = to + 1;
  }
  return null;
}
