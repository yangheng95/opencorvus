import { Hono } from "hono"
import { HTTPException } from "hono/http-exception"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import { ChannelId } from "@/channel/catalog"
import { ChannelIngress, ChannelIngressInput, ChannelIngressResult } from "@/channel/ingress"
import { ChannelSupervisor } from "@/channel/supervisor"
import { ChannelIngressErrorResponses } from "./channel"
import { ControlMessageErrorResponses } from "./panel"
import { ControlMessage } from "@/control/message"
import { authoredInputOpenApiBranches, ControlMessageInput, ControlMessageResult } from "@/control/message-schema"
import { EngineService } from "@/task-api"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { NotFoundError } from "@/storage/db"
import { PANEL_ACTIONS } from "@/panel/action-ids"
import {
  GatewayActionForbiddenError,
  GatewayActionSchema,
  PanelCapabilityResponse,
  panelCapabilities,
} from "@/panel/capability"
import { ArtifactCatalogCursorInvalidError } from "@/artifact-catalog/cursor"
import { createPanelUIRequestToolContext, PanelTool } from "@/tool/panel"
import { requestID as resolveRequestID, requestIdentityParameters, resolveIdempotentRequestID } from "@/server/error-handler"
import { badRequestOrNamedErrorResponse, errors, namedErrorResponse } from "../error"
import { TASK_CREATE_DIRECTORY_CONFLICT_ERRORS } from "../task-create-preflight"
import { HttpEmptyQuery, httpQueryLimit } from "../query-schema"
import { createRsiRoutes } from "./rsi"

const GatewayControlMessageInput = ControlMessageInput.omit({ surface: true })
  .extend({
    surface: z.literal("gateway").optional(),
  })
  .meta({
    anyOf: authoredInputOpenApiBranches("text"),
  })

const KNOWN_PANEL_ACTIONS = new Set<string>(PANEL_ACTIONS.map((item) => item.action))

const GatewayActionBadRequest = badRequestOrNamedErrorResponse(
  "Invalid gateway action request or domain validation failure",
  "PromptProfileNotFoundError",
  "PromptProfilePackageCorruptError",
  "ProviderModelNotFoundError",
  "ConfigCandidateValidationError",
  "MissingModelConfigError",
  "DirectoryRequiredError",
  "InvalidInitGitParameterError",
  "ExternalChildTaskLineageError",
  "TaskCreatorAuthorityError",
  "TaskCreatorSessionError",
  "TaskEmptyMessageError",
  "TaskArtifactImportAuthorityError",
  "OperatorSteerTargetError",
  "SessionInboxEditUnsupportedError",
  "ExpertSquadCatalogCursorInvalidError",
)

const GatewayActionConflict = namedErrorResponse(
  "Gateway action state, authority, or request identity conflict",
  "MissionSessionAuthorityError",
  "SessionCreateReplayConflictError",
  "TaskBoundSessionForkError",
  "IncompleteSessionForkError",
  "SessionForkReplayConflictError",
  "TaskCreationIdentityConflictError",
  "TaskCreationContractConflictError",
  "TaskPackageRevisionBindingError",
  "TaskExpectedPackageDigestConflictError",
  "TaskChannelBindingProjectConflictError",
  "TaskChannelBindingGlobalCreationConflictError",
  "TaskGlobalProjectBindingError",
  "TaskCancellationIncompleteError",
  "TaskOperatorMessageRequestConflictError",
  "OperatorSteerRequestConflictError",
  "ContinuousGoalError",
  "GoalRevisionConflictError",
  "TaskBoundSessionDeletionError",
  ...TASK_CREATE_DIRECTORY_CONFLICT_ERRORS,
  "MissionExecutionClosingError",
  "MissionExecutionWakeClosedError",
  "MissionExecutionWakeInputConflictError",
  "PublicSessionExecutionBusyError",
  "PublicSessionPromptIdentityConflictError",
)

const statsLimit = httpQueryLimit(500)
const GatewayStatsQuery = z
  .object({
    directory: z.string().optional(),
    limit: z.pipe(statsLimit.in, statsLimit.out.default(100)),
  })
  .strict()

const GatewayActionResult = z.object({
  title: z.string(),
  output: z.string(),
  metadata: z.record(z.string(), z.unknown()),
})

