"""Thin asynchronous client for the public OpenCorvus Task lifecycle."""

from __future__ import annotations

import asyncio
import math
import os
import time
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from functools import partial
from pathlib import Path
from typing import Any, Literal, TypeVar, cast
from urllib.parse import quote, urlsplit

import httpx

TASK_SCHEMA_VERSION = 2
ProductPillar = Literal["code", "work"]
EntryPoint = Literal["task", "mission"]
T = TypeVar("T")


class OpenCorvusAdapterError(RuntimeError):
    """Base class for adapter failures."""


class OpenCorvusAPIError(OpenCorvusAdapterError):
    """The OpenCorvus HTTP API rejected or failed a request."""

    def __init__(
        self,
        *,
        method: str,
        path: str,
        status_code: int | None,
        request_id: str | None,
    ) -> None:
        status = str(status_code) if status_code is not None else "unavailable"
        correlation = f"; request_id={request_id}" if request_id else ""
        super().__init__(f"OpenCorvus {method} {path} failed with status {status}{correlation}")
        self.method = method
        self.path = path
        self.status_code = status_code
        self.request_id = request_id


class OpenCorvusProtocolError(OpenCorvusAdapterError):
    """A successful API response did not satisfy the public Task contract."""


class OpenCorvusTaskTimeout(OpenCorvusAdapterError):
    """No observable Task progress occurred within the inactivity window."""

    def __init__(self, task_id: str, timeout_seconds: float, last_status: str) -> None:
        super().__init__(
            f"OpenCorvus Task {task_id} observation stalled for "
            f"{timeout_seconds:g}s; last status={last_status}"
        )
        self.task_id = task_id
        self.timeout_seconds = timeout_seconds
        self.last_status = last_status


class OpenCorvusMissionTimeout(OpenCorvusAdapterError):
    """No observable Mission-tree progress occurred within the inactivity window."""

    def __init__(self, mission_id: str, timeout_seconds: float, last_lane: str) -> None:
        super().__init__(
            f"OpenCorvus Mission {mission_id} observation stalled for "
            f"{timeout_seconds:g}s; last board lane={last_lane}"
        )
        self.mission_id = mission_id
        self.timeout_seconds = timeout_seconds
        self.last_lane = last_lane


def _environment(name: str) -> str | None:
    value = os.environ.get(name)
    return value.strip() if value and value.strip() else None


def _positive_float(value: float | str | None, *, name: str, default: float) -> float:
    resolved = default if value is None else float(value)
    if not math.isfinite(resolved) or resolved <= 0:
        raise ValueError(f"{name} must be finite and greater than zero")
    return resolved


def _boolean(value: bool | str | None, *, name: str, default: bool) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    normalized = value.strip().lower()
    if normalized == "true":
        return True
    if normalized == "false":
        return False
    raise ValueError(f"{name} must be true or false")


@dataclass(frozen=True, slots=True)
class AdapterConfig:
    """Resolved operator configuration for one solver instance."""

    base_url: str
    project_dir: str
    model: str | None
    prompt_profile: str
    product_pillar: ProductPillar
    timeout_seconds: float
    poll_seconds: float
    init_git: bool

    def __post_init__(self) -> None:
        if self.poll_seconds >= self.timeout_seconds:
            raise ValueError("poll_seconds must be less than timeout_seconds")

    @classmethod
    def resolve(
        cls,
        *,
        base_url: str | None = None,
        project_dir: str | None = None,
        model: str | None = None,
        prompt_profile: str | None = None,
        product_pillar: str | None = None,
        timeout_seconds: float | str | None = None,
        poll_seconds: float | str | None = None,
        init_git: bool | str | None = None,
    ) -> AdapterConfig:
        resolved_url = (
            base_url or _environment("OPENCORVUS_INSPECT_BASE_URL") or "http://127.0.0.1:7878"
        ).rstrip("/")
        parsed_url = urlsplit(resolved_url)
        if parsed_url.scheme not in {"http", "https"} or not parsed_url.netloc:
            raise ValueError("base_url must be an absolute HTTP(S) URL")
        if parsed_url.username or parsed_url.password or parsed_url.query or parsed_url.fragment:
            raise ValueError("base_url must not contain credentials, query parameters or fragments")

        resolved_dir = (project_dir or _environment("OPENCORVUS_INSPECT_PROJECT_DIR") or "").strip()
        if not resolved_dir:
            raise ValueError(
                "project_dir or OPENCORVUS_INSPECT_PROJECT_DIR must identify the benchmark project"
            )

        resolved_model = (model or _environment("OPENCORVUS_INSPECT_MODEL") or "").strip() or None
        if resolved_model and (resolved_model.startswith("/") or "/" not in resolved_model):
            raise ValueError("model must use provider/model form")

        profile = (
            prompt_profile
            if prompt_profile is not None
            else _environment("OPENCORVUS_INSPECT_PROMPT_PROFILE")
        )
        if not isinstance(profile, str) or not profile.strip():
            raise ValueError(
                "prompt_profile or OPENCORVUS_INSPECT_PROMPT_PROFILE must identify an Expert Squad"
            )
        resolved_pillar = (
            product_pillar or _environment("OPENCORVUS_INSPECT_PRODUCT_PILLAR") or "code"
        ).strip()
        if resolved_pillar not in {"code", "work"}:
            raise ValueError("product_pillar must be code or work")

        return cls(
            base_url=resolved_url,
            project_dir=resolved_dir,
            model=resolved_model,
            prompt_profile=profile.strip(),
            product_pillar=cast(ProductPillar, resolved_pillar),
            timeout_seconds=_positive_float(
                timeout_seconds
                if timeout_seconds is not None
                else _environment("OPENCORVUS_INSPECT_TIMEOUT_SECONDS"),
                name="timeout_seconds",
                default=1800,
            ),
            poll_seconds=_positive_float(
                poll_seconds
                if poll_seconds is not None
                else _environment("OPENCORVUS_INSPECT_POLL_SECONDS"),
                name="poll_seconds",
                default=2,
            ),
            init_git=_boolean(
                init_git if init_git is not None else _environment("OPENCORVUS_INSPECT_INIT_GIT"),
                name="init_git",
                default=False,
            ),
        )


