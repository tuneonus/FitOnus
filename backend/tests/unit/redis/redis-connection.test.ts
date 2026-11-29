import { EventEmitter } from 'node:events';
import { ClientOfflineError, ErrorReply, TimeoutError } from '@redis/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RedisConfig } from '../../../src/shared/redis/redis-config.js';
import {
  classifyRedisError,
  createRedisClient,
  reconnectDelayMs,
  RedisConnection,
  type RedisClientLike,
} from '../../../src/shared/redis/redis-connection.js';
import { RedisOperationError, RedisScript } from '../../../src/shared/redis/redis-gateway.js';
import { RedisMetricsRegistry } from '../../../src/shared/redis/redis-metrics.js';
import { createCapturingLogger } from '../../helpers/capture-logger.js';

const PASSWORD = 'very-secret-redis-password-123';
const config: RedisConfig = {
  url: `rediss://default:${PASSWORD}@cache.internal.example:6380`,
  tls: true,
  host: 'cache.internal.example',
  keyPrefix: 'onusfit:test',
  connectTimeoutMs: 50,
  commandTimeoutMs: 20,
  healthCheckIntervalMs: 1_000,
  maxReconnectDelayMs: 2_000,
};

/** Event-driven stand-in for the node-redis client. */
class FakeClient extends EventEmitter implements RedisClientLike {
  isReady = false;
  connectBehaviour: 'ready' | 'hang' = 'ready';
  closeBehaviour: 'ok' | 'hang' = 'ok';
  destroyed = false;
  closed = false;
  evalSha = vi.fn<RedisClientLike['evalSha']>(() => Promise.resolve(1));
  eval = vi.fn<RedisClientLike['eval']>(() => Promise.resolve(1));
  ping = vi.fn<RedisClientLike['ping']>(() => Promise.resolve('PONG'));

  connect(): Promise<unknown> {
    if (this.connectBehaviour === 'hang') return new Promise(() => undefined);
    this.emit('connect');
    this.goReady();
    return Promise.resolve(this);
  }

  goReady(): void {
    this.isReady = true;
    this.emit('ready');
  }

  drop(error: Error = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })): void {
    this.isReady = false;
    this.emit('error', error);
    this.emit('reconnecting');
  }

  close(): Promise<void> {
    if (this.closeBehaviour === 'hang') return new Promise(() => undefined);
    this.closed = true;
    this.isReady = false;
    return Promise.resolve();
  }

  destroy(): void {
    this.destroyed = true;
    this.isReady = false;
  }
}

function setup() {
  const client = new FakeClient();
  const metrics = new RedisMetricsRegistry();
  const capture = createCapturingLogger();
  const connection = new RedisConnection(config, {
    logger: capture.logger,
    metrics,
    clientFactory: () => client,
  });
  return { client, metrics, capture, connection };
}

const SCRIPT = new RedisScript('test_script', 'return 1');

describe('RedisConnection lifecycle', () => {
  const connections: RedisConnection[] = [];
  afterEach(async () => {
    await Promise.all(connections.map((c) => c.stop(10)));
    connections.length = 0;
  });

  it('start() resolves true once ready and reports availability and state', async () => {
    const { connection, metrics } = setup();
    connections.push(connection);
    await expect(connection.start()).resolves.toBe(true);
    expect(connection.isAvailable()).toBe(true);
    expect(metrics.getSnapshot().availability.state).toBe('ready');
    expect(metrics.getSnapshot().connection).toMatchObject({ connects: 1, readyEvents: 1 });
  });

  it('start() never blocks startup beyond waitMs and never throws when Redis is down', async () => {
    const { connection, client, capture } = setup();
    connections.push(connection);
    client.connectBehaviour = 'hang';
    const startedAt = Date.now();
    await expect(connection.start(30)).resolves.toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(connection.isAvailable()).toBe(false);
    expect(capture.text()).toContain('Redis not ready at startup');
  });

  it('becomes available when the background connection succeeds later (recovery)', async () => {
    const { connection, client } = setup();
    connections.push(connection);
    client.connectBehaviour = 'hang';
    await connection.start(10);
    client.goReady();
    expect(connection.isAvailable()).toBe(true);
  });

  it('tracks a connection loss and recovery, logging each transition once (not per retry)', async () => {
    const { connection, client, metrics, capture } = setup();
    connections.push(connection);
    await connection.start();

    client.drop();
    expect(connection.isAvailable()).toBe(false);
    expect(metrics.getSnapshot().availability.state).toBe('reconnecting');
    client.drop();
    client.drop();
    client.goReady();

    expect(connection.isAvailable()).toBe(true);
    const messages = capture.entries().map((e) => e.msg);
    expect(messages.filter((m) => m === 'Redis connection error')).toHaveLength(1);
    expect(messages.filter((m) => m === 'Redis connection lost; reconnecting')).toHaveLength(1);
    expect(messages).toContain('Redis connection recovered');
    expect(metrics.getSnapshot().connection).toMatchObject({ reconnectAttempts: 3, connectionErrors: 3 });
  });

  it('never logs the URL, password or server error text', async () => {
    const { connection, client, capture } = setup();
    connections.push(connection);
    await connection.start();
    client.drop(new ErrorReply(`WRONGPASS invalid username-password pair for ${PASSWORD}`));
    await connection.stop(10);
    const text = capture.text();
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain('rediss://');
    expect(text).not.toContain('WRONGPASS');
    expect(text).toContain('cache.internal.example');
  });

  it('stop() closes gracefully, and destroys the socket when close hangs', async () => {
    const graceful = setup();
    await graceful.connection.start();
    await graceful.connection.stop(50);
    expect(graceful.client.closed).toBe(true);
    expect(graceful.client.destroyed).toBe(false);
    expect(graceful.metrics.getSnapshot().availability.state).toBe('closed');
    expect(graceful.connection.isAvailable()).toBe(false);

    const stuck = setup();
    await stuck.connection.start();
    stuck.client.closeBehaviour = 'hang';
    await stuck.connection.stop(10);
    expect(stuck.client.destroyed).toBe(true);
  });
});

