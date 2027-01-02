import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validateEmptyOptionalJsonBody, validator } from "@/server/validator"
import { HTTPException } from "hono/http-exception"
import z from "zod"
import {
  AgentSessionCancelResult,
  AgentSessionOperatorSteerInput,
  AgentSessionOperatorSteerResult,
  TaskMessageInput,
  TaskMessageResult,
  Task,
  TraceEventList,
} from "@/engine/model"
import { RewindTaskInput } from "@/engine/rewind"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { Identifier } from "@/id/id"
import { abortChildExecutionForSession } from "@/engine/execution-abort"
import { EngineService } from "@/task-api"
import { Session } from "@/session"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { SessionPrompt } from "@/session/prompt"
import { SessionRuntimeContractStore } from "@/session/runtime-contract"
import {
  badRequestOrNamedErrorResponse,
  errors,
  namedErrorResponse,
  operatorSteerRouteErrors,
  TaskMessageBadRequest,
  TaskMutationConflict,
  TaskProjectConflict,
  TaskCancellationConflict,
} from "../error"
import { requestID as resolveRequestID, resolveIdempotentRequestID } from "../error-handler"
import { HttpEmptyQuery } from "../query-schema"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { sessionRole, taskIDForSession } from "@/engine/task-session-lineage"
import { ExecutionStopRequestBody } from "@opencorvus-ai/transport-protocol"
import { TaskCancellationProjection } from "@/engine/cancellation-origin"

