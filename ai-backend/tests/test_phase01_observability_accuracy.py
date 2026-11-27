"""Phase 01 tests: metric accuracy, truthful embedding telemetry, and non-fabrication."""

from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from conftest import FakeLlm, JsonLogs, make_token
from onusfit_ai.shared.llm.errors import LlmServiceError
from onusfit_ai.shared.llm.gemini import GeminiClient
from onusfit_ai.shared.logging.metrics import (
    MAX_LATENCY_SAMPLES,
    AiMetricsRegistry,
    _LatencyWindow,
    metrics_registry,
)


class TestMetricAccuracyAndPercentiles:
    """Verify percentile math, empty states, sub-micro cost accuracy, and persistence metadata."""

    def test_empty_latency_window_returns_zeroes(self) -> None:
        win = _LatencyWindow()
        assert win.summary() == {
            "count": 0,
            "windowSize": 0,
            "avgMs": 0.0,
            "p50Ms": 0.0,
            "p95Ms": 0.0,
            "p99Ms": 0.0,
            "maxMs": 0.0,
        }

    def test_percentile_interpolation_and_bounded_window_size(self) -> None:
        win = _LatencyWindow()
        for val in (10.0, 20.0, 30.0, 40.0):
            win.add(val)
        s = win.summary()
        assert s["count"] == 4
        assert s["windowSize"] == 4
        assert s["p50Ms"] == 25.0
        assert s["p95Ms"] == 38.5
        assert s["maxMs"] == 40.0

        for _ in range(MAX_LATENCY_SAMPLES):
            win.add(5.0)
        evicted = win.summary()
        assert evicted["count"] == MAX_LATENCY_SAMPLES + 4
        assert evicted["windowSize"] == MAX_LATENCY_SAMPLES
        assert evicted["p50Ms"] == 5.0
        assert evicted["maxMs"] == 40.0

    def test_small_llm_cost_accumulation_does_not_underflow_to_zero(self) -> None:
        m = AiMetricsRegistry()
        for _ in range(1000):
            m.record_llm_call(
                feature="coach_chat",
                model="gemini-3.5-flash-lite",
                duration_ms=10.0,
                success=True,
                input_tokens=4,  # ~$0.0000003/call -> rounds to 0 if rounded per call
                output_tokens=0,
                total_tokens=4,
            )
        snap = m.snapshot()
        assert snap["ai"]["estimatedCostUsd"] == pytest.approx(0.0003, abs=1e-6)
        assert snap["persistence"]["scope"] == "process_memory"
        assert snap["persistence"]["persistent"] is False
        assert snap["persistence"]["latencyWindowSamples"] == MAX_LATENCY_SAMPLES


class TestEmbeddingTelemetry:
    """Verify embedding latency metrics and zero fabrication of provider tokens."""

    @pytest.mark.asyncio
    async def test_gemini_embed_records_metrics_with_provider_tokens_when_available(self) -> None:
        metrics_registry.reset()

        class SdkWithTokens:
            def __init__(self) -> None:
                self.models = self
                self.aio = SimpleNamespace(models=self)

            async def embed_content(self, *, model: str, contents: list[str], config: Any) -> Any:
                return SimpleNamespace(
                    embeddings=[
                        SimpleNamespace(
                            values=[0.1] * 768, statistics=SimpleNamespace(token_count=7)
                        ),
                        SimpleNamespace(
                            values=[0.2] * 768, statistics=SimpleNamespace(token_count=9)
                        ),
                    ],
                    usage_metadata=None,
                )

        client = GeminiClient(api_key="test-key", sdk_client=SdkWithTokens())
        results = await client.embed_content(
            ["hello", "world"], model="gemini-embedding-001", output_dimensionality=768
        )
        assert [r.input_tokens for r in results] == [7, 9]

        snap = metrics_registry.snapshot()["embeddings"]
        assert snap["totalRequests"] == 1
        assert snap["successCount"] == 1
        assert snap["textsEmbedded"] == 2
        assert snap["inputTokens"] == 16
        assert snap["tokenUsageReportedRequests"] == 1
        assert snap["byModel"]["gemini-embedding-001"]["latency"]["count"] == 1
        metrics_registry.reset()

    @pytest.mark.asyncio
    async def test_gemini_embed_does_not_fabricate_tokens_and_records_errors(self) -> None:
        metrics_registry.reset()

        class FailingSdk:
            def __init__(self) -> None:
                self.models = self
                self.aio = SimpleNamespace(models=self)

            async def embed_content(self, *, model: str, contents: list[str], config: Any) -> Any:
                raise TimeoutError("timed out")

        client = GeminiClient(api_key="test-key", sdk_client=FailingSdk())
        with pytest.raises(LlmServiceError):
            await client.embed_content(["test"], model="gemini-embedding-001")

        snap = metrics_registry.snapshot()
        emb = snap["embeddings"]
        assert emb["totalRequests"] == 1
        assert emb["failureCount"] == 1
        assert emb["timeoutCount"] == 1
        assert emb["inputTokens"] == 0
        assert emb["tokenUsageReportedRequests"] == 0
        assert snap["ai"]["totalRequests"] == 0
        assert snap["ai"]["errorsByCategory"]["gemini_timeout"] == 1
        metrics_registry.reset()

    def test_embed_endpoint_does_not_fabricate_tokens_or_double_count(
        self, client: TestClient, fake_llm: FakeLlm, json_logs: JsonLogs
    ) -> None:
        metrics_registry.reset()
        token = make_token(scope="ai:embed")
        response = client.post(
            "/internal/v1/ai/embed",
            headers={"Authorization": f"Bearer {token}"},
            json={"texts": ["a very long passage " * 50], "taskType": "RETRIEVAL_DOCUMENT"},
        )
        assert response.status_code == 200
        body = response.json()
        # FakeLlm returns EmbeddingResult with input_tokens=None -> no fabricated tokens
        assert body["usage"]["inputTokens"] == 0
        assert body["usage"]["totalTokens"] == 0

        snap = metrics_registry.snapshot()
        assert snap["embeddings"]["totalRequests"] == 1
        assert snap["embeddings"]["successCount"] == 1
        assert snap["embeddings"]["inputTokens"] == 0
        assert snap["embeddings"]["tokenUsageReportedRequests"] == 0
        assert snap["ai"]["totalRequests"] == 0
        assert any(
            e.get("event") == "ai.embed.completed" and e.get("tokenUsageReported") is False
            for e in json_logs.entries()
        )
        metrics_registry.reset()
