# Database

## Access pattern

- `database/pool.ts` creates one `pg.Pool` with connection, idle, statement and idle-in-transaction timeouts,
  and increments process-local `poolErrorCount` in `database/db-metrics.ts` on idle client errors.
- `database/transaction.ts` wraps it in `Database`, the only query surface repositories receive. It records query
  duration and slow-query warnings (`db.query.slow`, default `250 ms`) into `DatabaseMetricsRegistry` using
  low-cardinality `(operation, target)` labels (`select:knowledge_chunks`, etc.) without logging SQL text or
  parameters (`$1`, `$2`, …). All values are passed as parameters. The few dynamic fragments (sort columns, test
  database names) go through `database/sql.ts` (`orderByClause` whitelists, `quoteIdentifier` validates, `escapeLike`
  escapes `%`/`_`).

## Transactions (unit of work)

Use cases own transaction boundaries through the `UnitOfWork` port:

```ts
await uow.run(async () => {
  await accounts.updatePasswordHash(userId, hash);
  await sessions.revokeAllForUser(userId, 'password_change', { exceptSessionId });
});
```

- Inside `run`, every repository call uses the same connection (AsyncLocalStorage), even across modules.
- Resolve → `COMMIT`; throw → `ROLLBACK` and rethrow. The client is always released; a client whose `ROLLBACK`
  failed is destroyed instead of returned to the pool.
- Nested `run` joins the outer transaction (no savepoints).
- Concurrent queries inside one transaction (`Promise.all`) are queued on the connection, never interleaved.
- Keep slow work (password hashing, HTTP calls) **outside** `run`; never start fire-and-forget work inside it.

## Concurrency patterns used

| Problem               | Pattern                                                                                                                  | Example                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| Lost updates on edits | Optimistic concurrency: `UPDATE … WHERE id = $1 AND version = $2`; 0 rows → `409 VERSION_CONFLICT` with `currentVersion` | `PgUserRepository.updateProfile`           |
| State transitions     | Compare-and-set on version and current state                                                                             | `changeStatus`, session `rotate`           |
| Duplicate creation    | Unique constraint, translated to a domain error                                                                          | `users_email_key` → `EMAIL_ALREADY_EXISTS` |
| Retried requests      | Idempotency keys (below)                                                                                                 | `POST /api/v1/users`                       |

Integration tests fire 5–8 concurrent writers at each of these and assert exactly one winner.

## Idempotency

`shared/idempotency/` implements retry-safe mutations:

1. The client sends `Idempotency-Key` (8–255 safe characters).
2. The service claims `(scope = actor id, operation, key)` with an `INSERT … ON CONFLICT` guarded by the primary key.
3. Same key + different payload (HMAC fingerprint of canonical JSON) → `422 IDEMPOTENCY_KEY_REUSED`.
4. Completed → the stored result is replayed with `Idempotent-Replayed: true`, without re-running the work.
5. Still running → `409 IDEMPOTENCY_REQUEST_IN_PROGRESS` (retry later).
6. The result is stored by `complete()` **inside the business transaction**, so it is persisted if and only if the
   business writes commit. Failures delete the claim; a crashed process leaves a lease (`IDEMPOTENCY_LEASE_SECONDS`)
   that expires, so no request is blocked forever.
7. Records expire after `IDEMPOTENCY_TTL_HOURS`; `npm run db:cleanup` deletes them.

Idempotency prevents double execution of the _same request_. It does not replace constraints or transactions.

## Migrations

- Files: `migrations/NNNN_snake_case.sql`, forward-only, applied in version order.
- Tracking: `schema_migrations(version, name, checksum, applied_at, execution_ms)`.
- Safety: a PostgreSQL advisory lock serialises concurrent runners; each file runs in its own transaction; editing
  or deleting an applied file aborts the run (SHA-256 checksum, line endings normalised).
- `-- migrate:no-transaction` on its own line runs a file outside a transaction (needed for
  `CREATE INDEX CONCURRENTLY`); such files must be safe to re-run (`IF NOT EXISTS`).
- Run with `npm run db:migrate` (dev) or `node dist/scripts/migrate.js` (release step). The HTTP server never migrates.
- Write migrations to be backward compatible with the currently deployed code (expand → deploy → contract).
- **Commit every migration.** `backend/.gitignore` ignores `*.sql` (database dumps), with one exception for
  `migrations/*.sql`. A migration that is not in git breaks fresh databases, CI and the Docker image, and the runner
  refuses to run against a database that already applied a file the checkout lacks. `tests/unit/database/migrations-reproducible.test.ts`
  fails on a version gap or if git would ignore a migration. Check `git status` shows `A`/`??` (not nothing) for a new file.
- Never edit an applied file. To compare a checkout with a database, run (read-only):
  `SELECT version, name, checksum FROM schema_migrations ORDER BY version;` and compare with the SHA-256 of each file
  (line endings normalised to LF), which `loadMigrations` computes.

## Schema

