from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from opencorvus_inspect.adapter import (
    AdapterConfig,
    MissionResult,
    OpenCorvusClient,
    OpenCorvusMissionTimeout,
    OpenCorvusProtocolError,
)


@pytest.mark.asyncio
async def test_real_mission_endpoint_waits_past_first_child_completion() -> None:
    mission_reads = 0
    first_pages = 0
    activities = 0
    wake: dict[str, Any] = {}
    ingress: list[str] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal mission_reads, activities, first_pages
        if request.method == "POST" and request.url.path == "/project/current/init-git":
            ingress.append("project.initGit")
            assert request.url.params["directory"] == "D:/bench"
            return httpx.Response(200, json={"created": True, "project": {"worktree": "D:/bench"}})
        if request.method == "POST" and request.url.path == "/mission/wake":
            ingress.append("mission.wake")
            wake.update(json.loads(request.content))
            return httpx.Response(200, json={"missionID": "mission-1", "sessionID": "session-1"})
        if request.method == "GET" and request.url.path in {"/mission", "/mission/"}:
            assert request.url.params["directory"] == "D:/bench"
            assert request.url.params["limit"] == "100"
            if "cursorUpdated" not in request.url.params:
                first_pages += 1
                return httpx.Response(
                    200,
                    json=[
                        {"missionID": f"other-{i}", "sessionID": f"s-{i}", "updated": 500}
                        for i in range(199, 99, -1)
                    ],
                )
            assert request.url.params["cursorUpdated"] == "500"
            assert request.url.params["cursorSessionID"] == "s-100"
            mission_reads += 1
            return httpx.Response(
                200,
                json=[
                    {
                        "missionID": "mission-1",
                        "sessionID": "session-1",
                        "directory": "D:/bench",
                        "boardLane": "review" if mission_reads < 3 else "completed",
                        "interruptible": mission_reads < 3,
                        "tasks": [
                            {
                                "id": "task-1",
                                "source": "mission",
                                "activityStatus": "running" if mission_reads < 2 else "inactive",
                                "cancellationStatus": "none",
                            }
                        ],
                        "outcome": (
                            None
                            if mission_reads < 3
                            else {
                                "kind": "accepted",
                                "messageID": "message-accepted",
                                "summary": "Mission accepted result",
                            }
                        ),
                    }
                ],
            )
        if request.method == "GET" and request.url.path == "/mission/mission-1/activity-cursor":
            activities += 1
            return httpx.Response(
                200,
                json={
                    "mission_id": "mission-1",
                    "session_id": "session-1",
                    "activity_sha256": f"activity-{activities}",
                },
            )
        if request.method == "GET" and request.url.path == "/task/task-1":
            return httpx.Response(
                200,
                json={"packageRevisionBinding": {"manifest_id": "builtin/automationbench@1"}},
            )
        raise AssertionError(f"unexpected request: {request.method} {request.url}")

    config = AdapterConfig.resolve(
        base_url="http://opencorvus.test",
        project_dir="D:/bench",
        model="openai/gpt-5.6-luna",
        prompt_profile="automationbench",
        product_pillar="work",
        init_git=True,
        timeout_seconds=1,
        poll_seconds=0.001,
    )
    async with OpenCorvusClient(config, transport=httpx.MockTransport(handler)) as client:
        result = await client.run_mission(
            request="Complete the original case",
            request_id="trial-mission-1",
            title="Case",
            sample_id="sample-1",
            sample_uuid="uuid-1",
            epoch=1,
        )
    assert isinstance(result, MissionResult)
    assert ingress == ["project.initGit", "mission.wake"]
    assert first_pages == mission_reads == 3
    assert activities == 2
    assert result.metadata() == {
        "schema_version": 1,
        "entrypoint": "mission",
        "mission_id": "mission-1",
        "mission_session_id": "session-1",
        "task_id": "task-1",
        "request_id": "trial-mission-1",
        "mission_outcome_kind": "accepted",
        "mission_completion_message_id": "message-accepted",
        "mission_blockage_message_id": None,
        "package_revision_binding": {"manifest_id": "builtin/automationbench@1"},
    }
    assert wake == {
        "requestID": "trial-mission-1",
        "productPillar": "work",
        "text": (
            "Complete the original case\n\n"
            "Use the held Expert Squad for one initial business Task. Inspect its result against "
            "this original request; if it is incomplete, use the existing Mission acceptance "
            "and same-Task repair flow. Report only the actually accepted outcome."
        ),
        "model": "openai/gpt-5.6-luna",
        "expertSquadIDs": ["automationbench"],
    }


