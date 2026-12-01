import { describe, expect, it, vi } from 'vitest';
import { AiBackendWarmer } from '../../../src/shared/ai/ai-backend-warmer.js';

const okResponse = () => new Response('{"status":"ok"}', { status: 200 });

describe('AiBackendWarmer', () => {
  it('probes the unauthenticated liveness route of the configured base URL', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(okResponse());
    const warmer = new AiBackendWarmer({ baseUrl: 'https://ai.example.test/', fetchImpl });

    await expect(warmer.warmUp()).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://ai.example.test/health/live');
    expect(init.method).toBe('GET');
    expect(init.headers).toBeUndefined();
  });

  it('shares one in-flight probe between concurrent callers', async () => {
    let answer: (r: Response) => void = () => undefined;
    const fetchImpl = vi.fn().mockReturnValue(new Promise<Response>((resolve) => (answer = resolve)));
    const warmer = new AiBackendWarmer({ baseUrl: 'https://ai.example.test', fetchImpl });

    const first = warmer.warmUp();
    const second = warmer.warmUp();
    answer(okResponse());

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('skips the probe while a recent success is fresh, and probes again after it expires', async () => {
    let now = 1_000_000;
    const fetchImpl = vi.fn().mockImplementation(async () => okResponse());
    const warmer = new AiBackendWarmer({
      baseUrl: 'https://ai.example.test',
      fetchImpl,
      warmTtlMs: 60_000,
      now: () => now,
    });

    await warmer.warmUp();
    now += 59_000;
    await expect(warmer.warmUp()).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    now += 2_000;
    await warmer.warmUp();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('resolves false (never throws) on a network error or a non-2xx answer, and retries next time', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response('', { status: 502 }))
      .mockResolvedValueOnce(okResponse());
    const logger = { info: vi.fn(), warn: vi.fn() };
    const warmer = new AiBackendWarmer({ baseUrl: 'https://ai.example.test', fetchImpl, logger });

    await expect(warmer.warmUp()).resolves.toBe(false);
    await expect(warmer.warmUp()).resolves.toBe(false);
    await expect(warmer.warmUp()).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(logger.warn).toHaveBeenCalledWith({ errorName: 'TypeError' }, 'ai.warmup.failed');
    expect(logger.warn).toHaveBeenCalledWith({ status: 502 }, 'ai.warmup.not_ready');
  });

  it('gives up after the timeout', async () => {
    const fetchImpl = vi.fn().mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'TimeoutError')));
        }),
    );
    const warmer = new AiBackendWarmer({ baseUrl: 'https://ai.example.test', fetchImpl, timeoutMs: 20 });

    await expect(warmer.warmUp()).resolves.toBe(false);
  });
});
