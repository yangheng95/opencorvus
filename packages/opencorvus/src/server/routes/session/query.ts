import { Hono } from "hono"
import { HTTPException } from "hono/http-exception"
import { describeRoute, resolver } from "hono-openapi"
import { rejectDuplicateJsonObjectKeys } from "@/server/json-duplicate-key"
import { validator } from "@/server/validator"
import z from "zod"
import { Session, SessionStatus } from "@/session"
import { ConfigCandidateValidationError } from "@/config/candidate-error"
import { ConversationCapability } from "@/conversation/capability"
import { withConversationCapabilityReferenceRead } from "@/conversation/capability-transaction"
import { Config } from "@/config/config"
import { redactConfigForDiagnostics } from "@/config/core"
import { EffectiveConfig } from "@/config/effective"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { validateConfigModelReferences } from "@/config/model-reference-validation"
import { NativeAgentRegistryLifecycle } from "@/agent/native-agent-registry-lifecycle"
import { PromptProfile } from "@/agent/prompt-profile"
import { Provider } from "@/provider/provider"
import { Instance } from "@/project/instance"
import { AuthReadUnavailableResponse, BAD_REQUEST_SCHEMA, badRequestBody, errors, namedErrorResponse } from "@/server/error"
import { assertActiveProjectSession } from "@/server/active-project-session"
import { HttpCursorTime, HttpEmptyQuery, HttpQueryBoolean, HttpQueryLimit, HttpSessionListQuery } from "@/server/query-schema"
import { Identifier } from "@/id/id"
import { InstructionPrompt } from "@/session/instruction"
import { SessionContextDiagnostics } from "@/session/context-diagnostics"
import { UsageStats } from "@/usage"
import { withSkillCatalogReferenceRead } from "@/skill/reference-lock"

const SessionConfigBadRequest = {
  description: "Invalid session configuration or configuration owner",
  content: {
    "application/json": {
      schema: resolver(z.union([
        BAD_REQUEST_SCHEMA,
        Session.ChildSessionConfigError.Schema,
        Provider.ModelNotFoundError.Schema,
        ConfigCandidateValidationError.Schema,
        PromptProfileResolver.SkillMountReferenceError.Schema,
        ConversationCapability.InvalidAssignmentError.Schema,
      ])),
    },
  },
}

const SessionConfigResponse = z
  .object({
    config: Config.Info,
    origin: z.record(z.string(), z.unknown()).meta({
      description: "Per-key origin tree. Leaf values are 'project' or 'session'.",
    }),
  })
  .meta({ ref: "SessionConfig" })

type Origin = "project" | "session"

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function originTree(effective: unknown, overlay: unknown): unknown {
  if (!isRecord(effective)) return overlay === undefined ? ("project" as Origin) : ("session" as Origin)
  const out: Record<string, unknown> = {}
  const overlayRecord = isRecord(overlay) ? overlay : undefined
  for (const [key, value] of Object.entries(effective)) {
    if (overlayRecord && Object.hasOwn(overlayRecord, key)) {
      const override = overlayRecord[key]
      if (override === null) continue
      out[key] = isRecord(value) && isRecord(override) ? originTree(value, override) : "session"
      continue
    }
    out[key] = isRecord(value) ? originTree(value, undefined) : "project"
  }
  return out
}

function withSessionConfigReferences<T>(read: () => Promise<T>) {
  return withSkillCatalogReferenceRead(() => withConversationCapabilityReferenceRead(read))
}

async function validateSessionConfigBase(config: Config.Info) {
  const { validateConfigCandidate } = await import("@/config/candidate-validation")
  await validateConfigCandidate({
    config,
    root: "config",
    projectDirectory: Instance.project.worktree,
    projectOwnedCapabilities: true,
  })
}

function sessionConfig(config: Config.Info, overlay: Config.Overlay): z.output<typeof SessionConfigResponse> {
  return {
    config: redactConfigForDiagnostics(config),
    origin: originTree(config, overlay.security_preset ? { ...overlay, permission_mode: config.permission_mode } : overlay) as Record<string, unknown>,
  }
}

