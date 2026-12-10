import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import { createSocket } from 'node:dgram';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { PollAdapter } from './base.ts';
import { httpText, arpTable } from '../core/net.ts';
import type { DeviceConfig } from '../types.ts';

// Samsung Tizen TV. It talks on three channels:
// 1. Status on :8001/api/v2/ (on or standby, model). Needs no approval.
// 2. Volume and mute on :9197, the TV's standard media-renderer service (UPnP RenderingControl).
//    Reads and sets the exact level. Needs no approval, so volume works even before the TV approved KLEIN.
// 3. The remote-control channel (secure WebSocket on :8002) for keys and power. The first connection makes the TV
//    ask on screen whether to allow "KLEIN"; after that it hands out a token, kept in config/secrets.local.json.
//    One connection is kept open and reused, and commands go through it one at a time, so the TV is not
//    flooded with parallel connections (each of which can raise its own approval prompt).
// Turning on from full standby: a wake-up packet to the TV's network card (its address is remembered in the secrets file).
const KEYS: Record<string, string> = {
  home: 'KEY_HOME', back: 'KEY_RETURN', up: 'KEY_UP', down: 'KEY_DOWN', left: 'KEY_LEFT', right: 'KEY_RIGHT',
  ok: 'KEY_ENTER', source: 'KEY_SOURCE', chup: 'KEY_CHUP', chdown: 'KEY_CHDOWN', play: 'KEY_PLAY', pause: 'KEY_PAUSE',
  volup: 'KEY_VOLUP', voldown: 'KEY_VOLDOWN', mute: 'KEY_MUTE',
};
const ASK_AFTER_MS = 2500;      // a known TV answers in well under a second; longer means it shows the approval prompt
const APPROVE_MS = 35000;       // how long the TV keeps its approval prompt open
const IDLE_MS = 5 * 60000;      // close the remote connection after 5 quiet minutes; it reopens in a fraction of a second
const NOT_APPROVED = 'לא התקבל אישור על מסך הטלוויזיה. בוחרים שם "אפשר" ומנסים שוב';

function frame(opcode: number, payload: Buffer): Buffer {
  const mask = randomBytes(4);
  const head = payload.length < 126 ? Buffer.from([0x80 | opcode, 0x80 | payload.length]) : Buffer.from([0x80 | opcode, 0x80 | 126, payload.length >> 8, payload.length & 255]);
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
  return Buffer.concat([head, mask, body]);
}

