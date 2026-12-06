import { PollAdapter } from './base.ts';
import { httpText } from '../core/net.ts';
import type { DeviceConfig } from '../types.ts';

// Samsung Tizen TV: device info on :8001/api/v2/ (no pairing needed for reading).
export class SamsungAdapter extends PollAdapter {
  constructor(d: DeviceConfig) { super(d, 15000); }

  async poll() {
    const j = JSON.parse(await httpText(`http://${this.d.ip}:8001/api/v2/`));
    const dev = j.device ?? {};
    return {
      power: dev.PowerState === 'on' ? 'on' : 'standby',
      model: dev.modelName ?? null,
      network: dev.networkType ?? null,
    };
  }
}
