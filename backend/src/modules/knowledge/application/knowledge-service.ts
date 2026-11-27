import crypto from 'node:crypto';
import { AppError } from '../../../shared/errors/app-error.js';
import type { Logger } from '../../../shared/logging/logger.js';
import { currentCorrelationId } from '../../../shared/logging/request-correlation.js';
import { defaultAiMetrics } from '../../../shared/ai/ai-metrics.js';
import { ragGroundingFields, ragRetrievalFields } from '../../../shared/ai/ai-observability.js';
import { withAiSpan } from '../../../shared/ai/ai-tracing.js';
import type { PythonAiClient } from '../../../shared/ai/python-ai-client.js';
import type { QueryEmbedding } from '../../../shared/ai/query-embedding.js';
import { SemanticChunker } from '../domain/semantic-chunker.js';
import {
  RagContextBuilder,
  type RagContextBuilderOptions,
  type RagContextResult,
} from '../domain/rag-context-builder.js';
import type {
  HybridChunk,
  KnowledgeCategory,
  KnowledgeChunk,
  KnowledgeDocument,
  KnowledgeRepository,
  ListDocumentsFilter,
  SaveChunkInput,
  SimilarChunk,
  TextChunk,
  UpdateDocumentMetadataInput,
} from '../domain/knowledge.types.js';

export interface IngestDocumentInput {
  slug: string;
  title: string;
  category: KnowledgeCategory;
  content: string;
  author?: string | undefined;
  license?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
  version?: number | undefined;
}

export interface SearchSimilarOptions {
  limit?: number | undefined;
  minSimilarity?: number | undefined;
  category?: KnowledgeCategory | undefined;
  correlationId?: string | undefined;
}

export interface SearchHybridOptions {
  limit?: number | undefined;
  /** A query embedding computed earlier for the same text (skips a second embedding call). */
  queryEmbedding?: QueryEmbedding | undefined;
  minSimilarity?: number | undefined;
  category?: KnowledgeCategory | undefined;
  rrfK?: number | undefined;
  vectorWeight?: number | undefined;
  textWeight?: number | undefined;
  correlationId?: string | undefined;
}

export interface SearchLexicalOptions {
  limit?: number | undefined;
  minRank?: number | undefined;
  category?: KnowledgeCategory | undefined;
}

/** What changed in the retrievable knowledge corpus. */
export type KnowledgeCorpusChange =
  'ingested' | 'reindexed' | 'status_changed' | 'metadata_changed' | 'deleted';

export class KnowledgeService {
  private readonly chunker: SemanticChunker;
  private readonly corpusListeners = new Set<(reason: KnowledgeCorpusChange) => void>();

  constructor(
    private readonly repository: KnowledgeRepository,
    private readonly pythonAi: PythonAiClient,
    chunker?: SemanticChunker,
    private readonly logger?: Pick<Logger, 'info' | 'warn'>,
  ) {
    this.chunker = chunker ?? new SemanticChunker();
  }

  /**
   * Subscribes to changes of the retrievable corpus (ingest, reindex, status, metadata, delete). Answers grounded in
   * the old corpus may now be wrong, so caches of grounded answers (the semantic response cache) drop them.
   * Listeners must not throw; a throwing listener is ignored. Returns an unsubscribe function.
   */
  onCorpusChanged(listener: (reason: KnowledgeCorpusChange) => void): () => void {
    this.corpusListeners.add(listener);
    return () => this.corpusListeners.delete(listener);
  }

  private notifyCorpusChanged(reason: KnowledgeCorpusChange): void {
    for (const listener of this.corpusListeners) {
      try {
        listener(reason);
      } catch {
        // A cache invalidation problem must never fail the admin operation that triggered it.
      }
    }
  }

  /**
   * Embeds one search query (RETRIEVAL_QUERY, 768-d) via the Python AI backend. The single place query embeddings
   * are produced: vector search, hybrid search and the semantic response cache all use it, so one request is
   * embedded once and every caller sees the same model, task type and dimension.
   */
  async embedQuery(
    query: string,
    options: { correlationId?: string | undefined } = {},
  ): Promise<QueryEmbedding> {
    const startedAt = performance.now();
    const embedResult = await this.pythonAi.embed({
      userId: 'system',
      requestId: `query-${crypto.randomUUID()}`,
      texts: [query],
      taskType: 'RETRIEVAL_QUERY',
      dimensions: 768,
      correlationId: options.correlationId ?? currentCorrelationId(),
    });
    const vector = embedResult.embeddings[0];
    if (!vector || vector.length !== 768) {
      throw new AppError('internal', 'INTERNAL_ERROR', 'Failed to generate query embedding vector.');
    }
    return {
      vector,
      model: embedResult.usage.model,
      taskType: 'RETRIEVAL_QUERY',
      dimensions: 768,
      inputTokens: embedResult.usage.inputTokens,
      durationMs: performance.now() - startedAt,
    };
  }

