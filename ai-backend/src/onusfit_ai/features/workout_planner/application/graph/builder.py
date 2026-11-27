"""Graph topology and compilation for FitOnus LangGraph Workout Planner workflow.

One topology, two modes:

  one-shot (`/workout-planner/generate`, no checkpointer):
      understand_goal -> assemble_context -> retrieve_exercises -> generate_plan -> validate_plan
      validate_plan -> repair_plan (bounded) -> validate_plan ... -> finalize_plan -> END

  human review (durable threads, Phase 05; needs a checkpointer):
      ... -> validate_plan -> review_plan (interrupt: waits for the member)
      review_plan -> approve: finalize_plan -> END
                  -> revise:  generate_plan -> validate_plan -> ... -> review_plan (bounded)
                  -> reject:  END
"""

from functools import partial
from typing import Any

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import END, START, StateGraph

from onusfit_ai.features.workout_planner.application.generator import WorkoutPlanGenerator
from onusfit_ai.features.workout_planner.application.graph.nodes import (
    assemble_context_node,
    finalize_plan_node,
    generate_plan_node,
    repair_plan_node,
    retrieve_exercises_node,
    review_plan_node,
    understand_goal_node,
    validate_plan_node,
)
from onusfit_ai.features.workout_planner.application.graph.routing import (
    route_after_review,
    route_after_validation,
)
from onusfit_ai.features.workout_planner.application.graph.state import WorkoutPlannerGraphState
from onusfit_ai.features.workout_planner.application.grounding import ExerciseCatalogIndex
from onusfit_ai.shared.llm.ports import TextGenerator

NODE_UNDERSTAND_GOAL = "understand_goal"
NODE_ASSEMBLE_CONTEXT = "assemble_context"
NODE_RETRIEVE_EXERCISES = "retrieve_exercises"
NODE_GENERATE_PLAN = "generate_plan"
NODE_VALIDATE_PLAN = "validate_plan"
NODE_REPAIR_PLAN = "repair_plan"
NODE_FINALIZE_PLAN = "finalize_plan"
NODE_REVIEW_PLAN = "review_plan"


def build_workout_planner_graph(
    llm: TextGenerator | None = None,
    tools_client: Any | None = None,
    catalog_index: ExerciseCatalogIndex | None = None,
    generator: WorkoutPlanGenerator | None = None,
    *,
    checkpointer: BaseCheckpointSaver[Any] | None = None,
    human_review: bool = False,
) -> Any:
    """Build and compile the LangGraph StateGraph workflow for Workout Planning.

    `human_review=True` inserts the `review_plan` pause before finalizing; it needs a checkpointer,
    because the paused thread must survive the request (and the process) that started it.
    """
    if human_review and checkpointer is None:
        raise ValueError("human review needs a checkpointer to persist the paused thread")
    index = catalog_index or ExerciseCatalogIndex()
    gen = generator or WorkoutPlanGenerator(catalog_index=index)

    workflow = StateGraph(WorkoutPlannerGraphState)

    # 1. Register Nodes with bound dependencies
    workflow.add_node(
        NODE_UNDERSTAND_GOAL,
        partial(understand_goal_node, llm=llm),
    )
    workflow.add_node(
        NODE_ASSEMBLE_CONTEXT,
        partial(assemble_context_node, tools_client=tools_client),
    )
    workflow.add_node(
        NODE_RETRIEVE_EXERCISES,
        partial(retrieve_exercises_node, catalog_index=index),
    )
    workflow.add_node(
        NODE_GENERATE_PLAN,
        partial(generate_plan_node, generator=gen, llm=llm),
    )
    workflow.add_node(
        NODE_VALIDATE_PLAN,
        partial(validate_plan_node, catalog_index=index),
    )
    workflow.add_node(
        NODE_REPAIR_PLAN,
        partial(repair_plan_node, generator=gen),
    )
    workflow.add_node(NODE_FINALIZE_PLAN, finalize_plan_node)
    if human_review:
        workflow.add_node(NODE_REVIEW_PLAN, review_plan_node)

    # 2. Register Edges
    workflow.add_edge(START, NODE_UNDERSTAND_GOAL)
    workflow.add_edge(NODE_UNDERSTAND_GOAL, NODE_ASSEMBLE_CONTEXT)
    workflow.add_edge(NODE_ASSEMBLE_CONTEXT, NODE_RETRIEVE_EXERCISES)
    workflow.add_edge(NODE_RETRIEVE_EXERCISES, NODE_GENERATE_PLAN)
    workflow.add_edge(NODE_GENERATE_PLAN, NODE_VALIDATE_PLAN)

    # Conditional Branch: validate_plan -> [repair_plan | finalize_plan]. With human review, the
    # same "ready" verdict leads to the member's review instead of straight to finalization.
    workflow.add_conditional_edges(
        NODE_VALIDATE_PLAN,
        route_after_validation,
        {
            "repair_plan": NODE_REPAIR_PLAN,
            "finalize_plan": NODE_REVIEW_PLAN if human_review else NODE_FINALIZE_PLAN,
        },
    )

    # Repair loop: repair_plan -> validate_plan
    workflow.add_edge(NODE_REPAIR_PLAN, NODE_VALIDATE_PLAN)

    if human_review:
        workflow.add_conditional_edges(
            NODE_REVIEW_PLAN,
            route_after_review,
            {
                "finalize_plan": NODE_FINALIZE_PLAN,
                "generate_plan": NODE_GENERATE_PLAN,
                END: END,
            },
        )

    # Terminal edge
    workflow.add_edge(NODE_FINALIZE_PLAN, END)

    return workflow.compile(checkpointer=checkpointer)
