"""LangSmith tracing: redaction (`redaction`), the client and sampling (`runtime`), the request
trace (`middleware`), Gemini runs (`llm`), tool runs from in-house spans (`spans`), start and stop
(`setup`).

Deliberately empty of re-exports, like shared/llm: import from the module that owns the name.
Guide: ai-backend/docs/langsmith.md.
"""
