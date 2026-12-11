// Shared types. Runs with Node's built-in TypeScript support (type stripping): no build step, no packages.

export type DeviceConfig = {
  id: string;
  name: string;
  type: string;
  ip: string;
  port: number;
  replaced?: Record<string, number>;   // Vitrea only: node in the map -> node number of the switch that replaced it on the wall
  names?: Record<string, string>;   // Vitrea only: "node.key" -> the name the family sees (the controller keeps its own name, which the hub matches on)
  adminPort?: number;   // Vitrea only: the admin channel, used read-only for live state
  group: 'net' | 'smart' | 'media' | 'other';
  critical?: boolean;
  room?: string;
  zones?: Record<string, string | null>;   // receivers only: audio zone (main, zone2) -> the room it plays in
};

export type Entity = {
  id: string;            // e.g. "nr1605", "nr1605.zone2", "vitrea.12.0"
  device: string;        // device id from config
  kind: string;          // device | zone | light | network | internet | hosts
  name: string;
  group: string;
  room?: string;
  zones?: Record<string, string | null>;
  online: boolean;
  state: Record<string, unknown>;
  updated: number;
  changed: number;
};

export type EntityPatch = Partial<Omit<Entity, 'state'>> & { state?: Record<string, unknown> };

export type LogLevel = 'info' | 'warn' | 'error';

export interface HubContext {
  update(id: string, patch: EntityPatch): void;
  log(level: LogLevel, source: string, msg: string): void;
  secrets: Record<string, any>;
  dataDir: string;
  seenHost(mac: string, ip: string, baseline: boolean): boolean;   // true = never seen before
  hostCount(): number;
  hostsSince(): number | null;   // first_seen of the oldest host (start of the learning period)
}

export interface Adapter {
  readonly name: string;
  start(ctx: HubContext): void;
  stop(): void;
}
