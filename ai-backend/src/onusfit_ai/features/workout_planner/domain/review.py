"""Human review of a generated workout plan (AI Engineering Phase 05): the decision and its rules.

A plan drafted by the durable planner pauses for the member before it is final. The member can
approve it, reject it, or ask for a revision with a short note. The rules are deterministic and
live here, not in the model:

  * a plan can only be APPROVED if it passed the deterministic safety validator, so an unsafe draft,
    including the "medical red flag" recovery plan, can never become an approved plan;
  * a draft can be REVISED at most `MAX_PLAN_REVISIONS` times, which bounds model calls (and cost)
    per thread;
  * REJECT is always allowed.
"""

from enum import StrEnum
from typing import Final, Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from onusfit_ai.features.workout_planner.domain.contracts import PlanValidationResult

MAX_PLAN_REVISIONS: Final = 2
MAX_FEEDBACK_CHARS: Final = 500


class ReviewDecisionKind(StrEnum):
    APPROVE = "approve"
    REJECT = "reject"
    REVISE = "revise"


class PlanReviewDecision(BaseModel):
    """What the member decided about the draft (validated again inside the graph on resume)."""

    model_config = ConfigDict(extra="forbid")

    decision: ReviewDecisionKind
    feedback: str | None = Field(
        default=None,
        max_length=MAX_FEEDBACK_CHARS,
        description="Required for `revise`: what to change. Ignored for approve/reject.",
    )

    @field_validator("feedback")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        if value is None:
            return None
        text = value.strip()
        return text or None

    @model_validator(mode="after")
    def _revise_needs_feedback(self) -> Self:
        if self.decision is ReviewDecisionKind.REVISE and not self.feedback:
            raise ValueError("feedback is required when asking for a revision")
        if self.decision is not ReviewDecisionKind.REVISE:
            # Approve/reject carry no free text into the checkpoint: nothing stored, nothing leaked.
            self.feedback = None
        return self


def allowed_decisions(
    validation: PlanValidationResult | None,
    *,
    revision_count: int,
    max_revisions: int = MAX_PLAN_REVISIONS,
) -> list[ReviewDecisionKind]:
    """The decisions a member may take on the current draft, in a stable order."""
    allowed: list[ReviewDecisionKind] = []
    if validation is not None and validation.is_valid:
        allowed.append(ReviewDecisionKind.APPROVE)
    allowed.append(ReviewDecisionKind.REJECT)
    if revision_count < max_revisions:
        allowed.append(ReviewDecisionKind.REVISE)
    return allowed
