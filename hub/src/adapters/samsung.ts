import { connect as tlsConnect } from 'node:tls';
import { createSocket } from 'node:dgram';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { PollAdapter } from './base.ts';
import { httpText } from '../core/net.ts';
import type { DeviceConfig } from '../types.ts';

// Samsung Tizen TV.
// Status: device info on :8001/api/v2/ (needs no approval).
// Control: the TV's own remote-control channel (secure WebSocket on :8002). The first connection makes the TV
// ask on screen whether to allow "KLEIN"; after that it hands out a token, kept in config/secrets.local.json.
// Turning on from full standby: a wake-up packet to the TV's network card.
const KEYS: Record<string, string> = {
  volup: 'KEY_VOLUP', voldown: 'KEY_VOLDOWN', mute: 'KEY_MUTE', home: 'KEY_HOME', back: 'KEY_RETURN',
  up: 'KEY_UP', down: 'KEY_DOWN', left: 'KEY_LEFT', right: 'KEY_RIGHT', ok: 'KEY_ENTER', source: 'KEY_SOURCE',
  chup: 'KEY_CHUP', chdown: 'KEY_CHDOWN', play: 'KEY_PLAY', pause: 'KEY_PAUSE',
};

function frame(opcode: number, payload: Buffer): Buffer {
  const mask = randomBytes(4);
  const head = payload.length < 126 ? Buffer.from([0x80 | opcode, 0x80 | payload.length]) : Buffer.from([0x80 | opcode, 0x80 | 126, payload.length >> 8, payload.length & 255]);
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
  return Buffer.concat([head, mask, body]);
}

// One short session with the TV: connect, wait until it accepts us, press the keys, leave.
// Resolves with the token the TV gave (when it gave one).
function session(ip: string, token: string, keys: string[], waitMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const name = Buffer.from('KLEIN').toString('base64');
    const path = `/api/v2/channels/samsung.remote.control?name=${name}${token ? '&token=' + encodeURIComponent(token) : ''}`;
    // The TV signs its own certificate; it is a device on the home network, addressed by its fixed IP.
    const s = tlsConnect({ host: ip, port: 8002, rejectUnauthorized: false });
    let buf = Buffer.alloc(0), upgraded = false, done = false, got = '';
    const end = (err?: Error) => { if (done) return; done = true; clearTimeout(timer); s.destroy(); err ? reject(err) : resolve(got); };
    const timer = setTimeout(() => end(new Error(token ? 'הטלוויזיה לא ענתה' : 'לא התקבל אישור על מסך הטלוויזיה')), waitMs);
    s.once('error', e => end(new Error('אין חיבור לטלוויזיה: ' + e.message)));
    s.once('close', () => end(new Error('הטלוויזיה סגרה את החיבור')));
    s.once('secureConnect', () => {
      s.write(`GET ${path} HTTP/1.1\r\nHost: ${ip}:8002\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    const onMessage = async (text: string) => {
      let msg: { event?: string; data?: { token?: string } };
      try { msg = JSON.parse(text); } catch { return; }
      if (msg.event === 'ms.channel.unauthorized') return end(new Error('הטלוויזיה לא אישרה את KLEIN'));
      if (msg.event === 'ms.channel.timeOut') return end(new Error('לא התקבל אישור על מסך הטלוויזיה'));
      if (msg.event !== 'ms.channel.connect') return;
      got = msg.data?.token ? String(msg.data.token) : '';
      for (const k of keys) {
        s.write(frame(1, Buffer.from(JSON.stringify({ method: 'ms.remote.control', params: { Cmd: 'Click', DataOfCmd: k, Option: 'false', TypeOfRemote: 'SendRemoteKey' } }))));
        await new Promise(r => setTimeout(r, 250));
      }
      end();
    };
    s.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const i = buf.indexOf('\r\n\r\n');
        if (i < 0) return;
        if (!/^HTTP\/1\.1 101/.test(buf.subarray(0, i).toString('latin1'))) return end(new Error('הטלוויזיה דחתה את החיבור'));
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
        if (op === 1) void onMessage(payload.toString('utf8'));
        else if (op === 9) s.write(frame(10, payload));
        else if (op === 8) return end(new Error('הטלוויזיה סגרה את החיבור'));
      }
    });
  });
}

function macOf(ip: string): Promise<string | null> {
  return new Promise(resolve => execFile('arp', ['-a', ip], { windowsHide: true }, (_e, out) => {
    const m = /([0-9a-f]{2}(?:[-:][0-9a-f]{2}){5})/i.exec(String(out ?? ''));
    resolve(m ? m[1] : null);
  }));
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
  mac: string | null = null;

  constructor(d: DeviceConfig, secretsPath: string) { super(d, 15000); this.secretsPath = secretsPath; }

  private secrets(): Record<string, any> { return existsSync(this.secretsPath) ? JSON.parse(readFileSync(this.secretsPath, 'utf8')) : {}; }
  private token(): string { return String(this.secrets().samsung?.[this.d.id]?.token ?? ''); }
  private saveToken(t: string): void {
    const s = this.secrets();
    s.samsung = { ...(s.samsung ?? {}), [this.d.id]: { token: t } };
    writeFileSync(this.secretsPath, JSON.stringify(s, null, 2));
  }

  async poll() {
    const j = JSON.parse(await httpText(`http://${this.d.ip}:8001/api/v2/`));
    const dev = j.device ?? {};
    this.power = dev.PowerState === 'on' ? 'on' : 'standby';
    if (!this.mac) this.mac = await macOf(this.d.ip);       // remembered while the TV answers, for waking it later
    const paired = !!this.token();
    return {
      power: this.power,
      model: dev.modelName ?? null,
      network: dev.networkType ?? null,
      paired,
      controls: paired ? ['power', 'volume', 'mute', 'remote'] : ['pair'],
    };
  }

  async command(action: string, value?: number): Promise<void> {
    if (action === 'pair') {
      if (this.power !== 'on') throw new Error('מדליקים קודם את הטלוויזיה בשלט, ואז מחברים');
      const t = await session(this.d.ip, '', [], 45000);
      if (!t) throw new Error('הטלוויזיה אישרה אבל לא נתנה מפתח');
      this.saveToken(t);
      void this.refresh(200);
      return;
    }
    const token = this.token();
    if (!token) throw new Error('הטלוויזיה עוד לא חוברה ל-KLEIN');
    if (action === 'power') {
      const want = value === 1 ? 'on' : 'standby';
      if (want === this.power) return;
      if (want === 'on' && this.mac) await wake(this.mac);
      const t = await session(this.d.ip, token, ['KEY_POWER'], 6000).catch(e => { if (want === 'on' && this.mac) return ''; throw e; });
      if (t && t !== token) this.saveToken(t);
      void this.refresh(4000);
      return;
    }
    const key = KEYS[action];
    if (!key) throw new Error('פקודה לא מוכרת');
    if (this.power !== 'on') throw new Error('הטלוויזיה כבויה');
    // the TV is sometimes slow to answer (right after it wakes or was just approved): try once more before giving up
    const t = await session(this.d.ip, token, [key], 6000).catch(() => session(this.d.ip, token, [key], 8000));
    if (t && t !== token) this.saveToken(t);
  }
}
