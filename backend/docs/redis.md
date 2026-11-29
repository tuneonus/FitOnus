# Redis

Redis is **optional shared state** for running more than one API instance. PostgreSQL stays the system of record:
nothing in Redis is needed to rebuild application data, and every Redis key expires on its own.

With `REDIS_URL` unset the API behaves exactly as before: every feature below uses this process's memory, which is
exact while the API runs as a single instance.

## What uses Redis, and why

| Feature | Without Redis | With Redis | If Redis is down |
| --- | --- | --- | --- |
| HTTP rate limits (`middleware/rate-limit.ts`) | Per-instance counters: N instances allow N x the budget | One counter per client, shared by all instances | Per limiter, see [failure policy](#failure-policy) |
| AI burst limit (`shared/ai/ai-rate-limit.ts`) | Per-instance | Shared per user | Fail-open to per-instance counters |
| Coach stream in-flight dedup + replay (`modules/coach`) | A retry on another instance runs the model again | One stream per Idempotency-Key / client message id across instances; completed streams replay on any instance for 5 min | Fail-open to per-instance memory |
| Internal tool-token replay check (`/internal/tools/*`) | A token replayed against another instance is accepted | Each `jti` is accepted once cluster-wide | **Fail-closed**: 503 |
| Semantic response cache (`shared/ai/semantic-cache`, opt-in) | Not available (`AI_SEMANTIC_CACHE_ENABLED=true` requires `REDIS_URL`) | Encrypted coach answers, found through the pgvector index | Fail-open: the model answers ([semantic-cache.md](semantic-cache.md)) |

What deliberately does **not** use Redis, because PostgreSQL already does it correctly:

- **Idempotency of mutations** (`IdempotencyService` + `PgIdempotencyStore`): the stored response commits in the same
  transaction as the business writes. Redis cannot join that transaction, so moving it would weaken it.
- **Background workers** (notification dispatcher, memory extraction, private-media purge): leased with
  `FOR UPDATE SKIP LOCKED`, safe across instances already.
- **Migrations** (`pg_advisory_lock`), **AI daily quota** (atomic counter, the hard cap on spend), **password-reset
  attempts** (advisory lock + attempt counter).
- **Caching**: Phase 02 adds no cache. Coach insights keep their per-instance cache; the opt-in semantic response
  cache in the table above is separate work with its own document.

The Python AI backend does not use Redis. It is reached only by the Node API over the private network and runs as
one instance; its service-token replay cache is per process (see [Limitations](#limitations)).

## Failure policy

Redis failures (not connected, timeout, connection drop, unexpected reply) never crash a request path. Each feature
applies a fixed policy, chosen by what the feature protects:

| Limiter / feature | Policy | Reason |
| --- | --- | --- |
| `login`, `register`, `sensitive` (change/forgot/reset password, admin password actions) | **closed** (503 `SERVICE_UNAVAILABLE`) | They guard credentials and the 6-digit reset code. A per-instance budget multiplies guessing attempts. |
| Internal tool-token replay | **closed** (503) | Accepting a token without the shared check silently makes single-use tokens reusable. The AI backend treats a failed tool call as "no data", so the coach still answers. |
| `global`, `refresh`, `aiCoach`, notifications, uploads | open (per-instance counters) | Capacity protection. `refresh` guards a 256-bit random token that cannot be guessed; refusing it would sign every member out. |
| AI burst limit | open (per-instance) | The PostgreSQL daily quota remains the hard cap. |
| Coach stream dedup | open (per-instance) | Cost/UX safeguard; the daily quota caps spend. |

"Open" never means unlimited: the request is counted in this instance's memory, as before Redis existed. Each
degraded component logs one warning per outage (not per request) and increments a metric.

At startup the server waits up to `REDIS_CONNECT_TIMEOUT_MS` for Redis before listening, so fail-closed endpoints
do not refuse the first requests while the connection opens. If Redis is down the API starts anyway and keeps
reconnecting (exponential back-off with jitter, capped by `REDIS_MAX_RECONNECT_DELAY_MS`, never giving up).

Health probes do not depend on Redis: `/health/ready` checks PostgreSQL only, because most features keep serving
without Redis and an orchestrator restarting every instance during a Redis outage would turn a partial degradation
into a full one.

## Keys and TTLs

Every key is `<REDIS_KEY_PREFIX>:<namespace>:<scope>:<digest>`. The digest is HMAC-SHA256 (keyed with
`HMAC_SECRET`) of the identifier, so no e-mail address, IP address, user id, client key or token id is stored in
clear, and keys have a fixed length. `REDIS_KEY_PREFIX` defaults to `onusfit:<NODE_ENV>` so two environments that
share a server never collide.

| Namespace | Holds | Value | TTL |
| --- | --- | --- | --- |
| `rl:<limiter>` | HTTP rate-limit counter | integer | the limiter window (`RATE_LIMIT_WINDOW_MS`) |
| `ai-rl:burst` | AI burst counter | integer | 15 min window |
| `lock:coach-stream` | in-flight stream (client message id) | random owner token | 120 s lease |
| `idem:coach.stream` | stream idempotency record | hash: fingerprint, status, owner token, encrypted replay | 120 s while running, 5 min once completed |
| `jti:ai-tools` | used tool-token id | `1` | token lifetime + 5 s |
| `scache:entry` | semantic-cache answer (key digest = HMAC of the entry id) | AES-256-GCM sealed JSON: answer, owner, scope, versions, usage | `AI_SEMANTIC_CACHE_TTL_SECONDS` (default 1 h) |

Every write sets its TTL atomically in the same Lua script, and the rate-limit script re-arms a missing TTL, so no key
can live forever. Memory is bounded by traffic x TTL; there is no unbounded growth.

Stream replays are coach replies (they can describe a member's health, diet and training), so they are encrypted
with AES-256-GCM under a key derived from `HMAC_SECRET` (HKDF), bound to their owner, and capped at 256 KiB. A record
that does not decrypt, or that was copied under another user's key, is refused, not replayed.

## Atomicity

All multi-step operations are single Lua scripts (Redis runs a script without interleaving other commands), sent
by SHA1 (`EVALSHA`) and re-sent in full only after `NOSCRIPT`:

- rate limit: `INCR` + `PTTL` + `PEXPIRE` when the TTL is missing (fixed window, same algorithm as before);
- lock: `SET NX PX` to acquire; compare-token-then-`DEL` to release, so a holder can only free its own lock;
- idempotency: claim-if-absent-or-return-existing in one step; owner-only complete and release;
- token replay: `SET NX PX`.

Every script touches one key, so the code also works on Redis Cluster without hash tags.

Locks have no automatic renewal on purpose: renewal keeps a lock alive for a process that may be stuck. The lease
(120 s) is far longer than the stream deadline Python enforces (`AI_BACKEND_TIMEOUT_MS`, at most 28 s). The lock
is an efficiency lock; anything that must never happen twice is also guarded in PostgreSQL.

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `REDIS_URL` | unset | `redis://` or `rediss://` (TLS). Contains the password: never logged or echoed in config errors. In production, plain `redis://` is accepted only for private hosts (an internal service name, localhost, a private address). |
| `REDIS_KEY_PREFIX` | `onusfit:<NODE_ENV>` | Up to three `:`-separated lowercase segments. |
| `REDIS_CONNECT_TIMEOUT_MS` | 5000 | Also the maximum startup wait. |
| `REDIS_COMMAND_TIMEOUT_MS` | 500 | Per command. Redis is on hot paths; a slow Redis must not stall requests. |
| `REDIS_HEALTH_CHECK_INTERVAL_MS` | 15000 | Background `PING`. |
| `REDIS_MAX_RECONNECT_DELAY_MS` | 10000 | Back-off ceiling. |

Client: `@redis/client` (node-redis core only). One multiplexed connection per process with the offline queue
disabled (commands fail at once while disconnected instead of piling up) and a bounded command queue. A connection
pool adds nothing here: every command is a short, non-blocking script and Redis executes commands on one thread,
so pipelining over one socket is the efficient shape. A pool would only be needed for blocking commands
(`BLPOP`, `WAIT`) or `MULTI` transactions, which this code does not use.

## Observability

`defaultRedisMetrics` (`shared/redis/redis-metrics.ts`) is a process-local, bounded registry, like the Phase 01 AI
and database registries:

- per operation (closed set: `rate_limit.hit`, `lock.acquire`, `idempotency.claim`, `replay.check`, `ping`, ...):
  count, errors, timeouts, latency p50/p95/p99;
- errors by class (`timeout`, `connection`, `reply`, `other`);
- availability: state (`disabled`, `connecting`, `ready`, `reconnecting`, `closed`), health-check success rate and
  PING latency;
- connection: connects, ready events, reconnect attempts, connection errors; pool: connections and ready count;
- fallbacks and fail-closed refusals per component.

Labels never contain keys, user ids or arguments. Logs record state transitions only ("connection ready", "lost",
"recovered", one "degraded" line per component per outage) with the host name and TLS flag; never the URL, a key,
script arguments or Redis error text.

### Alerts

The registry has no exporter yet, so until a metrics endpoint exists, alerts are built on logs (for example a Render
log stream to your log provider). The lines below are logged once per outage per process, not once per request:

| Log message | Level | Meaning | Suggested alert |
| --- | --- | --- | --- |
| `Rate limiter refusing requests while Redis is unavailable (fail-closed)` | error | Sign-in, register or password reset answer 503 | Page immediately |
| `Refusing service tokens while Redis is unavailable (replay protection is fail-closed)` | error | Coach tool calls return no data | Page |
| `Redis not ready at startup: starting without it ...` | error | An instance started without Redis | Page if it repeats |
| `Redis connection error`, then `Redis connection lost; reconnecting` | error, warn | An outage started | Page if `Redis connection recovered` does not follow within a minute |
| `... using per-instance counters ... (fail-open)`, `Coach stream dedup using per-instance memory ...` | warn | Limits and dedup are per instance | Ticket |
| `Redis connection recovered` | info | The outage ended | Close the incident |

Also alert on HTTP 503 responses from `POST /api/v1/auth/login` (every request is logged with its status; 5xx at
error level). That also catches a full `noeviction` instance, which refuses writes without dropping the connection.
Once metrics are exported, the same signals are `failClosedRejections`, `availability.state`, `totals.timeouts`
and `fallbacks`.

## Deployment

### Local (Docker Compose)

`compose.yaml` has an opt-in `redis` service (Valkey 8, Redis-compatible) in its own `redis` profile, so no other
profile needs it. It requires a password, binds to `127.0.0.1` only, keeps no data on disk and uses `noeviction`:

```bash
# root .env (gitignored): REDIS_PASSWORD=<random, e.g. openssl rand -hex 24>
docker compose --profile redis up -d
#   host-run Node:      REDIS_URL=redis://default:<password>@127.0.0.1:6379
#   containerised API:  docker compose --profile app --profile redis up --build
#                       with REDIS_URL=redis://default:<password>@redis:6379 in backend/.env
```

### Render

A local Compose service does not exist in production. The Render facts below were checked against Render's Key
Value, private network and health check documentation on 2026-11-26; re-check them before a production change.

1. Create a **Key Value** instance in the **same workspace and the same region** as the API service. The internal
   URL only works on Render's private network, which spans one workspace in one region. New instances run Valkey 8
   (instances created before 2025-02-12 run Redis 6); the scripts here use only commands both support.
2. Keep external access disabled (the default: no IP allow-list entries). If it is ever enabled, external
   connections are TLS-only (`rediss://`) and always authenticated.
3. Turn on **internal authentication**. By default Render does not require a password for internal connections,
   so any service in the same workspace and region could read or change rate-limit counters and replay records.
   With internal authentication on, the internal URL includes a username and password.
4. Set the maxmemory policy to **`noeviction`** explicitly (Render's documentation does not state the default; it
   recommends `noeviction` for data that must not be lost and `allkeys-lru` for caches). These keys are counters,
   locks and replay records, not a cache: evicting a lock or a used token id is a correctness bug. A full
   `noeviction` instance refuses writes, so sign-in, register and password reset answer 503 (fail-closed) and other
   limits fall back to per-instance counters. Alert on memory as well as on the log lines under [Alerts](#alerts).
5. Put the **internal** URL (`redis://red-...:6379`, with credentials once internal authentication is on) in the API
   service as the `REDIS_URL` secret. Plain `redis://` is accepted in production because the host is internal.
6. Size: one connection per API instance. Keys are small (under 200 bytes); a completed stream replay is at most
   256 KiB and lives 5 minutes. The free plan (25 MB, 50 connections, no persistence, can be restarted at any time,
   one per workspace) is fine for a trial, but a full 25 MB instance blocks sign-in, so production should use a paid
   plan (the 256 MB plan allows 250 connections). Persistence is optional: losing Redis data resets counters, drops
   replays and forgets the token ids used in the last minute.

Health checks: Render stops routing to an instance after 15 s of failed health checks and restarts it after 60 s.
That is why `/health/ready` checks PostgreSQL only. If it also checked Redis, a Redis outage would restart every API
instance in a loop, turning a degraded service (fail-open limits, fail-closed sign-in) into a full outage.

Other providers (Upstash, Redis Cloud, ElastiCache, self-hosted Valkey): any server with Lua scripting
(`EVAL`/`EVALSHA`) works. Over the internet use `rediss://`; the config refuses plain `redis://` to a public host in
production.

Never expose Redis publicly without TLS and a password, never reuse one Redis between DEV and PROD without distinct
`REDIS_KEY_PREFIX` values, and never point `REDIS_TEST_URL` at a shared server.

## Testing

- Unit tests (`npm test`): `tests/unit/redis/` with an in-memory fake that implements each script's semantics,
  including two-instance scenarios, fail-open/closed, TTL expiry and recovery. They do not prove the Lua.
- Real-server tests (`npm run test:redis`): `tests/integration-redis/` runs the production scripts against
  `REDIS_TEST_URL`: concurrency (300 parallel hits, 100 lock contenders, 50 idempotency claims, 50 token
  presentations), expiry and TTL re-arming, two app instances sharing one login budget, cross-instance encrypted
  stream replay, the shared AI burst limit and token replay check, `NOSCRIPT` recovery, reconnect after
  `CLIENT KILL`, a stalled server (`CLIENT PAUSE`: timeouts, policies, recovery), a full `noeviction` server
  (`CONFIG SET maxmemory`: writes refused, login 503, other limits served), and a latency/throughput benchmark.
  Without `REDIS_TEST_URL` those tests are reported as skipped. Two tests need no server and always run (an
  unreachable Redis: startup does not block, commands fail fast, login answers 503, other endpoints serve). Use a
  throwaway server: the suite runs `SCRIPT FLUSH`, `CLIENT KILL`, `CLIENT PAUSE` and `CONFIG SET` (restored
  afterwards). Tests that need `CONFIG` or `CLIENT PAUSE` skip themselves where the server forbids those commands.

## Limitations

- Rate limits use fixed windows (as before), so a client can make up to 2x the limit across a window boundary. A
  sliding-window log or GCRA would remove that at higher cost per request.
- During a Redis outage fail-open budgets become per-instance, and counters restart from zero when Redis returns.
- An unreachable Redis fails each check at once, but a hung one (connected, not answering) costs each Redis-backed
  check up to `REDIS_COMMAND_TIMEOUT_MS` before its policy applies; a request passing two limiters can wait twice.
  There is no circuit breaker yet. Every command has its own deadline: node-redis's `commandOptions.timeout` stops
  applying once a command has been sent, so `RedisConnection` enforces the reply deadline itself.
- Locks are single-node (no Redlock). On a Redis failover a just-acquired lock or claim can be lost, which at worst
  lets one duplicate stream run (an extra reply in the conversation, bounded by the daily AI quota).
- Redis metrics are in-process, like the other Phase 01 registries; no endpoint exports them yet.
- The Python AI backend's service-token replay cache is per process. Adding Redis there is only needed if the AI
  backend is scaled beyond one instance.