export function SessionQueryRoutes() {
  return new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List sessions",
        description: "Get a list of all OpenCorvus sessions, sorted by most recently updated.",
        operationId: "session.list",
        responses: {
          200: {
            description: "List of sessions",
            content: { "application/json": { schema: resolver(Session.Info.array()) } },
          },
          ...errors(400),
        },
      }),
      validator(
        "query",
        z
          .object({
            directory: z.string().optional().meta({ description: "Filter sessions by project directory" }),
            roots: HttpQueryBoolean.optional().meta({ description: "Only return root sessions (no parentID)" }),
            start: HttpCursorTime
              .optional()
              .meta({ description: "Filter sessions updated on or after this timestamp (milliseconds since epoch)" }),
            search: z.string().optional().meta({ description: "Filter sessions by title (case-insensitive)" }),
            limit: HttpQueryLimit.optional().meta({ description: "Maximum number of sessions to return" }),
            archived: HttpQueryBoolean.optional().meta({
              description: "Include archived sessions (defaults to true on project list; pass false for active sessions only)",
            }),
          })
          .strict(),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const sessions: Session.Info[] = []
        for await (const session of Session.list({
          directory: query.directory,
          roots: query.roots,
          start: query.start,
          search: query.search,
          limit: query.limit,
          archived: query.archived,
        })) {
          sessions.push(session)
        }
        return c.json(sessions)
      },
    )
    .get(
      "/global",
      describeRoute({
        summary: "List sessions across projects",
        description:
          "List sessions across all projects with compound cursor-based pagination and optional archived inclusion. Sets x-next-cursor-updated and x-next-cursor-session-id response headers when more results are available.",
        operationId: "session.listGlobal",
        responses: {
          200: {
            description: "List of sessions across projects",
            headers: {
              "x-next-cursor-updated": {
                description: "Next page compound cursor updated timestamp when more sessions are available",
                schema: { type: "string" },
              },
              "x-next-cursor-session-id": {
                description: "Next page compound cursor session ID when more sessions are available",
                schema: { type: "string" },
              },
            },
            content: { "application/json": { schema: resolver(Session.GlobalInfo.array()) } },
          },
          ...errors(400),
        },
      }),
      validator(
        "query",
        HttpSessionListQuery.safeExtend({
          roots: HttpQueryBoolean.optional().meta({ description: "Only return root sessions (no parentID)" }),
          start: HttpCursorTime.optional().meta({
            description: "Filter sessions updated on or after this timestamp (milliseconds since epoch)",
          }),
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const limit = query.limit ?? 100
        const sessions: Session.GlobalInfo[] = []
        for await (const session of Session.listGlobal({
          directory: query.directory,
          roots: query.roots,
          start: query.start,
          cursorUpdated: query.cursorUpdated,
          cursorSessionID: query.cursorSessionID,
          search: query.search,
          limit: limit + 1,
          archived: query.archived,
        })) {
          sessions.push(session)
        }
        const hasMore = sessions.length > limit
        const list = hasMore ? sessions.slice(0, limit) : sessions
        if (hasMore && list.length > 0) {
          c.header("x-next-cursor-updated", String(list[list.length - 1].time.updated))
          c.header("x-next-cursor-session-id", list[list.length - 1].id)
        }
        return c.json(list)
      },
    )
    .get(
      "/status",
      describeRoute({
        summary: "Get session status",
        description:
          "Retrieve current session statuses in the selected Project, keyed by session ID. Status types are idle, retry, streaming, and terminal. Terminal observations include the settlement reason.",
        operationId: "session.status",
        responses: {
          200: {
            description: "Get session status",
            content: { "application/json": { schema: resolver(z.record(z.string(), SessionStatus.Info)) } },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => {
        return c.json(Session.statusInProject(Instance.project.id))
      },
    )
    .get(
      "/:sessionID/config",
      describeRoute({
        summary: "Get session effective configuration",
        description:
          "Return project configuration with the session overlay applied, plus a per-key origin tree for project vs session values.",
        operationId: "session.config.get",
        responses: {
          200: {
            description: "Effective session configuration",
            content: { "application/json": { schema: resolver(SessionConfigResponse) } },
          },
          ...errors(404),
          400: SessionConfigBadRequest,
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const session = await Session.assertLineageInProject({ sessionID, projectID: Instance.project.id })
        Session.assertConfigurableRoot(session)
        const overlay = Config.parseStoredOverlay(session.metadata?.configOverlay)
        const base = await withSessionConfigReferences(async () => {
          const config = await EffectiveConfig.base({ sessionID })
          await validateSessionConfigBase(config)
          return config
        })
        return c.json(sessionConfig(Config.mergeOverlay(base, overlay), overlay))
      },
    )
    .patch(
      "/:sessionID/config",
      describeRoute({
        summary: "Update session configuration overlay",
        description:
          "Merge a sparse session-scoped config overlay into session metadata. Project configuration is unchanged.",
        operationId: "session.config.update",
        responses: {
          200: {
            description: "Effective session configuration after update",
            content: { "application/json": { schema: resolver(SessionConfigResponse) } },
          },
          ...errors(404),
          400: SessionConfigBadRequest,
          503: AuthReadUnavailableResponse,
          409: namedErrorResponse(
            "Active execution owns session security, session deletion fenced admission, or Task creation owns the root expert-squad profile",
            "SessionSecurityTransitionConflict",
            "SessionDeletionFenceError",
            "TaskPromptProfileImmutableError",
            "TaskPackageRevisionBindingError",
          ),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
        }),
      ),
      rejectDuplicateJsonObjectKeys,
      validator("json", Config.Overlay.default({})),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const patch = c.req.valid("json")
        const projectID = Instance.project.id
        const owner = await Session.assertLineageInProject({ sessionID, projectID })
        if (Config.hasSecurityOverlay(patch) && (owner.kind !== "assistant" || owner.time.archived !== undefined || owner.parentID)) {
          return c.json(badRequestBody("Session security requires an active standalone assistant root"), 400)
        }
        const { session, effective } = await withSessionConfigReferences(() =>
          Session.mergeConfigOverlayInProject({ sessionID, projectID, patch, rejectArchived: true }, async (base, config, nextOverlay) => {
            await validateSessionConfigBase(base)
            let validationConfig = config
            if (nextOverlay.model && nextOverlay.agent && config.agent) {
              const patchedAgents = { ...config.agent }
              let adjusted = false
              for (const [role, overlayAgent] of Object.entries(nextOverlay.agent)) {
                if (!overlayAgent || overlayAgent.model !== undefined || overlayAgent.variant === undefined) continue
                const mergedAgent = patchedAgents[role]
                if (!mergedAgent || mergedAgent.model === undefined) continue
                const { model: _shadowedBaseRoleModel, ...rest } = mergedAgent
                patchedAgents[role] = rest
                adjusted = true
              }
              if (adjusted) validationConfig = { ...config, agent: patchedAgents }
            }
            await validateConfigModelReferences(validationConfig, "configOverlay", "project", !!patch.variant)
            try {
              await PromptProfileResolver.assertKnownProfileID({
                projectDirectory: Instance.project.worktree,
                profileID: PromptProfile.activeID(config),
                config,
              })
            } catch (error) {
              const body = badRequestBody(error instanceof Error ? error.message : String(error))
              throw new HTTPException(400, { res: c.json(body, 400), cause: error })
            }
          }),
        ).catch(error => {
          if (error instanceof Config.SecurityConflict) {
            throw new HTTPException(400, { res: c.json(badRequestBody(error.message), 400), cause: error })
          }
          throw error
        })
        await Promise.all([Provider.reset(), NativeAgentRegistryLifecycle.reset()])
        return c.json(sessionConfig(effective, Config.parseStoredOverlay(session.metadata?.configOverlay)))
      },
    )

    .get(
      "/:sessionID/usage",
      describeRoute({
        summary: "Read session usage",
        description: "Summarize provider requests billed to this session, excluding copied conversation history.",
        operationId: "session.usage",
        responses: {
          200: {
            description: "Session request ledger totals and pricing coverage",
            content: { "application/json": { schema: resolver(UsageStats.Summary) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        await assertActiveProjectSession(sessionID)
        return c.json(UsageStats.forSession(sessionID))
      },
    )
    .get(
      "/:sessionID/instructions",
      describeRoute({
        summary: "List session instruction sources",
        description: "List rendered instruction paths and remote origins from the session prefix snapshot.",
        operationId: "session.instructions",
        responses: {
          200: {
            description: "Instruction sources in load order",
            content: { "application/json": { schema: resolver(z.array(z.string())) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        await assertActiveProjectSession(sessionID)
        return c.json(await InstructionPrompt.sessionSources(sessionID, c.req.raw.signal))
      },
    )
    .get(
      "/:sessionID/context",
      describeRoute({
        summary: "Inspect session context diagnostics",
        description:
          "Return active context window composition (system, user, assistant, compaction, skill, tool, and per-subagent breakdown), token budget totals, KV prefix cache hit rate and cache health diagnostics, and per-tool output volume breakdown for a session.",
        operationId: "session.context",
        responses: {
          200: {
            description: "Session context diagnostics report",
            content: {
              "application/json": {
                schema: resolver(SessionContextDiagnostics.ReportSchema),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        await assertActiveProjectSession(sessionID)
        const report = await SessionContextDiagnostics.inspect(sessionID)
        return c.json(report)
      },
    )
}
