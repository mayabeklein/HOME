import type { Adapter, DeviceConfig, HubContext } from '../types.ts';
import { every, errMsg } from '../core/net.ts';

// Base for adapters that poll a device on an interval.
// poll() returns the device state, or throws when the device is unreachable.
export class PollAdapter implements Adapter {
  name: string;
  d: DeviceConfig;
  intervalMs: number;
  ctx: HubContext | undefined;
  stopFn: (() => void) | undefined;

  constructor(d: DeviceConfig, intervalMs = 15000) {
    this.d = d;
    this.name = d.id;
    this.intervalMs = intervalMs;
  }

  async poll(): Promise<Record<string, unknown>> {
    return {};
  }

  // Adapters that can control their device override this. Throw an Error with a message for the user on failure.
  async command(_action: string, _value?: number): Promise<void> {
    throw new Error('אין שליטה במכשיר הזה');
  }

  // Reads the device again right after a command, so the screen shows the result without waiting for the next round.
  async refresh(delayMs = 700): Promise<void> {
    await new Promise(r => setTimeout(r, delayMs));
    const d = this.d;
    try {
      const s = await this.poll();
      this.ctx?.update(d.id, { device: d.id, kind: 'device', name: d.name, group: d.group, room: d.room, zones: d.zones, online: true, state: { ...s, error: null } });
    } catch { /* the regular round will report it */ }
  }

  start(ctx: HubContext): void {
    this.ctx = ctx;
    const d = this.d;
    const base = { device: d.id, kind: 'device', name: d.name, group: d.group, room: d.room, zones: d.zones };
    this.stopFn = every(this.intervalMs, async () => {
      // A device is declared offline only after 3 failed attempts in a row (5s apart):
      // single timeouts happen on Wi-Fi and during the LAN scan, and must not raise false alarms.
      let err: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const s = await this.poll();
          ctx.update(d.id, { ...base, online: true, state: { ...s, error: null } });
          return;
        } catch (e) {
          err = e;
          await new Promise(r => setTimeout(r, 5000));
        }
      }
      ctx.update(d.id, { ...base, online: false, state: { error: errMsg(err) } });
    });
  }

  stop(): void {
    this.stopFn?.();
  }
}
