import { createHash } from 'node:crypto';
import type { RedisErrorClass, RedisOperation } from './redis-metrics.js';

/**
 * A Lua script. Every multi-step Redis operation in this codebase is one script, because Redis runs a script
 * atomically: no other client's command can interleave between its steps, which is what makes check-then-act
 * (compare-and-delete, increment-then-expire, claim-if-absent) safe across any number of API instances.
 *
 * The script is sent by SHA1 (EVALSHA) and only re-sent in full when the server answers NOSCRIPT (after a restart
 * or SCRIPT FLUSH), so the hot path ships 40 bytes instead of the source.
 */
export class RedisScript {
  readonly sha1: string;

  constructor(
    /** Stable identifier, used by tests and in error messages. Never contains user data. */
    readonly name: string,
    readonly source: string,
  ) {
    this.sha1 = createHash('sha1').update(source, 'utf8').digest('hex');
  }
}

/** Raised for any Redis failure. The message never contains keys, arguments, URLs or credentials. */
export class RedisOperationError extends Error {
  override readonly name = 'RedisOperationError';

  constructor(
    readonly operation: RedisOperation,
    readonly errorClass: RedisErrorClass,
    options?: ErrorOptions,
  ) {
    super(`Redis operation "${operation}" failed (${errorClass})`, options);
  }
}

/**
 * What the Redis-backed features need from Redis. The connection implements it; unit tests use an in-memory fake.
 * Keys passed here are already namespaced (see `RedisKeyspace`).
 */
export interface RedisGateway {
  /** True while the connection is ready. Callers use it to skip a doomed round trip and apply their policy at once. */
  isAvailable(): boolean;
  /** Runs `script` atomically. Throws `RedisOperationError` on any failure, including timeouts. */
  evalScript(
    operation: RedisOperation,
    script: RedisScript,
    keys: readonly string[],
    args: readonly string[],
  ): Promise<unknown>;
}

/** Narrows an EVAL reply to an integer (Lua numbers come back as integers). */
export function replyInteger(reply: unknown, operation: RedisOperation): number {
  if (typeof reply === 'number' && Number.isInteger(reply)) return reply;
  throw new RedisOperationError(operation, 'reply');
}

/** Narrows an EVAL reply to an array of integers. */
export function replyIntegers(reply: unknown, length: number, operation: RedisOperation): number[] {
  if (Array.isArray(reply) && reply.length === length && reply.every((v) => typeof v === 'number')) {
    return reply;
  }
  throw new RedisOperationError(operation, 'reply');
}
