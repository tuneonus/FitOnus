"""POST /internal/v1/ai/embed: thin HTTP endpoint for vector embedding generation."""

import uuid

from fastapi import APIRouter, Depends, Header

from onusfit_ai.features.knowledge.application import embed_knowledge_texts
from onusfit_ai.shared.auth import ServiceClaims, require_scope
from onusfit_ai.shared.contracts.common import Usage
from onusfit_ai.shared.contracts.embed import EmbedRequest, EmbedResponse
from onusfit_ai.shared.llm.dependencies import get_embeddings_generator
from onusfit_ai.shared.llm.ports import EmbeddingsGenerator

SCOPE = "ai:embed"
require_embed_scope = require_scope(SCOPE)

router = APIRouter(prefix="/internal/v1/ai", tags=["knowledge"])


@router.post("/embed", response_model=EmbedResponse)
async def generate_embeddings(
    body: EmbedRequest,
    claims: ServiceClaims = Depends(require_embed_scope),
    embedder: EmbeddingsGenerator = Depends(get_embeddings_generator),
    x_request_id: str | None = Header(default=None),
) -> EmbedResponse:
    """Generate vector embeddings for text passages using gemini-embedding-001 (768-d).

    Execution order:
    1. JWT authentication and scope verification via Depends(require_embed_scope).
    2. Request body validation against EmbedRequest schema (extra='forbid').
    3. Generate embeddings via application use case with latency & provider-token telemetry.
    """
    trace_id = x_request_id or claims.request_id or str(uuid.uuid4())
    embeddings, reported_input_tokens, duration_ms = await embed_knowledge_texts(
        texts=body.texts,
        model=body.model,
        dimensions=body.dimensions,
        task_type=body.task_type,
        title=body.title,
        trace_id=trace_id,
        embedder=embedder,
    )
    reported_tokens = reported_input_tokens or 0

    return EmbedResponse(
        outcome="ok",
        embeddings=embeddings,
        model=body.model,
        dimensions=body.dimensions,
        count=len(embeddings),
        usage=Usage(
            model=body.model,
            is_fallback=False,
            input_tokens=reported_tokens,
            output_tokens=0,
            cached_tokens=0,
            thinking_tokens=0,
            total_tokens=reported_tokens,
            duration_ms=duration_ms,
        ),
        trace_id=trace_id,
    )
