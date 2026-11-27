import {
  RedisOperationError,
  type RedisGateway,
  type RedisScript,
} from '../../src/shared/redis/redis-gateway.js';
import type { RedisErrorClass, RedisOperation } from '../../src/shared/redis/redis-metrics.js';

interface Entry {
  value: string | Map<string, string>;
  expiresAt: number | null;
}

/**
 * In-memory stand-in for Redis in unit tests. It implements each of the application's Lua scripts (by script name)
 * with the same semantics, so the TypeScript around them (policies, fallbacks, serialisation, key building) can be
 * tested without a server. Each script runs synchronously inside one call, so like Redis no other "client" can
 * interleave with it, and `Promise.all` over many callers is a meaningful race.
 *
 * It does NOT prove the Lua itself is right: tests/integration-redis runs the real scripts against a real server.
 */
export class FakeRedisGateway implements RedisGateway {
  available = true;
  /** When set, every call fails with this class (e.g. a connection drop mid-request). */
  failWith: RedisErrorClass | null = null;
  /** Fails only the next N calls. */
  failNextCalls = 0;
  clock = 1_700_000_000_000;
  readonly calls: Array<{ operation: RedisOperation; script: string; keys: readonly string[] }> = [];
  private readonly data = new Map<string, Entry>();

  isAvailable(): boolean {
    return this.available;
  }

  advance(ms: number): void {
    this.clock += ms;
  }

  keys(): string[] {
    this.sweep();
    return [...this.data.keys()];
  }

  rawValue(key: string): string | Map<string, string> | undefined {
    this.sweep();
    return this.data.get(key)?.value;
  }

  /** Overwrites a hash field directly, as an attacker with Redis access could. */
  setHashField(key: string, field: string, value: string): void {
    const entry = this.data.get(key);
    if (entry && entry.value instanceof Map) entry.value.set(field, value);
  }

  copyKey(from: string, to: string): void {
    const entry = this.data.get(from);
    if (!entry) return;
    const value = entry.value instanceof Map ? new Map(entry.value) : entry.value;
    this.data.set(to, { value, expiresAt: entry.expiresAt });
  }

  pttl(key: string): number {
    this.sweep();
    const entry = this.data.get(key);
    if (!entry) return -2;
    return entry.expiresAt === null ? -1 : entry.expiresAt - this.clock;
  }

  /** Simulates a key that lost its TTL (e.g. restored from a snapshot by hand). */
  persist(key: string): void {
    const entry = this.data.get(key);
    if (entry) entry.expiresAt = null;
  }

  evalScript(
    operation: RedisOperation,
    script: RedisScript,
    keys: readonly string[],
    args: readonly string[],
  ): Promise<unknown> {
    this.calls.push({ operation, script: script.name, keys });
    if (!this.available) return Promise.reject(new RedisOperationError(operation, 'connection'));
    if (this.failWith) return Promise.reject(new RedisOperationError(operation, this.failWith));
    if (this.failNextCalls > 0) {
      this.failNextCalls -= 1;
      return Promise.reject(new RedisOperationError(operation, 'timeout'));
    }
    this.sweep();
    try {
      return Promise.resolve(this.run(script.name, keys[0] ?? '', args));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private run(name: string, key: string, args: readonly string[]): unknown {
    const arg = (i: number): string => args[i] ?? '';
    switch (name) {
      case 'fixed_window_hit': {
        const entry = this.data.get(key);
        const count = (entry ? Number(entry.value) : 0) + 1;
        const expiresAt = entry?.expiresAt ?? this.clock + Number(arg(0));
        this.data.set(key, { value: String(count), expiresAt });
        return [count, expiresAt - this.clock];
      }
      case 'fixed_window_decrement': {
        const entry = this.data.get(key);
        const current = entry ? Number(entry.value) : 0;
        if (!entry || current <= 0) return 0;
        entry.value = String(current - 1);
        return current - 1;
      }
      case 'delete_key':
        return this.data.delete(key) ? 1 : 0;
      case 'semantic_cache_put':
        this.data.set(key, { value: arg(0), expiresAt: this.clock + Number(arg(1)) });
        return 1;
      case 'semantic_cache_get': {
        const value = this.data.get(key)?.value;
        // Like node-redis: a missing key is null.
        return typeof value === 'string' ? value : null;
      }
      case 'lock_acquire':
      case 'token_first_use': {
        if (this.data.has(key)) return 0;
        const value = name === 'lock_acquire' ? arg(0) : '1';
        const ttl = Number(name === 'lock_acquire' ? arg(1) : arg(0));
        this.data.set(key, { value, expiresAt: this.clock + ttl });
        return 1;
      }
      case 'lock_release': {
        if (this.data.get(key)?.value !== arg(0)) return 0;
        this.data.delete(key);
        return 1;
      }
      case 'idempotency_claim': {
        const entry = this.data.get(key);
        if (!entry) {
          const fields = new Map([
            ['fp', arg(0)],
            ['status', 'in_progress'],
            ['token', arg(1)],
          ]);
          this.data.set(key, { value: fields, expiresAt: this.clock + Number(arg(2)) });
          return [1];
        }
        const fields = entry.value as Map<string, string>;
        return [0, fields.get('fp') ?? '', fields.get('status') ?? '', fields.get('response') ?? ''];
      }
      case 'idempotency_complete': {
        const entry = this.data.get(key);
        const fields = entry?.value instanceof Map ? entry.value : null;
        if (!entry || !fields || fields.get('token') !== arg(0) || fields.get('status') !== 'in_progress')
          return 0;
        fields.set('status', 'completed');
        fields.set('response', arg(1));
        fields.delete('token');
        entry.expiresAt = this.clock + Number(arg(2));
        return 1;
      }
      case 'idempotency_release': {
        const fields = this.data.get(key)?.value;
        if (
          !(fields instanceof Map) ||
          fields.get('token') !== arg(0) ||
          fields.get('status') !== 'in_progress'
        ) {
          return 0;
        }
        this.data.delete(key);
        return 1;
      }
      default:
        throw new Error(`FakeRedisGateway: unknown script ${name}`);
    }
  }

  private sweep(): void {
    for (const [key, entry] of this.data) {
      if (entry.expiresAt !== null && entry.expiresAt <= this.clock) this.data.delete(key);
    }
  }
}