const GatewayStats = z.object({
  generatedAt: z.number(),
  project: z.object({
    id: z.string(),
    name: z.string().optional(),
    worktree: z.string(),
    directory: z.string(),
  }),
  tasks: z.object({
    total: z.number(),
    status: z.record(z.string(), z.number()),
    summary: z.unknown(),
    recent: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        status: z.string(),
        priority: z.string().optional(),
        directory: z.string().optional(),
        updated: z.number().optional(),
      }),
    ),
  }),
  capabilities: z.object({
    total: z.number(),
    queries: z.number(),
    mutations: z.number(),
  }),
  channelRuntime: z.object({
    running: z.boolean(),
    status: z.string(),
    channels: z.array(z.string()),
    detail: z.string().optional(),
  }),
})

function statusCountsFromSummary(summary: { running_tasks: number; inactive_tasks: number }) {
  const result: Record<string, number> = {}
  if (summary.running_tasks > 0) result.running = summary.running_tasks
  if (summary.inactive_tasks > 0) result.inactive = summary.inactive_tasks
  return result
}

async function gatewayStats(input: z.infer<typeof GatewayStatsQuery>) {
  const [board, runtime] = await Promise.all([
    // Directory selection belongs to the instance resolver. Never widen the board from a raw query.
    EngineService.getGlobalTaskBoard({ directory: Instance.directory, limit: input.limit }),
    ChannelSupervisor.status(),
  ])
  const actions = panelCapabilities("gateway").actions
  const project = Project.get(Instance.project.id)
  if (!project) throw new NotFoundError({ message: `Project not found: ${Instance.project.id}` })
  return GatewayStats.parse({
    generatedAt: Date.now(),
    project: {
      id: project.id,
      name: project.name,
      worktree: project.worktree,
      directory: Instance.directory,
    },
    tasks: {
      total: board.summary.total_tasks,
      status: statusCountsFromSummary(board.summary),
      summary: board.summary,
      recent: board.tasks.slice(0, 12).map((item) => ({
        id: item.task.id,
        title: item.task.title,
        status: item.task.status,
        priority: item.task.priority,
        directory: item.task.directory,
        updated: item.task.time?.updated,
      })),
    },
    capabilities: {
      total: actions.length,
      queries: actions.filter((item) => item.kind === "query").length,
      mutations: actions.filter((item) => item.kind === "mutation").length,
    },
    channelRuntime: {
      running: runtime.running,
      status: runtime.status,
      channels: runtime.channels,
      detail: runtime.detail,
    },
  })
}

