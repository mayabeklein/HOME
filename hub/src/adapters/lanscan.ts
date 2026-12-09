import { createSocket } from 'node:dgram';
import type { Adapter, DeviceConfig, HubContext } from '../types.ts';
import { every, arpTable } from '../core/net.ts';

// Finds every device on 10.0.0.0/24 and alerts when an unknown one appears.
// Touches each address with one empty UDP packet (so the OS learns its MAC), then reads the ARP table.
export class LanScanAdapter implements Adapter {
  name = 'lanscan';
  devices: DeviceConfig[];
  stopFn: (() => void) | undefined;

  onHosts: ((hosts: { ip: string; mac: string }[]) => void) | undefined;

  constructor(devices: DeviceConfig[], onHosts?: (hosts: { ip: string; mac: string }[]) => void) { this.devices = devices; this.onHosts = onHosts; }

  start(ctx: HubContext): void {
    const byIp = new Map(this.devices.map(d => [d.ip, d.name]));
    this.stopFn = every(5 * 60 * 1000, async () => {
      await this.wake();
      await new Promise(r => setTimeout(r, 3000));
      const hosts: { ip: string; mac: string }[] = [];
      for (const [ip, mac] of await arpTable()) if (/^10\.0\.0\.\d+$/.test(ip)) hosts.push({ ip, mac });
      const baseline = ctx.hostCount() === 0;   // first scan ever: everything present now is "known"
      // Devices that sleep (printer, phones) are missing from the first scan, so the first 24 hours are a quiet learning period.
      const since = ctx.hostsSince();
      const learning = baseline || (since !== null && Date.now() - since < 24 * 3600 * 1000);
      let fresh = 0;
      for (const h of hosts) {
        const known = learning || byIp.has(h.ip);   // devices listed in home.json are known by definition
        if (ctx.seenHost(h.mac, h.ip, known) && !known) {
          fresh++;
          ctx.log('warn', 'network', `מכשיר חדש התחבר לרשת: ${h.ip} (${h.mac})${byIp.has(h.ip) ? ' · ' + byIp.get(h.ip) : ''}`);
        }
      }
      ctx.update('network', { device: 'network', kind: 'network', name: 'מכשירים ברשת', group: 'net', online: true,
        state: { count: hosts.length, lastScan: Date.now(), newThisScan: fresh } });
      try { this.onHosts?.(hosts); } catch { /* never let a follow-up break the scan */ }
      if (baseline) ctx.log('info', 'network', `סריקה ראשונה: ${hosts.length} מכשירים נשמרו כמוכרים`);
    });
  }

  wake(): Promise<void> {
    return new Promise(resolve => {
      const s = createSocket('udp4');
      s.on('error', () => { /* ignore */ });
      const msg = Buffer.alloc(0);
      let i = 1;
      const next = () => {
        if (i > 254) { setTimeout(() => { s.close(); resolve(); }, 200); return; }
        s.send(msg, 9, `10.0.0.${i++}`, () => setImmediate(next));
      };
      next();
    });
  }

  stop(): void { this.stopFn?.(); }
}
