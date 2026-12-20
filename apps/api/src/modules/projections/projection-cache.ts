/**
 * Parsed projection payloads kept in process memory (S8-F6). A large
 * project's risk projection is ~11 MB of JSON: reading and parsing it on
 * every request cost more than the rest of the endpoint. The database still
 * decides freshness on every read; the cache only answers "which parsed
 * payload belongs to the row version the database just validated". A row
 * version is its `computedAt` plus its `pg_snapshot`, which change together
 * on every store, so a stale entry can never match a newer row.
 *
 * Entries are deep-frozen: callers share them, and a caller that mutated one
 * would corrupt every later read. Least recently used entries are evicted
 * once the JSON size of all entries exceeds the budget.
 */
export interface ProjectionCacheStats {
  entries: number;
  bytes: number;
  hits: number;
  misses: number;
  evictions: number;
}

interface Entry {
  version: string;
  value: unknown;
  bytes: number;
}

export class ProjectionCache {
  private readonly entries = new Map<string, Entry>();
  private bytes = 0;
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(private readonly maxBytes: number) {}

  get enabled(): boolean {
    return this.maxBytes > 0;
  }

  get(key: string, version: string): unknown {
    const entry = this.entries.get(key);
    if (entry === undefined || entry.version !== version) {
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  /** Parses, freezes and (budget permitting) keeps one payload; returns the frozen value. */
  put(key: string, version: string, json: string): unknown {
    const value = deepFreeze(JSON.parse(json) as unknown);
    const bytes = json.length;
    this.remove(key);
    if (!this.enabled || bytes > this.maxBytes) return value;
    this.entries.set(key, { version, value, bytes });
    this.bytes += bytes;
    for (const [oldest, entry] of this.entries) {
      if (this.bytes <= this.maxBytes) break;
      this.entries.delete(oldest);
      this.bytes -= entry.bytes;
      this.evictions += 1;
    }
    return value;
  }

  stats(): ProjectionCacheStats {
    return {
      entries: this.entries.size,
      bytes: this.bytes,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }

  private remove(key: string): void {
    const entry = this.entries.get(key);
    if (entry === undefined) return;
    this.entries.delete(key);
    this.bytes -= entry.bytes;
  }
}

export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}
