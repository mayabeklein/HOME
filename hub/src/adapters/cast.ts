import { PollAdapter } from './base.ts';
import { httpText } from '../core/net.ts';
import type { DeviceConfig } from '../types.ts';

// Chromecast: setup info on :8008 (name, uptime). Media status needs the Cast protocol - stage 2.
export class CastAdapter extends PollAdapter {
  constructor(d: DeviceConfig) { super(d, 20000); }

  async poll() {
    const j = JSON.parse(await httpText(`http://${this.d.ip}:8008/setup/eureka_info?params=name,device_info,net`));
    return {
      castName: j.name ?? null,
      model: j.device_info?.model_name ?? null,
      uptimeSec: typeof j.uptime === 'number' ? Math.round(j.uptime) : null,
    };
  }
}
