import type { Presence } from "@colyseus/core";

/**
 * Small key/value store shared by every server process: Redis (through the
 * Colyseus presence) in a cluster, memory with one process. Used for what must
 * agree across processes: rate limit counters, revoked sessions, short caches.
 */
export interface SharedStore {
  /** Adds 1 to `field` of hash `key` (which expires after `ttlSeconds`). Returns the new count. */
  hit(key: string, field: string, ttlSeconds: number): Promise<number>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
}

/** One process: plain maps with lazy expiry (timers never keep the process alive). */
class MemoryStore implements SharedStore {
  private readonly values = new Map<string, { v: string; until: number }>();
  private readonly hashes = new Map<string, { fields: Map<string, number>; until: number }>();

  constructor() {
    setInterval(() => this.sweep(), 30_000).unref();
  }

  private sweep() {
    const now = Date.now();
    for (const [key, entry] of this.values) if (entry.until <= now) this.values.delete(key);
    for (const [key, entry] of this.hashes) if (entry.until <= now) this.hashes.delete(key);
  }

  async hit(key: string, field: string, ttlSeconds: number) {
    const now = Date.now();
    let hash = this.hashes.get(key);
    if (!hash || hash.until <= now)
      this.hashes.set(key, (hash = { fields: new Map(), until: now + ttlSeconds * 1000 }));
    const count = (hash.fields.get(field) ?? 0) + 1;
    hash.fields.set(field, count);
    return count;
  }

  async get(key: string) {
    const entry = this.values.get(key);
    if (!entry) return null;
    if (entry.until <= Date.now()) {
      this.values.delete(key);
      return null;
    }
    return entry.v;
  }

  async set(key: string, value: string, ttlSeconds: number) {
    this.values.set(key, { v: value, until: Date.now() + ttlSeconds * 1000 });
  }

  async del(key: string) {
    this.values.delete(key);
    this.hashes.delete(key);
  }
}

/** Cluster: Redis through the presence (one round trip per call, atomic counters). */
class PresenceStore implements SharedStore {
  constructor(private readonly presence: Presence) {}
  hit(key: string, field: string, ttlSeconds: number) {
    return this.presence.hincrbyex(key, field, 1, ttlSeconds);
  }
  async get(key: string) {
    return (await this.presence.get(key)) ?? null;
  }
  async set(key: string, value: string, ttlSeconds: number) {
    await this.presence.setex(key, value, ttlSeconds);
  }
  async del(key: string) {
    await this.presence.del(key);
  }
}

let store: SharedStore = new MemoryStore();

export const Shared = {
  /** Called once at boot: `shared` = true when the presence is Redis (several processes). */
  use(presence: Presence, shared: boolean) {
    store = shared ? new PresenceStore(presence) : new MemoryStore();
  },
  get store() {
    return store;
  },

  async getJson<T>(key: string): Promise<T | null> {
    const value = await store.get(key);
    if (value === null) return null;
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  },
  setJson(key: string, value: unknown, ttlSeconds: number) {
    return store.set(key, JSON.stringify(value), ttlSeconds);
  },
};
