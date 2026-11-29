"""What may leave the process for LangSmith. Every run from every producer passes through here.

LangSmith receives runs from two producers: our request/LLM/tool runs, and LangGraph's own
tracer, whose inputs and outputs are whole graph states (the member's messages, fitness context,
memories). So redaction cannot rely on callers being careful: the client applies these functions to
EVERY run's inputs, outputs, metadata and error (see `runtime.RedactingLangSmithClient`).

Two modes:
  * metadata only (the default, and the only mode allowed in production). Values survive only under
    allow-listed keys and only when they look like identifiers (model names, enum values, numbers).
    Everything else becomes a type-and-size descriptor such as "[redacted str len=812]": the trace
    shows the shape of the call, never what the member wrote or what the model answered.
  * content capture (development only, opt-in). Text is kept after scrubbing secrets and personal
    identifiers; binary data and base64 blobs are dropped; identity and credential fields are
    masked.
    Free-text health information cannot be detected by patterns, which is why production refuses it.
"""

import dataclasses
import datetime
import enum
import math
import re
from collections.abc import Mapping
from typing import Any, Final

from onusfit_ai.shared.logging.logging import redact

# Values under these keys are kept when they are numbers, booleans, or identifier-like strings.
# All of them are produced by OnusFit code (summaries) or LangGraph/LangSmith bookkeeping.
SAFE_VALUE_KEYS: Final = frozenset(
    {
        # request root
        "method",
        "path",
        "feature",
        "httpStatus",
        "status",
        # logical generation and SDK attempts
        "model",
        "primaryModel",
        "fallbackModel",
        "modelUsed",
        "fallbackUsed",
        "finishReason",
        "promptChars",
        "systemInstructionChars",
        "textChars",
        "mediaCount",
        "mediaTypes",
        "contentParts",
        "functionResponses",
        "schema",
        "responseSchema",
        "toolsOffered",
        "toolCallCount",
        "toolNames",
        "functionCalls",
        "maxOutputTokens",
        "maxTotalTokens",
        "deadlineS",
        "maxToolRounds",
        "maxTotalToolCalls",
        "parsed",
        "chunkCount",
        "firstChunkMs",
        "inputTokens",
        "outputTokens",
        "totalTokens",
        "cachedTokens",
        "thinkingTokens",
        "durationMs",
        "errorCode",
        "errorCategory",
        "dispatched",
        "retryAfterSeconds",
        # embeddings
        "inputCount",
        "taskType",
        "outputDimensionality",
        "embeddingCount",
        "dimensions",
        # in-house spans bridged as tool / retriever / chain runs
        "operation",
        "tool",
        "endpoint",
        "agentRole",
        "isWrite",
        "sender",
        "recipient",
        "cached",
        "success",
    }
)
# LangSmith reads token counts and cost from `usage_metadata`; it holds numbers only.
_USAGE_KEY: Final = "usage_metadata"

# Metadata keys kept as-is (after the same value checks). Everything else is dropped, including any
# primitive `configurable` value LangGraph copies into metadata (e.g. a user id).
_SAFE_METADATA_KEYS: Final = frozenset(
    {
        "feature",
        "environment",
        "service",
        "sampleRate",
        "correlationId",
        "aiRequestId",
        "traceId",
        "thread_id",
        "revision_id",
        # durable workflow threads (Phase 05): which workflow, what the request did, where it ended
        "workflow",
        "workflowAction",
        "threadStatus",
        "errorCode",
        "errorCategory",
        "geminiKind",
        "dispatched",
        "retryAfterSeconds",
        "inHouseSpanId",
        _USAGE_KEY,
    }
)
_SAFE_METADATA_PREFIXES: Final = ("ls_", "langgraph_")
# Our own sample rate is recorded as `sampleRate`; the client's is always 1.0 and would mislead.
_DROPPED_METADATA_KEYS: Final = frozenset({"ls_tracing_sample_rate"})
# Request identifiers may be UUIDs, which the generic value check refuses (user ids are UUIDs).
_ID_KEYS: Final = frozenset({"correlationId", "aiRequestId", "traceId", "thread_id"})

_IDENTIFIER_KEY: Final = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
_SAFE_STRING: Final = re.compile(r"^[A-Za-z0-9_.:/-]{1,100}$")
_SAFE_ID: Final = re.compile(r"^[A-Za-z0-9._-]{1,128}$")
_UUID: Final = re.compile(
    r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
)
_MAX_KEYS: Final = 64
_MAX_LIST_ITEMS: Final = 20