@pytest.mark.asyncio
async def test_blocked_mission_returns_the_real_terminal_receipt_and_failed_child() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/mission/wake":
            return httpx.Response(
                200, json={"missionID": "mission-blocked", "sessionID": "session-blocked"}
            )
        if request.method == "GET" and request.url.path in {"/mission", "/mission/"}:
            return httpx.Response(
                200,
                json=[
                    {
                        "missionID": "mission-blocked",
                        "sessionID": "session-blocked",
                        "directory": "D:/bench",
                        "boardLane": "attention",
                        "interruptible": False,
                        "tasks": [
                            {
                                "id": "task-blocked",
                                "source": "mission",
                                "activityStatus": "inactive",
                                "cancellationStatus": "none",
                            }
                        ],
                        "outcome": {
                            "kind": "blocked",
                            "messageID": "message-blocked",
                            "summary": (
                                "The authorized portal handoff is complete; "
                                "direct submission remains external."
                            ),
                            "unresolvedCriteria": ["Direct portal submission"],
                        },
                    }
                ],
            )
        if request.method == "GET" and request.url.path == "/task/task-blocked":
            return httpx.Response(
                200,
                json={"packageRevisionBinding": {"manifest_id": "builtin/automationbench@1"}},
            )
        raise AssertionError(f"unexpected request: {request.method} {request.url}")

    config = AdapterConfig.resolve(
        base_url="http://opencorvus.test",
        project_dir="D:/bench",
        model="openai/gpt-5.6-luna",
        prompt_profile="automationbench",
    )
    async with OpenCorvusClient(config, transport=httpx.MockTransport(handler)) as client:
        result = await client.run_mission(
            request="Complete the original case",
            request_id="trial-mission-blocked",
            title="Case",
            sample_id="sample-blocked",
            sample_uuid="uuid-blocked",
            epoch=1,
        )
    assert result.metadata() == {
        "schema_version": 1,
        "entrypoint": "mission",
        "mission_id": "mission-blocked",
        "mission_session_id": "session-blocked",
        "task_id": "task-blocked",
        "request_id": "trial-mission-blocked",
        "mission_outcome_kind": "blocked",
        "mission_completion_message_id": None,
        "mission_blockage_message_id": "message-blocked",
        "package_revision_binding": {"manifest_id": "builtin/automationbench@1"},
    }


