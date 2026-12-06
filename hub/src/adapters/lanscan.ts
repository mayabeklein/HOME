import { createSocket } from 'node:dgram';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Adapter, DeviceConfig, HubContext } from '../types.ts';
import { every } from '../core/net.ts';

const run = promisify(execFile);

// Finds every device on 10.0.0.0/24 and alerts when an unknown one appears.
// Touches each address with one empty UDP packet (so Windows learns its MAC), then reads the ARP table.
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
      const { stdout } = await run('arp', ['-a'], { windowsHide: true });
      const hosts: { ip: string; mac: string }[] = [];
      for (const line of stdout.split(/\r?\n/)) {
        const m = line.match(/^\s*(10\.0\.0\.\d+)\s+([0-9a-f]{2}(?:-[0-9a-f]{2}){5})\s+dynamic/i);
        if (m) hosts.push({ ip: m[1], mac: m[2].toLowerCase().replace(/-/g, ':') });
      }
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
