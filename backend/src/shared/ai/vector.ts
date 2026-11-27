import { AppError } from '../errors/app-error.js';

/**
 * Formats an embedding as a pgvector text literal (`[0.1,0.2,...]`), the form every `$n::vector` parameter in this
 * codebase uses. Rejects a wrong dimension or a non-finite number before the value reaches SQL, so a malformed
 * embedding fails loudly instead of being compared as garbage.
 */
export function formatVector(embedding: readonly number[], expectedDimensions?: number): string {
  if (!Array.isArray(embedding)) {
    throw new AppError('internal', 'INTERNAL_ERROR', 'Vector embedding must be an array');
  }
  if (expectedDimensions !== undefined && embedding.length !== expectedDimensions) {
    throw new AppError(
      'internal',
      'INTERNAL_ERROR',
      `Vector dimension mismatch: expected ${expectedDimensions}, received ${embedding.length}`,
    );
  }
  for (let i = 0; i < embedding.length; i++) {
    if (!Number.isFinite(embedding[i])) {
      throw new AppError('internal', 'INTERNAL_ERROR', `Vector contains non-finite number at index ${i}`);
    }
  }
  return `[${embedding.join(',')}]`;
}

/**
 * Cosine similarity in [-1, 1]: the dot product of the two vectors divided by the product of their lengths, so only
 * the direction of the vectors matters, not their magnitude. pgvector's `<=>` operator returns cosine DISTANCE,
 * which is `1 - cosineSimilarity(a, b)`. Returns 0 when either vector has zero length (no direction to compare).
 */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) throw new RangeError('Vectors must have the same dimension');
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
