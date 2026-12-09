import { networkInterfaces } from 'node:os';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Adapter, HubContext } from '../types.ts';
import { every, errMsg } from '../core/net.ts';
import { gateway, call, mappings, add, remove } from '../core/upnp.ts';
import { qr } from '../core/qr.ts';

// Access from outside the house. The KLEIN tunnel (WireGuard) listens on this PC; the router must pass one
// UDP port to it. This keeper makes sure that port stays open (also after a router restart, and when this
// PC gets a different address), and watches that the house's public address is still the one the phones know.
export class RemoteAdapter implements Adapter {
  name = 'remote';
  stopFn: (() => void) | undefined;
  dataDir: string;
  lastProblem = '';

  constructor(dataDir: string) { this.dataDir = dataDir; }

  start(ctx: HubContext): void {
    const base = { device: 'remote', kind: 'device', name: 'גישה מחוץ לבית', group: 'net' };
    this.stopFn = every(5 * 60_000, async () => {
      let problem = '';
      const st: Record<string, unknown> = {};
      try {
        const cfg = JSON.parse(readFileSync(join(this.dataDir, 'wireguard', 'index.json'), 'utf8'));
        const [wantIp, portStr] = String(cfg.endpoint).split(':');
        const port = Number(portStr);
        const addrs = Object.values(networkInterfaces()).flat().filter(a => a && a.family === 'IPv4').map(a => a!.address);
        const lanIp = addrs.find(a => a.startsWith('10.0.0.'));
        st.tunnel = addrs.includes('10.77.0.1');
        st.port = port; st.lanIp = lanIp ?? null;
        if (!st.tunnel) problem = 'שירות המנהרה במחשב לא פועל';
        if (!lanIp) throw new Error('המחשב לא מחובר לרשת הביתית');
        const gw = await gateway();
        st.publicIp = (await call(gw, 'GetExternalIPAddress')).NewExternalIPAddress;
        const cur = (await mappings(gw)).find(m => m.NewProtocol === 'UDP' && Number(m.NewExternalPort) === port);
        if (!cur || cur.NewInternalClient !== lanIp || Number(cur.NewInternalPort) !== port) {
          // the router will not move a port that still points at another machine (e.g. the old hub PC): free it first
          if (cur) await remove(gw, 'UDP', port).catch(() => {});
          await add(gw, 'UDP', port, lanIp, port, 'KLEIN home tunnel');
          ctx.log('info', 'remote', `הפורט של המנהרה נפתח מחדש בראוטר (UDP ${port} אל ${lanIp})`);
        }
        st.mapped = true;
        if (st.publicIp !== wantIp) problem = `הכתובת הציבורית של הבית השתנתה (${st.publicIp}); הניידים מכוונים לכתובת הקודמת`;
      } catch (e) { problem = problem || errMsg(e); st.mapped = st.mapped ?? false; }
      if (problem !== this.lastProblem) {
        if (problem) ctx.log('warn', 'remote', `גישה מחוץ לבית: ${problem}`);
        else if (this.lastProblem) ctx.log('info', 'remote', 'גישה מחוץ לבית חזרה לפעול');
        this.lastProblem = problem;
      }
      ctx.update('remote', { ...base, online: !problem, state: { ...st, error: problem || null } });
    });
  }

  stop(): void { this.stopFn?.(); }
}

// What one family member's iPhone needs in order to join the tunnel: a QR code that the WireGuard app scans.
// Every person keeps one fixed place in the tunnel; someone new gets the next free spare. The code holds that
// phone's private key, so the server hands it out only on the hub PC's own screen.
export function phoneSetup(dataDir: string, personId: string): { rows: string[]; hub: string } {
  const file = join(dataDir, 'wireguard', 'index.json');
  if (!existsSync(file)) throw new Error('הגישה מחוץ לבית עוד לא הוקמה במחשב הזה');
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  const slots: { name: string; person?: string }[] = cfg.slots ?? [];
  let slot = slots.find(s => (s.person ?? s.name) === personId);
  if (!slot) {
    slot = slots.find(s => !s.person && s.name.startsWith('spare'));
    if (!slot) throw new Error('נגמרו המקומות הפנויים במנהרה');
    slot.person = personId;
    writeFileSync(file, JSON.stringify(cfg, null, 2));
  }
  const conf = readFileSync(join(dataDir, 'wireguard', 'phones', slot.name + '.conf'), 'utf8');
  return { rows: qr(conf).map(r => r.map(d => (d ? '1' : '0')).join('')), hub: String(cfg.hub) };
}
