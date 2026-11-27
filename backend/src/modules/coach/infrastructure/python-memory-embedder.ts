import { randomUUID } from 'node:crypto';
import type { PythonAiClient } from '../../../shared/ai/python-ai-client.js';
import { embeddingSpaceOf } from '../../../shared/ai/query-embedding.js';
import { AppError } from '../../../shared/errors/app-error.js';
import type { MemoryEmbedder } from '../application/ports.js';
import {
  MEMORY_EMBEDDING_DIMENSIONS,
  MEMORY_EMBEDDING_TASK_TYPE,
} from '../domain/memory-lifecycle.js';

/** Python embed endpoint limit (`EmbedRequest.texts` max_length). */
const MAX_TEXTS_PER_CALL = 100;

/**
 * Memory texts as RETRIEVAL_DOCUMENT vectors through the shared Python AI embed endpoint (Gemini embeddings), the
 * same model and dimension as knowledge chunks, so a RETRIEVAL_QUERY embedding of a coach message can rank them.
 * Called only for members who consented to AI memory (the worker checks consent first).
 */
export class PythonMemoryEmbedder implements MemoryEmbedder {
  constructor(private readonly client: Pick<PythonAiClient, 'embed'>) {}

  async embedMemories(
    userId: string,
    texts: readonly string[],
  ): Promise<{ vectors: number[][]; space: string }> {
    if (texts.length === 0 || texts.length > MAX_TEXTS_PER_CALL) {
      throw new AppError('internal', 'INTERNAL_ERROR', `Cannot embed ${texts.length} memories in one call.`);
    }
    const result = await this.client.embed({
      userId,
      requestId: `mem-embed-${randomUUID()}`,
      texts: [...texts],
      taskType: MEMORY_EMBEDDING_TASK_TYPE,
      dimensions: MEMORY_EMBEDDING_DIMENSIONS,
    });
    if (
      result.embeddings.length !== texts.length ||
      result.embeddings.some((v) => v.length !== MEMORY_EMBEDDING_DIMENSIONS)
    ) {
      throw new AppError('internal', 'INTERNAL_ERROR', 'Memory embedding response did not match the request.');
    }
    return {
      vectors: result.embeddings,
      space: embeddingSpaceOf({
        model: result.usage.model,
        taskType: MEMORY_EMBEDDING_TASK_TYPE,
        dimensions: MEMORY_EMBEDDING_DIMENSIONS,
      }),
    };
  }
}
