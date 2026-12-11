import { EventEmitter } from 'node:events';
import type { Entity, EntityPatch } from '../types.ts';

// The single source of truth for "what is the house doing right now".
// Emits 'change' (next, prev) only when online/state actually changed.
export class State extends EventEmitter {
  entities = new Map<string, Entity>();

  upsert(id: string, patch: EntityPatch): void {
    const prev = this.entities.get(id);
    const now = Date.now();
    const next: Entity = {
      id,
      device: patch.device ?? prev?.device ?? id.split('.')[0],
      kind: patch.kind ?? prev?.kind ?? 'device',
      name: patch.name ?? prev?.name ?? id,
      group: patch.group ?? prev?.group ?? 'other',
      room: patch.room ?? prev?.room,
      ...((patch.zones ?? prev?.zones) ? { zones: patch.zones ?? prev?.zones } : {}),
      online: patch.online ?? prev?.online ?? false,
      state: { ...(prev?.state ?? {}), ...(patch.state ?? {}) },
      updated: now,
      changed: prev?.changed ?? now,
    };
    const differs = !prev || prev.online !== next.online || prev.name !== next.name || prev.room !== next.room ||
      JSON.stringify(prev.state) !== JSON.stringify(next.state);
    if (differs) next.changed = now;
    this.entities.set(id, next);
    if (differs) this.emit('change', next, prev);
  }

  list(): Entity[] {
    return [...this.entities.values()].sort((a, b) => a.id.localeCompare(b.id));
  }
}
