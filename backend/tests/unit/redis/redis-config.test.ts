import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../../src/config/env.js';
import { isPrivateRedisHost, parseRedisConfig } from '../../../src/shared/redis/redis-config.js';
import { TEST_ENV } from '../../helpers/test-app.js';

const dev = { isProduction: false, nodeEnv: 'development' };
const prod = { isProduction: true, nodeEnv: 'production' };
const PASSWORD = 'sup3r-s3cret-redis-password';

describe('parseRedisConfig', () => {
  it('returns null (process-memory mode) when REDIS_URL is unset or blank', () => {
    expect(parseRedisConfig({}, dev)).toEqual({ config: null, issues: [] });
    expect(parseRedisConfig({ REDIS_URL: '   ' }, dev)).toEqual({ config: null, issues: [] });
  });

  it('parses a URL with defaults and derives host, TLS flag and an environment-scoped prefix', () => {
    const { config, issues } = parseRedisConfig(
      { REDIS_URL: `rediss://default:${PASSWORD}@cache.example.com:6380` },
      dev,
    );
    expect(issues).toEqual([]);
    expect(config).toMatchObject({
      tls: true,
      host: 'cache.example.com',
      keyPrefix: 'onusfit:development',
      connectTimeoutMs: 5_000,
      commandTimeoutMs: 500,
      healthCheckIntervalMs: 15_000,
      maxReconnectDelayMs: 10_000,
    });
  });

  it('rejects non-redis schemes and unparsable URLs without echoing the URL', () => {
    for (const url of [`http://u:${PASSWORD}@host:6379`, `not a url ${PASSWORD}`]) {
      const { config, issues } = parseRedisConfig({ REDIS_URL: url }, dev);
      expect(config).toBeNull();
      expect(issues).toEqual(['REDIS_URL: must be a redis:// or rediss:// URL']);
      expect(issues.join(' ')).not.toContain(PASSWORD);
    }
  });

  it('requires TLS in production for hosts outside a private network', () => {
    const { config, issues } = parseRedisConfig(
      { REDIS_URL: `redis://default:${PASSWORD}@cache.example.com:6379` },
      prod,
    );
    expect(config).toBeNull();
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/^REDIS_URL: production must use rediss:\/\//);
    expect(issues[0]).not.toContain(PASSWORD);
    expect(issues[0]).not.toContain('cache.example.com');
  });

  it('accepts plain redis:// in production on private hosts (Render internal URL, compose service, RFC 1918)', () => {
    for (const host of ['red-abc123xyz', 'redis', 'localhost', '10.0.4.2', '172.20.0.5', '192.168.1.9']) {
      expect(parseRedisConfig({ REDIS_URL: `redis://${host}:6379` }, prod).issues).toEqual([]);
    }
  });

  it('validates the key prefix and numeric bounds', () => {
    expect(
      parseRedisConfig({ REDIS_URL: 'redis://redis:6379', REDIS_KEY_PREFIX: 'FitOnus Prod' }, dev).issues,
    ).toEqual([
      'REDIS_KEY_PREFIX: up to three ":"-separated segments of lowercase letters, digits, "_" or "-"',
    ]);
    expect(
      parseRedisConfig({ REDIS_URL: 'redis://redis:6379', REDIS_KEY_PREFIX: 'onusfit:prod:blue' }, dev).config
        ?.keyPrefix,
    ).toBe('onusfit:prod:blue');
    expect(
      parseRedisConfig({ REDIS_URL: 'redis://redis:6379', REDIS_COMMAND_TIMEOUT_MS: '5' }, dev).issues[0],
    ).toMatch(/^REDIS_COMMAND_TIMEOUT_MS:/);
  });
});

describe('isPrivateRedisHost', () => {
  it.each([
    ['red-abc123', true],
    ['localhost', true],
    ['127.0.0.1', true],
    ['10.1.2.3', true],
    ['172.31.255.1', true],
    ['172.32.0.1', false],
    ['192.168.0.10', true],
    ['::1', true],
    ['fd12:3456::1', true],
    ['8.8.8.8', false],
    ['eu1-cache.upstash.io', false],
  ])('%s -> %s', (host, expected) => {
    expect(isPrivateRedisHost(host)).toBe(expected);
  });
});

describe('loadConfig with REDIS_*', () => {
  const base = { ...TEST_ENV, DATABASE_URL: 'postgres://app:pw@127.0.0.1:5432/app' };

  it('is null by default so existing deployments keep process-memory behaviour', () => {
    expect(loadConfig(base).redis).toBeNull();
  });

  it('exposes the parsed config and reports Redis issues with the other configuration issues', () => {
    expect(loadConfig({ ...base, REDIS_URL: 'redis://redis:6379' }).redis?.keyPrefix).toBe('onusfit:test');
    try {
      loadConfig({ ...base, REDIS_URL: `ftp://x:${PASSWORD}@h` });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).issues).toContain('REDIS_URL: must be a redis:// or rediss:// URL');
      expect((error as ConfigError).message).not.toContain(PASSWORD);
    }
  });
});