describe('RedisConnection commands', () => {
  it('runs scripts by SHA and loads the source once after NOSCRIPT', async () => {
    const { connection, client, metrics } = setup();
    await connection.start();
    client.evalSha.mockRejectedValueOnce(new ErrorReply('NOSCRIPT No matching script'));
    client.eval.mockResolvedValueOnce(7);

    await expect(connection.evalScript('lock.acquire', SCRIPT, ['k'], ['a'])).resolves.toBe(7);
    expect(client.evalSha).toHaveBeenCalledWith(SCRIPT.sha1, { keys: ['k'], arguments: ['a'] });
    expect(client.eval).toHaveBeenCalledWith('return 1', { keys: ['k'], arguments: ['a'] });
    expect(metrics.getSnapshot().byOperation['lock.acquire']).toMatchObject({ count: 1, errors: 0 });
    await connection.stop(10);
  });

  it('wraps failures in RedisOperationError with a bounded class and records timeouts', async () => {
    const { connection, client, metrics } = setup();
    await connection.start();
    client.evalSha.mockRejectedValueOnce(new TimeoutError());
    const timeout = await connection.evalScript('rate_limit.hit', SCRIPT, ['k'], []).catch((e: unknown) => e);
    expect(timeout).toBeInstanceOf(RedisOperationError);
    expect(timeout).toMatchObject({ operation: 'rate_limit.hit', errorClass: 'timeout' });
    expect((timeout as Error).message).not.toContain('k');

    client.evalSha.mockRejectedValueOnce(new ClientOfflineError());
    await expect(connection.evalScript('rate_limit.hit', SCRIPT, ['k'], [])).rejects.toMatchObject({
      errorClass: 'connection',
    });
    expect(metrics.getSnapshot().byOperation['rate_limit.hit']).toMatchObject({
      count: 2,
      errors: 2,
      timeouts: 1,
    });
    await connection.stop(10);
  });

  it('health checks record availability and PING latency', async () => {
    const { connection, client, metrics } = setup();
    await connection.start();
    await expect(connection.checkHealth()).resolves.toBe(true);
    client.ping.mockRejectedValueOnce(new TimeoutError());
    await expect(connection.checkHealth()).resolves.toBe(false);
    client.drop();
    await expect(connection.checkHealth()).resolves.toBe(false);
    expect(metrics.getSnapshot().availability).toMatchObject({ healthChecks: 3, healthCheckFailures: 2 });
    await connection.stop(10);
  });
});

describe('reconnectDelayMs', () => {
  it('backs off exponentially with jitter and never exceeds the cap or gives up', () => {
    expect(reconnectDelayMs(0, 10_000, () => 0)).toBe(50);
    expect(reconnectDelayMs(0, 10_000, () => 1)).toBe(100);
    expect(reconnectDelayMs(3, 10_000, () => 1)).toBe(800);
    expect(reconnectDelayMs(50, 10_000, () => 1)).toBe(10_000);
    expect(reconnectDelayMs(1_000, 10_000, () => 0)).toBe(5_000);
    for (let i = 0; i < 100; i += 1) {
      const delay = reconnectDelayMs(i, 2_000);
      expect(delay).toBeGreaterThanOrEqual(0);
      expect(delay).toBeLessThanOrEqual(2_000);
    }
  });
});

