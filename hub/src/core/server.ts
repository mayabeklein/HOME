import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
import type { State } from './state.ts';
import type { Db } from './db.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
};

// HTTP API + live updates (Server-Sent Events) + the app's static files.
export type CommandHandler = (entity: string, action: string, value?: number) => Promise<{ ok: boolean; error?: string }>;
export type SetupHandlers = { vitrea?: (user: string, password: string) => Promise<{ ok: boolean; error?: string }> };

const isLoopback = (a: string | undefined) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';

function readJson(req: IncomingMessage, max = 4096): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', c => { body += c; if (body.length > max) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}

export function startServer(opts: { host: string; port: number; appDir: string; state: State; db: Db; started: number; controlEnabled: boolean; setup?: SetupHandlers; command?: CommandHandler }) {
  const { state, db } = opts;
  const clients = new Set<ServerResponse>();

  const send = (res: ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  const broadcast = (event: string, data: unknown) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(msg);
  };

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const p = url.pathname;
    try {
      if (p === '/api/entities') return send(res, 200, state.list());
      if (p === '/api/log') return send(res, 200, db.logs(Number(url.searchParams.get('limit') ?? 200)));
      if (p === '/api/hosts') return send(res, 200, db.hosts());
      if (p === '/api/history') return send(res, 200, db.history(String(url.searchParams.get('entity')), Number(url.searchParams.get('limit') ?? 200)));
      if (p === '/api/health') return send(res, 200, { ok: true, started: opts.started, uptimeSec: Math.round(process.uptime()), entities: state.entities.size, control: opts.controlEnabled });
      if (p === '/api/setup/vitrea' && req.method === 'POST') {
        // Credentials can be entered only on the hub PC itself, never from another device on the network.
        if (!isLoopback(req.socket.remoteAddress)) return send(res, 403, { ok: false, error: 'אפשר להגדיר רק מהמחשב של השרת' });
        if (!opts.setup?.vitrea) return send(res, 404, { ok: false, error: 'not available' });
        const b = await readJson(req);
        const user = String(b.user ?? '').trim(), password = String(b.password ?? '');
        if (!user || !password) return send(res, 400, { ok: false, error: 'חסר שם משתמש או סיסמה' });
        return send(res, 200, await opts.setup.vitrea(user, password));
      }
      if (p === '/api/command') {
        if (!opts.controlEnabled || !opts.command) return send(res, 403, { ok: false, error: 'השליטה כבויה בהגדרות (control.enabled)' });
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
        // Until the app is opened to the home network with sign-in, commands are accepted only from this PC.
        if (!isLoopback(req.socket.remoteAddress)) return send(res, 403, { ok: false, error: 'שליטה רק מהמחשב של השרת (בינתיים)' });
        const b = await readJson(req);
        return send(res, 200, await opts.command(String(b.entity ?? ''), String(b.action ?? ''), b.value === undefined ? undefined : Number(b.value)));
      }
      if (p === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(`event: snapshot\ndata: ${JSON.stringify(state.list())}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      // static app files
      const rel = p === '/' ? 'index.html' : p.slice(1);
      const file = normalize(join(opts.appDir, rel));
      if (!file.startsWith(normalize(opts.appDir))) return send(res, 403, { error: 'forbidden' });
      const body = await readFile(file).catch(() => null);
      if (!body) return send(res, 404, { error: 'not found' });
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(body);
    } catch (e) {
      send(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  });

  // keep SSE connections alive through proxies/sleepy browsers
  setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25000).unref();

  server.listen(opts.port, opts.host);
  return { server, broadcast };
}