export function orchestratorControl() {
  return new Hono()
    .post(
      "/task/:taskID/message",
      describeRoute({
        summary: "Handle task message",
        description:
          "Use the same requestID and authored input to recover an accepted Message and ingress. A new input needs a new request ID.",
        operationId: "task.message",
        responses: {
          202: {
            description: "Task message durably accepted for delivery",
            content: {
              "application/json": {
                schema: resolver(TaskMessageResult),
              },
            },
          },
          400: TaskMessageBadRequest,
          ...errors(404),
          409: namedErrorResponse(
            "Task project binding, execution eligibility, request identity, immutable expert-squad profile or attachment conflict",
            "TaskGlobalProjectBindingError",
            "TaskExecutionIneligibleError",
            "TaskOperatorMessageRequestConflictError",
            "TaskPackageRevisionBindingError",
            "AttachmentMediaTypeConflictError",
          ),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
      validator("json", TaskMessageInput),
      async (c) => {
        const body = c.req.valid("json")
        const requestID = resolveIdempotentRequestID(c, body.requestID)
        return c.json(
          await EngineService.handleTaskMessage(c.req.valid("param").taskID, {
            ...body,
            ...(requestID !== undefined ? { requestID } : {}),
          }),
          202,
        )
      },
    )
    .post(
      "/task/:taskID/session/:sessionID/operator-steer",
      describeRoute({
        summary: "Steer a task agent session through operator coordination",
        description:
          "Accept a human-authored steer message for one target sub-agent session. " +
          "The route records a durable operator-originated agent_coordination_request and wakes the orchestrator. " +
          "The caller must generate request_id before the first attempt and reuse it only with the identical task, " +
          "target session, and canonical message after a lost response; that replay returns the original accepted " +
          "occurrence, while changed semantics return HTTP 409. The server never generates a replacement ID. " +
          "It never appends a task-root operator message and never writes a direct child-session reply.",
        operationId: "task.session.operatorSteer",
        responses: {
          202: {
            description: "Operator steer request accepted",
            content: {
              "application/json": {
                schema: resolver(AgentSessionOperatorSteerResult),
              },
            },
          },
          ...operatorSteerRouteErrors(400, 404, 409),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id, sessionID: z.string().min(1) })),
      validator("query", HttpEmptyQuery),
      validator("json", AgentSessionOperatorSteerInput),
      async (c) => {
        const params = c.req.valid("param")
        const input = c.req.valid("json")
        const requestID = resolveIdempotentRequestID(c, input.request_id)
        return c.json(
          await EngineService.operatorSteerAgentSession(params.taskID, params.sessionID, {
            ...input,
            ...(requestID ? { request_id: requestID } : {}),
          }),
          202,
        )
      },
    )
    .post(
      "/task/:taskID/session/:sessionID/cancel",
      describeRoute({
        summary: "Cancel a task agent session",
        description:
          "Abort the active SessionLoop for a non-orchestrator task agent session. " +
          "For projected child sessions, also cancel their owned SessionPrompt and durable Task ingress delivery.",
        operationId: "task.session.cancel",
        responses: {
          200: {
            description: "Agent session cancelled",
            content: {
              "application/json": {
                schema: resolver(AgentSessionCancelResult),
              },
            },
          },
          ...errors(400, 404),
          409: TaskCancellationConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id, sessionID: z.string().min(1) })),
      validator("query", HttpEmptyQuery),
      validateEmptyOptionalJsonBody,
      async (c) => {
        const params = c.req.valid("param")
        const target = await assertDirectAgentSession(params.taskID, params.sessionID)
        using _runtimeContractOwnership = SessionRuntimeContractStore.claimOperation(
          params.sessionID,
          target.runtimeContract,
          "agent session cancellation",
        )
        const cancellation = await abortChildExecutionForSession({
          taskID: params.taskID,
          sessionID: params.sessionID,
          origin: createExecutionCancellationOrigin({
            actor: "user",
            source: "engine.child_execution_abort",
            surface: "orchestrator",
            requestID: resolveRequestID(c),
            reason: "agent session cancelled",
            targetSessionID: params.sessionID,
            taskID: params.taskID,
          }),
        })
        return c.json({
          task_id: params.taskID,
          session_id: params.sessionID,
          cancelled: cancellation.cancelled,
        })
      },
    )
    .post(
      "/task/:taskID/cancel",
      describeRoute({
        summary: "Cancel task",
        operationId: "task.cancel",
        responses: {
          202: {
            description: "Task cancellation accepted or completed",
            content: {
              "application/json": {
                schema: resolver(TaskCancellationProjection),
              },
            },
          },
          ...errors(400, 404),
          409: TaskCancellationConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
      validator("json", ExecutionStopRequestBody),
      async (c) => {
        const body = c.req.valid("json")
        const taskID = c.req.valid("param").taskID
        const idempotencyKey = resolveIdempotentRequestID(c)
        return c.json(
          await EngineService.requestTaskCancellation(taskID, {
            expectedStopRevision: body.surface === "overlay.work_ledger" ? body.expectedStopRevision : undefined,
            ...(idempotencyKey ? { idempotencyKey } : {}),
            origin: {
              actor: "user",
              source: "task.cancel",
              surface: body.surface,
              requestID: idempotencyKey ?? resolveRequestID(c),
              reason: body.reason,
            },
          }),
          202,
        )
      },
    )
    .post(
      "/task/:taskID/rewind",
      describeRoute({
        summary: "Rewind the visible Task conversation timeline",
        operationId: "task.rewind",
        responses: {
          200: {
            description: "Rewind applied",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    taskID: z.string(),
                    cursorTime: z.number(),
                    rewindCount: z.number(),
                    anchorKind: z.enum(["cursorTime", "message"]),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
          409: TaskMutationConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
      validator("json", RewindTaskInput.omit({ taskID: true })),
      async (c) => {
        const { rewindTask } = await import("@/engine/rewind")
        const { taskID } = c.req.valid("param")
        requireTaskInCurrentProject(taskID)
        const body = c.req.valid("json")
        const result = await rewindTask({
          taskID,
          ...body,
        })
        return c.json(result)
      },
    )
    .post(
      "/task/:taskID/rewind/clear",
      describeRoute({
        summary: "Clear the Task conversation visibility cursor",
        operationId: "task.clearRewindCursor",
        responses: {
          200: {
            description: "Cursor cleared",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
          409: TaskMutationConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
      validateEmptyOptionalJsonBody,
      async (c) => {
        const { clearRewindCursor } = await import("@/engine/rewind")
        const { taskID } = c.req.valid("param")
        requireTaskInCurrentProject(taskID)
        await clearRewindCursor(taskID)
        return c.json(true)
      },
    )
    .get(
      "/session/:sessionID/trace",
      describeRoute({
        summary: "Get AgentTrace events for a Task-bound session",
        description:
          "Filters the Task trace by session. Standalone conversations have no Task trace. Read their session evidence via GET /session/{sessionID}/events.",
        operationId: "session.trace",
        responses: {
          200: {
            description: "Session AgentTrace events",
            content: {
              "application/json": {
                schema: resolver(TraceEventList),
              },
            },
          },
          ...errors(400),
          404: namedErrorResponse("Session not found or Task trace unavailable for a standalone session", "NotFoundError"),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validator("query", HttpEmptyQuery),
      async (c) => {
        return c.json(await EngineService.getSessionTrace(c.req.valid("param").sessionID))
      },
    )
    .get(
      "/task/:taskID/trace",
      describeRoute({
        summary: "Get task AgentTrace events (all sessions)",
        operationId: "task.trace",
        responses: {
          200: {
            description: "Aggregated task AgentTrace events",
            content: {
              "application/json": {
                schema: resolver(TraceEventList),
              },
            },
          },
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
      async (c) => {
        return c.json(await EngineService.getTaskTrace(c.req.valid("param").taskID))
      },
    )
}

async function assertDirectAgentSession(taskID: string, sessionID: string) {
  const task = requireTaskInCurrentProject(taskID)
  const owningTask = taskIDForSession(sessionID)
  if (owningTask !== taskID) {
    throw new HTTPException(404, {
      message: `Session ${sessionID} does not belong to task ${taskID}`,
    })
  }
  const kind = sessionRole(sessionID)
  if (!kind) {
    throw new HTTPException(404, {
      message: `Session ${sessionID} has no task agent kind`,
    })
  }
  const session = await Session.getInProject({ sessionID, projectID: task.project_id })
  const installed = SessionPrompt.getSessionRuntimeContract(sessionID)
  if (!installed || installed.identity.identityKind !== "projected-worker") {
    throw new HTTPException(400, {
      message: `Session ${sessionID} has no projected worker runtime identity for agent session control`,
    })
  }
  try {
    const runtimeContract = SessionPrompt.validateSessionRuntimeContractForContinuation({
      sessionID,
      expectedSessionKind: kind,
      expectedTaskID: taskID,
      expectedAgentID: installed.identity.agentID,
      expectedWorkerTurnDescriptor: {
        id: installed.identity.workerTurnDescriptorID,
        hash: installed.identity.workerTurnDescriptorHash,
      },
      requireWorkerTurnDescriptor: true,
      requireRuntimeContract: true,
    })
    if (!runtimeContract || runtimeContract.identity.identityKind !== "projected-worker") {
      throw new Error(`Session ${sessionID} projected worker runtime identity disappeared during agent session control`)
    }
    RuntimeTemplateRegistry.get(runtimeContract.identity.baseRole)
    return { session, runtimeContract }
  } catch (error) {
    throw new HTTPException(400, {
      message: error instanceof Error ? error.message : String(error),
    })
  }
}
