import { PollAdapter } from './base.ts';
import { httpText } from '../core/net.ts';
import type { DeviceConfig } from '../types.ts';

// RTI controller: its diagnostics page answers without login. Read-only: we only check it responds.
export class RtiAdapter extends PollAdapter {
  constructor(d: DeviceConfig) { super(d, 30000); }

  async poll() {
    const html = await httpText(`http://${this.d.ip}/`);
    let title = html.match(/Diagnostics\s*-\s*([^<\r\n]+)/i)?.[1]?.trim() ?? null;
    if (title === 'SYS_NAME') title = null;   // unconfigured placeholder on this controller
    return { controller: title, diagnostics: `http://${this.d.ip}/` };
  }
}
