import { PollAdapter } from './base.ts';
import { httpText } from '../core/net.ts';
import type { DeviceConfig } from '../types.ts';

// Marantz / Denon receivers. Status: HTTP XML. Control: the receiver's own HTTP command door
// (goform/formiPhoneAppDirect.xml), which takes the same short commands as its serial protocol.
// Port 23 (telnet) is left alone - the old RTI controller holds it.
const val = (xml: string, tag: string): string | null => {
  const m = xml.match(new RegExp(`<${tag}><value>([^<]*)</value>`));
  return m ? m[1].trim() : null;
};
const list = (xml: string, tag: string): string[] => {
  const m = xml.match(new RegExp(`<${tag}>([^]*?)</${tag}>`));
  return m ? [...m[1].matchAll(/<value>(?:\s*<value>)?([^<]*)</g)].map(x => x[1].trim()) : [];
};
const vol = (v: string | null): number | null => (v === null || v === '--' ? null : Number(v));
// name of a source in the status list -> its command code
const CODE: Record<string, string> = { 'CBL/SAT': 'SAT/CBL', 'DVD': 'DVD', 'Blu-ray': 'BD', 'GAME': 'GAME', 'AUX1': 'AUX1', 'AUX2': 'AUX2', 'Media Player': 'MPLAY', 'iPod/USB': 'USB/IPOD', 'CD': 'CD', 'TUNER': 'TUNER', 'NETWORK': 'NET', 'TV AUDIO': 'TV', 'Bluetooth': 'BT' };

export class MarantzAdapter extends PollAdapter {
  sources: { code: string; name: string }[] = [];
  sourcesAt = 0;

  constructor(d: DeviceConfig) { super(d, 10000); }

  async poll() {
    const base = `http://${this.d.ip}/goform`;
    const [m, z] = await Promise.all([
      httpText(`${base}/formMainZone_MainZoneXml.xml`),
      httpText(`${base}/formZone2_Zone2XmlStatusLite.xml`).catch(() => ''),
    ]);
    if (Date.now() - this.sourcesAt > 3600_000) {
      try {
        const full = await httpText(`${base}/formMainZone_MainZoneXmlStatus.xml`);
        const funcs = list(full, 'InputFuncList'), names = list(full, 'RenameSource'), use = list(full, 'SourceDelete');
        this.sources = funcs.map((f, i) => ({ code: CODE[f] ?? '', name: names[i] || f, use: use[i] !== 'DEL' })).filter(s => s.code && s.use).map(({ code, name }) => ({ code, name }));
        this.sourcesAt = Date.now();
      } catch { /* keep the previous list */ }
    }
    return {
      power: (val(m, 'ZonePower') ?? '').toUpperCase() === 'ON' ? 'on' : 'standby',
      input: val(m, 'InputFuncSelect'),
      inputs: this.sources.map(s => s.name),
      volume: vol(val(m, 'MasterVolume')),
      mute: (val(m, 'Mute') ?? '').toLowerCase() === 'on',
      controls: ['power', 'volume', 'mute', 'input', 'zone2'],
      zone2: z ? {
        power: (val(z, 'Power') ?? '').toUpperCase() === 'ON' ? 'on' : 'standby',
        input: val(z, 'InputFuncSelect'),
        volume: vol(val(z, 'MasterVolume')),
      } : null,
    };
  }

  async command(action: string, value?: number): Promise<void> {
    const on = value === 1;
    let cmd: string;
    switch (action) {
      case 'power': cmd = on ? 'ZMON' : 'ZMOFF'; break;
      case 'volup': cmd = 'MVUP'; break;
      case 'voldown': cmd = 'MVDOWN'; break;
      case 'mute': cmd = on ? 'MUON' : 'MUOFF'; break;
      case 'input': { const s = this.sources[value ?? -1]; if (!s) throw new Error('מקור לא מוכר'); cmd = 'SI' + s.code; break; }
      case 'z2power': cmd = on ? 'Z2ON' : 'Z2OFF'; break;
      case 'z2volup': cmd = 'Z2UP'; break;
      case 'z2voldown': cmd = 'Z2DOWN'; break;
      default: throw new Error('פקודה לא מוכרת');
    }
    await httpText(`http://${this.d.ip}/goform/formiPhoneAppDirect.xml?${encodeURIComponent(cmd)}`, 4000);
    void this.refresh(action.endsWith('power') ? 2500 : 700);
  }
}
