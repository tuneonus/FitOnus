"""Optional live check against a real LangSmith project. Skipped unless explicitly enabled.

    LANGSMITH_LIVE_TEST_API_KEY=... \
    [LANGSMITH_LIVE_TEST_ENDPOINT=https://eu.api.smith.langchain.com] \
    .venv/bin/python -m pytest tests/test_langsmith_live.py -q

Sends one synthetic trace (no member data) to the project `onusfit-ai-livecheck` with the
production client, and records every HTTP request it makes (the real request is still sent):
  1. LangSmith accepted the trace (2xx on ingestion, no export failure);
  2. what left the process holds only redacted fields (checked on the decoded bytes, so this also
     works with a write-only "tracing" key);
  3. the stored run is redacted (read back; skipped when the key may only write traces).
A dedicated variable is used so a developer's own LANGSMITH_API_KEY never triggers it by accident.
"""

import asyncio
import io
import os
import time
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

import pytest
import requests
import zstandard

from onusfit_ai.shared.config.langsmith import LangSmithSettings
from onusfit_ai.shared.langsmith.runtime import end_run, start_root_run
from onusfit_ai.shared.langsmith.setup import setup_langsmith, shutdown_langsmith

LIVE_KEY = os.environ.get("LANGSMITH_LIVE_TEST_API_KEY", "").strip()
SYNTHETIC = "synthetic text, not member data"
SYNTHETIC_USER = "must-be-dropped"

pytestmark = [
    pytest.mark.skipif(
        not LIVE_KEY, reason="set LANGSMITH_LIVE_TEST_API_KEY to run the live LangSmith check"
    ),
    # `read_run` is deprecated after 2027-01-31; its replacement API is still changing upstream.
    pytest.mark.filterwarnings("ignore::DeprecationWarning"),
]


class RecordingSession(requests.Session):
    """Sends every request for real and keeps (path, status, decoded body)."""

    records: list[tuple[str, int | str, bytes | None]] = []

    def request(self, method: str | bytes, url: str | bytes, *args: Any, **kwargs: Any) -> Any:
        data, headers = kwargs.get("data"), dict(kwargs.get("headers") or {})
        body: bytes | None
        if hasattr(data, "read") and hasattr(data, "seek"):
            position = data.tell()
            body = data.read()
            data.seek(position)
        elif isinstance(data, bytes | bytearray):
            body = bytes(data)
        else:
            body = None if data is not None else b""
        if body and headers.get("Content-Encoding") == "zstd":
            reader = zstandard.ZstdDecompressor().stream_reader(
                io.BytesIO(body), read_across_frames=True
            )
            body = reader.read()
        status: int | str = "error"
        try:
            response = super().request(method, url, *args, **kwargs)
            status = response.status_code
            return response
        finally:
            RecordingSession.records.append((str(url), status, body))


@dataclass
class LiveTrace:
    runtime: Any
    root_id: Any
    records: list[tuple[str, int | str, bytes | None]]


@pytest.fixture(scope="module")
def live_trace() -> Iterator[LiveTrace]:
    settings = LangSmithSettings(
        enabled=True,
        api_key=LIVE_KEY,
        endpoint=os.environ.get("LANGSMITH_LIVE_TEST_ENDPOINT") or None,
        project="onusfit-ai-livecheck",
        sample_rate=1.0,
        capture_content=False,
        environment="development",
    )
    RecordingSession.records = []
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(requests, "Session", RecordingSession)  # the production client, recorded
        runtime = setup_langsmith(settings)
    assert runtime is not None
    root = start_root_run(
        runtime,
        "livecheck",
        inputs={"path": "/internal/v1/ai/livecheck", "message": SYNTHETIC},
        metadata={"feature": "livecheck", "user_id": SYNTHETIC_USER},
        tags=["onusfit-ai", "livecheck"],
    )
    assert root is not None
    end_run(root, outputs={"httpStatus": 200})
    asyncio.run(shutdown_langsmith(timeout_s=15))  # sends everything, then stops the threads
    yield LiveTrace(runtime=runtime, root_id=root.id, records=list(RecordingSession.records))


def test_langsmith_accepts_the_trace(live_trace: LiveTrace) -> None:
    ingest = [status for url, status, _ in live_trace.records if "/runs" in url]
    assert ingest, "no ingestion request was made"
    assert all(isinstance(s, int) and 200 <= s < 300 for s in ingest), ingest
    assert live_trace.runtime.health.export_failures == 0


def test_only_redacted_fields_left_the_process(live_trace: LiveTrace) -> None:
    bodies = [body for url, _, body in live_trace.records if "/runs" in url]
    assert bodies and all(body is not None for body in bodies), "a body could not be inspected"
    sent = b"".join(body for body in bodies if body is not None)
    assert SYNTHETIC.encode() not in sent
    assert SYNTHETIC_USER.encode() not in sent
    assert LIVE_KEY.encode() not in sent
    assert f"[redacted str len={len(SYNTHETIC)}]".encode() in sent


def test_the_stored_run_is_redacted(live_trace: LiveTrace) -> None:
    client = live_trace.runtime.client
    stored = None
    deadline = time.monotonic() + 30
    while stored is None and time.monotonic() < deadline:
        try:
            stored = client.read_run(live_trace.root_id)
        except Exception as exc:  # noqa: BLE001 - ingestion is asynchronous; poll until it appears
            if "403" in str(exc):
                pytest.skip("this key may only write traces (403 on read): check the dashboard")
            time.sleep(2)
    assert stored is not None, "the trace did not appear in LangSmith within 30 s"
    assert stored.inputs["path"] == "/internal/v1/ai/livecheck"
    assert stored.inputs["message"] == f"[redacted str len={len(SYNTHETIC)}]"
    assert "user_id" not in (stored.extra or {}).get("metadata", {})