  /**
   * Computes SHA-256 digest of document content.
   */
  computeContentHash(content: string): string {
    return crypto.createHash('sha256').update(content).digest('hex');
  }

  /**
   * Ingests a new knowledge document:
   * 1. Validates inputs and duplicate protection (slug & content hash) BEFORE embedding to save API quota.
   * 2. Chunks semantically.
   * 3. Generates 768-d vector embeddings via Python AI backend / Gemini embedding model.
   * 4. Persists document and chunks in PostgreSQL.
   */
  async ingestDocument(
    input: IngestDocumentInput,
    correlationId?: string,
  ): Promise<{ document: KnowledgeDocument; chunkCount: number }> {
    const slug = input.slug.trim().toLowerCase();
    if (!/^[a-z0-9_-]{3,120}$/.test(slug)) {
      throw new AppError(
        'validation',
        'VALIDATION_FAILED',
        'Invalid document slug. Must be 3-120 lowercase alphanumeric, hyphen or underscore characters.',
      );
    }
    const title = input.title.trim();
    if (!title) {
      throw new AppError('validation', 'VALIDATION_FAILED', 'Document title cannot be empty.');
    }
    const content = input.content.trim();
    if (!content) {
      throw new AppError('validation', 'VALIDATION_FAILED', 'Document content cannot be empty.');
    }

    const contentHash = this.computeContentHash(content);

    // Pre-embedding duplicate checks to avoid unnecessary Gemini quota usage
    const existingBySlug = await this.repository.getDocumentBySlug(slug);
    if (existingBySlug) {
      throw new AppError(
        'conflict',
        'CONFLICT',
        `A document with slug "${slug}" already exists. To update its contents, trigger a reindex.`,
      );
    }

    const existingByHash = await this.repository.getDocumentByContentHash(contentHash);
    if (existingByHash) {
      throw new AppError(
        'conflict',
        'CONFLICT',
        `A document with identical content already exists: "${existingByHash.title}" (${existingByHash.slug}).`,
      );
    }

    // 1. Chunk document hierarchically
    const chunks = this.chunker.chunk(content, {
      slug,
      title,
      category: input.category,
    });

    if (chunks.length === 0) {
      throw new AppError(
        'validation',
        'VALIDATION_FAILED',
        'Document content resulted in zero valid chunks.',
      );
    }

    // 2. Generate 768-d embeddings for all chunks via Python AI backend
    const texts = chunks.map((c) => c.content);
    const embedResult = await this.pythonAi.embed({
      userId: 'system',
      requestId: `ingest-${slug}-${crypto.randomUUID()}`,
      texts,
      taskType: 'RETRIEVAL_DOCUMENT',
      title,
      dimensions: 768,
      correlationId,
    });

    if (embedResult.embeddings.length !== chunks.length) {
      throw new AppError(
        'internal',
        'INTERNAL_ERROR',
        `Embedding count mismatch: expected ${chunks.length}, received ${embedResult.embeddings.length}`,
      );
    }

    // 3. Assemble chunks with vectors
    const saveChunks: SaveChunkInput[] = chunks.map((c, idx) => ({
      chunkIndex: c.chunkIndex,
      content: c.content,
      tokenCount: c.tokenCount,
      embedding: embedResult.embeddings[idx]!,
      metadata: c.metadata,
    }));

    // 4. Save document and chunks atomically in PostgreSQL
    const document = await this.repository.saveDocument(
      {
        slug,
        title,
        category: input.category,
        content,
        author: input.author,
        license: input.license,
        metadata: input.metadata,
        version: input.version,
        isActive: true,
        contentHash,
        processingStatus: 'ready',
      },
      saveChunks,
    );

    this.notifyCorpusChanged('ingested');
    return {
      document,
      chunkCount: saveChunks.length,
    };
  }

