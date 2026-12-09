import { Socket } from 'node:net';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';

// Small network helpers shared by adapters.

export function tcpCheck(ip: string, port: number, ms = 1500): Promise<boolean> {
  return new Promise(resolve => {
    const s = new Socket();
    const done = (ok: boolean) => { s.destroy(); resolve(ok); };
    s.setTimeout(ms, () => done(false));
    s.once('error', () => done(false));
    s.connect(port, ip, () => done(true));
  });
}

export async function httpText(url: string, ms = 3000, init: RequestInit = {}): Promise<string> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

// Runs fn now and then every `ms`, never overlapping. Returns a stop function.
export function every(ms: number, fn: () => Promise<void>): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const run = async () => {
    try { await fn(); } catch { /* adapters report their own errors */ }
    if (!stopped) timer = setTimeout(run, ms);
  };
  void run();
  return () => { stopped = true; if (timer) clearTimeout(timer); };
}

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// The machine's ARP table as ip -> mac (lower-case, colon-separated), learned entries only.
// Windows: `arp -a` ("dynamic" rows). Linux: /proc/net/arp (flags 0x2 = complete; permanent 0x6 skipped like Windows "static").
export async function arpTable(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (process.platform === 'win32') {
    const text = await new Promise<string>(resolve => execFile('arp', ['-a'], { windowsHide: true }, (_e, o) => resolve(String(o ?? ''))));
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(\d+\.\d+\.\d+\.\d+)\s+([0-9a-f]{2}(?:-[0-9a-f]{2}){5})\s+dynamic/i);
      if (m) out.set(m[1], m[2].toLowerCase().replace(/-/g, ':'));
    }
    return out;
  }
  const text = await readFile('/proc/net/arp', 'utf8').catch(() => '');
  for (const line of text.split('\n').slice(1)) {
    const [ip, , flags, mac] = line.trim().split(/\s+/);
    if (!ip || !mac || flags !== '0x2' || mac === '00:00:00:00:00:00') continue;
    out.set(ip, mac.toLowerCase());
  }
  return out;
}
