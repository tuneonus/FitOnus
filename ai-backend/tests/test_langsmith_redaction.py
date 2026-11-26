"""The redaction policy for LangSmith runs (pure functions, no client, no network)."""

import dataclasses
import traceback

from pydantic import BaseModel

from onusfit_ai.shared.langsmith.redaction import (
    describe,
    redact_error,
    redact_metadata,
    redact_payload,
    scrub_text,
    to_safe_content,
)

USER_ID = "8f14e45f-ceea-467f-a0e6-5b2f7f6c1a3e"


# --- metadata-only mode (default; production) -------------------------------------------------------


def test_only_allow_listed_identifier_values_survive() -> None:
    payload = {
        "model": "gemini-2.5-flash",
        "fallbackUsed": True,
        "promptChars": 812,
        "toolNames": ["get_recent_workouts", "search_exercises"],
        "message": "I have diabetes and my knee hurts",
        "user_id": USER_ID,
        "context": {"profile": {"conditions": {"diabetes": True}}},
        "media": b"\x89PNG....",
        "flag": True,  # a bare boolean can be health data ("has_injury": true)
        "goal": None,
    }

    out = redact_payload(payload, capture_content=False)

    assert out["model"] == "gemini-2.5-flash"
    assert out["fallbackUsed"] is True
    assert out["promptChars"] == 812
    assert out["toolNames"] == ["get_recent_workouts", "search_exercises"]
    assert out["message"] == "[redacted str len=33]"
    assert out["user_id"] == "[redacted str len=36]"
    assert out["context"] == "[redacted dict n=1]"  # nested keys could be data: not shown
    assert out["media"] == "[redacted bytes len=8]"
    assert out["flag"] == "[redacted bool]"
    assert out["goal"] is None
    assert "diabetes" not in repr(out)


def test_allow_listed_keys_still_refuse_free_text_and_uuids() -> None:
    out = redact_payload(
        {
            "model": "I have diabetes",  # spaces: free text, not an identifier
            "tool": USER_ID,
            "toolNames": ["ok", "not ok because of spaces"],
            "status": "x" * 101,
        },
        capture_content=False,
    )
    assert out == {
        "model": "[redacted str len=15]",
        "tool": "[redacted str len=36]",
        "toolNames": "[redacted list n=2]",
        "status": "[redacted str len=101]",
    }


def test_keys_that_are_not_identifiers_are_counted_not_shown() -> None:
    out = redact_payload({"Mild knee pain": 1, "ok_key": 2, 3: "x"}, capture_content=False)
    assert out == {"ok_key": "[redacted int]", "_droppedKeys": 2}


def test_usage_metadata_keeps_numbers_only() -> None:
    out = redact_payload(
        {
            "usage_metadata": {
                "input_tokens": 10,
                "output_tokens": 4,
                "input_token_details": {"cache_read": 2, "note": "text"},
                "comment": "free text",
            }
        },
        capture_content=False,
    )
    assert out["usage_metadata"] == {
        "input_tokens": 10,
        "output_tokens": 4,
        "input_token_details": {"cache_read": 2},
    }


def test_describe_never_includes_the_value() -> None:
    assert describe("secret text") == "[redacted str len=11]"
    assert describe([1, 2]) == "[redacted list n=2]"
    assert describe(object()) == "[redacted object]"


def test_metadata_keeps_bookkeeping_and_request_ids_and_drops_everything_else() -> None:
    out = redact_metadata(
        {
            "ls_provider": "google_genai",
            "ls_model_name": "gemini-2.5-flash",
            "langgraph_node": "final_synthesis",
            "langgraph_triggers": ("branch:to:final_synthesis",),
            "correlationId": "0b5a8f9e-6c1d-4e2f-9a3b-7c8d9e0f1a2b",  # request ids may be UUIDs
            "thread_id": "req-123",
            "user_id": USER_ID,  # copied by LangGraph from `configurable`
            "LANGSMITH_PROJECT": "onusfit-ai-development",
            "ls_tracing_sample_rate": 1.0,
            "sampleRate": 0.1,
            "usage_metadata": {"input_tokens": 3},
        }
    )
    assert out == {
        "ls_provider": "google_genai",
        "ls_model_name": "gemini-2.5-flash",
        "langgraph_node": "final_synthesis",
        "langgraph_triggers": ["branch:to:final_synthesis"],
        "correlationId": "0b5a8f9e-6c1d-4e2f-9a3b-7c8d9e0f1a2b",
        "thread_id": "req-123",
        "sampleRate": 0.1,
        "usage_metadata": {"input_tokens": 3},
    }