# --- content-capture mode (development only) ----------------------------------------------------
_MAX_CONTENT_DEPTH: Final = 8
_MAX_CONTENT_ITEMS: Final = 50
_MAX_CONTENT_TEXT: Final = 4000
# Base64 has no spaces (at most line breaks), which is what tells a blob from long prose.
_BASE64_BLOB: Final = re.compile(r"^[A-Za-z0-9+/=_\r\n-]{512,}$")
_EXTRA_TEXT_PATTERNS: Final = (
    (re.compile(r"\blsv2_[A-Za-z0-9_]{16,}"), "[redacted-api-key]"),
    (_UUID, "[redacted-uuid]"),
    (re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b"), "[redacted-ip]"),
    (re.compile(r"https?://[^\s/@]+:[^\s/@]+@\S+"), "[redacted-url-with-credentials]"),
)
# Digit runs (with phone-style separators) holding 10+ digits: phone, card or document numbers.
_LONG_NUMBER: Final = re.compile(r"\+?\d[\d\s().-]{8,}\d")
_IDENTITY_KEYS: Final = frozenset(
    {
        "authorization",
        "cookie",
        "setcookie",
        "jwt",
        "bearer",
        "password",
        "passwd",
        "secret",
        "apikey",
        "xapikey",
        "privatekey",
        "credentials",
        "userid",
        "user",
        "sub",
        "email",
        "phone",
        "phonenumber",
        "ip",
        "ipaddress",
        "base64",
    }
)
_IDENTITY_SUFFIXES: Final = ("token", "secret", "password", "apikey", "userid", "base64")

_SAFE_ERROR_TOKEN: Final = re.compile(r"^[A-Za-z][A-Za-z0-9_.:-]{0,79}$")
_ERROR_HEAD: Final = re.compile(r"^([A-Za-z_][\w.]*)\s*(?:\(|:|$)")


def describe(value: Any) -> str:
    """A content-free description: the type and its size, e.g. "[redacted str len=812]"."""
    if isinstance(value, str | bytes | bytearray):
        return f"[redacted {type(value).__name__} len={len(value)}]"
    if isinstance(value, Mapping | list | tuple | set | frozenset):
        return f"[redacted {type(value).__name__} n={len(value)}]"
    return f"[redacted {type(value).__name__}]"


def _safe_scalar(value: Any, *, allow_uuid: bool = False) -> tuple[bool, Any]:
    """(True, value) when the value can be shown as-is under an allow-listed key."""
    if value is None or isinstance(value, bool):
        return True, value
    if isinstance(value, int):
        return True, value
    if isinstance(value, float):
        return (True, value) if math.isfinite(value) else (True, None)
    if isinstance(value, enum.Enum):
        return _safe_scalar(value.value, allow_uuid=allow_uuid)
    if isinstance(value, str):
        if allow_uuid:
            return (True, value) if _SAFE_ID.fullmatch(value) else (False, None)
        if _SAFE_STRING.fullmatch(value) and not _UUID.search(value):
            return True, value
    return False, None


def _safe_value(value: Any, *, allow_uuid: bool = False) -> Any:
    ok, safe = _safe_scalar(value, allow_uuid=allow_uuid)
    if ok:
        return safe
    if isinstance(value, list | tuple) and len(value) <= _MAX_LIST_ITEMS:
        items = [_safe_scalar(item) for item in value]
        if all(ok for ok, _ in items):
            return [item for _, item in items]
    return describe(value)


def _usage(value: Any) -> Any:
    """Token counts only: numbers, possibly one level of numeric detail dicts."""
    if not isinstance(value, Mapping):
        return describe(value)
    out: dict[str, Any] = {}
    for key, item in list(value.items())[:_MAX_KEYS]:
        if not isinstance(key, str) or not _IDENTIFIER_KEY.fullmatch(key):
            continue
        if isinstance(item, int | float) and not isinstance(item, bool):
            out[key] = item
        elif isinstance(item, Mapping):
            out[key] = {
                k: v
                for k, v in list(item.items())[:_MAX_KEYS]
                if isinstance(k, str)
                and _IDENTIFIER_KEY.fullmatch(k)
                and isinstance(v, int | float)
                and not isinstance(v, bool)
            }
    return out


def redact_payload(payload: Mapping[str, Any], *, capture_content: bool) -> dict[str, Any]:
    """Inputs or outputs of one run, made safe to send."""
    if capture_content:
        content = to_safe_content(payload)
        return content if isinstance(content, dict) else {"value": content}
    out: dict[str, Any] = {}
    dropped = 0
    for key, value in list(payload.items()):
        # Top-level keys are code-defined (parameter names, graph-state fields, summary fields).
        # A key that is not an identifier may be data, so it is counted, not shown.
        if len(out) >= _MAX_KEYS or not isinstance(key, str) or not _IDENTIFIER_KEY.fullmatch(key):
            dropped += 1
            continue
        if key == _USAGE_KEY:
            out[key] = _usage(value)
        elif key in SAFE_VALUE_KEYS or value is None:  # None says nothing about anyone
            out[key] = _safe_value(value)
        else:
            out[key] = describe(value)
    if dropped:
        out["_droppedKeys"] = dropped
    return out


def redact_metadata(metadata: Mapping[str, Any]) -> dict[str, Any]:
    """Run metadata: allow-listed keys only (in both modes: metadata is never content)."""
    out: dict[str, Any] = {}
    for key, value in list(metadata.items())[: _MAX_KEYS * 2]:
        if not isinstance(key, str) or key in _DROPPED_METADATA_KEYS:
            continue
        if not (key in _SAFE_METADATA_KEYS or key.startswith(_SAFE_METADATA_PREFIXES)):
            continue
        if key == _USAGE_KEY:
            out[key] = _usage(value)
        elif key == "ls_invocation_params" and isinstance(value, Mapping):
            out[key] = {
                k: _safe_value(v)
                for k, v in list(value.items())[:_MAX_KEYS]
                if isinstance(k, str) and _IDENTIFIER_KEY.fullmatch(k)
            }
        else:
            safe = _safe_value(value, allow_uuid=key in _ID_KEYS)
            # A descriptor in metadata only adds noise; leave the key out instead.
            if not (isinstance(safe, str) and safe.startswith("[redacted ")):
                out[key] = safe
    return out


def redact_error(error: str, *, capture_content: bool) -> str:
    """The error string of a run. By default only the exception's class name survives.

    The SDK builds it as `repr(exc)` plus a traceback, and exception text can hold anything
    (a validation error echoes the rejected value; a provider error can quote the request).
    """
    text = str(error).strip()
    if _SAFE_ERROR_TOKEN.fullmatch(text):
        return text  # already a code-made token such as "ClientError" or "http_503"
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    candidates = lines[:1]
    if lines and lines[0].startswith("Traceback"):
        candidates = list(reversed(lines))  # a bare traceback ends with "Name: message"
    name = "Error"
    for line in candidates:
        match = _ERROR_HEAD.match(line)
        if match and match.group(1) != "Traceback":
            name = match.group(1).rsplit(".", 1)[-1]
            break
    if capture_content and lines:
        return f"{name}: {scrub_text(lines[0])[:300]}"
    return name


def scrub_text(text: str) -> str:
    """Secrets and personal identifiers out of free text (content-capture mode only)."""
    cleaned = redact(text)
    for pattern, replacement in _EXTRA_TEXT_PATTERNS:
        cleaned = pattern.sub(replacement, cleaned)
    return _LONG_NUMBER.sub(
        lambda m: "[redacted-number]" if sum(c.isdigit() for c in m.group()) >= 10 else m.group(),
        cleaned,
    )


def _is_identity_key(key: str) -> bool:
    normalized = re.sub(r"[^a-z0-9]", "", key.lower())
    return normalized in _IDENTITY_KEYS or normalized.endswith(_IDENTITY_SUFFIXES)


def to_safe_content(value: Any, _depth: int = 0) -> Any:
    """JSON-safe, scrubbed, bounded copy of any value (content-capture mode only)."""
    if _depth > _MAX_CONTENT_DEPTH:
        return "[max depth]"
    if value is None or isinstance(value, bool | int):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, str):
        if _BASE64_BLOB.fullmatch(value):
            return f"[redacted base64 len={len(value)}]"
        return scrub_text(value)[:_MAX_CONTENT_TEXT]
    if isinstance(value, bytes | bytearray | memoryview):
        return f"[redacted binary len={len(value)}]"
    if isinstance(value, enum.Enum):
        return to_safe_content(value.value, _depth + 1)
    if isinstance(value, datetime.date | datetime.time):
        return value.isoformat()
    if isinstance(value, Mapping):
        return {
            str(k)[:64]: (
                "[redacted]" if _is_identity_key(str(k)) else to_safe_content(v, _depth + 1)
            )
            for k, v in list(value.items())[:_MAX_CONTENT_ITEMS]
        }
    if isinstance(value, list | tuple | set | frozenset):
        return [to_safe_content(v, _depth + 1) for v in list(value)[:_MAX_CONTENT_ITEMS]]
    model_dump = getattr(value, "model_dump", None)
    if callable(model_dump) and not isinstance(value, type):
        try:
            return to_safe_content(model_dump(mode="python"), _depth + 1)
        except Exception:  # noqa: BLE001 - a model that cannot dump is described instead
            return f"[{type(value).__name__}]"
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        return to_safe_content(
            {f.name: getattr(value, f.name, None) for f in dataclasses.fields(value)}, _depth + 1
        )
    return f"[{type(value).__name__}]"
