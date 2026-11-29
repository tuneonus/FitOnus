# LangSmith tracing

LangSmith shows each AI request as a tree of runs: the request, the LangGraph workflow and its nodes,
every Gemini call with its tokens and latency, and every tool call. This guide covers how it is wired,
what is sent, how to turn it on, and how to read the traces.

**Status:** implemented in `ai-backend/` and **off by default**. It is not deployed. The Node API is not
instrumented (see [Coverage](#coverage)).

## Contents

1. [Architecture](#architecture)
2. [Coverage](#coverage)
3. [Privacy and security](#privacy-and-security)
4. [Configuration](#configuration)
5. [Sampling and performance](#sampling-and-performance)
6. [Inspecting traces](#inspecting-traces)
7. [Production deployment](#production-deployment)
8. [Failure behaviour](#failure-behaviour)
9. [Tests](#tests)
10. [Limitations](#limitations)

## Architecture

One trace per sampled AI request:

```text
coach_chat                          chain      request root (middleware.py)
└─ LangGraph                        chain      LangGraph's own tracer (only on the agent path)
   ├─ interpret_goal                chain        one run per node, state redacted
   ├─ task_planning                 chain
   ├─ tool_execution                chain
   │  └─ tools.http.get_recent_workouts  tool   in-house span exported as a run (spans.py)
   └─ final_synthesis               chain
      └─ gemini.generate_text       chain      one logical generation (llm.py, TracedTextGenerator)
         ├─ gemini.generate_content llm        attempt on the primary model: failed, 429
         └─ gemini.generate_content llm        attempt on the fallback model: answered, tokens
```

| File (`src/onusfit_ai/shared/`) | Role |
|---|---|
| `config/langsmith.py` | Reads and validates the variables. Standard library only. Problems name variables, never values. |
| `langsmith/runtime.py` | The only module that imports the SDK. `RedactingLangSmithClient`, sampling, run helpers, bounded flush. |
| `langsmith/redaction.py` | The policy for what may leave the process. Applied to every run by the client. |
| `langsmith/middleware.py` | Decides sampling once per request. Opens the root run, or disables tracing for the request. |
| `langsmith/llm.py` | `TracedTextGenerator` (logical generation) and `trace_gemini_sdk` (each real Gemini HTTP call). |
| `langsmith/spans.py` | Exports the existing in-house tool, MCP and A2A spans as tool, retriever and chain runs. |
| `langsmith/setup.py` | Started in the app lifespan. On shutdown it stops new traces and sends what is queued for at most 5 s. |

Wiring: `main.py` adds the middleware (innermost, so the correlation ids are already bound and requests
refused by the body limit are not traced) and calls setup and shutdown. `shared/llm/dependencies.py`
injects the traced Gemini SDK client through `GeminiClient(sdk_client=...)`. It returns the
`TracedTextGenerator` only for requests that are being traced. `shared/logging/tracing.py` has a
standard-library observer hook that `spans.py` registers.

Design choices:

- **Native integrations only where they are safe.** LangGraph is traced by its own LangChain tracer.
  Gemini calls and tools are traced with the SDK's `RunTree`. The SDK's beta `wrap_gemini` is **not**
  used. It rewrites each request's `config` into a dict before every call, even with tracing off, and it
  base64-encodes images and audio into the run on the request path.
- **One existing instrumentation point per operation.** Tool runs come from the spans that already wrap
  tool execution, so LangSmith, the span buffer and the logs agree. `agent.tool.*` spans are not exported:
  domain telemetry records them after the call, with zero duration.
- **Runs exist only for real calls.** A fallback shows as two provider runs because two calls were made.
  When both models are cooling down, the generation run errors with `AI_UNAVAILABLE` and has no provider
  run, because nothing was sent.
- **No orphan traces.** Child runs are created only under a request root. Nothing outside a sampled
  request (startup, the MCP stdio runner, tests) is traced.

## Coverage

| Operation | Traced | Run |
|---|---|---|
| Gemini requests (chat, insights, memory extraction, voice meal, meal photo, multimodal, transcription, workout planner) | yes | `gemini.generate_content` (`llm`): model, tokens (`usage_metadata`, so LangSmith computes cost), finish reason, function-call names, latency |
| Streaming | yes | `gemini.generate_text_stream` and `gemini.generate_content_stream`: chunk count, time to first chunk, final usage; an early client disconnect ends the runs with `stream_closed_by_consumer` |
| Retry and fallback | yes | each attempt is a separate `llm` run; failed attempts carry `errorCategory` (`gemini_rate_limited`, ...) and `geminiKind`; the parent `gemini.generate_text` records `modelUsed` and `fallbackUsed` |
| AI Coach conversations | yes | root `coach_chat` with the direct, agent or multi-agent path below it |
| LangGraph execution (coach agent, multi-agent, workout planner graph) | yes | LangGraph's native runs, one per node, with `langgraph_node` and `langgraph_step` metadata |
| Durable workout plan threads (Phase 05) | yes | each request (start, review, recover, ...) is a root `workout_planner` run carrying `thread_id`, `workflow`, `workflowAction` and `threadStatus`, so the **Threads** view groups a draft, its revisions and its approval; LangGraph's runs inside carry the same `thread_id`. Checkpoint reads and writes (PostgreSQL) are not separate runs. See [checkpointing.md](checkpointing.md) |
| Function calling | yes | each turn of the loop is an `llm` run; tools executed in between are `tool` runs under the same generation |
| Agent and MCP tool calls | yes | `tools.http.*` (the Node call), `mcp.orchestrator.*`, `multi_agent.tool.*` (`tool`), `a2a.delegate.*` (`chain`) |
| RAG retrieval, Python side | yes | `retrieve_fitness_knowledge` is a `retriever` run (the Node pgvector and text search behind it is not visible) |
| Embedding generation | yes | `gemini.embed_content` (`embedding`): model, task type (`RETRIEVAL_QUERY` or `RETRIEVAL_DOCUMENT`), count, dimensions, tokens; vectors are never sent |
| Semantic cache hit and miss | **no** | It runs in Node (`backend/src/shared/ai/semantic-cache/`). A cache hit never calls Python. Its metrics and logs are in the Node API. |
| RAG retrieval, Node side (pgvector, hybrid ranking) | **no** | Node `modules/knowledge/`. Node has no LangSmith instrumentation. |
| Quota gate, Redis, persistence | **no** | Node. |

## Privacy and security

FitOnus sends member health data to the AI: profile, goals, injuries, nutrition, conversation history and
memories. Without redaction, LangSmith would receive all of it, because LangGraph traces whole graph states.
The protections below are all enforced in code and tested.

1. **Metadata only, by default and always in production.** The client's `hide_inputs`, `hide_outputs`
   and `hide_metadata` hooks apply `redaction.py` to **every** run, including LangGraph's. A value
   survives only under an allow-listed key, and only if it looks like an identifier, number or boolean
   (model names, enum values, counts). Everything else is replaced by a description such as
   `[redacted str len=812]`. Nested objects are not opened, because their keys could be data.
   UUID-shaped values are refused, because user ids are UUIDs.
2. **Errors.** The SDK sends `repr(exception)` and a traceback, which can quote member input or a
   provider message. `RedactingLangSmithClient` keeps only the exception class (`ValueError`,
   `ClientError`) or one of our own error tokens (`LlmServiceError:AI_UNAVAILABLE`, `http_503`).
3. **Metadata allowlist.** LangGraph copies primitive `configurable` values into run metadata, so
   `user_id` would be sent. Only LangSmith and LangGraph bookkeeping (`ls_*`, `langgraph_*`) and the
   request identifiers are kept.
4. **No member identity.** Traces carry the Node correlation id and AI request id, never the user id.
   Linking a trace to a member is possible only through FitOnus's own logs and database. Tests check that
   the user id and the fixture's health details never appear in any byte sent.
5. **Content capture is development-only.** `AI_LANGSMITH_CAPTURE_CONTENT=true` sends prompts and
   replies after scrubbing API keys, tokens, JWTs, e-mail addresses, phone numbers, UUIDs and IP
   addresses, and after dropping binary data and base64. Pattern matching cannot recognise free-text
   health information ("my knee hurts"). Production therefore refuses to start with this flag
   (`configuration_problems`). Enabling it in production requires an approved privacy policy and a
   code change. Use it only with synthetic or your own test data.
6. **The API key** is read from `LANGSMITH_API_KEY`, passed to the client explicitly, and never logged.
   Startup logs `apiKeyConfigured: true` only. The endpoint must be `https://` (plain `http://localhost`
   is allowed outside production for a local server).
7. **The SDK's global switch is refused.** `LANGSMITH_TRACING=true` (or `LANGCHAIN_TRACING_V2`) would
   trace any LangChain run with a default client and no redaction. Production refuses to start with it
   set; development logs a warning. Inside requests, tracing is always explicitly on (with the redacting
   client) or off. That includes the case where FitOnus tracing itself is disabled: the middleware still
   switches the SDK off for every request. Live verification found that without this, LangGraph traced
   whole graph states through the default client.
8. **Data residency.** LangSmith cloud runs in the US by default. Set
   `LANGSMITH_ENDPOINT=https://eu.api.smith.langchain.com` for the EU region. Metadata-only traces
   contain no health data, but choose the region your privacy policy names.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `AI_LANGSMITH_TRACING_ENABLED` | `false` | Master switch. When off, nothing is wrapped and no client exists. |
| `LANGSMITH_API_KEY` | unset | Required when enabled. Use a **service key** (`lsv2_sk_...`) with one key per environment. Mark it as a secret. |
| `LANGSMITH_PROJECT` | `onusfit-ai-<ONUSFIT_AI_ENV>` | Project name, so development and production never share one. Production refuses a name containing `dev` or `test`; other environments refuse `prod`. |
| `AI_LANGSMITH_SAMPLE_RATE` | `0.1` in production, `1.0` elsewhere | Fraction of AI requests traced, from 0 to 1. |
| `AI_LANGSMITH_CAPTURE_CONTENT` | `false` | Development only (see above). |
| `LANGSMITH_ENDPOINT` | SDK default (US cloud) | EU cloud or self-hosted URL, `https://` only. |
| `LANGSMITH_WORKSPACE_ID` | unset | Read by the SDK itself. Needed only for a key that can reach several workspaces. |

Any problem leaves tracing **off**. In production it also stops the start, like any other invalid
setting. The `langsmith.tracing` startup log line shows the outcome: `enabled`, `project`, `sampleRate`,
`captureContent`, `customEndpoint`, `apiKeyConfigured`.

Local development, in `ai-backend/.env`:

```bash
AI_LANGSMITH_TRACING_ENABLED=true
LANGSMITH_API_KEY=lsv2_sk_...          # a development key, never the production one
# LANGSMITH_PROJECT defaults to onusfit-ai-development; AI_LANGSMITH_SAMPLE_RATE to 1.0
```

## Sampling and performance

**Head sampling, once per request.** The middleware decides before the request runs. With a Node
correlation id the decision is a hash of the id, so a retried request gets the same answer. Without
one it is random. An unsampled request runs inside an explicit "tracing disabled" context: no wrappers,
no runs, no LangGraph tracer. The SDK's own sampler is pinned to 1.0, so a trace is never cut in half.

**The request path never waits for LangSmith.** Creating a run redacts it and puts it on the SDK's
bounded queue. A background thread batches and sends runs, with a 2 s connect timeout and a 10 s read
timeout. When the queue is full the SDK drops runs and logs that it did. On shutdown the service sends
what is queued for at most 5 s.

Measured on 2026-11-26 through the real app and coach route, with a fake Gemini that answers instantly.
The differences are therefore pure tracing cost. 800 requests per row:

| Path | Tracing off | On, not sampled | On, sampled |
|---|---|---|---|
| Direct coach call (3 runs) | 6.60 ms (p95 7.72) | 6.73 ms (p95 7.71) | 8.37 ms (p95 15.06) |
| LangGraph agent (7 runs) | 11.69 ms (p95 14.58) | 11.73 ms (p95 14.24) | 15.81 ms (p95 24.78) |

- An unsampled request costs nothing measurable. That is about 90% of production traffic at the default rate.
- A sampled request costs about 0.6 ms of CPU per run, or 2 to 4 ms per request. A real Gemini call takes
  1 to 10 s, so this is about 0.1%.
- The p95 rises more than the median because the export thread serializes batches in the same process.
- These figures come from one development machine and an ad-hoc benchmark script that is not committed.
  It drove the app with the recording HTTP session from `tests/test_langsmith_tracing.py` and a client
  configured as in production. Re-measure on the target hardware before relying on them.

## Inspecting traces

- **Project:** open `onusfit-ai-<environment>` in LangSmith. Each trace is named after the feature
  (`coach_chat`, `coach_insights`, `voice_meal`, `meal_photo`, `multimodal_meal`, `transcribe`,
  `knowledge_embed`, `workout_planner`, `coach_memory_extract`) and tagged `onusfit-ai`, `env:<env>` and
  `feature:<feature>`.
- **From a log line to a trace:** every log line has `correlationId`, and every root run has it in its
  metadata. Filter runs with `and(eq(metadata_key, "correlationId"), eq(metadata_value, "<id>"))`.
  `aiRequestId` and `traceId` (the W3C trace id of the in-house spans) work the same way. With
  `LOG_LEVEL=DEBUG`, the `langsmith.trace.started` log line gives the root run id.
- **Failures:** filter on errored runs. Root runs fail for HTTP status 400 or above (`http_<status>`).
  Provider runs carry `errorCategory`, using the same vocabulary as the logs and the Node API.
- **Fallbacks:** look for `gemini.generate_text` runs with `fallbackUsed: true`, and the failed attempt
  before them.
- **Tokens and cost:** taken from `usage_metadata` on the `llm` runs. Gemini's thinking tokens are
  included in output tokens and shown as `reasoning`. The logical `gemini.generate_text` run repeats the
  totals as plain fields, so LangSmith does not count them twice.
- **Pipeline health:** `langsmith.export_failed` and `langsmith.internal_failed` warnings (at most one per
  minute, with counters) and the `langsmith.flushed` line at shutdown.

## Production deployment

1. Create a LangSmith workspace, or a separate project, for production. Create a **service key** for it.
2. On the Render AI service, set `AI_LANGSMITH_TRACING_ENABLED=true` and `LANGSMITH_API_KEY` (as a
   secret). Leave `AI_LANGSMITH_SAMPLE_RATE` at its 0.1 default unless you have a reason to change it.
   Never set `AI_LANGSMITH_CAPTURE_CONTENT` or `LANGSMITH_TRACING`.
3. Optionally set `LANGSMITH_ENDPOINT` (EU region) and `LANGSMITH_PROJECT`, keeping the default name
   `onusfit-ai-production` if you can.
4. Deploy. Check the `langsmith.tracing` startup line (`enabled: true`), then a trace in the project.
5. Before the first deploy you can check a key with the live test (see [Tests](#tests)). It sends one
   synthetic trace.

**Rollback:** set `AI_LANGSMITH_TRACING_ENABLED=false` and restart. Nothing else depends on LangSmith. A
LangSmith outage needs no action: requests are unaffected and traces from that period are dropped.

Keep one instance (see [render-deployment.md](render-deployment.md)). Tracing does not change that.

## Failure behaviour

| Situation | Effect on AI requests | What you see |
|---|---|---|
| LangSmith unreachable or slow | none | `langsmith.export_failed` warnings; shutdown waits at most 5 s |
| Export queue full | none | the SDK logs dropped trace data |
| A bug in the tracing code | none (every helper fails open) | `langsmith.internal_failed`; that request is traced partly or not at all |
| Invalid configuration | none (tracing stays off) | `config.warning` in development; production refuses to start |
| Client disconnects mid-stream | none | stream runs end with `stream_closed_by_consumer` |

## Tests

```bash
cd ai-backend
.venv/bin/python -m pytest tests/test_langsmith_config.py tests/test_langsmith_redaction.py tests/test_langsmith_tracing.py -q
```

These need no account and no network. A recording HTTP session stands in for LangSmith. The tests check
the run dicts after redaction (names, nesting, metadata, usage) and the raw HTTP bodies: the fixture's
health details, the user id, embedding values and the API key must never appear. They cover sampling,
the full coach trace, fallback, cooldown, LangGraph, function calling, streaming (including early close),
embeddings, tool, retriever and agent spans, unsampled and untraced paths (including with the SDK's
global switch set), an unreachable or slow LangSmith, a tracing bug, and development content capture.
`tests/test_architecture.py` enforces that only `langsmith/runtime.py` imports the SDK.

Live check, opt-in. It sends one synthetic trace to project `onusfit-ai-livecheck` and reads it back
redacted:

```bash
LANGSMITH_LIVE_TEST_API_KEY=lsv2_sk_... .venv/bin/python -m pytest tests/test_langsmith_live.py -q
```

## Limitations

- **Node is not traced.** The semantic cache, pgvector retrieval, the quota gate and Redis are not in
  LangSmith, and a request's Node part and Python part are not one trace. The next step would be the
  LangSmith JS SDK in `backend/`, passing LangSmith's distributed-tracing headers to Python, with the
  same redaction rules.
- **Head sampling only.** The decision is made before the outcome is known, so at 10% most failed
  requests are not traced. Logs and metrics still cover all requests.
- **SDK coupling.** `RedactingLangSmithClient` overrides `create_run` and `update_run`. The dependency is
  pinned to `langsmith>=0.16.1,<0.17`. When upgrading, rerun the tests, which assert on the bytes sent.
- **Content capture** cannot detect free-text health information. That is why it is development-only.
- Cost figures depend on LangSmith knowing the Gemini model's price.