def test_errors_keep_the_exception_class_only() -> None:
    try:
        raise ValueError("member wrote: I have diabetes, email a@b.com")
    except ValueError as exc:
        sdk_style = f"{exc!r}\n\n{traceback.format_exc()}"
        bare_traceback = traceback.format_exc()

    assert redact_error(sdk_style, capture_content=False) == "ValueError"
    assert redact_error(bare_traceback, capture_content=False) == "ValueError"
    assert (
        redact_error("google.genai.errors.ClientError: 429 quota text", capture_content=False)
        == "ClientError"
    )
    assert redact_error("LlmServiceError:AI_UNAVAILABLE", capture_content=False) == (
        "LlmServiceError:AI_UNAVAILABLE"
    )
    assert redact_error("http_503", capture_content=False) == "http_503"
    assert redact_error("??? something odd", capture_content=False) == "Error"


# --- content-capture mode (development only) --------------------------------------------------------


def test_scrub_text_removes_secrets_and_identifiers_but_keeps_ordinary_text() -> None:
    # Fake, low-entropy keys in the real key shapes (not real formats, so scanners stay quiet).
    google_key = "AIza" + "0" * 30
    langsmith_key = "lsv2_pt_" + "0" * 20
    text = (
        "Email arun.k@example.com, call +91 98765 43210, user "
        f"{USER_ID}, key {google_key}, "
        f"token Bearer abc.def.ghi, ls key {langsmith_key}, "
        "host 10.0.0.12:8080. Logged squats on 2026-11-26."
    )
    cleaned = scrub_text(text)
    for leaked in (
        "arun.k@example.com",
        "98765 43210",
        USER_ID,
        google_key,
        "abc.def.ghi",
        "lsv2_pt_",
        langsmith_key,
        "10.0.0.12",
    ):
        assert leaked not in cleaned, leaked
    assert "Logged squats on 2026-11-26." in cleaned  # dates are not phone numbers


def test_content_mode_masks_identity_fields_and_drops_binary() -> None:
    @dataclasses.dataclass
    class Note:
        text: str
        user_id: str

    class Request(BaseModel):
        message: str
        image_base64: str
        api_key: str

    content = to_safe_content(
        {
            "request": Request(
                message="Leg day? mail me at a@b.com", image_base64="A" * 600, api_key="x"
            ),
            "note": Note(text="ok", user_id=USER_ID),
            "audio": b"\x00\x01",
            "nested": {"deep": {"deeper": [1, 2, 3]}},
        }
    )

    assert content["request"]["message"] == "Leg day? mail me at [redacted-email]"
    assert content["request"]["image_base64"] == "[redacted]"
    assert content["request"]["api_key"] == "[redacted]"
    assert content["note"] == {"text": "ok", "user_id": "[redacted]"}
    assert content["audio"] == "[redacted binary len=2]"
    assert content["nested"] == {"deep": {"deeper": [1, 2, 3]}}


def test_content_mode_drops_long_base64_strings_and_bounds_size() -> None:
    blob = "iVBORw0KGgo" + "A" * 1000
    prose = "Logged a long leg session today " * 400  # 12 800 characters of ordinary text
    out = to_safe_content({"value": blob, "items": list(range(500)), "text": prose})
    assert out["value"] == f"[redacted base64 len={len(blob)}]"
    assert len(out["items"]) == 50
    assert len(out["text"]) == 4000  # truncated, not mistaken for a blob


def test_content_mode_payload_and_error() -> None:
    out = redact_payload({"prompt": "Hi from a@b.com"}, capture_content=True)
    assert out == {"prompt": "Hi from [redacted-email]"}
    error = "ValueError('bad value a@b.com')\n\nTraceback ..."
    assert (
        redact_error(error, capture_content=True)
        == "ValueError: ValueError('bad value [redacted-email]')"
    )
