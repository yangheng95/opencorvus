from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from opencorvus_inspect.adapter import (
    AdapterConfig,
    OpenCorvusAPIError,
    OpenCorvusClient,
    OpenCorvusProtocolError,
    OpenCorvusTaskTimeout,
)


@pytest.mark.parametrize("profile", [None, "", "   "])
def test_required_expert_squad(monkeypatch: pytest.MonkeyPatch, profile: str | None) -> None:
    monkeypatch.delenv("OPENCORVUS_INSPECT_PROMPT_PROFILE", raising=False)
    with pytest.raises(ValueError, match="prompt_profile or OPENCORVUS_INSPECT_PROMPT_PROFILE"):
        AdapterConfig.resolve(project_dir="D:/bench", prompt_profile=profile)


def test_profile_resolution(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPENCORVUS_INSPECT_PROMPT_PROFILE", " automationbench ")
    assert AdapterConfig.resolve(project_dir="D:/bench").prompt_profile == "automationbench"
    config = AdapterConfig.resolve(project_dir="D:/bench", prompt_profile=" base ")
    assert config.prompt_profile == "base"
    with pytest.raises(ValueError, match="must identify an Expert Squad"):
        AdapterConfig.resolve(project_dir="D:/bench", prompt_profile="")


def execution(task_id: str, reason: str = "completed") -> dict:
    latest = {
        "eventID": "event-final",
        "sequence": 9,
        "emittedAt": 12,
        "status": {"type": "terminal", "reason": reason},
    }
    turn = {
        "sessionID": "session-agent",
        "agent": "orchestrator",
        "kind": "orchestrator",
        "inputMessageID": "input-final",
        "preparedAt": 10,
        "latest": latest,
        "events": [latest],
    }
    return {
        "taskID": task_id,
        "status": "inactive",
        "sessionInvocationTopology": {
            "taskID": task_id,
            "rootSessionID": "session-root",
            "nodes": [
                {
                    "sessionID": "session-agent",
                    "kind": "orchestrator",
                    "parentSessionID": "session-root",
                }
            ],
        },
        "executionProjection": {
            "taskID": task_id,
            "occurrences": [turn],
            "stopBoundaries": [{"eventID": "stop-before-reopen", "settledAt": 8}],
        },
    }


def task_board(snapshot: dict) -> dict:
    return {
        "task": {
            "id": "task-1",
            "projectID": "project-1",
            "sessionID": "session-root",
            "status": "inactive",
            "packageRevisionBinding": {"id": "base"},
        },
        "sessionInvocationTopology": snapshot["sessionInvocationTopology"],
        "executionProjection": snapshot["executionProjection"],
        "processIncidents": [],
        "artifacts": [
            {
                "id": "artifact-1",
                "taskID": "task-1",
                "kind": "requirement_set",
                "locator": {
                    "source": "engine_artifact",
                    "artifact_id": "artifact-1",
                    "catalog_revision": 3,
                    "expected_sha256": "a" * 64,
                },
            }
        ],
    }


@pytest.mark.asyncio
async def test_public_task_resolves_current_orchestrator_turn_and_artifacts() -> None:
    status_calls = 0
    seen_create: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal status_calls
        if request.url.path == "/session/session-agent/message":
            info = {
                "role": "assistant",
                "agent": "orchestrator",
                "id": "message-final",
                "parentID": "input-final",
                "sessionID": "session-agent",
                "finish": "stop",
                "time": {"created": 10, "completed": 11},
            }
            return httpx.Response(
                200,
                json=[
                    {
                        "info": info,
                        "parts": [
                            {
                                "type": "text",
                                "text": "accepted answer",
                                "sessionID": "session-agent",
                                "messageID": "message-final",
                            }
                        ],
                    },
                    {"info": {**info, "summary": True, "time": {"created": 13}}, "parts": []},
                    {"info": {**info, "id": "old", "time": {"created": 1}}, "parts": []},
                ],
            )
        if request.method == "POST" and request.url.path == "/task":
            seen_create["query"] = dict(request.url.params)
            seen_create["body"] = json.loads(request.content)
            seen_create["request_id"] = request.headers["x-opencorvus-request-id"]
            seen_create["read_timeout"] = request.extensions["timeout"]["read"]
            return httpx.Response(
                202,
                headers={"x-opencorvus-request-id": "server-request"},
                json={"task_id": "task-1", "project_id": "project-1", "directory": "D:/bench"},
            )
        if request.method == "GET" and request.url.path == "/task/task-1/status":
            status_calls += 1
            snapshot = execution("task-1")
            if status_calls == 1:
                snapshot["status"] = "running"
                snapshot["executionProjection"]["occurrences"] = []
            return httpx.Response(200, json=snapshot)
        if request.url.path == "/task/task-1/board":
            return httpx.Response(200, json=task_board(execution("task-1")))
        if request.url.path == "/task/task-1/conversation/session/session-root":
            return httpx.Response(
                200,
                json={"liveEpoch": 1, "lastLiveSequence": 5, "transcript": []},
            )
        raise AssertionError(f"unexpected request: {request.method} {request.url}")

    config = AdapterConfig.resolve(
        base_url="http://opencorvus.test",
        project_dir="D:/bench",
        model="openai/model-a",
        prompt_profile="base",
        poll_seconds=0.001,
        timeout_seconds=1,
    )
    async with OpenCorvusClient(config, transport=httpx.MockTransport(handler)) as client:
        result = await client.run_task(
            request="solve this",
            request_id="inspect:sample-uuid",
            title="Inspect sample sample-1",
            sample_id="sample-1",
            sample_uuid="sample-uuid",
            epoch=1,
        )

    read_timeout = seen_create.pop("read_timeout")
    assert isinstance(read_timeout, float)
    assert 0 < read_timeout <= config.timeout_seconds
    assert read_timeout == pytest.approx(config.timeout_seconds, abs=0.1)
    assert seen_create == {
        "query": {"directory": "D:/bench", "init-git": "false"},
        "body": {
            "request": "solve this",
            "requestID": "inspect:sample-uuid",
            "source": "inspect-ai",
            "productPillar": "code",
            "title": "Inspect sample sample-1",
            "metadata": {
                "inspect": {
                    "sample_id": "sample-1",
                    "sample_uuid": "sample-uuid",
                    "epoch": 1,
                }
            },
            "model": "openai/model-a",
            "promptProfile": "base",
        },
        "request_id": "inspect:sample-uuid",
    }
    assert status_calls == 2
    assert result.outcome == "answered"
    assert result.completion == "accepted answer"
    assert result.completion_message_id == "message-final"
    assert result.execution_event_id == "event-final"
    assert result.metadata()["artifacts"] == [
        {"kind": "requirement_set", "artifact_id": "artifact-1", "catalog_revision": 3}
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("condition", "outcome", "evidence"),
    [
        ("stop", "cancelled", "stop-current"),
        ("error", "infrastructure_failure", "execution_error"),
        ("aborted", "infrastructure_failure", "execution_aborted"),
        ("incident", "infrastructure_failure", "task_infrastructure_incident"),
        ("dispatch", "infrastructure_failure", "dispatch_infrastructure_failure"),
    ],
)
async def test_inactive_evidence_classification(
    condition: str, outcome: str, evidence: str
) -> None:
    snapshot = execution("task-1", condition if condition in {"error", "aborted"} else "completed")
    board = task_board(snapshot)
    if condition == "stop":
        snapshot["executionProjection"]["stopBoundaries"].append(
            {"eventID": "stop-current", "settledAt": 12}
        )
    if condition == "incident":
        board["processIncidents"].append({"source": "infrastructure"})
    if condition == "dispatch":
        board["artifacts"][0].update(
            kind="dispatch_settlement", payload={"outcome": {"kind": "infrastructure_failure"}}
        )

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "/task": {"task_id": "task-1", "project_id": "project-1", "directory": "D:/bench"},
                "/task/task-1/status": snapshot,
                "/task/task-1/board": board,
            }[request.url.path],
        )

    config = AdapterConfig.resolve(prompt_profile="base", project_dir="D:/bench")
    async with OpenCorvusClient(config, transport=httpx.MockTransport(handler)) as client:
        result = await client.run_task(
            request="solve",
            request_id="request",
            title="title",
            sample_id="sample",
            sample_uuid="uuid",
            epoch=1,
        )
    assert result.outcome == outcome
    assert (result.stop_event_id or result.failure_reason) == evidence


