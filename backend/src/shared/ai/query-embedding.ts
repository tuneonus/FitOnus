/**
 * One user query turned into a vector by the Python AI backend (Gemini embeddings).
 *
 * The same vector serves RAG retrieval and the semantic response cache, so an eligible coach request is embedded
 * exactly once. Two vectors can only be compared when they live in the same "embedding space": same model, same
 * task type and same dimension. Vectors from different spaces have no meaningful cosine similarity, so `space` is
 * stored with every cached entry and a lookup only ever compares vectors that share it.
 */
export interface QueryEmbedding {
  readonly vector: readonly number[];
  /** Model the provider reported for this call (e.g. `gemini-embedding-001`). */
  readonly model: string;
  readonly taskType: string;
  readonly dimensions: number;
  /** Provider-reported input tokens; 0 when the provider did not report them (never estimated). */
  readonly inputTokens: number;
  /** Round trip of the embedding call as Node saw it. */
  readonly durationMs: number;
}

/** `model:taskType:dimensions`, the identity of the vector space a query embedding belongs to. */
export function embeddingSpaceOf(
  embedding: Pick<QueryEmbedding, 'model' | 'taskType' | 'dimensions'>,
): string {
  return `${embedding.model}:${embedding.taskType}:${embedding.dimensions}`;
}
