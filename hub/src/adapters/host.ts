import { PollAdapter } from './base.ts';
import { tcpCheck } from '../core/net.ts';
import type { DeviceConfig } from '../types.ts';

// Generic "is it alive" check (routers, mesh units, old routers).
export class HostAdapter extends PollAdapter {
  constructor(d: DeviceConfig) { super(d, 20000); }

  async poll() {
    const t = Date.now();
    if (!(await tcpCheck(this.d.ip, this.d.port, 2000))) throw new Error('לא מגיב');
    return { latencyMs: Date.now() - t };
  }
}