describe('classifyRedisError', () => {
  it('maps client errors to a closed set of classes', () => {
    expect(classifyRedisError(new TimeoutError())).toBe('timeout');
    expect(classifyRedisError(new ClientOfflineError())).toBe('connection');
    expect(classifyRedisError(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))).toBe('connection');
    expect(classifyRedisError(new ErrorReply('ERR something'))).toBe('reply');
    expect(classifyRedisError(new Error('weird'))).toBe('other');
  });
});

describe('createRedisClient (the production factory)', () => {
  /** The parsed client options; creating a client opens no connection. */
  const optionsOf = (client: RedisClientLike) =>
    (
      client as unknown as {
        options?: {
          disableOfflineQueue?: boolean;
          commandsQueueMaxLength?: number;
          commandOptions?: { timeout?: number };
          socket?: { tls?: boolean; rejectUnauthorized?: boolean; connectTimeout?: number; host?: string };
        };
      }
    ).options;

  it('turns TLS on for rediss:// and leaves certificate verification on', () => {
    const options = optionsOf(createRedisClient(config));
    expect(options?.socket?.tls).toBe(true);
    expect(options?.socket?.host).toBe('cache.internal.example');
    // undefined = Node's default, which verifies the server certificate. It must never be false.
    expect(options?.socket?.rejectUnauthorized).not.toBe(false);
  });

  it('keeps plain redis:// without TLS (private-network URLs such as Render Key Value internal)', () => {
    const options = optionsOf(createRedisClient({ ...config, url: 'redis://red-abc123:6379', tls: false }));
    expect(options?.socket?.tls).not.toBe(true);
  });

  it('applies the fail-fast settings: no offline queue, bounded queue, per-command and connect timeouts', () => {
    const options = optionsOf(createRedisClient(config));
    expect(options?.disableOfflineQueue).toBe(true);
    expect(options?.commandsQueueMaxLength).toBe(2_000);
    expect(options?.commandOptions?.timeout).toBe(config.commandTimeoutMs);
    expect(options?.socket?.connectTimeout).toBe(config.connectTimeoutMs);
  });
});

describe('RedisConnection deadlines for commands already sent to the server', () => {
  // node-redis only times out commands still waiting in its queue; once written, only our deadline applies.
  it('rejects a command the server never answers within commandTimeoutMs and ignores the late reply', async () => {
    const { connection, client, metrics } = setup();
    await connection.start();
    let lateReply: ((value: unknown) => void) | undefined;
    client.evalSha.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          lateReply = resolve;
        }),
    );
    const startedAt = Date.now();
    await expect(connection.evalScript('rate_limit.hit', SCRIPT, ['k'], [])).rejects.toMatchObject({
      operation: 'rate_limit.hit',
      errorClass: 'timeout',
    });
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    lateReply?.(1);
    expect(metrics.getSnapshot().byOperation['rate_limit.hit']).toMatchObject({
      count: 1,
      errors: 1,
      timeouts: 1,
    });
    await connection.stop(10);
  });

  it('absorbs a failure that arrives after the deadline (no unhandled rejection)', async () => {
    const { connection, client } = setup();
    await connection.start();
    client.evalSha.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          setTimeout(() => reject(new Error('late failure')), 60);
        }),
    );
    await expect(connection.evalScript('lock.acquire', SCRIPT, ['k'], [])).rejects.toMatchObject({
      errorClass: 'timeout',
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await connection.stop(10);
  });

  it('covers the NOSCRIPT reload with the same deadline', async () => {
    const { connection, client } = setup();
    await connection.start();
    client.evalSha.mockRejectedValueOnce(new ErrorReply('NOSCRIPT No matching script'));
    client.eval.mockImplementationOnce(() => new Promise(() => undefined));
    await expect(connection.evalScript('idempotency.claim', SCRIPT, ['k'], [])).rejects.toMatchObject({
      errorClass: 'timeout',
    });
    await connection.stop(10);
  });

  it('bounds health-check PINGs too', async () => {
    const { connection, client, metrics } = setup();
    await connection.start();
    client.ping.mockImplementationOnce(() => new Promise(() => undefined));
    await expect(connection.checkHealth()).resolves.toBe(false);
    expect(metrics.getSnapshot().byOperation.ping).toMatchObject({ timeouts: 1 });
    await connection.stop(10);
  });
});