// ---- volume channel (UPnP RenderingControl on :9197) ----
async function upnp(ip: string, action: string, args = ''): Promise<string> {
  const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="urn:schemas-upnp-org:service:RenderingControl:1"><InstanceID>0</InstanceID><Channel>Master</Channel>${args}</u:${action}></s:Body></s:Envelope>`;
  return httpText(`http://${ip}:9197/upnp/control/RenderingControl1`, 3000, {
    method: 'POST', body,
    headers: { 'content-type': 'text/xml; charset="utf-8"', soapaction: `"urn:schemas-upnp-org:service:RenderingControl:1#${action}"` },
  });
}
const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}>([^<]*)<`))?.[1];

// ---- remote channel (WebSocket on :8002), kept open between commands ----
class Remote {
  private s: TLSSocket | null = null;
  private ready: Promise<void> | null = null;
  private idle: NodeJS.Timeout | undefined;
  private ip: string;
  private onToken: (t: string) => void;
  private onAsk: (asking: boolean) => void;

  constructor(ip: string, onToken: (t: string) => void, onAsk: (asking: boolean) => void) {
    this.ip = ip; this.onToken = onToken; this.onAsk = onAsk;
  }

  get open(): boolean { return !!this.s && !!this.ready; }

  // Resolves once the TV accepted us. With a valid token that takes a moment; otherwise the TV shows its prompt.
  connect(token: string): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      const name = Buffer.from('KLEIN').toString('base64');
      const path = `/api/v2/channels/samsung.remote.control?name=${name}${token ? '&token=' + encodeURIComponent(token) : ''}`;
      // The TV signs its own certificate; it is a device on the home network, addressed by its fixed IP.
      const s = tlsConnect({ host: this.ip, port: 8002, rejectUnauthorized: false });
      this.s = s;
      s.setKeepAlive(true, 30000);
      let buf = Buffer.alloc(0), upgraded = false, settled = false;
      const ask = setTimeout(() => this.onAsk(true), ASK_AFTER_MS);
      const timer = setTimeout(() => settle(new Error(NOT_APPROVED)), APPROVE_MS);
      const settle = (err?: Error) => {
        if (settled) return;
        settled = true; clearTimeout(timer); clearTimeout(ask); this.onAsk(false);
        if (err) { this.drop(); reject(err); } else { this.touch(); resolve(); }
      };
      // 'on', not 'once': a connection can fail again later, and an unheard error would stop the whole hub.
      s.on('error', e => { settle(new Error('אין חיבור לטלוויזיה: ' + e.message)); if (this.s === s) this.drop(); });
      s.on('close', () => { settle(new Error('הטלוויזיה סגרה את החיבור')); if (this.s === s) this.drop(); });
      s.once('secureConnect', () => {
        s.write(`GET ${path} HTTP/1.1\r\nHost: ${this.ip}:8002\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      const onMessage = (text: string) => {
        let msg: { event?: string; data?: { token?: string } };
        try { msg = JSON.parse(text); } catch { return; }
        if (msg.event === 'ms.channel.unauthorized') return settle(new Error('הטלוויזיה חסמה את KLEIN. בטלוויזיה: הגדרות › כללי › מנהל התקנים חיצוניים › מנהל חיבור התקנים › רשימת התקנים, ושם לאפשר את KLEIN'));
        if (msg.event === 'ms.channel.timeOut') return settle(new Error(NOT_APPROVED));
        if (msg.event !== 'ms.channel.connect') return;
        if (msg.data?.token) this.onToken(String(msg.data.token));
        settle();
      };
      s.on('data', chunk => {
        buf = Buffer.concat([buf, chunk]);
        if (!upgraded) {
          const i = buf.indexOf('\r\n\r\n');
          if (i < 0) return;
          if (!/^HTTP\/1\.1 101/.test(buf.subarray(0, i).toString('latin1'))) return settle(new Error('הטלוויזיה דחתה את החיבור'));
          upgraded = true; buf = buf.subarray(i + 4);
        }
        for (;;) {
          if (buf.length < 2) return;
          let len = buf[1] & 127, off = 2;
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
          else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
          if (buf.length < off + len) return;
          const op = buf[0] & 15, payload = buf.subarray(off, off + len);
          buf = buf.subarray(off + len);
          if (op === 1) onMessage(payload.toString('utf8'));
          else if (op === 9) s.write(frame(10, payload));
          else if (op === 8) { settle(new Error('הטלוויזיה סגרה את החיבור')); if (this.s === s) this.drop(); return; }
        }
      });
    });
    return this.ready;
  }

  key(k: string): void {
    if (!this.s) throw new Error('אין חיבור לטלוויזיה');
    this.s.write(frame(1, Buffer.from(JSON.stringify({ method: 'ms.remote.control', params: { Cmd: 'Click', DataOfCmd: k, Option: 'false', TypeOfRemote: 'SendRemoteKey' } }))));
    this.touch();
  }

  private touch(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.drop(), IDLE_MS);
  }

  drop(): void {
    clearTimeout(this.idle);
    const s = this.s;
    this.s = null; this.ready = null;
    s?.destroy();
  }
}

function wake(mac: string): Promise<void> {
  const b = Buffer.from(mac.replace(/[-:]/g, ''), 'hex');
  const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => b)]);
  return new Promise(resolve => {
    const u = createSocket('udp4');
    u.once('error', () => { u.close(); resolve(); });
    u.bind(() => { u.setBroadcast(true); u.send(packet, 9, '255.255.255.255', () => { u.close(); resolve(); }); });
  });
}

export class SamsungAdapter extends PollAdapter {
  secretsPath: string;
  power = 'standby';
  asking = false;                 // the TV is showing its "allow KLEIN?" prompt right now
  lastError: string | null = null;
  private remote: Remote;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(d: DeviceConfig, secretsPath: string) {
    super(d, 15000);
    this.secretsPath = secretsPath;
    this.remote = new Remote(d.ip ?? '', t => { if (t !== this.token()) this.store({ token: t }); }, a => this.setAsking(a));
  }

  // ---- what is kept in the secrets file for this TV: its token and its network-card address ----
  private secrets(): Record<string, any> { return existsSync(this.secretsPath) ? JSON.parse(readFileSync(this.secretsPath, 'utf8')) : {}; }
  private mine(): { token?: string; mac?: string } { return this.secrets().samsung?.[this.d.id] ?? {}; }
  private token(): string { return String(this.mine().token ?? ''); }
  private store(patch: { token?: string; mac?: string }): void {
    const s = this.secrets();
    s.samsung = { ...(s.samsung ?? {}), [this.d.id]: { ...(s.samsung?.[this.d.id] ?? {}), ...patch } };
    writeFileSync(this.secretsPath, JSON.stringify(s, null, 2));
  }

