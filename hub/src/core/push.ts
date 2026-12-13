// Notifications to the family's iPhones (Web Push), built here with node:crypto only: no outside library, no account.
// The phone gives us an address at Apple's push service plus two keys; we encrypt each message for that phone alone
// (RFC 8291, aes128gcm) and sign the request with our own key pair (VAPID, RFC 8292). Apple sees only ciphertext.
// Keys and subscriptions live in data/ (gitignored) and are never printed.
import { createECDH, createHmac, createCipheriv, createPrivateKey, randomBytes, sign } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Viewer } from './family.ts';

type Send = (res: ServerResponse, code: number, body: unknown) => void;
type Sub = { person: string; endpoint: string; p256dh: string; auth: string; added: number; ua?: string };
export type Note = { title: string; body: string; url?: string; tag?: string };

const b64u = (b: Buffer) => b.toString('base64url');
const unb64u = (s: string) => Buffer.from(s, 'base64url');
// Only the real push services: the hub never posts to an address a phone made up.
const PUSH_HOSTS = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
const SUBJECT = 'https://kleinfamly.duckdns.org';

// RFC 8291: encrypt one message for one phone.
export function encrypt(plain: Buffer, p256dh: Buffer, auth: Buffer, salt = randomBytes(16)): Buffer {
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
  const asPub = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(p256dh);
  const hmac = (k: Buffer, d: Buffer) => createHmac('sha256', k).update(d).digest();
  const prkKey = hmac(auth, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), p256dh, asPub, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const c = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([plain, Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21); salt.copy(head, 0); head.writeUInt32BE(4096, 16); head[20] = asPub.length;
  return Buffer.concat([head, asPub, body]);
}

export class Push {
  private file: string;
  private keysFile: string;
  private subs: Sub[] = [];
  private pub!: Buffer;              // 65-byte uncompressed public key, given to the phone
  private key!: ReturnType<typeof createPrivateKey>;
  private log: (level: 'info' | 'warn', msg: string) => void;
  private last = new Map<string, number>();   // tag -> when it was last sent (no repeats inside the quiet time)

  constructor(dataDir: string, log: (level: 'info' | 'warn', msg: string) => void) {
    this.log = log;
    this.file = join(dataDir, 'push-subs.json');
    this.keysFile = join(dataDir, 'push-vapid.json');
    if (existsSync(this.file)) { try { this.subs = JSON.parse(readFileSync(this.file, 'utf8')); } catch { this.subs = []; } }
    let k: { pub: string; d: string };
    if (existsSync(this.keysFile)) k = JSON.parse(readFileSync(this.keysFile, 'utf8'));
    else {
      const e = createECDH('prime256v1'); e.generateKeys();
      k = { pub: b64u(e.getPublicKey()), d: b64u(e.getPrivateKey()) };
      writeFileSync(this.keysFile, JSON.stringify(k), { mode: 0o600 });
    }
    this.pub = unb64u(k.pub);
    this.key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: k.d, x: b64u(this.pub.subarray(1, 33)), y: b64u(this.pub.subarray(33, 65)) } });
  }

  private save() { const t = this.file + '.tmp'; writeFileSync(t, JSON.stringify(this.subs, null, 1), { mode: 0o600 }); renameSync(t, this.file); }

  publicKey(): string { return b64u(this.pub); }
  count(person?: string): number { return this.subs.filter(s => !person || s.person === person).length; }

  private jwt(aud: string): string {
    const h = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
    const p = b64u(Buffer.from(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT })));
    const s = sign('sha256', Buffer.from(h + '.' + p), { key: this.key, dsaEncoding: 'ieee-p1363' });
    return `${h}.${p}.${b64u(s)}`;
  }

  private async one(s: Sub, n: Note): Promise<'ok' | 'gone' | 'fail'> {
    const u = new URL(s.endpoint);
    const body = encrypt(Buffer.from(JSON.stringify(n)), unb64u(s.p256dh), unb64u(s.auth));
    try {
      const r = await fetch(s.endpoint, {
        method: 'POST', body, signal: AbortSignal.timeout(15000),
        headers: { 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '3600', urgency: 'high', authorization: `vapid t=${this.jwt(u.origin)}, k=${this.publicKey()}` },
        // No Topic header: Apple rejected one on 13.12.2026 (400 BadWebPushTopic). It is optional;
        // the tag inside the payload still lets the phone replace an older note of the same kind.
      });
      if (r.status === 404 || r.status === 410) return 'gone';
      if (r.status >= 400) { this.log('warn', `התראה לטלפון נדחתה (${r.status}) ${(await r.text()).slice(0, 120)}`); return 'fail'; }
      return 'ok';
    } catch (e) { this.log('warn', 'התראה לטלפון לא יצאה: ' + (e instanceof Error ? e.message : String(e))); return 'fail'; }
  }

  // Send to these people's phones. `quietMin`: the same tag is not sent again within that many minutes.
  async send(people: string[], n: Note, quietMin = 0): Promise<number> {
    if (n.tag && quietMin) { const t = this.last.get(n.tag) ?? 0; if (Date.now() - t < quietMin * 60000) return 0; this.last.set(n.tag, Date.now()); }
    const to = this.subs.filter(s => people.includes(s.person));
    let ok = 0; const gone = new Set<string>();
    await Promise.all(to.map(async s => { const r = await this.one(s, n); if (r === 'ok') ok++; if (r === 'gone') gone.add(s.endpoint); }));
    if (gone.size) { this.subs = this.subs.filter(s => !gone.has(s.endpoint)); this.save(); }
    return ok;
  }

  // /api/push/* . Every family member with a paired phone may turn it on for themselves; who gets which alert is decided in main.ts.
  async handle(req: IncomingMessage, res: ServerResponse, p: string, v: Viewer, send: Send, readJson: (req: IncomingMessage, max?: number) => Promise<any>): Promise<boolean> {
    if (!p.startsWith('/api/push/')) return false;
    const me = v.person?.id;
    if (p === '/api/push/key') { send(res, 200, { ok: true, key: this.publicKey(), mine: me ? this.count(me) : 0 }); return true; }
    if (req.method !== 'POST') { send(res, 405, { ok: false, error: 'POST only' }); return true; }
    if (!me) { send(res, 400, { ok: false, error: 'רק מטלפון של בן משפחה' }); return true; }
    let b: any; try { b = await readJson(req, 4096); } catch { send(res, 400, { ok: false, error: 'בקשה לא תקינה' }); return true; }
    const endpoint = String(b?.endpoint ?? '');
    if (p === '/api/push/subscribe') {
      let host = ''; try { const u = new URL(endpoint); if (u.protocol === 'https:') host = u.hostname; } catch { /* not a URL */ }
      const p256dh = String(b?.keys?.p256dh ?? ''), auth = String(b?.keys?.auth ?? '');
      if (!host || !PUSH_HOSTS.some(r => r.test(host)) || unb64u(p256dh).length !== 65 || unb64u(auth).length !== 16) { send(res, 400, { ok: false, error: 'כתובת התראות לא מוכרת' }); return true; }
      this.subs = this.subs.filter(s => s.endpoint !== endpoint);
      this.subs.push({ person: me, endpoint, p256dh, auth, added: Date.now(), ua: String(req.headers['user-agent'] ?? '').slice(0, 80) });
      this.save();
      this.log('info', `${v.person!.name} הפעיל/ה התראות בטלפון`);
      send(res, 200, { ok: true }); return true;
    }
    if (p === '/api/push/unsubscribe') {
      const before = this.subs.length;
      this.subs = this.subs.filter(s => !(s.endpoint === endpoint && s.person === me));
      if (this.subs.length !== before) { this.save(); this.log('info', `${v.person!.name} כיבה/תה התראות בטלפון`); }
      send(res, 200, { ok: true }); return true;
    }
    if (p === '/api/push/test') {
      const n = await this.send([me], { title: 'KLEIN', body: 'ההתראות עובדות. כך ייראו הודעות מהבית.', url: './', tag: 'test' });
      send(res, 200, { ok: n > 0, sent: n, error: n ? undefined : 'ההודעה לא יצאה' }); return true;
    }
    send(res, 404, { ok: false }); return true;
  }
}
