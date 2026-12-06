import { PollAdapter } from './base.ts';
import { httpText } from '../core/net.ts';
import type { DeviceConfig } from '../types.ts';

// Marantz / Denon receivers: HTTP status XML (read-only). Port 23 (telnet) is held by the RTI.
const val = (xml: string, tag: string): string | null => {
  const m = xml.match(new RegExp(`<${tag}><value>([^<]*)</value>`));
  return m ? m[1].trim() : null;
};
const vol = (v: string | null): number | null => (v === null || v === '--' ? null : Number(v));

export class MarantzAdapter extends PollAdapter {
  constructor(d: DeviceConfig) { super(d, 10000); }

  async poll() {
    const base = `http://${this.d.ip}/goform`;
    const [m, z] = await Promise.all([
      httpText(`${base}/formMainZone_MainZoneXml.xml`),
      httpText(`${base}/formZone2_Zone2XmlStatusLite.xml`).catch(() => ''),
    ]);
    return {
      power: (val(m, 'ZonePower') ?? '').toUpperCase() === 'ON' ? 'on' : 'standby',
      input: val(m, 'InputFuncSelect'),
      volume: vol(val(m, 'MasterVolume')),
      mute: (val(m, 'Mute') ?? '').toLowerCase() === 'on',
      zone2: z ? {
        power: (val(z, 'Power') ?? '').toUpperCase() === 'ON' ? 'on' : 'standby',
        input: val(z, 'InputFuncSelect'),
        volume: vol(val(z, 'MasterVolume')),
      } : null,
    };
  }
}
