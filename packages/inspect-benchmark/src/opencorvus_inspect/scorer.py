"""Inspect scorers for durable OpenCorvus Task outcomes."""

from __future__ import annotations

from typing import Any, cast

from inspect_ai.scorer import (
    CORRECT,
    INCORRECT,
    Score,
    Scorer,
    Target,
    accuracy,
    includes,
    match,
    scorer,
    stderr,
)
from inspect_ai.solver import TaskState

from .adapter import TASK_SCHEMA_VERSION


def answered_task(state: TaskState) -> bool:
    result = state.metadata.get("opencorvus_result")
    return (
        isinstance(result, dict)
        and result.get("schema_version") == TASK_SCHEMA_VERSION
        and result.get("entrypoint") == "task"
        and result.get("status") == "inactive"
        and result.get("outcome") == "answered"
        and not result.get("stop_event_id")
        and not result.get("failure_reason")
        and all(
            isinstance(result.get(key), str) and result[key].strip()
            for key in (
                "task_id",
                "session_id",
                "input_message_id",
                "execution_event_id",
                "completion_message_id",
            )
        )
        and isinstance(result.get("artifacts"), list)
        and bool(state.output.completion.strip())
    )


def _unscored(state: TaskState) -> Score:
    raw = state.metadata.get("opencorvus_result")
    result = raw if isinstance(raw, dict) else {}
    reason = result.get("failure_reason") or result.get("outcome", "missing evidence")
    return Score.unscored(explanation=f"OpenCorvus Task has no scorable final reply ({reason}).")


def score_answer(delegate: Scorer) -> Scorer:
    async def score(state: TaskState, target: Target) -> Score | None:
        if not answered_task(state):
            return _unscored(state)
        return await delegate(state, target)

    return score


@scorer(metrics=[accuracy(), stderr()], name="includes")
def task_includes() -> Scorer:
    return score_answer(includes())


@scorer(metrics=[accuracy(), stderr()], name="match")
def task_exact() -> Scorer:
    return score_answer(match(location="exact", ignore_case=False))


@scorer(metrics=[accuracy(), stderr()])
def task_completed() -> Scorer:
    """Measure durable reply coverage separately from the quality of the answer."""

    async def score(state: TaskState, _target: Target) -> Score:
        if not answered_task(state):
            return _unscored(state)
        result = state.metadata["opencorvus_result"]
        task_id = result["task_id"]
        message_id = result["completion_message_id"]
        return Score(
            value=CORRECT,
            answer=state.output.completion,
            explanation=f"Task {task_id} returned Orchestrator Message {message_id}.",
            metadata=result,
        )

    return cast(Scorer, score)


@scorer(metrics=[accuracy(), stderr()])
def mission_completed() -> Scorer:
    """Score the actual Mission completion fact, separate from the official rubric."""

    async def score(state: TaskState, _target: Target) -> Score:
        raw = state.metadata.get("opencorvus_result")
        result: dict[str, Any] = raw if isinstance(raw, dict) else {}
        mission_id = result.get("mission_id", "unknown")
        message_id = result.get("mission_completion_message_id")
        completed = isinstance(message_id, str) and bool(message_id)
        return Score(
            value=CORRECT if completed else INCORRECT,
            answer=state.output.completion,
            explanation=(
                f"OpenCorvus Mission {mission_id} completed with Message {message_id}."
                if completed
                else f"OpenCorvus Mission {mission_id} has no accepted completion fact."
            ),
            metadata={"mission_id": mission_id, "mission_completion_message_id": message_id},
        )

    return cast(Scorer, score)
