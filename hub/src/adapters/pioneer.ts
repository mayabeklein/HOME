import { Socket } from 'node:net';
import { PollAdapter } from './base.ts';
import type { DeviceConfig } from '../types.ts';

// Pioneer / Onkyo: eISCP on TCP 60128. Read-only queries (QSTN).
const INPUTS: Record<string, string> = { '00': 'VCR/DVR', '01': 'CBL/SAT', '02': 'GAME', '03': 'AUX', '05': 'PC', '10': 'BD/DVD', '11': 'STRM BOX', '12': 'TV', '22': 'PHONO', '23': 'CD', '24': 'FM', '25': 'AM', '29': 'USB', '2B': 'NET', '2E': 'Bluetooth' };

function packet(cmd: string): Buffer {
  const data = Buffer.from(`!1${cmd}\r`, 'ascii');
  const h = Buffer.alloc(16);
  h.write('ISCP', 0, 'ascii');
  h.writeUInt32BE(16, 4);
  h.writeUInt32BE(data.length, 8);
  h.writeUInt8(1, 12);
  return Buffer.concat([h, data]);
}

// Sends the queries on one connection and collects the replies (e.g. PWR -> "01").
function query(ip: string, cmds: string[], ms = 2000): Promise<Record<string, string>> {
  return new Promise((resolve, reject) => {
    const out: Record<string, string> = {};
    const s = new Socket();
    let text = '';
    const finish = () => { s.destroy(); resolve(out); };
    s.setTimeout(ms, finish);
    s.once('error', e => { s.destroy(); reject(e); });
    s.on('data', chunk => {
      text += chunk.toString('latin1');
      for (const m of text.matchAll(/!1([A-Z]{3})([0-9A-Fa-fN/]{2})/g)) out[m[1]] = m[2].toUpperCase();
      if (cmds.every(c => out[c.slice(0, 3)])) finish();
    });
    s.connect(60128, ip, () => { for (const c of cmds) s.write(packet(c)); });
  });
}

export class PioneerAdapter extends PollAdapter {
  constructor(d: DeviceConfig) { super(d, 10000); }

  async poll() {
    const r = await query(this.d.ip, ['PWRQSTN', 'MVLQSTN', 'SLIQSTN', 'AMTQSTN']);
    if (!r.PWR) throw new Error('אין תשובה');
    return {
      power: r.PWR === '01' ? 'on' : 'standby',
      volume: r.MVL && /^[0-9A-F]{2}$/.test(r.MVL) ? parseInt(r.MVL, 16) / 2 : null,
      input: r.SLI ? (INPUTS[r.SLI] ?? r.SLI) : null,
      mute: r.AMT === '01',
    };
  }
}
