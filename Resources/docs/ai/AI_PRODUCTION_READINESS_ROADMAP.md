# AI Production Readiness Roadmap (Phase 10 audit)

Phase 10 is a read-only audit of AI Engineering Phases 00–09. It was written on 2026-11-29 against the `development` branch. Each gap below was checked in the source before it was listed. Nothing was implemented, and no benchmarks or test suites were rerun.

## Release state

Phases 01–09 are committed locally on `development` and not pushed. Nothing is deployed. Neon DEV is at migration 0033. Migrations 0034 (semantic cache), 0035 (checkpoints) and 0036 (memory embeddings) are not applied to any database. Neon PROD is untouched.

## Completed work

| Phase | Commit | Delivered |
| --- | --- | --- |
| 01 Observability accuracy | `b466f82` | Latency windows, unrounded cost, provider-reported tokens, DB query metrics |
| 02 Redis | `a26901b` | Node-only Redis: distributed AI rate limits, fail-closed auth limiters, tool-token replay guard |
| 03 Semantic cache | `ba2fde1` | Per-member pgvector index with AES-GCM Redis payloads, off by default ([guide](../../../backend/docs/semantic-cache.md)) |
| 04 LangSmith | `7f6fa67` | Redacted, sampled, allowlisted Python tracing, off by default ([guide](../../../ai-backend/docs/langsmith.md)) |
| 05 Checkpointing | `6293991` | Encrypted Postgres checkpoints for reviewed workout-plan drafts, dedicated DB role ([guide](../../../ai-backend/docs/checkpointing.md)) |
| 06 Agent memory | `5200449` | Embedding dedup, supersede, expiry, edit sensitivity ([guide](../../../backend/docs/agent-memory.md)) |
| 07 MCP hardening | `5adcc38` | Request-bound tools client, write scope, limits, retries, error codes ([guide](../../../ai-backend/docs/mcp.md)) |
| 08 Function calling | `b3c521f` | `_ToolLoop`: allowlist, argument validation, deadlines, result size cap |
| 09 Live evaluation | `9eebbe3`, `f58ad07` | RAGAS and quality judge, cost ledger; memory schema and multilingual dedup fixed; live RAG 20/20, memory 35/35 |

## Remaining gaps

Priority: **P0** blocks production, **P1** is needed before scale, **P2** is hardening.

### Redis and semantic cache
- **P1**: The Render Key Value instance is not provisioned. Without `REDIS_URL`, rate limits stay per instance.
- **P1**: The Python service has no Redis. MCP limits, tool limits and model cooldown are per process (`shared/llm/gemini.py` `ModelCooldown`).
- **P2**: The cache threshold of 0.95 is uncalibrated, and the live savings benchmark has not been run. Cache lookups are not traced in LangSmith.

### LangGraph checkpointing
- **P0**: Migration 0035 is not applied, and the `onusfit_ai_checkpointer` role does not exist on Neon.
- **P1**: Mobile does not call the `/workouts/plans/ai/threads` routes yet.
- **P1**: Approved drafts are not saved to `workout_plans`, because planner catalog IDs do not match `exercises`.
- **P2**: Checkpoint latency has not been measured on Neon.

### Memory and deduplication
- **P0**: Migration 0036 is not applied.
- **P1**: Manually created memories skip `isSensitiveHealthContent`. Only edits run it (`manage-memories.ts` `create`).
- **P1**: Withdrawing consent does not clear stored memory embeddings. No code path sets them to null.
- **P2**: Expiry periods and the 0.92 and 0.6 thresholds were chosen without product sign-off.

### MCP and function calling
- **P0**: After confirmation, `persist_workout_plan` returns success with a random `plan_id` but saves nothing (`features/mcp/application/registry.py`).
- **P2**: The agent executor and multi-agent paths keep their own tool loops instead of `_ToolLoop`.
- **P2**: The stdio and streamable-HTTP transports have no authentication of their own. They fail closed.

### LangSmith observability
- **P2**: The LangSmith dashboard has not been reviewed, because the development key is write-only.
- **P2**: Node's spans (quota, RAG, cache, Redis) are absent from traces.

### Multilingual evaluation
- **P1**: English RAG faithfulness is 0.757, below the 0.80 floor.
- **P1**: There are only 4 Tamil memory cases, and all datasets are synthetic.
- **P2**: The eval runner still defaults to `gemini-2.5-*` (`tests/evals/runner.py`), which returns MODEL_NOT_FOUND. CI runs offline gates only.

### Provider fallback, rate limits and cost
- **P0**: No hard spending cap is configured with the provider, as required by `backend/src/shared/ai/ai-usage.ts`. Subscription AI limits are not seeded.
- **P1**: `classify_gemini_error` treats any 429 that mentions `free_tier_requests` as a daily limit. As a result, per-minute limits are labelled `QUOTA_EXHAUSTED_RPD` and can skip the fallback model.
- **P1**: There have been no load or soak tests of quota, cooldown and fallback under concurrency.

## Recommended order

1. **Phase 11, deploy readiness:** set a provider spending cap, seed subscription limits, apply 0034–0036 and create the checkpoint role on DEV, then push the branch.
2. **Phase 12, correctness:** make `persist_workout_plan` save the plan, add the sensitivity check to memory create, clear embeddings when consent is withdrawn, and fix the 429 classification.
3. **Phase 13, scale:** add Redis to Python for shared limits and cooldown, calibrate the cache threshold, and run load tests.
4. **Phase 14, quality:** raise English faithfulness, add real Tamil and Tanglish cases, fix the eval model defaults, and review the LangSmith dashboard.
