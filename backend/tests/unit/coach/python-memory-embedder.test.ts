import { describe, expect, it, vi } from 'vitest';
import { PythonMemoryEmbedder } from '../../../src/modules/coach/infrastructure/python-memory-embedder.js';

const vec = () => Array.from({ length: 768 }, () => 0.5);

describe('PythonMemoryEmbedder', () => {
  it('embeds memory texts as RETRIEVAL_DOCUMENT 768-d vectors under the member id and reports the space', async () => {
    const embed = vi.fn().mockResolvedValue({
      outcome: 'ok',
      embeddings: [vec(), vec()],
      dimensions: 768,
      count: 2,
      usage: { model: 'gemini-embedding-001', inputTokens: 6 },
    });
    const embedder = new PythonMemoryEmbedder({ embed } as never);

    const result = await embedder.embedMemories('user-1', ['Likes oats', 'Trains at 6am']);

    expect(embed).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        texts: ['Likes oats', 'Trains at 6am'],
        taskType: 'RETRIEVAL_DOCUMENT',
        dimensions: 768,
      }),
    );
    expect(result.vectors).toHaveLength(2);
    expect(result.space).toBe('gemini-embedding-001:RETRIEVAL_DOCUMENT:768');
  });

  it('rejects a response whose count or dimension does not match the request', async () => {
    const embed = vi.fn().mockResolvedValue({
      outcome: 'ok',
      embeddings: [[0.1, 0.2]],
      dimensions: 2,
      count: 1,
      usage: { model: 'gemini-embedding-001', inputTokens: 1 },
    });
    await expect(new PythonMemoryEmbedder({ embed } as never).embedMemories('u', ['a'])).rejects.toThrow(
      /did not match/,
    );
  });

  it('refuses empty or oversized batches without calling the AI backend', async () => {
    const embed = vi.fn();
    const embedder = new PythonMemoryEmbedder({ embed } as never);
    await expect(embedder.embedMemories('u', [])).rejects.toThrow();
    await expect(embedder.embedMemories('u', Array.from({ length: 101 }, () => 'x'))).rejects.toThrow();
    expect(embed).not.toHaveBeenCalled();
  });
});