  /**
   * Explicitly reindexes an existing document:
   * Re-chunks and re-embeds the document. If embedding succeeds, replaces chunks atomically.
   * If embedding fails, records reindex_status = 'failed' but leaves document availability and existing chunks intact.
   * Prevents concurrent reindexing operations using an atomic state transition.
   */
  async reindexDocument(
    idOrSlug: string,
    correlationId?: string,
  ): Promise<{ document: KnowledgeDocument; chunkCount: number }> {
    // 1. Concurrency-safe atomic check & set: marks reindex_status = 'processing'
    // Throws 409 Conflict if already processing, or 404 Not Found if missing
    const doc = await this.repository.startDocumentReindex(idOrSlug);

    let chunks: ReturnType<SemanticChunker['chunk']>;
    try {
      chunks = this.chunker.chunk(doc.content, {
        slug: doc.slug,
        title: doc.title,
        category: doc.category,
      });

      if (chunks.length === 0) {
        throw new Error('Document content resulted in 0 valid chunks.');
      }
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      await this.repository.failDocumentReindex(doc.id, errorMsg);
      throw new AppError('validation', 'VALIDATION_FAILED', `Reindexing failed during chunking: ${errorMsg}`);
    }

    let saveChunks: SaveChunkInput[];
    try {
      const texts = chunks.map((c) => c.content);
      const embedResult = await this.pythonAi.embed({
        userId: 'system',
        requestId: `reindex-${doc.slug}-${crypto.randomUUID()}`,
        texts,
        taskType: 'RETRIEVAL_DOCUMENT',
        title: doc.title,
        dimensions: 768,
        correlationId,
      });

      if (embedResult.embeddings.length !== chunks.length) {
        throw new Error(
          `Embedding count mismatch: expected ${chunks.length}, received ${embedResult.embeddings.length}`,
        );
      }

      saveChunks = chunks.map((c, idx) => ({
        chunkIndex: c.chunkIndex,
        content: c.content,
        tokenCount: c.tokenCount,
        embedding: embedResult.embeddings[idx]!,
        metadata: c.metadata,
      }));
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      // Mark reindex failed, but document remains ACTIVE and READY with all original chunks intact!
      await this.repository.failDocumentReindex(doc.id, errorMsg);
      throw new AppError(
        'internal',
        'INTERNAL_ERROR',
        `Reindexing failed during embedding generation: ${errorMsg}`,
      );
    }

    // Replace chunks atomically only after complete embedding success
    await this.repository.replaceDocumentChunks(doc.id, saveChunks);
    this.notifyCorpusChanged('reindexed');

    const updated = await this.getDocument(doc.id);
    return {
      document: updated ?? doc,
      chunkCount: saveChunks.length,
    };
  }

  /**
   * Toggles active status of a document (disables it from retrieval without data loss).
   */
  async updateDocumentStatus(idOrSlug: string, isActive: boolean): Promise<KnowledgeDocument> {
    const updated = await this.repository.updateDocumentStatus(idOrSlug, isActive);
    if (!updated) {
      throw new AppError('not_found', 'NOT_FOUND', `Document '${idOrSlug}' not found.`);
    }
    this.notifyCorpusChanged('status_changed');
    return updated;
  }

  /**
   * Updates document metadata (title, category, author, license, metadata).
   */
  async updateDocumentMetadata(
    idOrSlug: string,
    updates: UpdateDocumentMetadataInput,
  ): Promise<KnowledgeDocument> {
    const updated = await this.repository.updateDocumentMetadata(idOrSlug, updates);
    if (!updated) {
      throw new AppError('not_found', 'NOT_FOUND', `Document '${idOrSlug}' not found.`);
    }
    this.notifyCorpusChanged('metadata_changed');
    return updated;
  }

