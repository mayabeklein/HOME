import type { Adapter, HubContext } from '../types.ts';
import { every, tcpCheck } from '../core/net.ts';

// Is the house online? Two independent targets, so one provider hiccup is not "internet down".
export class InternetAdapter implements Adapter {
  name = 'internet';
  stopFn: (() => void) | undefined;
  last: boolean | undefined;
  downSince = 0;

  start(ctx: HubContext): void {
    this.stopFn = every(30000, async () => {
      const t = Date.now();
      const [a, b] = await Promise.all([tcpCheck('1.1.1.1', 443, 3000), tcpCheck('8.8.8.8', 53, 3000)]);
      const up = a || b;
      ctx.update('internet', { device: 'internet', kind: 'internet', name: 'אינטרנט', group: 'net', online: up, state: { latencyMs: up ? Date.now() - t : null } });
      if (this.last !== undefined && up !== this.last) {
        if (!up) { this.downSince = Date.now(); ctx.log('warn', 'internet', 'האינטרנט נפל'); }
        else ctx.log('info', 'internet', `האינטרנט חזר (אחרי ${Math.round((Date.now() - this.downSince) / 1000)} שניות)`);
      }
      this.last = up;
    });
  }

  stop(): void { this.stopFn?.(); }
}
