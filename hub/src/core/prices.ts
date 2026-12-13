import { gunzipSync } from 'node:zlib';

// Supermarket price files. Israeli law (price transparency, 2014) makes the big chains publish a full price file
// for every store, several times a day. We read only those public files: no account, no password, nothing bought.
// Checked 13.12.2026:
//   Shufersal: prices.shufersal.co.il, open listing, store 413 = "שופרסל ONLINE" (the delivery site).
//   Osher Ad, Rami Levy and others: url.publishedprices.co.il, the public login is the chain's user name with an EMPTY password.
// One login per run, no retries in a loop.

export type Chain = {
  id: string; name: string; kind: 'shufersal' | 'cerberus'; chainId: string;
  user?: string;            // cerberus public user name (not a secret: published by the state, empty password)
  store?: string;           // store number; empty = the chain's largest file (normally the online store)
  enabled: boolean;
  delivery?: number | null; // delivery fee in ₪ (null = not known yet)
  min?: number | null;      // minimum order
  free?: number | null;     // free delivery above this sum
  search?: string;          // the chain's site search address, {q} = product name
  account?: boolean;        // the family has a delivery account there (set by a parent in the app)
};
// The chains' online stores, where a parent opens an account and orders. Checked 14.12.2026.
export const CHAIN_SITES: Record<string, string> = {
  osherad: 'https://osherad.co.il/',
  ramilevy: 'https://www.rami-levy.co.il/he',
  shufersal: 'https://www.shufersal.co.il/online/he/',
};
export type PriceRow = { code: string; name: string; maker: string; price: number; unitPrice: number | null; unit: string; qty: string; weighted: boolean };

export const DEFAULT_CHAINS: Chain[] = [
  { id: 'osherad', name: 'אושר עד', kind: 'cerberus', user: 'osherad', chainId: '7290103152017', enabled: true, delivery: null, min: null, free: null, search: '' },
  { id: 'ramilevy', name: 'רמי לוי', kind: 'cerberus', user: 'RamiLevi', chainId: '7290058140886', enabled: true, delivery: null, min: null, free: null, search: 'https://www.rami-levy.co.il/he/online/search?q={q}' },
  { id: 'shufersal', name: 'שופרסל', kind: 'shufersal', chainId: '7290027600007', store: '413', enabled: true, delivery: null, min: null, free: null, search: 'https://www.shufersal.co.il/online/he/search?text={q}' },
];

const UA = 'KLEIN-home/1.0';
const T = () => AbortSignal.timeout(90_000);

function decode(buf: Buffer): string {
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  const s = buf.toString('utf8');
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}
const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

export function parseItems(xml: string): PriceRow[] {
  const out: PriceRow[] = [];
  for (const m of xml.matchAll(/<Item>([\s\S]*?)<\/Item>/gi)) {
    const f: Record<string, string> = {};
    for (const t of m[1].matchAll(/<(\w+)>([^<]*)<\/\1>/g)) f[t[1].toLowerCase()] = unesc(t[2]);
    const code = (f.itemcode ?? '').replace(/^0+/, '');
    const price = parseFloat(f.itemprice);
    if (!code || !(price > 0) || f.itemstatus === '0') continue;
    out.push({
      code, name: f.itemname || f.manufactureritemdescription || '', maker: f.manufacturername || f.manufacturename || '',
      price, unitPrice: parseFloat(f.unitofmeasureprice) || null, unit: f.unitofmeasure || '', qty: f.quantity || '',
      weighted: f.bisweighted === '1',
    });
  }
  return out;
}

async function shufersal(c: Chain): Promise<{ store: string; file: string; rows: PriceRow[] }> {
  const store = c.store || '413';
  const r = await fetch(`https://prices.shufersal.co.il/FileObject/UpdateCategory?catID=2&storeId=${encodeURIComponent(store)}`, { headers: { 'User-Agent': UA }, signal: T() });
  const html = await r.text();
  const href = html.match(/href="(https:\/\/pricesprodpublic\.blob\.core\.windows\.net\/[^"]+)"/)?.[1]?.replace(/&amp;/g, '&');
  if (!href) throw new Error('לא נמצא קובץ מחירים באתר שופרסל');
  const file = href.split('?')[0].split('/').pop() ?? '';
  const g = await fetch(href, { headers: { 'User-Agent': UA }, signal: T() });
  if (!g.ok) throw new Error('הורדת הקובץ נכשלה (' + g.status + ')');
  return { store, file, rows: parseItems(decode(Buffer.from(await g.arrayBuffer()))) };
}

async function cerberus(c: Chain): Promise<{ store: string; file: string; rows: PriceRow[] }> {
  const base = 'https://url.publishedprices.co.il';
  const jar = new Map<string, string>();
  const go = async (path: string, init: { method?: string; body?: string; form?: boolean } = {}) => {
    const headers: Record<string, string> = { 'User-Agent': UA, Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') };
    if (init.form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; headers['X-Requested-With'] = 'XMLHttpRequest'; }
    const r = await fetch(base + path, { method: init.method ?? 'GET', body: init.body, headers, redirect: 'manual', signal: T() });
    for (const h of r.headers.getSetCookie()) { const kv = h.split(';')[0]; const i = kv.indexOf('='); if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); }
    return r;
  };
  const token = (html: string) => html.match(/name="csrftoken"\s+content="([^"]+)"/)?.[1] ?? '';
  let tok = token(await (await go('/login')).text());
  const login = await go('/login/user', { method: 'POST', form: true, body: new URLSearchParams({ r: '', username: c.user ?? '', password: '', csrftoken: tok }).toString() });
  await login.text();
  if (login.status !== 302 || /login/.test(login.headers.get('location') ?? '')) throw new Error('הכניסה הציבורית לאתר המחירים נכשלה');
  tok = token(await (await go('/file')).text());
  const dir = await go('/file/json/dir', { method: 'POST', form: true, body: `sEcho=1&iColumns=5&iDisplayStart=0&iDisplayLength=100000&mDataProp_0=fname&sSearch=&cd=%2F&csrftoken=${encodeURIComponent(tok)}` });
  const files = ((await dir.json()) as { aaData?: { fname: string; size: number; time: string }[] }).aaData ?? [];
  const re = new RegExp(`^PriceFull${c.chainId}-\\d+-(\\d+)-`, 'i');
  const latest = new Map<number, { fname: string; size: number; time: string }>();
  for (const f of files) {
    const m = f.fname.match(re); if (!m) continue;
    const s = Number(m[1]); const cur = latest.get(s);
    if (!cur || f.time > cur.time) latest.set(s, f);
  }
  if (!latest.size) throw new Error('אין קובץ מחירים מלא באתר');
  let pick: { fname: string; size: number; time: string } | undefined;
  if (c.store) pick = latest.get(Number(c.store));
  else pick = [...latest.values()].sort((a, b) => b.size - a.size)[0];   // the biggest store file: normally the online / delivery store
  if (!pick) throw new Error('לא נמצא קובץ לסניף ' + c.store);
  const store = String(Number(pick.fname.match(re)![1]));
  const g = await go('/file/d/' + encodeURIComponent(pick.fname));
  if (!g.ok) throw new Error('הורדת הקובץ נכשלה (' + g.status + ')');
  return { store, file: pick.fname, rows: parseItems(decode(Buffer.from(await g.arrayBuffer()))) };
}

export function fetchChain(c: Chain): Promise<{ store: string; file: string; rows: PriceRow[] }> {
  return c.kind === 'shufersal' ? shufersal(c) : cerberus(c);
}