| Table               | Owner module     | Notes                                                                                                                     |
| ------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `users`             | users            | Lower-cased unique e-mail, role/status checks, `version` for optimistic concurrency, `disabled_at` consistent with status |
| `auth_sessions`     | auth             | FK to `users`; keyed refresh-token hash (unique); revocation reason whitelist; partial index on active sessions           |
| `idempotency_keys`  | shared           | PK (scope, operation, key); completion consistency check; expiry index                                                    |
| `schema_migrations` | migration runner | History and checksums                                                                                                     |
| `member_avatars`    | profile          | One row per user (0026): private object key pinned to the owner by a `CHECK`; replacing or deleting queues the old files   |
| `progress_photos`   | progress         | Many rows per user (0027): same key `CHECK`, `taken_on` date, tag whitelist, 50-per-member limit enforced by a trigger     |
| `private_media_deletions` | shared     | Durable queue (0025) of private objects to remove from storage; filled by triggers (including cascades), drained by a worker |
| `user_nutrition_settings` | nutrition  | At most one row per user (0028): the member's own daily water target (500-8000 ml, `NULL` = use the estimate); cascades with the account |
| `muscle_groups`, `equipment`, `exercise_muscle_groups` | workouts | Exercise taxonomy (0042): managed terms (unique slug, case-insensitive unique name, order, active flag), exercise-to-muscle links with a `primary`/`secondary` role, and `exercises.equipment_id`. Terms in use cannot be deleted (`RESTRICT`) |
| `ai_checkpoints.*` | Python AI backend (schema created here) | Schema `ai_checkpoints` (0035): `workflow_threads` (one row per durable AI workflow thread: owner, status, version, run lease, expiry) plus LangGraph's `checkpoints`, `checkpoint_blobs`, `checkpoint_writes`, `checkpoint_migrations`. Cascades: `users` → `workflow_threads` → every checkpoint row |

Modules own their tables; another module reads them only through the owner's public API.

**Media keys.** A column that refers to a picture in the public media bucket (`notification_campaigns.image_key`,
`exercises.image_key`, `workouts.cover_image_key`) holds the object **key**, never a URL, is nullable text with no
default, and has a `CHECK` that pins its shape to its feature's folder (`onusfit/<feature>/<32 hex>.webp`; the cover
column additionally allows a key only on a system template). Every such column is listed in
`src/shared/images/image-key-columns.ts`, and a test fails when the database has one that is not. Which objects are still
referenced is therefore answered by reading those columns, never by a constraint. See [media.md](media.md).

**Private member pictures** (`member_avatars`, `progress_photos`) are different: the row is the only record of a private
object, a database trigger queues the old files in `private_media_deletions` in the same transaction as the change
(cascades from `users` included), and a worker deletes them from the private bucket. See
[private-media.md](private-media.md). Migrations `0025` to `0027` must be applied in order and before the code that uses
them is deployed; they only add tables, triggers and functions.

**Nutrition settings** (`user_nutrition_settings`, migration `0028`) is one new table and touches nothing existing; a member
with no row simply has no saved water target and gets the estimate from their weight. The code that reads it
(`GET /nutrition/daily`, `PUT /nutrition/water-target`, the analytics goals) needs the table, so apply `0028` before
deploying. Versions must stay contiguous (a test enforces it), so a future provenance migration is `0029` or later. See
[design/nutrition.md](design/nutrition.md).

**Exercise taxonomy** (migration `0042`) only adds tables and one nullable column, and backfills them from the
existing text without modifying any exercise value. The link rows are the source of truth. The text columns
`primary_muscles`, `secondary_muscles` and `equipment` stay as a display copy that the application keeps in sync, so
the migration and the code can be deployed in either order. `sync_exercise_taxonomy_from_legacy(ids)` is the same
backfill, called by the exercise seed. See [exercise-taxonomy.md](exercise-taxonomy.md).

**AI workflow checkpoints** (schema `ai_checkpoints`, migration `0035`) belong to the Python AI backend. This
migration is the only place their DDL lives: the Python service never creates or alters tables, and it refuses to run
when `checkpoint_migrations` does not hold the version its LangGraph library expects. No Node code reads these tables;
Node reaches them only through the AI backend's API. Deleting a member account erases every checkpoint of theirs through
the foreign keys, in the same transaction. See [../../ai-backend/docs/checkpointing.md](../../ai-backend/docs/checkpointing.md).

## Least privilege

Use separate database roles in production:

- **migrator**: owns the schema, runs `migrate.js` only.
- **app**: `CONNECT`, `USAGE` on the schema, `SELECT, INSERT, UPDATE, DELETE` on tables, `USAGE` on sequences;
  no DDL, no superuser, no `CREATE` on the schema.

```sql
CREATE ROLE app_runtime LOGIN PASSWORD '<from secret manager>';
GRANT CONNECT ON DATABASE app TO app_runtime;
GRANT USAGE ON SCHEMA public TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
```

The Python AI backend's checkpointing gets a **third** role, `onusfit_ai_checkpointer`, with rights on the
`ai_checkpoints` tables only (no `public` access, no DDL) and `search_path = ai_checkpoints`. Create it with SQL, not the
Neon Console. The exact statements are in
[ai-backend/docs/checkpointing.md §11](../../ai-backend/docs/checkpointing.md#11-production-setup).

## Backups and recovery

- Use managed PostgreSQL with automated daily backups **and** point-in-time recovery (WAL archiving); keep at least
  7–30 days depending on the product.
- Self-hosted: `pg_basebackup` + WAL archiving (e.g. pgBackRest or WAL-G) to separate storage, plus a nightly
  `pg_dump --format=custom` for logical restores.
- Restore drill (do it before launch and regularly): restore into a new instance, run `npm run db:migrate:status`
  against it, start the app with `DATABASE_URL` pointing at it, check `/health/ready`, and compare row counts.
- Document RPO/RTO targets. Treat a backup that has never been restored as untested.