export function GatewayRoutes() {
  return new Hono()
    .get(
      "/capabilities",
      describeRoute({
        summary: "List gateway capabilities",
        description: "Return control-plane actions available to remote/mobile gateway clients.",
        operationId: "gateway.capabilities",
        responses: {
          200: {
            description: "Gateway capabilities",
            content: { "application/json": { schema: resolver(PanelCapabilityResponse) } },
          },
          ...errors(400),
        },
      }),
      validator("query", z.object({}).strict()),
      async (c) => c.json(panelCapabilities("gateway")),
    )
    .get(
      "/stats",
      describeRoute({
        summary: "Get gateway stats",
        description: "Read-only project/task/channel summary for gateway panels.",
        operationId: "gateway.stats",
        responses: {
          200: {
            description: "Gateway stats",
            content: { "application/json": { schema: resolver(GatewayStats) } },
          },
          ...errors(400),
          404: namedErrorResponse("Project not found", "NotFoundError"),
        },
      }),
      validator("query", GatewayStatsQuery),
      async (c) => c.json(await gatewayStats(c.req.valid("query"))),
    )
    .post(
      "/control/message",
      describeRoute({
        summary: "Handle gateway control message",
        description:
          "Route a remote/mobile natural-language control message through the shared control plane. " +
          "If supplied, request_id must agree with all request identity headers. " +
          "The response returns control_session_id, message_id and tool_result_refs. Read assistant text from canonical Session messages. The response omits inline assistant prose.",
        operationId: "gateway.control.message",
        parameters: requestIdentityParameters,
        responses: {
          ...ControlMessageErrorResponses,
          200: {
            description: "Control message handled",
            content: { "application/json": { schema: resolver(ControlMessageResult) } },
          },
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", GatewayControlMessageInput),
      async (c) => {
        const input = c.req.valid("json")
        const requestID = resolveIdempotentRequestID(c, input.request_id)
        return c.json(
          await ControlMessage.handle({
            ...input,
            ...(requestID !== undefined ? { request_id: requestID } : {}),
            surface: "gateway",
            source: input.source ?? "gateway",
          }),
        )
      },
    )
    .post(
      "/control/action",
      describeRoute({
        summary: "Run gateway control action",
        description:
          "Execute a structured gateway capability action without LLM interpretation. If supplied, request_id must agree with all request identity headers.",
        operationId: "gateway.control.action",
        parameters: requestIdentityParameters,
        responses: {
          200: {
            description: "Action result",
            content: { "application/json": { schema: resolver(GatewayActionResult) } },
          },
          400: GatewayActionBadRequest,
          403: namedErrorResponse("Gateway action is not allowed on the gateway surface", "GatewayActionForbiddenError"),
          404: namedErrorResponse("Task, Session, Artifact, Goal, or Expert Squad not found in the current project", "NotFoundError"),
          409: GatewayActionConflict,
          410: namedErrorResponse(
            "Accepted task creation target, session, or draft is no longer available",
            "TaskCreationAcceptedTargetUnavailableError",
            "GlobalCreationAcceptedTargetUnavailableError",
            "GlobalCreationAllocatedProjectUnavailableError",
            "MissionDraftCreationUnavailableError",
            "ProjectConversationCreationUnavailableError",
          ),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c, next) => {
        const contentType = c.req.header("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? ""
        if (contentType === "application/json" || /^application\/[a-z0-9.+-]+\+json$/.test(contentType)) {
          const body = await c.req.raw.clone().json().catch(() => undefined)
          const actionName =
            body &&
            typeof body === "object" &&
            !Array.isArray(body) &&
            typeof (body as { action?: unknown }).action === "string"
              ? (body as { action: string }).action
              : undefined
          if (actionName && KNOWN_PANEL_ACTIONS.has(actionName)) {
            const allowed = new Set(panelCapabilities("gateway").actions.map((item) => item.action))
            if (!allowed.has(actionName)) {
              throw new GatewayActionForbiddenError({
                action: actionName,
                message: `Gateway action is not allowed: ${actionName}`,
              })
            }
          }
        }
        await next()
      },
      validator("json", GatewayActionSchema),
      async (c) => {
        const action = c.req.valid("json")
        const allowed = new Set(panelCapabilities("gateway").actions.map((item) => item.action))
        if (!allowed.has(action.action)) {
          throw new GatewayActionForbiddenError({
            action: action.action,
            message: `Gateway action is not allowed: ${action.action}`,
          })
        }
        const traceRequestID = resolveRequestID(c)
        c.header("x-opencorvus-request-id", traceRequestID)
        const bodyRequestID = "request_id" in action && typeof action.request_id === "string" ? action.request_id : undefined
        const actionRequestID = resolveIdempotentRequestID(c, bodyRequestID) ?? traceRequestID
        const tool = await PanelTool.init({ agentID: "panel_ui" })
        let result: Awaited<ReturnType<typeof tool.execute>>
        try {
          result = await tool.execute(
            action,
            createPanelUIRequestToolContext({
              surface: "gateway",
              requestID: actionRequestID,
            }),
          )
        } catch (err) {
          if (err instanceof ArtifactCatalogCursorInvalidError) {
            throw new HTTPException(400, { message: err.message })
          }
          throw err
        }
        return c.json(
          GatewayActionResult.parse({
            title: result.title,
            output: result.output,
            metadata: result.metadata ?? {},
          }),
        )
      },
    )
    .post(
      "/channel/:platform/message",
      describeRoute({
        summary: "Handle gateway channel message",
        description: "Bridge an external channel message through gateway routing into the shared channel ingress path.",
        operationId: "gateway.channel.message",
        responses: {
          200: {
            description: "Channel message handled",
            content: { "application/json": { schema: resolver(ChannelIngressResult) } },
          },
          ...ChannelIngressErrorResponses,
        },
      }),
      validator("param", z.object({ platform: ChannelId })),
      validator("query", HttpEmptyQuery),
      // Resolve the ingress schema at registration time, after the channel import cycle.
      validator("json", ChannelIngressInput.omit({ platform: true })),
      async (c) => {
        const { platform } = c.req.valid("param")
        const input = c.req.valid("json")
        resolveIdempotentRequestID(c, input.request_id)
        return c.json(
          await ChannelIngress.message(
            {
              ...input,
              platform,
            },
            { defaultSource: `gateway:${platform}` },
          ),
        )
      },
    )
    .route("/rsi", createRsiRoutes("gateway"))
}
