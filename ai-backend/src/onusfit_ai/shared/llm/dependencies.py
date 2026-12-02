"""FastAPI wiring for the LLM: the one place that decides which `TextGenerator` the routers get."""

import threading

from fastapi import Depends
from google import genai

from onusfit_ai.shared.config.config import Settings, get_settings
from onusfit_ai.shared.langsmith.llm import TracedTextGenerator, trace_gemini_sdk
from onusfit_ai.shared.langsmith.runtime import current_parent_run, get_langsmith_runtime
from onusfit_ai.shared.llm.gemini import GeminiClient, build_genai_client, get_coach_tools
from onusfit_ai.shared.llm.ports import EmbeddingsGenerator, TextGenerator

__all__ = ["get_llm", "get_embeddings_generator", "get_coach_tools"]

# One client per process so the cooldown state survives between requests. The key also says whether
# LangSmith was on when the client was built, because its Gemini SDK client is then the traced one.
_shared: dict[tuple[str | None, bool], GeminiClient] = {}
# FastAPI runs sync dependencies on worker threads, so two requests can arrive here at once.
_shared_lock = threading.Lock()


def _shared_client(settings: Settings) -> GeminiClient:
    traced = get_langsmith_runtime() is not None
    key = (settings.gemini_api_key, settings.gemini_proxy_secret, traced)
    with _shared_lock:
        if key not in _shared:
            _shared.clear()
            sdk = None
            if traced and settings.gemini_api_key:
                # The same SDK client GeminiClient would create lazily, wrapped so that every real
                # Gemini call becomes a LangSmith run. Without a key nothing is injected, so the
                # client still fails fast with PROVIDER_NOT_CONFIGURED exactly as before.
                sdk = trace_gemini_sdk(
                    build_genai_client(
                        settings.gemini_api_key,
                        proxy_secret=settings.gemini_proxy_secret,
                    )
                )
            _shared[key] = GeminiClient(
                settings.gemini_api_key,
                attempt_timeout_s=settings.gemini_attempt_timeout_s,
                proxy_secret=settings.gemini_proxy_secret,
                sdk_client=sdk,
            )
        return _shared[key]


def get_llm(settings: Settings = Depends(get_settings)) -> TextGenerator:
    """FastAPI dependency. Tests replace it with `app.dependency_overrides[get_llm]`."""
    client = _shared_client(settings)
    # Only a request that is being traced (sampled, LangSmith on) goes through the wrapper.
    if current_parent_run() is not None:
        return TracedTextGenerator(client)
    return client


def get_embeddings_generator(settings: Settings = Depends(get_settings)) -> EmbeddingsGenerator:
    """FastAPI dependency for embeddings (traced at the SDK call, see shared/langsmith/llm.py).

    Tests replace with `app.dependency_overrides[get_embeddings_generator]`.
    """
    return _shared_client(settings)
