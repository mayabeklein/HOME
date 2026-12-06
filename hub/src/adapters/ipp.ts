import { PollAdapter } from './base.ts';
import type { DeviceConfig } from '../types.ts';

// Printer status + ink levels via IPP Get-Printer-Attributes (read-only, RFC 8011).
function attr(tag: number, name: string, value: Buffer): Buffer {
  const n = Buffer.from(name, 'utf8');
  const h = Buffer.alloc(1 + 2 + n.length + 2);
  h.writeUInt8(tag, 0); h.writeUInt16BE(n.length, 1); n.copy(h, 3); h.writeUInt16BE(value.length, 3 + n.length);
  return Buffer.concat([h, value]);
}

function request(uri: string): Buffer {
  const head = Buffer.from([0x02, 0x00, 0x00, 0x0b, 0, 0, 0, 1, 0x01]);   // IPP 2.0, Get-Printer-Attributes, id 1, operation-attributes
  const wanted = ['printer-state', 'printer-state-reasons', 'marker-names', 'marker-levels', 'marker-colors', 'printer-make-and-model'];
  return Buffer.concat([
    head,
    attr(0x47, 'attributes-charset', Buffer.from('utf-8')),
    attr(0x48, 'attributes-natural-language', Buffer.from('en')),
    attr(0x45, 'printer-uri', Buffer.from(uri)),
    ...wanted.map((w, i) => attr(0x44, i === 0 ? 'requested-attributes' : '', Buffer.from(w))),
    Buffer.from([0x03]),
  ]);
}

function parse(b: Buffer): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  let i = 8, last = '';
  while (i < b.length) {
    const tag = b[i++];
    if (tag === 0x03) break;
    if (tag < 0x10) continue;                       // delimiter (group start)
    const nl = b.readUInt16BE(i); i += 2;
    const name = b.subarray(i, i + nl).toString('utf8'); i += nl;
    const vl = b.readUInt16BE(i); i += 2;
    const raw = b.subarray(i, i + vl); i += vl;
    const v = (tag === 0x21 || tag === 0x23) && vl === 4 ? raw.readInt32BE(0) : raw.toString('utf8');
    if (name) last = name;
    (out[last] ??= []).push(v);
  }
  return out;
}

const STATES: Record<number, string> = { 3: 'idle', 4: 'printing', 5: 'stopped' };

export class IppAdapter extends PollAdapter {
  constructor(d: DeviceConfig) { super(d, 5 * 60 * 1000); }

  async poll() {
    const res = await fetch(`http://${this.d.ip}:631/ipp/print`, {
      method: 'POST', headers: { 'content-type': 'application/ipp' },
      body: request(`ipp://${this.d.ip}/ipp/print`), signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`IPP ${res.status}`);
    const a = parse(Buffer.from(await res.arrayBuffer()));
    const names = (a['marker-names'] ?? []) as string[];
    const levels = (a['marker-levels'] ?? []) as number[];
    const colors = (a['marker-colors'] ?? []) as string[];
    return {
      model: (a['printer-make-and-model']?.[0] as string) ?? null,
      printerState: STATES[a['printer-state']?.[0] as number] ?? null,
      reasons: (a['printer-state-reasons'] ?? []).filter(r => r !== 'none'),
      ink: names.map((n, i) => ({ name: n, level: levels[i] ?? null, color: colors[i] ?? null })),
    };
  }
}
