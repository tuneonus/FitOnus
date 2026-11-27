"""Application use case for generating vector embeddings with truthful telemetry."""

import logging
import time

from onusfit_ai.shared.llm.ports import EmbeddingsGenerator
from onusfit_ai.shared.llm.telemetry import log_embedding_call
from onusfit_ai.shared.logging.logging import (
    embedding_metrics_recorded_var,
    llm_metrics_recorded_var,
)

logger = logging.getLogger("onusfit_ai.embed")


async def embed_knowledge_texts(
    *,
    texts: list[str],
    model: str,
    dimensions: int,
    task_type: str,
    title: str | None,
    trace_id: str,
    embedder: EmbeddingsGenerator,
) -> tuple[list[list[float]], int | None, int]:
    """Generate vector embeddings and record actual latency and provider-reported token counts.

    Returns `(embeddings, reported_input_tokens, duration_ms_int)`. Never fabricates token counts.
    """
    started = time.perf_counter()
    # Mark caller-owned metric recording so GeminiClient.embed_content does not double-count.
    emb_token = embedding_metrics_recorded_var.set(True)
    try:
        results = await embedder.embed_content(
            texts,
            model=model,
            output_dimensionality=dimensions,
            task_type=task_type,
            title=title,
        )
    except Exception as exc:
        duration_ms = (time.perf_counter() - started) * 1000.0
        code = str(getattr(exc, "code", "INTERNAL_ERROR"))
        log_embedding_call(
            logger,
            trace_id=trace_id,
            model=model,
            duration_ms=duration_ms,
            text_count=len(texts),
            dimensions=dimensions,
            task_type=task_type,
            success=False,
            error_code=code,
        )
        llm_metrics_recorded_var.set(True)
        raise
    finally:
        embedding_metrics_recorded_var.reset(emb_token)

    duration_ms = (time.perf_counter() - started) * 1000.0
    embeddings = [r.values for r in results]
    reported = [r.input_tokens for r in results if r.input_tokens is not None]
    reported_input_tokens: int | None = sum(reported) if reported else None

    log_embedding_call(
        logger,
        trace_id=trace_id,
        model=model,
        duration_ms=duration_ms,
        text_count=len(embeddings),
        dimensions=dimensions,
        task_type=task_type,
        success=True,
        input_tokens=reported_input_tokens,
    )
    return embeddings, reported_input_tokens, int(round(duration_ms))