def _mapping(value: object, *, label: str) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        raise OpenCorvusProtocolError(f"OpenCorvus response field {label} must be an object")
    return cast(Mapping[str, Any], value)


def _required_string(value: object, *, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise OpenCorvusProtocolError(
            f"OpenCorvus response field {label} must be a non-empty string"
        )
    return value


def _directory_key(value: str) -> str:
    """Compare public and stored project paths without changing their identities."""
    return os.path.normcase(os.path.normpath(value))


def _rows(value: object, label: str) -> list[Mapping[str, Any]]:
    if not isinstance(value, list):
        raise OpenCorvusProtocolError(f"{label} must be an array")
    return [_mapping(item, label=label) for item in value]


def _positive_int(value: object, label: str) -> int:
    if type(value) is not int or value <= 0:
        raise OpenCorvusProtocolError(f"{label} must be a positive integer")
    return value


def _execution(snapshot: Mapping[str, Any], task_id: str) -> Mapping[str, Any]:
    topology = _mapping(snapshot.get("sessionInvocationTopology"), label="topology")
    projection = _mapping(snapshot.get("executionProjection"), label="executionProjection")
    if topology.get("taskID") != task_id or projection.get("taskID") != task_id:
        raise OpenCorvusProtocolError("Task execution identity disagrees")
    _rows(projection.get("occurrences"), "execution occurrences")
    _rows(projection.get("stopBoundaries"), "stop boundaries")
    return projection


def _artifact_facts(
    board: Mapping[str, Any], task_id: str
) -> tuple[tuple[dict[str, Any], ...], str | None]:
    facts = []
    failure = None
    for artifact in _rows(board.get("artifacts"), "board.artifacts"):
        locator = _mapping(artifact.get("locator"), label="artifact.locator")
        artifact_id = _required_string(artifact.get("id"), label="artifact.id")
        if (
            artifact.get("taskID") != task_id
            or locator.get("source") != "engine_artifact"
            or locator.get("artifact_id") != artifact_id
        ):
            raise OpenCorvusProtocolError("Artifact locator identity disagrees")
        kind = _required_string(artifact.get("kind"), label="artifact.kind")
        facts.append(
            {
                "kind": kind,
                "artifact_id": artifact_id,
                "catalog_revision": _positive_int(
                    locator.get("catalog_revision"), "catalog revision"
                ),
            }
        )
        if kind == "task-infrastructure-error":
            failure = kind
        if kind == "dispatch_settlement":
            payload = _mapping(artifact.get("payload"), label="dispatch settlement")
            outcome = _mapping(payload.get("outcome"), label="dispatch outcome")
            if outcome.get("kind") == "infrastructure_failure":
                failure = "dispatch_infrastructure_failure"
    return tuple(facts), failure


@dataclass(frozen=True, slots=True)
class TaskResult:
    """A quiescent Task observation with evidence independent of business quality."""

    task_id: str
    project_id: str
    directory: str
    request_id: str
    package_revision_binding: Mapping[str, Any]
    artifacts: tuple[dict[str, Any], ...]
    outcome: Literal["answered", "cancelled", "infrastructure_failure"]
    status: Literal["inactive"] = field(default="inactive", init=False)
    session_id: str | None = None
    input_message_id: str | None = None
    execution_event_id: str | None = None
    stop_event_id: str | None = None
    failure_reason: str | None = None
    completion: str = ""
    completion_message_id: str | None = None

    def metadata(self) -> dict[str, Any]:
        return {
            "schema_version": TASK_SCHEMA_VERSION,
            "entrypoint": "task",
            "task_id": self.task_id,
            "project_id": self.project_id,
            "directory": self.directory,
            "request_id": self.request_id,
            "status": self.status,
            "outcome": self.outcome,
            "session_id": self.session_id,
            "input_message_id": self.input_message_id,
            "execution_event_id": self.execution_event_id,
            "stop_event_id": self.stop_event_id,
            "failure_reason": self.failure_reason,
            "completion_message_id": self.completion_message_id,
            "artifacts": list(self.artifacts),
            "package_revision_binding": dict(self.package_revision_binding),
        }


def _current_turns(
    projection: Mapping[str, Any],
) -> tuple[list[Mapping[str, Any]], Mapping[str, Any] | None]:
    """A settled stop covers prior work only, including unfinished retained turns."""
    stops = projection["stopBoundaries"]
    boundary = max(
        stops, key=lambda row: _positive_int(row.get("settledAt"), "settledAt"), default=None
    )
    cutoff = boundary["settledAt"] if boundary else 0
    turns = []
    for turn in projection["occurrences"]:
        events = _rows(turn.get("events"), "occurrence.events")
        started = turn.get("preparedAt") or (events[0].get("emittedAt") if events else None)
        if _positive_int(started, "occurrence start") <= cutoff:
            continue
        _required_string(turn.get("kind"), label="occurrence.kind")
        if events:
            latest = _mapping(turn.get("latest"), label="occurrence.latest")
            if events[-1] != latest:
                raise OpenCorvusProtocolError("Execution event history disagrees with latest")
            _positive_int(latest.get("sequence"), "execution sequence")
            _mapping(latest.get("status"), label="execution status")
        elif turn.get("latest") is not None:
            raise OpenCorvusProtocolError("Execution event history is missing")
        turns.append(turn)
    return turns, boundary


def _settlement(
    projection: Mapping[str, Any],
) -> tuple[Mapping[str, Any] | None, str | None, str | None]:
    turns, boundary = _current_turns(projection)
    if boundary and not turns:
        return None, _required_string(boundary.get("eventID"), label="stop event"), None

    orchestrator = max(
        (turn for turn in turns if turn.get("kind") == "orchestrator"),
        key=lambda turn: turn["latest"]["sequence"],
        default=None,
    )
    for turn in turns:
        status = turn["latest"]["status"]
        if turn["kind"] == "orchestrator" and status.get("type") == "idle":
            continue
        if status.get("type") != "terminal":
            raise OpenCorvusProtocolError("Inactive Task has an unsettled execution")
        reason = status.get("reason")
        if reason in {"error", "aborted"}:
            return turn, None, f"execution_{reason}"
        if reason not in {"completed", "coordinated"}:
            raise OpenCorvusProtocolError("Unknown execution settlement")
    if orchestrator and orchestrator["latest"]["status"].get("reason") != "completed":
        return orchestrator, None, "missing_final_turn"
    return orchestrator, None, None


def extract_completion(
    messages: list[Mapping[str, Any]], *, session_id: str, input_id: str
) -> tuple[str, str]:
    """Resolve the latest real Orchestrator reply, never an earlier successful attempt."""
    replies = []
    for message in messages:
        info = _mapping(message.get("info"), label="message.info")
        if info.get("sessionID") != session_id:
            raise OpenCorvusProtocolError("Assistant Session identity disagrees")
        if info.get("role") == "assistant" and not info.get("summary"):
            timing = _mapping(info.get("time"), label="assistant.time")
            _positive_int(timing.get("created"), "assistant.time.created")
            _required_string(info.get("id"), label="assistant.id")
            replies.append(message)
    if not replies:
        raise OpenCorvusProtocolError("Missing Orchestrator reply")
    reply = max(replies, key=lambda row: (row["info"]["time"]["created"], row["info"]["id"]))
    info = reply["info"]
    message_id = info["id"]
    accepted = info.get("acceptedInputMessageIDs", [info.get("parentID")])
    if (
        not isinstance(accepted, list)
        or input_id not in accepted
        or accepted[-1] != info.get("parentID")
        or info.get("agent") != "orchestrator"
    ):
        raise OpenCorvusProtocolError("Orchestrator reply does not match the execution input")
    finish = _required_string(info.get("finish"), label="assistant.finish")
    if (
        not info["time"].get("completed")
        or info.get("error") is not None
        or "tool" in finish
        or finish in {"error", "length", "content-filter"}
    ):
        raise OpenCorvusProtocolError("Orchestrator reply is not a healthy final message")
    texts = []
    for part in _rows(reply.get("parts"), "assistant.parts"):
        if part.get("type") != "text" or part.get("ignored") or part.get("synthetic"):
            continue
        if part.get("sessionID") != session_id or part.get("messageID") != message_id:
            raise OpenCorvusProtocolError("Assistant text Part identity disagrees")
        if isinstance(part.get("text"), str):
            texts.append(part["text"])
    return _required_string("\n".join(texts).strip(), label="final assistant text"), message_id


@dataclass(frozen=True, slots=True)
class MissionResult:
    """Exact public Mission business outcome with its one Mission-owned Task."""

    mission_id: str
    session_id: str
    task_id: str
    request_id: str
    completion: str
    outcome_kind: str
    outcome_message_id: str
    package_revision_binding: Mapping[str, Any]

    def metadata(self) -> dict[str, Any]:
        return {
            "schema_version": 1,
            "entrypoint": "mission",
            "mission_id": self.mission_id,
            "mission_session_id": self.session_id,
            "task_id": self.task_id,
            "request_id": self.request_id,
            "mission_outcome_kind": self.outcome_kind,
            "mission_completion_message_id": (
                self.outcome_message_id if self.outcome_kind == "accepted" else None
            ),
            "mission_blockage_message_id": (
                self.outcome_message_id if self.outcome_kind == "blocked" else None
            ),
            "package_revision_binding": dict(self.package_revision_binding),
        }


class OpenCorvusClient:
    """Call OpenCorvus through its public project-scoped Task API."""

    def __init__(
        self,
        config: AdapterConfig,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.config = config
        self.accepted_task: dict[str, str] | None = None
        password = _environment("OPENCORVUS_SERVER_PASSWORD")
        username = _environment("OPENCORVUS_SERVER_USERNAME") or "opencorvus"
        auth = httpx.BasicAuth(username, password) if password else None
        self._client = httpx.AsyncClient(
            base_url=config.base_url,
            auth=auth,
            transport=transport,
            trust_env=urlsplit(config.base_url).hostname not in {"127.0.0.1", "localhost", "::1"},
            timeout=httpx.Timeout(30, connect=10),
        )

    async def __aenter__(self) -> OpenCorvusClient:
        return self

    async def __aexit__(self, *_error: object) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        await self._client.aclose()

    async def _request_payload(
        self,
        method: str,
        path: str,
        *,
        params: Mapping[str, str] | None = None,
        json: Mapping[str, Any] | None = None,
        request_id: str | None = None,
        timeout_seconds: float | None = None,
    ) -> object:
        headers = {"x-opencorvus-request-id": request_id} if request_id else None
        request_timeout = (
            self._client.timeout
            if timeout_seconds is None
            else httpx.Timeout(timeout_seconds, connect=min(10, timeout_seconds))
        )
        try:
            response = await self._client.request(
                method,
                path,
                params=params,
                json=json,
                headers=headers,
                timeout=request_timeout,
            )
        except httpx.HTTPError as error:
            raise OpenCorvusAPIError(
                method=method,
                path=path,
                status_code=None,
                request_id=request_id,
            ) from error
        response_request_id = response.headers.get("x-opencorvus-request-id") or request_id
        if not response.is_success:
            raise OpenCorvusAPIError(
                method=method,
                path=path,
                status_code=response.status_code,
                request_id=response_request_id,
            )
        try:
            payload = response.json()
        except ValueError as error:
            raise OpenCorvusProtocolError(
                f"OpenCorvus {method} {path} returned non-JSON success response"
            ) from error
        return payload

    async def _request_json(
        self,
        method: str,
        path: str,
        *,
        params: Mapping[str, str] | None = None,
        json: Mapping[str, Any] | None = None,
        request_id: str | None = None,
        timeout_seconds: float | None = None,
    ) -> Mapping[str, Any]:
        payload = await self._request_payload(
            method,
            path,
            params=params,
            json=json,
            request_id=request_id,
            timeout_seconds=timeout_seconds,
        )
        return _mapping(payload, label=f"{method} {path} response")

    async def _request_list(
        self, method: str, path: str, *, params: Mapping[str, str] | None = None
    ) -> list[Mapping[str, Any]]:
        payload = await self._request_payload(method, path, params=params)
        if not isinstance(payload, list):
            raise OpenCorvusProtocolError(f"OpenCorvus {method} {path} must return an array")
        return [_mapping(item, label=f"{method} {path} item") for item in payload]

    def _project_params(self) -> dict[str, str]:
        return {"directory": self.config.project_dir}

    async def create_task(
        self,
        *,
        request: str,
        request_id: str,
        title: str,
        sample_id: str,
        sample_uuid: str,
        epoch: int,
        deadline: float | None = None,
    ) -> Mapping[str, Any]:
        remaining = self.config.timeout_seconds if deadline is None else deadline - time.monotonic()
        if remaining <= 0:
            raise OpenCorvusAPIError(
                method="POST",
                path="/task",
                status_code=None,
                request_id=request_id,
            )
        body: dict[str, Any] = {
            "request": request,
            "requestID": request_id,
            "source": "inspect-ai",
            "productPillar": self.config.product_pillar,
            "promptProfile": self.config.prompt_profile,
            "title": title,
            "metadata": {
                "inspect": {
                    "sample_id": sample_id,
                    "sample_uuid": sample_uuid,
                    "epoch": epoch,
                }
            },
        }
        if self.config.model:
            body["model"] = self.config.model
        try:
            return await asyncio.wait_for(
                self._request_json(
                    "POST",
                    "/task",
                    params={
                        "directory": self.config.project_dir,
                        "init-git": "true" if self.config.init_git else "false",
                    },
                    json=body,
                    request_id=request_id,
                    timeout_seconds=remaining,
                ),
                timeout=remaining,
            )
        except asyncio.TimeoutError as error:
            raise OpenCorvusAPIError(
                method="POST",
                path="/task",
                status_code=None,
                request_id=request_id,
            ) from error

    async def task_status(self, task_id: str) -> Mapping[str, Any]:
        return await self._request_json(
            "GET", f"/task/{task_id}/status", params=self._project_params()
        )

    async def task(self, task_id: str) -> Mapping[str, Any]:
        return await self._request_json("GET", f"/task/{task_id}", params=self._project_params())

    async def task_live_cursor(
        self, task_id: str, session_id: str, previous: tuple[int, int] | None
    ) -> tuple[int, int]:
        """Read the Task-wide live clock, including unpersisted descendant deltas."""
        params = self._project_params()
        if previous is not None:
            params.update(after_live_epoch=str(previous[0]), after_live_sequence=str(previous[1]))
        result = await self._request_json(
            "GET",
            f"/task/{quote(task_id, safe='')}/conversation/session/{quote(session_id, safe='')}",
            params=params,
        )
        epoch, sequence = result.get("liveEpoch"), result.get("lastLiveSequence")
        if type(epoch) is not int or epoch <= 0 or type(sequence) is not int or sequence < 0:
            raise OpenCorvusProtocolError(
                "Task live cursor requires a positive epoch and nonnegative sequence"
            )
        # Terminal/reopened Task boundaries also clear the sequence in the same process.
        return epoch, sequence

    async def _within_task_deadline(
        self,
        *,
        task_id: str,
        deadline: float,
        last_status: str,
        operation: Callable[[], Awaitable[T]],
    ) -> T:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise OpenCorvusTaskTimeout(task_id, self.config.timeout_seconds, last_status)
        try:
            return await asyncio.wait_for(operation(), timeout=remaining)
        except asyncio.TimeoutError as error:
            raise OpenCorvusTaskTimeout(
                task_id, self.config.timeout_seconds, last_status
            ) from error

    async def wait_for_inactive(
        self, task_id: str, *, deadline: float | None = None
    ) -> Mapping[str, Any]:
        if deadline is None:
            deadline = time.monotonic() + self.config.timeout_seconds
        last_status = "unobserved"
        previous_cursor: tuple[int, int] | None = None
        previous_status: object = None
        while True:
            status = await self._within_task_deadline(
                task_id=task_id,
                deadline=deadline,
                last_status=last_status,
                operation=lambda: self.task_status(task_id),
            )
            last_status = _required_string(status.get("status"), label="task.status")
            if status.get("taskID") != task_id:
                raise OpenCorvusProtocolError("Observed Task identity disagrees")
            projection = _execution(status, task_id)
            if last_status not in {"running", "inactive"}:
                raise OpenCorvusProtocolError(f"Unknown Task activity status {last_status}")
            if last_status == "inactive":
                turns, _ = _current_turns(projection)
                if all(
                    turn.get("latest")
                    and turn["latest"]["status"].get("type") not in {"streaming", "retry"}
                    for turn in turns
                ):
                    return status
            durable_status = {
                key: status.get(key)
                for key in (
                    "status",
                    "activity",
                    "time",
                    "goals",
                    "requirements",
                    "sessionInvocationTopology",
                    "executionProjection",
                )
            }
            if durable_status != previous_status:
                previous_status = durable_status
                deadline = time.monotonic() + self.config.timeout_seconds
            topology = status["sessionInvocationTopology"]
            root_session_id = topology.get("rootSessionID")
            if root_session_id is not None:
                root_session_id = _required_string(root_session_id, label="topology.rootSessionID")
                cursor = await self._within_task_deadline(
                    task_id=task_id,
                    deadline=deadline,
                    last_status=last_status,
                    operation=partial(
                        self.task_live_cursor, task_id, root_session_id, previous_cursor
                    ),
                )
                # The Task clock includes live reasoning/text/Tool deltas before
                # persistence. Poll timestamps, heartbeats and other Tasks do not advance it.
                if cursor != previous_cursor:
                    previous_cursor = cursor
                    deadline = time.monotonic() + self.config.timeout_seconds
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise OpenCorvusTaskTimeout(task_id, self.config.timeout_seconds, last_status)
            await asyncio.sleep(min(self.config.poll_seconds, remaining))

    async def run_task(
        self,
        *,
        request: str,
        request_id: str,
        title: str,
        sample_id: str,
        sample_uuid: str,
        epoch: int,
    ) -> TaskResult:
        deadline = time.monotonic() + self.config.timeout_seconds
        accepted = await self.create_task(
            request=request,
            request_id=request_id,
            title=title,
            sample_id=sample_id,
            sample_uuid=sample_uuid,
            epoch=epoch,
            deadline=deadline,
        )
        task_id = _required_string(accepted.get("task_id"), label="task.create.task_id")
        project_id = _required_string(accepted.get("project_id"), label="task.create.project_id")
        directory = _required_string(accepted.get("directory"), label="task.create.directory")
        self.accepted_task = {
            "task_id": task_id,
            "project_id": project_id,
            "directory": directory,
            "request_id": request_id,
        }
        observed = await self.wait_for_inactive(task_id)
        return await self._within_task_deadline(
            task_id=task_id,
            deadline=time.monotonic() + self.config.timeout_seconds,
            last_status="inactive",
            operation=lambda: self._result(task_id, project_id, directory, request_id, observed),
        )

    async def _result(
        self,
        task_id: str,
        project_id: str,
        directory: str,
        request_id: str,
        observed: Mapping[str, Any],
    ) -> TaskResult:
        board_path = f"/task/{quote(task_id, safe='')}/board"
        board = await self._request_json("GET", board_path, params=self._project_params())
        task = _mapping(board.get("task"), label="board.task")
        projection = _execution(board, task_id)
        if (
            task.get("id") != task_id
            or task.get("projectID") != project_id
            or task.get("status") != "inactive"
            or task.get("cancellation")
            or ("requestID" in task and task["requestID"] != request_id)
            or (
                "directory" in task
                and _directory_key(task["directory"]) != _directory_key(directory)
            )
            or projection != observed["executionProjection"]
            or task.get("sessionID") != observed["sessionInvocationTopology"].get("rootSessionID")
            or board["sessionInvocationTopology"].get("rootSessionID") != task.get("sessionID")
        ):
            raise OpenCorvusProtocolError("Task identity or execution changed during observation")
        artifacts, failure = _artifact_facts(board, task_id)
        facts: dict[str, Any] = {
            "task_id": task_id,
            "project_id": project_id,
            "directory": directory,
            "request_id": request_id,
            "artifacts": artifacts,
            "package_revision_binding": _mapping(
                task.get("packageRevisionBinding"), label="task.packageRevisionBinding"
            ),
        }
        turn, stop, execution_failure = _settlement(projection)
        if stop:
            return TaskResult(**facts, outcome="cancelled", stop_event_id=stop)
        if turn:
            facts.update(
                session_id=_required_string(turn.get("sessionID"), label="turn.sessionID"),
                input_message_id=_required_string(
                    turn.get("inputMessageID"), label="turn.inputMessageID"
                ),
                execution_event_id=_required_string(
                    turn["latest"].get("eventID"), label="turn.latest.eventID"
                ),
            )
        incidents = _rows(board.get("processIncidents"), "board.processIncidents")
        if any(item.get("source") == "infrastructure" for item in incidents):
            failure = "task_infrastructure_incident"
        if failure or execution_failure:
            return TaskResult(
                **facts,
                outcome="infrastructure_failure",
                failure_reason=failure or execution_failure,
            )
        if not turn:
            raise OpenCorvusProtocolError("Inactive Task lacks an Orchestrator execution")
        session_id = facts["session_id"]
        nodes = _rows(board["sessionInvocationTopology"].get("nodes"), "topology.nodes")
        if not any(
            node.get("sessionID") == session_id
            and node.get("parentSessionID") == task.get("sessionID")
            and node.get("kind") == "orchestrator"
            for node in nodes
        ):
            raise OpenCorvusProtocolError("Orchestrator Session is outside the Task topology")
        messages = await self._request_list(
            "GET", f"/session/{quote(session_id, safe='')}/message", params=self._project_params()
        )
        text, message_id = extract_completion(
            messages, session_id=session_id, input_id=facts["input_message_id"]
        )
        confirmed = await self._request_json("GET", board_path, params=self._project_params())
        if (
            confirmed.get("task") != task
            or _execution(confirmed, task_id) != projection
            or confirmed["sessionInvocationTopology"] != board["sessionInvocationTopology"]
            or _artifact_facts(confirmed, task_id) != (artifacts, failure)
            or confirmed.get("processIncidents") != incidents
        ):
            raise OpenCorvusProtocolError("Task evidence changed while reading the final reply")
        return TaskResult(
            **facts, outcome="answered", completion=text, completion_message_id=message_id
        )

    async def _find_mission(self, mission_id: str) -> Mapping[str, Any]:
        limit = 100
        params = {**self._project_params(), "limit": str(limit)}
        cursor: tuple[int, str] | None = None
        while True:
            page = await self._request_list("GET", "/mission", params=params)
            matching = [item for item in page if item.get("missionID") == mission_id]
            if len(matching) == 1:
                return matching[0]
            if matching or len(page) < limit:
                raise OpenCorvusProtocolError(
                    f"Mission list must identify one current Mission {mission_id}; "
                    f"found {len(matching)}"
                )
            last = page[-1]
            updated = last.get("updated")
            if type(updated) is not int or updated < 0:
                raise OpenCorvusProtocolError("Mission cursor requires a valid updated timestamp")
            session = _required_string(last.get("sessionID"), label="mission.sessionID")
            # Server order is descending by update time, then by Session ID.
            if cursor is not None and (updated, session) >= cursor:
                raise OpenCorvusProtocolError("Mission pagination cursor did not advance")
            cursor = (updated, session)
            params.update(cursorUpdated=str(updated), cursorSessionID=session)

    async def run_mission(
        self,
        *,
        request: str,
        request_id: str,
        title: str,
        sample_id: str,
        sample_uuid: str,
        epoch: int,
    ) -> MissionResult:
        """Observe the real Mission decision, including any child Task repair epoch."""
        if not self.config.model:
            raise ValueError("Mission execution requires an explicit model")
        if self.config.init_git:
            initialized = await self._request_json(
                "POST",
                "/project/current/init-git",
                params=self._project_params(),
                request_id=f"{request_id}:project-init",
            )
            project = _mapping(initialized.get("project"), label="project.initGit.project")
            worktree = _required_string(project.get("worktree"), label="project.worktree")
            same_project = await asyncio.to_thread(
                lambda: Path(worktree).resolve() == Path(self.config.project_dir).resolve()
            )
            if not same_project:
                raise OpenCorvusProtocolError("Initialized project identity disagrees with Mission")
        mission_text = (
            f"{request}\n\n"
            "Use the held Expert Squad for one initial business Task. Inspect its result against "
            "this original request; if it is incomplete, use the existing Mission acceptance "
            "and same-Task repair flow. Report only the actually accepted outcome."
        )
        accepted = await self._request_json(
            "POST",
            "/mission/wake",
            params=self._project_params(),
            json={
                "requestID": request_id,
                "productPillar": self.config.product_pillar,
                "text": mission_text,
                "model": self.config.model,
                "expertSquadIDs": [self.config.prompt_profile],
            },
            request_id=request_id,
        )
        mission_id = _required_string(accepted.get("missionID"), label="mission.wake.missionID")
        session_id = _required_string(accepted.get("sessionID"), label="mission.wake.sessionID")
        self.accepted_task = {
            "mission_id": mission_id,
            "session_id": session_id,
            "request_id": request_id,
        }
        try:
            deadline = time.monotonic() + self.config.timeout_seconds
            last_lane = "unobserved"
            previous_activity: str | None = None
            while True:
                record = await self._find_mission(mission_id)
                if record.get("missionID") != mission_id or record.get("sessionID") != session_id:
                    raise OpenCorvusProtocolError("Mission identity changed during observation")
                directory = _required_string(record.get("directory"), label="mission.directory")
                if _directory_key(directory) != _directory_key(self.config.project_dir):
                    raise OpenCorvusProtocolError("Mission directory changed during observation")
                last_lane = _required_string(record.get("boardLane"), label="mission.boardLane")
                tasks = record.get("tasks")
                if not isinstance(tasks, list):
                    raise OpenCorvusProtocolError("Mission tasks must be an array")
                tasks_settled = all(
                    isinstance(item, Mapping)
                    and item.get("activityStatus") == "inactive"
                    and item.get("cancellationStatus") == "none"
                    for item in tasks
                )
                outcome = record.get("outcome")
                if (
                    outcome is not None
                    and last_lane in {"completed", "attention"}
                    and record.get("interruptible") is False
                    and tasks_settled
                ):
                    decision = _mapping(outcome, label="mission.outcome")
                    outcome_kind = _required_string(
                        decision.get("kind"), label="mission.outcome.kind"
                    )
                    if outcome_kind not in {"accepted", "blocked"} or last_lane != (
                        "completed" if outcome_kind == "accepted" else "attention"
                    ):
                        raise OpenCorvusProtocolError(
                            "Mission board lane and outcome kind disagree"
                        )
                    if len(tasks) != 1:
                        raise OpenCorvusProtocolError(
                            "Mission trial requires one initial business Task; "
                            f"observed {len(tasks)}"
                        )
                    task_row = _mapping(tasks[0], label="mission.tasks[0]")
                    task_id = _required_string(task_row.get("id"), label="mission.task.id")
                    if (
                        task_row.get("activityStatus") != "inactive"
                        or task_row.get("cancellationStatus") != "none"
                        or task_row.get("source") != "mission"
                    ):
                        raise OpenCorvusProtocolError(
                            "Mission outcome lacks its exact settled Mission-owned Task"
                        )
                    task = await self.task(task_id)
                    binding = _mapping(
                        task.get("packageRevisionBinding"),
                        label="mission.task.packageRevisionBinding",
                    )
                    message_id = _required_string(
                        decision.get("messageID"), label="mission.outcome.messageID"
                    )
                    summary = _required_string(
                        decision.get("summary"), label="mission.outcome.summary"
                    )
                    return MissionResult(
                        mission_id=mission_id,
                        session_id=session_id,
                        task_id=task_id,
                        request_id=request_id,
                        completion=summary,
                        outcome_kind=outcome_kind,
                        outcome_message_id=message_id,
                        package_revision_binding=binding,
                    )
                activity = await self._request_json(
                    "GET",
                    f"/mission/{quote(mission_id, safe='')}/activity-cursor",
                    params=self._project_params(),
                )
                if (
                    activity.get("mission_id") != mission_id
                    or activity.get("session_id") != session_id
                ):
                    raise OpenCorvusProtocolError(
                        "Mission activity scope changed during observation"
                    )
                digest = _required_string(
                    activity.get("activity_sha256"), label="mission.activity_sha256"
                )
                if digest != previous_activity:
                    previous_activity = digest
                    deadline = time.monotonic() + self.config.timeout_seconds
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise OpenCorvusMissionTimeout(
                        mission_id, self.config.timeout_seconds, last_lane
                    )
                await asyncio.sleep(min(self.config.poll_seconds, remaining))
        except BaseException:
            if last_lane != "completed":
                try:
                    abort_payload = await self._request_payload(
                        "POST",
                        f"/mission/{quote(mission_id, safe='')}/abort",
                        params=self._project_params(),
                        json={
                            "surface": "api",
                            "reason": (
                                "Inspect Mission observation ended before accepted completion"
                            ),
                        },
                        request_id=f"{request_id}:observation-cleanup",
                        timeout_seconds=30,
                    )
                    if abort_payload is not True and not isinstance(abort_payload, Mapping):
                        raise OpenCorvusProtocolError(
                            "OpenCorvus POST /mission/{id}/abort returned unexpected payload"
                        )
                    self.accepted_task["cleanup"] = "mission_abort_accepted"
                except Exception as cleanup_error:
                    self.accepted_task["cleanup"] = type(cleanup_error).__name__
            raise
