"""FastAPI dependency: the verified checkpoint store for a workflow route, or a 503.

Presentation layers import this module only (tests/test_architecture.py), the same way they get the
LLM from `shared.llm.dependencies`. Routes that do not use checkpointing never touch the database.
"""

from onusfit_ai.shared.checkpointing.ports import CheckpointerUnavailableError
from onusfit_ai.shared.checkpointing.runtime import WorkflowPersistence, get_checkpoint_runtime

__all__ = ["WorkflowPersistence", "get_workflow_persistence"]


async def get_workflow_persistence() -> WorkflowPersistence:
    runtime = get_checkpoint_runtime()
    if runtime is None:
        raise CheckpointerUnavailableError(
            "Workout plan drafts are not enabled on this service (AI_CHECKPOINTER_ENABLED)."
        )
    await runtime.ensure_ready()
    return runtime.persistence
