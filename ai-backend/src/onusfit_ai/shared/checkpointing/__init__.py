"""Durable LangGraph workflow threads (AI Engineering Phase 05).

    ports.py         pure: thread statuses, records, the registry protocol and typed errors
    serde.py         AES-256-GCM encryption + a strict type allow-list for checkpoint blobs
    registry.py      PostgreSQL thread registry (ownership, leases, versions, expiry)
    runtime.py       connection pool, AsyncPostgresSaver, schema/privilege checks, expiry sweeper
    dependencies.py  FastAPI dependency handing routes the ready runtime (or a 503)

Only `registry.py` and `runtime.py` import psycopg, and only `serde.py` imports `cryptography`
(tests/test_architecture.py enforces both).
"""