  /**
   * Performs semantic vector search against active and ready 768-dimensional knowledge chunks
   * using cosine distance (`<=>`) via pgvector.
   */
  async searchSimilar(query: string, options: SearchSimilarOptions = {}): Promise<SimilarChunk[]> {
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    const startedAt = performance.now();
    const correlationId = options.correlationId ?? currentCorrelationId();
    return withAiSpan('rag.search_similar', { attributes: { mode: 'vector' } }, async (span) => {
      try {
        // 1. Embed query with RETRIEVAL_QUERY task type
        const queryEmbedding = await this.embedQuery(cleanQuery, { correlationId });

        // 2. Query repository via pgvector similarity search
        const results = await this.repository.findSimilarChunks({
          embedding: [...queryEmbedding.vector],
          limit: options.limit ?? 5,
          minSimilarity: options.minSimilarity ?? 0.0,
          category: options.category,
        });
        const durationMs = performance.now() - startedAt;
        const scores = results.map((r) => r.similarity).filter((s) => Number.isFinite(s));
        const topScore = scores.length > 0 ? Math.max(...scores) : undefined;
        const avgScore =
          scores.length > 0 ? scores.reduce((acc, s) => acc + s, 0) / scores.length : undefined;
        span.setAttribute('returnedCount', results.length);
        try {
          defaultAiMetrics.recordRagRetrieval({
            mode: 'vector',
            durationMs,
            candidateCount: results.length,
            returnedCount: results.length,
            topScore,
            avgScore,
          });
          this.logger?.info(
            ragRetrievalFields({
              correlationId,
              mode: 'vector',
              durationMs,
              candidateCount: results.length,
              returnedCount: results.length,
              topScore,
              avgScore,
              success: true,
            }),
            'RAG vector search completed',
          );
        } catch {
          // Fail-open observability
        }
        return results;
      } catch (err) {
        const durationMs = performance.now() - startedAt;
        span.markError('internal_error');
        try {
          defaultAiMetrics.recordRagRetrieval({
            mode: 'vector',
            durationMs,
            failed: true,
          });
          this.logger?.warn(
            ragRetrievalFields({
              correlationId,
              mode: 'vector',
              durationMs,
              candidateCount: 0,
              returnedCount: 0,
              success: false,
              errorCategory: 'internal_error',
            }),
            'RAG vector search failed',
          );
        } catch {
          // Fail-open observability
        }
        throw err;
      }
    });
  }

  /**
   * Performs lexical full-text search against active and ready knowledge chunks.
   */
  async searchLexical(query: string, options: SearchLexicalOptions = {}): Promise<TextChunk[]> {
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    const startedAt = performance.now();
    const correlationId = currentCorrelationId();
    return withAiSpan('rag.search_lexical', { attributes: { mode: 'lexical' } }, async (span) => {
      try {
        const results = await this.repository.findTextChunks({
          query: cleanQuery,
          limit: options.limit ?? 5,
          minRank: options.minRank ?? 0.0,
          category: options.category,
        });
        const durationMs = performance.now() - startedAt;
        const ranks = results.map((r) => r.rank).filter((s) => Number.isFinite(s));
        const topScore = ranks.length > 0 ? Math.max(...ranks) : undefined;
        const avgScore = ranks.length > 0 ? ranks.reduce((acc, s) => acc + s, 0) / ranks.length : undefined;
        span.setAttribute('returnedCount', results.length);
        try {
          defaultAiMetrics.recordRagRetrieval({
            mode: 'lexical',
            durationMs,
            candidateCount: results.length,
            returnedCount: results.length,
            topScore,
            avgScore,
          });
          this.logger?.info(
            ragRetrievalFields({
              correlationId,
              mode: 'lexical',
              durationMs,
              candidateCount: results.length,
              returnedCount: results.length,
              topScore,
              avgScore,
              success: true,
            }),
            'RAG lexical search completed',
          );
        } catch {
          // Fail-open observability
        }
        return results;
      } catch (err) {
        const durationMs = performance.now() - startedAt;
        span.markError('internal_error');
        try {
          defaultAiMetrics.recordRagRetrieval({
            mode: 'lexical',
            durationMs,
            failed: true,
          });
        } catch {
          // Fail-open observability
        }
        throw err;
      }
    });
  }

  /**
   * Performs hybrid search combining pgvector cosine similarity and PostgreSQL full-text search
   * using Reciprocal Rank Fusion (RRF). Only active and ready chunks are considered.
   */
  async searchHybrid(query: string, options: SearchHybridOptions = {}): Promise<HybridChunk[]> {
    return (await this.searchHybridWithEmbedding(query, options)).chunks;
  }

