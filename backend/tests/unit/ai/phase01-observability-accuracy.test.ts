import { afterEach, describe, expect, it } from 'vitest';
import { AiMetricsRegistry, defaultAiMetrics } from '../../../src/shared/ai/ai-metrics.js';
import { PythonAiClient } from '../../../src/shared/ai/python-ai-client.js';
import {
  computePercentile,
  LatencyWindow,
  MAX_LATENCY_SAMPLES,
} from '../../../src/shared/metrics/latency-window.js';
import { json, startFakePythonServer } from '../../helpers/fake-python-ai-server.js';

describe('Phase 01 Metric Accuracy', () => {
  afterEach(() => {
    defaultAiMetrics.reset();
  });

  it('handles empty windows, single values, interpolation, and bounded sliding windows accurately', () => {
    const empty = new LatencyWindow();
    expect(empty.summary()).toEqual({
      count: 0,
      windowSize: 0,
      avgMs: 0,
      p50Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      maxMs: 0,
    });

    expect(computePercentile([], 95)).toBe(0);
    expect(computePercentile([42], 99)).toBe(42);
    expect(computePercentile([10, 20, 30, 40], 50)).toBe(25);
    expect(computePercentile([10, 20, 30, 40], 95)).toBe(38.5);

    const win = new LatencyWindow(4);
    win.add(1000);
    for (let i = 0; i < 4; i++) win.add(10);
    const summary = win.summary();
    expect(summary.count).toBe(5);
    expect(summary.windowSize).toBe(4);
    expect(summary.p50Ms).toBe(10);
    expect(summary.maxMs).toBe(1000);
    expect(summary.avgMs).toBe(208);
  });

  it('accumulates sub-micro-dollar costs without rounding loss until snapshot serialization', () => {
    const m = new AiMetricsRegistry();
    for (let i = 0; i < 1000; i++) {
      m.recordLlmCall({
        feature: 'coach_chat',
        model: 'gemini-3.5-flash-lite',
        durationMs: 10,
        success: true,
        inputTokens: 4,
        outputTokens: 0,
        totalTokens: 4,
        estimatedCostUsd: 0.0000003,
      });
    }
    const snap = m.getSnapshot();
    expect(snap.ai.estimatedCostUsd).toBeCloseTo(0.0003, 6);
    expect(snap.persistence).toEqual({
      scope: 'process_memory',
      persistent: false,
      resetsOnRestart: true,
      latencyWindowSamples: MAX_LATENCY_SAMPLES,
      persistentLedgers: ['postgresql:gemini_usage_events'],
    });
  });

  it('records embedding latency and provider tokens without counting into generative LLM totals', () => {
    const m = new AiMetricsRegistry();
    m.recordEmbeddingCall({
      model: 'gemini-embedding-001',
      durationMs: 42,
      success: true,
      textCount: 3,
      inputTokens: 18,
    });
    m.recordEmbeddingCall({
      model: 'gemini-embedding-001',
      durationMs: 12,
      success: true,
      textCount: 1,
    });
    m.recordEmbeddingCall({
      model: 'gemini-embedding-001',
      durationMs: 100,
      success: false,
      textCount: 1,
      errorCategory: 'python_timeout',
    });

    const snap = m.getSnapshot();
    expect(snap.ai.totalRequests).toBe(0);
    expect(snap.embeddings.totalRequests).toBe(3);
    expect(snap.embeddings.successCount).toBe(2);
    expect(snap.embeddings.failureCount).toBe(1);
    expect(snap.embeddings.textsEmbedded).toBe(5);
    expect(snap.embeddings.inputTokens).toBe(18);
    expect(snap.embeddings.tokenUsageReportedRequests).toBe(1);
    expect(snap.embeddings.byModel['gemini-embedding-001']?.latency.p95Ms).toBeGreaterThanOrEqual(42);
    expect(snap.ai.errorsByCategory['python_timeout']).toBe(1);
  });

  it('PythonAiClient.embed records embedding metrics cleanly on success and failure', async () => {
    let shouldFail = false;
    const server = await startFakePythonServer((_req, res) => {
      if (shouldFail) {
        return json(res, 503, { error: { code: 'PROVIDER_UNAVAILABLE', message: 'busy', dispatched: true } });
      }
      return json(res, 200, {
        outcome: 'ok',
        embeddings: [new Array<number>(768).fill(0.1)],
        model: 'gemini-embedding-001',
        dimensions: 768,
        count: 1,
        usage: {
          model: 'gemini-embedding-001',
          isFallback: false,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          thinkingTokens: 0,
          totalTokens: 0,
          durationMs: 15,
        },
        traceId: 'trace-embed-1',
      });
    });

    try {
      const client = new PythonAiClient({
        baseUrl: server.url,
        serviceSecret: 'unit-test-secret-unit-test-secret-1234',
      });
      await client.embed({
        userId: 'system',
        requestId: 'req-emb-1',
        texts: ['protein timing'],
        timeoutMs: 2_000,
      });

      shouldFail = true;
      await expect(
        client.embed({
          userId: 'system',
          requestId: 'req-emb-2',
          texts: ['protein timing'],
          timeoutMs: 2_000,
        }),
      ).rejects.toThrow();

      const snap = defaultAiMetrics.getSnapshot();
      expect(snap.ai.totalRequests).toBe(0);
      expect(snap.embeddings.totalRequests).toBe(2);
      expect(snap.embeddings.successCount).toBe(1);
      expect(snap.embeddings.failureCount).toBe(1);
      expect(snap.embeddings.tokenUsageReportedRequests).toBe(0);
    } finally {
      await server.close();
    }
  });
});
