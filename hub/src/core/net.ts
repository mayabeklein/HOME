import { Socket } from 'node:net';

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