@pytest.mark.asyncio
async def test_mission_completion_with_two_business_tasks_is_a_protocol_error() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            return httpx.Response(200, json={"missionID": "mission-2", "sessionID": "session-2"})
        return httpx.Response(
            200,
            json=[
                {
                    "missionID": "mission-2",
                    "sessionID": "session-2",
                    "directory": "D:/bench",
                    "boardLane": "completed",
                    "interruptible": False,
                    "tasks": [
                        {
                            "id": "task-1",
                            "source": "mission",
                            "activityStatus": "inactive",
                            "cancellationStatus": "none",
                        },
                        {
                            "id": "task-2",
                            "source": "mission",
                            "activityStatus": "inactive",
                            "cancellationStatus": "none",
                        },
                    ],
                    "outcome": {
                        "kind": "accepted",
                        "messageID": "message-2",
                        "summary": "Two Tasks",
                    },
                }
            ],
        )

    config = AdapterConfig.resolve(
        base_url="http://opencorvus.test",
        project_dir="D:/bench",
        model="openai/gpt-5.6-luna",
        prompt_profile="automationbench",
    )
    async with OpenCorvusClient(config, transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(OpenCorvusProtocolError, match="observed 2"):
            await client.run_mission(
                request="Complete the case",
                request_id="trial-mission-2",
                title="Case",
                sample_id="sample-2",
                sample_uuid="uuid-2",
                epoch=1,
            )


@pytest.mark.asyncio
async def test_stalled_mission_retains_the_exact_accepted_identity() -> None:
    abort: dict[str, Any] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/mission/wake":
            return httpx.Response(200, json={"missionID": "mission-3", "sessionID": "session-3"})
        if request.method == "POST" and request.url.path == "/mission/mission-3/abort":
            abort.update(json.loads(request.content))
            abort["request_id"] = request.headers["x-opencorvus-request-id"]
            return httpx.Response(200, json=True)
        if request.url.path in {"/mission", "/mission/"}:
            return httpx.Response(
                200,
                json=[
                    {
                        "missionID": "mission-3",
                        "sessionID": "session-3",
                        "directory": "D:/bench",
                        "boardLane": "review",
                        "interruptible": False,
                        "tasks": [],
                        "outcome": None,
                    }
                ],
            )
        return httpx.Response(
            200,
            json={
                "mission_id": "mission-3",
                "session_id": "session-3",
                "activity_sha256": "constant-activity",
            },
        )

    config = AdapterConfig.resolve(
        base_url="http://opencorvus.test",
        project_dir="D:/bench",
        model="openai/gpt-5.6-luna",
        prompt_profile="automationbench",
        timeout_seconds=0.02,
        poll_seconds=0.002,
    )
    async with OpenCorvusClient(config, transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(OpenCorvusMissionTimeout) as failure:
            await client.run_mission(
                request="Complete the case",
                request_id="trial-mission-3",
                title="Case",
                sample_id="sample-3",
                sample_uuid="uuid-3",
                epoch=1,
            )
        assert client.accepted_task == {
            "mission_id": "mission-3",
            "session_id": "session-3",
            "request_id": "trial-mission-3",
            "cleanup": "mission_abort_accepted",
        }
    assert failure.value.mission_id == "mission-3"
    assert failure.value.last_lane == "review"
    assert abort == {
        "surface": "api",
        "reason": "Inspect Mission observation ended before accepted completion",
        "request_id": "trial-mission-3:observation-cleanup",
    }


@pytest.mark.asyncio
async def test_mission_waits_for_child_task_physical_quiescence_after_outcome() -> None:
    reads = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal reads
        if request.method == "POST" and request.url.path == "/mission/wake":
            return httpx.Response(200, json={"missionID": "mission-q", "sessionID": "session-q"})
        if request.method == "GET" and request.url.path in {"/mission", "/mission/"}:
            reads += 1
            return httpx.Response(
                200,
                json=[
                    {
                        "missionID": "mission-q",
                        "sessionID": "session-q",
                        "directory": "D:/bench",
                        "boardLane": "completed",
                        "interruptible": False,
                        "tasks": [
                            {
                                "id": "task-q",
                                "source": "mission",
                                "activityStatus": "running" if reads == 1 else "inactive",
                                "cancellationStatus": "cancelling" if reads == 2 else "none",
                            }
                        ],
                        "outcome": {
                            "kind": "accepted",
                            "messageID": "message-q",
                            "summary": "Settled after child quiescence",
                        },
                    }
                ],
            )
        if request.method == "GET" and request.url.path == "/mission/mission-q/activity-cursor":
            return httpx.Response(
                200,
                json={
                    "mission_id": "mission-q",
                    "session_id": "session-q",
                    "activity_sha256": f"cursor-{reads}",
                },
            )
        if request.method == "GET" and request.url.path == "/task/task-q":
            return httpx.Response(
                200,
                json={"packageRevisionBinding": {"manifest_id": "builtin/automationbench@1"}},
            )
        raise AssertionError(f"unexpected request: {request.method} {request.url}")

    config = AdapterConfig.resolve(
        base_url="http://opencorvus.test",
        project_dir="D:/bench",
        model="openai/gpt-6.2-sol",
        prompt_profile="automationbench",
        timeout_seconds=1,
        poll_seconds=0.001,
    )
    async with OpenCorvusClient(config, transport=httpx.MockTransport(handler)) as client:
        result = await client.run_mission(
            request="Complete case",
            request_id="trial-mission-q",
            title="Case",
            sample_id="sample-q",
            sample_uuid="uuid-q",
            epoch=1,
        )
    assert reads == 3
    assert result.task_id == "task-q"
    assert result.completion == "Settled after child quiescence"


@pytest.mark.asyncio
@pytest.mark.parametrize("stalled", [False, True])
async def test_mission_scan_reports_exhaustion_or_stalled_cursor(stalled: bool) -> None:
    cursors = []

    async def handler(request: httpx.Request) -> httpx.Response:
        cursors.append(request.url.params.get("cursorSessionID"))
        page = [
            {"missionID": f"other-{i}", "sessionID": f"s-{i}", "updated": 123}
            for i in range(199, 99, -1)
        ]
        return httpx.Response(200, json=page if stalled or len(cursors) == 1 else [])

    config = AdapterConfig.resolve(
        prompt_profile="automationbench",
        base_url="http://opencorvus.test",
        project_dir="D:/bench",
    )
    async with OpenCorvusClient(config, transport=httpx.MockTransport(handler)) as client:
        message = "cursor did not advance" if stalled else "current Mission missing; found 0"
        with pytest.raises(OpenCorvusProtocolError, match=message):
            await client._find_mission("missing")
    assert cursors == [None, "s-100"]