  /**
   * `searchHybrid` that also returns the query embedding it used, so the caller can reuse the vector (the semantic
   * response cache compares the same RETRIEVAL_QUERY vector instead of embedding the question a second time).
   * `queryEmbedding` is null only for an empty query.
   */
  async searchHybridWithEmbedding(
    query: string,
    options: SearchHybridOptions = {},
  ): Promise<{ chunks: HybridChunk[]; queryEmbedding: QueryEmbedding | null }> {
    const cleanQuery = query.trim();
    if (!cleanQuery) return { chunks: [], queryEmbedding: null };

    const startedAt = performance.now();
    const correlationId = options.correlationId ?? currentCorrelationId();
    return withAiSpan(
      'rag.search_hybrid',
      { attributes: { mode: 'hybrid', fusionMethod: 'rrf' } },
      async (span) => {
        try {
          // 1. Embed query with RETRIEVAL_QUERY task type via Python AI / Gemini (unless the caller already did)
          const queryEmbedding =
            options.queryEmbedding ?? (await this.embedQuery(cleanQuery, { correlationId }));

          // 2. Query repository with hybrid retrieval + RRF
          const results = await this.repository.findHybridChunks({
            query: cleanQuery,
            embedding: [...queryEmbedding.vector],
            limit: options.limit ?? 5,
            minSimilarity: options.minSimilarity ?? 0.0,
            category: options.category,
            rrfK: options.rrfK,
            vectorWeight: options.vectorWeight,
            textWeight: options.textWeight,
          });
          const durationMs = performance.now() - startedAt;
          const scores = results
            .map((r) => (r.similarity > 0 ? r.similarity : r.rrfScore))
            .filter((s) => Number.isFinite(s));
          const topScore = scores.length > 0 ? Math.max(...scores) : undefined;
          const avgScore =
            scores.length > 0 ? scores.reduce((acc, s) => acc + s, 0) / scores.length : undefined;
          span.setAttribute('returnedCount', results.length);
          try {
            // RRF merges candidate ranks; second-stage Cross-Encoder reranking is not active yet.
            defaultAiMetrics.recordRagRetrieval({
              mode: 'hybrid',
              durationMs,
              candidateCount: results.length,
              returnedCount: results.length,
              topScore,
              avgScore,
              reranked: false,
            });
            this.logger?.info(
              ragRetrievalFields({
                correlationId,
                mode: 'hybrid',
                durationMs,
                candidateCount: results.length,
                returnedCount: results.length,
                topScore,
                avgScore,
                reranked: false,
                fusionMethod: 'rrf',
                success: true,
              }),
              'RAG hybrid search completed',
            );
          } catch {
            // Fail-open observability
          }
          return { chunks: results, queryEmbedding };
        } catch (err) {
          const durationMs = performance.now() - startedAt;
          span.markError('internal_error');
          try {
            defaultAiMetrics.recordRagRetrieval({
              mode: 'hybrid',
              durationMs,
              reranked: false,
              failed: true,
            });
            this.logger?.warn(
              ragRetrievalFields({
                correlationId,
                mode: 'hybrid',
                durationMs,
                candidateCount: 0,
                returnedCount: 0,
                reranked: false,
                fusionMethod: 'rrf',
                success: false,
                errorCategory: 'internal_error',
              }),
              'RAG hybrid search failed',
            );
          } catch {
            // Fail-open observability
          }
          throw err;
        }
      },
    );
  }

  /**
   * Builds grounded RAG context from retrieved chunks with token budgeting and untrusted content defense.
   */
  buildRagContext(
    chunks: readonly (HybridChunk | SimilarChunk)[],
    options?: RagContextBuilderOptions,
  ): RagContextResult {
    const result = RagContextBuilder.buildContext(chunks, options);
    try {
      this.logger?.info(
        ragGroundingFields({
          correlationId: currentCorrelationId(),
          inputChunks: chunks.length,
          keptChunks: result.items.length,
          citationsCount: result.citations.length,
          totalTokens: result.totalTokens,
        }),
        'RAG context grounded',
      );
    } catch {
      // Fail-open observability
    }
    return result;
  }

  /** Deletes a document by slug or id, with automatic cascade to all vector chunks. */
  async deleteDocument(idOrSlug: string): Promise<boolean> {
    const deleted = await this.repository.deleteDocument(idOrSlug);
    if (deleted) this.notifyCorpusChanged('deleted');
    return deleted;
  }

  /** Retrieves a document by id or slug. */
  async getDocument(idOrSlug: string): Promise<KnowledgeDocument | null> {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrSlug);
    if (isUuid) {
      return this.repository.getDocumentById(idOrSlug);
    }
    return this.repository.getDocumentBySlug(idOrSlug);
  }

  /** Retrieves all chunks for a document by its ID. */
  async getDocumentChunks(documentId: string): Promise<KnowledgeChunk[]> {
    return this.repository.getChunksByDocumentId(documentId);
  }

  /** Lists documents with pagination and optional category / active filtering. */
  async listDocuments(
    filter?: ListDocumentsFilter,
  ): Promise<{ documents: KnowledgeDocument[]; total: number }> {
    return this.repository.listDocuments(filter);
  }
}