  private setAsking(a: boolean): void {
    if (this.asking === a) return;
    this.asking = a;
    if (a) this.ctx?.log('info', this.d.id, `${this.d.name}: מחכה לאישור על מסך הטלוויזיה`);
    void this.refresh(0);
  }

  // Runs one command at a time, in order.
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  private async withRemote(fresh: boolean, fn: () => void): Promise<void> {
    if (fresh) this.remote.drop();
    try {
      await this.remote.connect(fresh ? '' : this.token());
      this.lastError = null;
      fn();
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
      throw e;
    }
  }

  async poll() {
    const ip = this.d.ip ?? '';
    const j = JSON.parse(await httpText(`http://${ip}:8001/api/v2/`));
    const dev = j.device ?? {};
    this.power = dev.PowerState === 'on' ? 'on' : 'standby';
    if (this.power !== 'on' && this.remote.open) this.remote.drop();
    if (!this.mine().mac) {                                   // remembered for waking the TV from full standby
      const mac = (await arpTable()).get(ip);
      if (mac) this.store({ mac });
    }
    let volume: number | null = null, mute: boolean | null = null;
    if (this.power === 'on') {
      try {
        volume = Number(tag(await upnp(ip, 'GetVolume'), 'CurrentVolume'));
        mute = tag(await upnp(ip, 'GetMute'), 'CurrentMute') === '1';
        if (!Number.isFinite(volume)) volume = null;
      } catch { volume = null; /* the volume channel is optional; keys still work */ }
    }
    const paired = !!this.token();
    const controls = new Set<string>(volume === null ? [] : ['volume', 'mute']);
    for (const c of paired ? ['power', 'volume', 'mute', 'remote', 'repair'] : ['pair']) controls.add(c);
    return {
      power: this.power,
      model: dev.modelName ?? null,
      paired,
      asking: this.asking,
      remoteError: this.lastError,
      ...(volume === null ? {} : { volume, mute }),
      controls: [...controls],
    };
  }

  async command(action: string, value?: number): Promise<void> {
    const ip = this.d.ip ?? '';
    if (action === 'pair' || action === 'repair') {
      if (this.power !== 'on') throw new Error('מדליקים קודם את הטלוויזיה בשלט, ואז מחברים');
      return this.serial(async () => {
        await this.withRemote(true, () => {});
        if (!this.token()) throw new Error('הטלוויזיה אישרה אבל לא נתנה מפתח');
        void this.refresh(200);
      });
    }

    // Volume and mute go through the volume channel when it answers: exact level, no approval needed.
    if (action === 'volup' || action === 'voldown' || action === 'volume' || action === 'mute') {
      if (this.power !== 'on') throw new Error('הטלוויזיה כבויה');
      const viaChannel = await this.serial(async () => {
        try {
          if (action === 'mute') {
            const want = value === undefined ? tag(await upnp(ip, 'GetMute'), 'CurrentMute') !== '1' : value === 1;
            await upnp(ip, 'SetMute', `<DesiredMute>${want ? 1 : 0}</DesiredMute>`);
          } else {
            const now = Number(tag(await upnp(ip, 'GetVolume'), 'CurrentVolume'));
            if (!Number.isFinite(now)) return false;
            const next = action === 'volume' ? Number(value) : now + (action === 'volup' ? 1 : -1);
            await upnp(ip, 'SetVolume', `<DesiredVolume>${Math.max(0, Math.min(100, Math.round(next)))}</DesiredVolume>`);
          }
          return true;
        } catch { return false; }
      });
      if (viaChannel) { void this.refresh(300); return; }
      if (action === 'volume') throw new Error('אין גישה לעוצמה של הטלוויזיה כרגע');
    }

    if (!this.token()) throw new Error('הטלוויזיה עוד לא חוברה ל-KLEIN');

    if (action === 'power') {
      const want = value === 1 ? 'on' : 'standby';
      if (want === this.power) return;
      const mac = this.mine().mac;
      if (want === 'on' && mac) await wake(mac);
      await this.serial(() => this.withRemote(false, () => this.remote.key('KEY_POWER')))
        .catch(e => { if (!(want === 'on' && mac)) throw e; });   // from full standby the wake-up packet is enough
      void this.refresh(4000);
      return;
    }

    const key = KEYS[action];
    if (!key) throw new Error('פקודה לא מוכרת');
    if (this.power !== 'on') throw new Error('הטלוויזיה כבויה');
    await this.serial(() => this.withRemote(false, () => this.remote.key(key)));
  }

  stop(): void {
    super.stop();
    this.remote.drop();
  }
}