@pytest.mark.asyncio
async def test_inactive_without_execution_cannot_establish_a_reply() -> None:
    snapshot = execution("task-1")
    snapshot["executionProjection"].update(occurrences=[], stopBoundaries=[])

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=task_board(snapshot))

    config = AdapterConfig.resolve(prompt_profile="base", project_dir="D:/bench")
    async with OpenCorvusClient(config, transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(OpenCorvusProtocolError, match="lacks an Orchestrator execution"):
            await client._result("task-1", "project-1", "D:/bench", "request", snapshot)


@pytest.mark.asyncio
async def test_task_creation_deadline_returns_typed_api_observation_failure() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        assert request.url.path == "/task"
        await asyncio.sleep(1)
        return httpx.Response(
            202,
            json={
                "task_id": "task-too-late",
                "project_id": "project-too-late",
                "directory": "D:/bench",
            },
        )

    config = AdapterConfig.resolve(
        base_url="http://opencorvus.test",
        prompt_profile="base",
        project_dir="D:/bench",
        timeout_seconds=0.01,
        poll_seconds=0.001,
    )
    async with OpenCorvusClient(config, transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(OpenCorvusAPIError) as raised:
            await client.run_task(
                request="create within the observation budget",
                request_id="inspect:create-timeout",
                title="Inspect creation timeout sample",
                sample_id="create-timeout",
                sample_uuid="create-timeout",
                epoch=1,
            )

    assert raised.value.method == "POST"
    assert raised.value.path == "/task"
    assert raised.value.status_code is None
    assert raised.value.request_id == "inspect:create-timeout"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("hanging_stage", "expected_last_status"),
    [("status", "unobserved"), ("terminal_projection", "inactive")],
)
async def test_task_observation_deadline_returns_typed_timeout(
    hanging_stage: str, expected_last_status: str
) -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/task":
            return httpx.Response(
                202,
                json={
                    "task_id": "task-timeout",
                    "project_id": "project-timeout",
                    "directory": "D:/bench",
                },
            )
        if request.method == "GET" and request.url.path == "/task/task-timeout/status":
            if hanging_stage == "status":
                await asyncio.sleep(1)
            return httpx.Response(200, json=execution("task-timeout"))
        if request.url.path == "/task/task-timeout/board":
            await asyncio.sleep(1)
            raise AssertionError("deadline should cancel the terminal projection request")
        raise AssertionError(f"unexpected request: {request.method} {request.url}")

    config = AdapterConfig.resolve(
        base_url="http://opencorvus.test",
        prompt_profile="base",
        project_dir="D:/bench",
        poll_seconds=0.001,
        timeout_seconds=0.01,
    )
    async with OpenCorvusClient(config, transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(OpenCorvusTaskTimeout) as raised:
            await client.run_task(
                request="wait forever",
                request_id="inspect:timeout-sample",
                title="Inspect timeout sample",
                sample_id="timeout-sample",
                sample_uuid="timeout-sample",
                epoch=1,
            )

    assert raised.value.task_id == "task-timeout"
    assert raised.value.timeout_seconds == 0.01
    assert raised.value.last_status == expected_last_status
    assert client.accepted_task == {
        "task_id": "task-timeout",
        "project_id": "project-timeout",
        "directory": "D:/bench",
        "request_id": "inspect:timeout-sample",
    }
