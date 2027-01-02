import { VcsRoutes } from "./vcs"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { GlobalBus, matchesGlobalEventDirectory } from "@/bus/global"
import { toolProgressSuperseded } from "@/session/tool-part-facts"
import { NativeAgentInfoSchema } from "@/agent/native-agent-info"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { Global } from "@/global"
import { generateOpenApi } from "../openapi"
import { HttpEmptyQuery, HttpQueryBoolean, httpQueryLimit } from "../query-schema"
import { Instance } from "@/project/instance"
import { Command } from "@/command"
import { ConversationExperience } from "@/chat/identity"
import { Format } from "@/format"
import { Log } from "@/util/log"
import { buildLogSupportBundle } from "@/util/log-support-bundle"
import { Env } from "@/runtime/env"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validateEmptyOptionalJsonBody, validator } from "@/server/validator"
import { sseEncodingResponses, createSerializedSSEWriter, streamGlobalSSE } from "../sse"
import z from "zod"
import { badRequestBody, badRequestOrNamedErrorResponse, OwnedPromptControllersResponse, StoredConfigConflictResponse, errors, namedErrorResponse } from "../error"
import { ProjectRoutes } from "./project"
import { ConfigRoutes } from "./config"
import { ExperimentalRoutes, resetExperimentalRouteFactoriesForOpenApi } from "./experimental"
import { SessionRoutes } from "./session"
import { ContinuousGoalRoutes } from "./continuous-goal"
import { PermissionRoutes } from "./permission"
import { QuestionRoutes } from "./question"
import { ChannelRoutes } from "./channel"
import { ProviderRoutes } from "./provider"
import { FileRoutes } from "./file"
import { McpRoutes } from "./mcp"
import { SkillRoutes } from "./skill"
import { MissionSkillRoutes } from "./mission-skill"
import { ExpertSquadRoutes } from "./expert-squad"
import { ConversationCapabilityRoutes } from "./conversation-capability"
import { PtyRoutes } from "./pty"
import { ExportRoutes } from "./export"
import { EngineRoutes } from "./orchestrator"
import { PanelRoutes } from "./panel"
import { CodingRoutes } from "./coding"
import { TerminalRoutes } from "./terminal"
import { AttachmentRoutes } from "./attachment"
import { GatewayRoutes } from "./gateway"
import { MissionRoutes } from "./mission"
import { WorkLedgerRoutes } from "./work-ledger"
import { ArtifactSpaceRoutes } from "./space"
import { MailboxRoutes } from "./mailbox"
import { BrowserPreviewRoutes } from "./browser-preview"
import { InteractiveArtifactRoutes } from "./interactive-artifact"
import { PluginRoutes } from "./plugin"
import { BrowserRoutes } from "./browser"
import { ComputerRoutes } from "./computer"
import { QuickNoteRoutes } from "@/quicknote/routes"
import {
  ServerLifecycleOccurrenceResponse,
  admitServerRestart,
  admitServerShutdown,
  serverLifecycleOccurrence,
} from "../lifecycle-occurrence"
import { RestartUnavailableReason } from "../restart"
import { serverErrorResponse } from "../error-handler"
import { Event as ServerEvent, payload as serverEventPayload } from "../event"

const log = Log.create({ service: "server" })
const ShutdownUnavailableResponse = {
  description: "Shutdown handler unavailable",
  content: {
    "application/json": {
      schema: resolver(z.object({ ok: z.boolean() })),
    },
  },
} as const

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

import { acquireExternalDeletionWatcher, createSessionDeletionDeduplicator } from "./global-events"

type ProjectEventSSEInput = {
  directory?: string
  audienceDirectories?: readonly string[]
  payload?: { type?: string; properties?: unknown }
}

export function createProjectEventSSEListener(input: {
  directory: string
  write(data: string): Promise<unknown>
  closeAfterDelivery(): void
}): (event: ProjectEventSSEInput) =>
  | { status: "ignored" }
  | { status: "accepted"; eventType: string } {
  const acceptSessionDeletion = createSessionDeletionDeduplicator()
  return (event) => {
    if (!matchesGlobalEventDirectory(event, input.directory) || !event.payload) return { status: "ignored" }
    if (!acceptSessionDeletion(event.payload)) return { status: "ignored" }
    if (toolProgressSuperseded(event.payload)) return { status: "ignored" }
    const eventType = typeof event.payload.type === "string" ? event.payload.type : ""
    const data = JSON.stringify(event.payload)
    const writes = input.write(data)
    if (eventType === Bus.InstanceDisposed.type) {
      void writes.then(() => input.closeAfterDelivery())
    }
    return { status: "accepted", eventType }
  }
}

const LogReadResponse = z.object({
  directory: z.string(),
  path: z.string(),
  file: z.string(),
  lines: z.string().array(),
})
const LogFileInfo = z.object({
  name: z.string(),
  path: z.string(),
  size: z.number(),
  modified: z.string(),
  current: z.boolean(),
})
const LogFilesResponse = z.object({
  directory: z.string(),
  current: z.string(),
  files: LogFileInfo.array(),
})
const LogFileNotFoundResponse = {
  description: "The requested or current log file is unavailable",
  content: { "application/json": { schema: resolver(Log.FileNotFoundError.Schema) } },
}

const logLines = httpQueryLimit(5000)
const logLineCount = z.pipe(logLines.in, logLines.out.default(500))
const LogReadQuery = z
  .object({
    file: Log.FileName.optional(),
    n: logLineCount,
  })
  .strict()

export function resetAppRouteFactoriesForOpenApi() {
  ProjectRoutes.reset()
  ConfigRoutes.reset()
  ChannelRoutes.reset()
  resetExperimentalRouteFactoriesForOpenApi()
  SessionRoutes.reset()
  PermissionRoutes.reset()
  QuestionRoutes.reset()
  ProviderRoutes.reset()
  QuickNoteRoutes.reset()
  BrowserPreviewRoutes.reset()
  InteractiveArtifactRoutes.reset()
  EngineRoutes.reset()
  MailboxRoutes.reset()
  ExportRoutes.reset()
  FileRoutes.reset()
  AttachmentRoutes.reset()
  McpRoutes.reset()
  PtyRoutes.reset()
}

export function AppRoutes() {
  return new Hono()
    .onError(serverErrorResponse)
    .get("/doc", async (c) => {
      return c.json(await generateOpenApi({ AppRoutes, resetAppRouteFactoriesForOpenApi }))
    })
    .route("/project", ProjectRoutes())
    .route("/terminal", TerminalRoutes())
    .route("/config", ConfigRoutes())
    .route("/channel", ChannelRoutes())
    .route("/experimental", ExperimentalRoutes())
    .route("/session", SessionRoutes())
    .route("/continuous-goal", ContinuousGoalRoutes())
    .route("/permission", PermissionRoutes())
    .route("/question", QuestionRoutes())
    .route("/provider", ProviderRoutes())
    .route("/skill", SkillRoutes())
    .route("/mission-skill", MissionSkillRoutes())
    .route("/expert-squad", ExpertSquadRoutes())
    .route("/browser", BrowserRoutes())
    .route("/computer", ComputerRoutes())
    .route("/chat", ConversationCapabilityRoutes("chat"))
    .route("/work", ConversationCapabilityRoutes("work"))
    .route("/panel", PanelRoutes())
    .route("/coding", CodingRoutes())
    .route("/gateway", GatewayRoutes())
    .route("/mission", MissionRoutes())
    .route("/work-ledger", WorkLedgerRoutes())
    .route("/space", ArtifactSpaceRoutes())
    .route("/mailbox", MailboxRoutes())
    .route("/api/v1", QuickNoteRoutes())
    .route("/", BrowserPreviewRoutes())
    .route("/", InteractiveArtifactRoutes())
    .post(
      "/shutdown",
      describeRoute({
        summary: "Shutdown the server",
        description: "Gracefully abort live execution state and stop the current process.",
        operationId: "server.shutdown",
        responses: {
          200: {
            description: "Shutdown admitted",
            content: {
              "application/json": {
                schema: resolver(z.object({ ok: z.boolean(), occurrenceID: z.string().optional() })),
              },
            },
          },
          409: {
            description: "Supervisor identity mismatch, or a live lifecycle occurrence owns the process",
            content: {
              "application/json": {
                schema: resolver(z.object({ ok: z.boolean(), occurrenceID: z.string().optional() })),
              },
            },
          },
          503: ShutdownUnavailableResponse,
        },
      }),
      validateEmptyOptionalJsonBody,
      async (c) => {
        const declaredSource = c.req.header("x-opencorvus-shutdown-source")
        const source = declaredSource === "tauri-supervisor" ? declaredSource : "http-client"
        const processOccurrenceID = c.req.header("x-opencorvus-process-occurrence")?.trim()
        if (
          source === "tauri-supervisor" &&
          (!processOccurrenceID || processOccurrenceID !== Env.snapshot().OPENCORVUS_PROCESS_OCCURRENCE_ID)
        ) {
          log.warn("shutdown supervisor occurrence identity mismatch", { processOccurrenceID })
          return c.json({ ok: false }, 409)
        }
        const admission = admitServerShutdown({
          source,
          reason: "http.shutdown",
          ...(processOccurrenceID ? { processOccurrenceID } : {}),
        })
        if (!admission.admitted) {
          if (admission.reason === "unavailable") {
            log.warn("shutdown requested without registered shutdown handler")
            return c.json({ ok: false }, 503)
          }
          log.warn("shutdown refused by a live lifecycle occurrence", { live: admission.live })
          return c.json({ ok: false, occurrenceID: admission.live.id }, 409)
        }
        log.info("shutdown admitted", { source, processOccurrenceID, occurrenceID: admission.occurrence.id })
        return c.json({ ok: true, occurrenceID: admission.occurrence.id })
      },
    )
    .post(
      "/restart",
      describeRoute({
        summary: "Restart the server",
        description: "Admit a standalone server replacement with the same arguments. Managed, contained or init processes must restart through their existing launcher.",
        operationId: "server.restart",
        responses: {
          200: {
            description: "Restart admitted",
            content: {
              "application/json": {
                schema: resolver(z.object({ ok: z.boolean(), occurrenceID: z.string().optional() })),
              },
            },
          },
          409: {
            description: "A live lifecycle occurrence owns the process",
            content: {
              "application/json": {
                schema: resolver(z.object({ ok: z.boolean(), occurrenceID: z.string().optional() })),
              },
            },
          },
          503: {
            description: "Restart unavailable for this physical process owner",
            content: { "application/json": { schema: resolver(z.object({ ok: z.literal(false), name: z.literal("ServerRestartUnavailableError"),
              data: z.object({ reason: RestartUnavailableReason, message: z.string() }) })) } },
          },
        },
      }),
      async (c) => {
        const admission = await admitServerRestart("server.restart")
        if (!admission.admitted) {
          if (admission.reason === "unavailable") {
            log.warn("restart unavailable for current process owner", admission.detail
              ? { reason: admission.detail.reason, detail: admission.detail.message }
              : { reason: "handler_unavailable" })
            return c.json({ ok: false, name: "ServerRestartUnavailableError", data: admission.detail ?? {
              reason: "handler_unavailable", message: "Server restart handler is unavailable",
            } }, 503)
          }
          log.warn("restart refused by a live lifecycle occurrence", { live: admission.live })
          return c.json({ ok: false, occurrenceID: admission.live.id }, 409)
        }
        log.info("restart admitted; spawning replacement after the HTTP response releases the listener", {
          occurrenceID: admission.occurrence.id,
        })
        c.header("connection", "close")
        return c.json({ ok: true, occurrenceID: admission.occurrence.id })
      },
    )
    .get(
      "/lifecycle/:occurrenceID",
      describeRoute({
        summary: "Get a server lifecycle occurrence",
        description:
          "Return the state of an admitted shutdown or restart occurrence. A completed shutdown is unobservable from inside the process, so `executing` is the last state a successful one shows.",
        operationId: "server.lifecycle",
        responses: {
          200: {
            description: "Lifecycle occurrence state",
            content: {
              "application/json": {
                schema: resolver(ServerLifecycleOccurrenceResponse),
              },
            },
          },
          404: {
            description: "Unknown lifecycle occurrence",
            content: {
              "application/json": {
                schema: resolver(z.object({ ok: z.boolean() })),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const occurrence = serverLifecycleOccurrence(c.req.param("occurrenceID"))
        if (!occurrence) return c.json({ ok: false }, 404)
        return c.json(ServerLifecycleOccurrenceResponse.parse(occurrence))
      },
    )
    .route("/", EngineRoutes())
    .route("/export", ExportRoutes())
    .route("/", FileRoutes())
    .route("/attachment", AttachmentRoutes())
    .route("/mcp", McpRoutes())
    .route("/pty", PtyRoutes())
    .route("/plugin", PluginRoutes())
    .post(
      "/instance/dispose",
      describeRoute({
        summary: "Dispose instance",
        description: "Clean up and dispose the current OpenCorvus instance, releasing all resources.",
        operationId: "instance.dispose",
        responses: {
          200: {
            description: "Instance disposed",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400),
          409: OwnedPromptControllersResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validateEmptyOptionalJsonBody,
      async (c) => {
        const {
          ownedPromptControllersError,
          hasProjectOwnedPromptControllers,
          retireProjectIdleStandbyPromptControllers,
        } = await import("@/engine/runtime")
        await retireProjectIdleStandbyPromptControllers()
        if (hasProjectOwnedPromptControllers()) {
          throw ownedPromptControllersError("instance.dispose")
        }
        await Instance.dispose()
        return c.json(true)
      },
    )
    .get(
      "/path",
      describeRoute({
        summary: "Get paths",
        description: "Retrieve the current working directory and related path information for the OpenCorvus instance.",
        operationId: "path.get",
        responses: {
          200: {
            description: "Path",
            content: {
              "application/json": {
                schema: resolver(
                  z
                    .object({
                      home: z.string(),
                      state: z.string(),
                      config: z.string(),
                      worktree: z.string(),
                      directory: z.string(),
                    })
                    .meta({
                      ref: "Path",
                    }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => {
        return c.json({
          home: Global.Path.home,
          state: Global.Path.state,
          config: Global.Path.config,
          worktree: Instance.worktree,
          directory: Instance.directory,
        })
      },
    )
    .route("/", VcsRoutes(log))
    .get(
      "/command",
      describeRoute({
        summary: "List commands",
        description: "Get a list of all available commands in the OpenCorvus system.",
        operationId: "command.list",
        parameters: [
          {
            name: "x-opencorvus-command-resolve",
            in: "header",
            required: false,
            description:
              "Percent-encoded command name for exact lookup. The decoded name is trimmed and must be nonblank. This header takes precedence over catalog and returns a single command in an array.",
            schema: { type: "string", minLength: 1 },
          },
        ],
        responses: {
          200: {
            description: "List of commands",
            content: {
              "application/json": {
                schema: resolver(z.union([Command.Info.array(), Command.CatalogEntry.array()])),
              },
            },
          },
          400: badRequestOrNamedErrorResponse(
            "Invalid command query, resolve header, or command definition",
            Command.InvalidDefinitionError.Schema,
          ),
          404: namedErrorResponse("Requested command not found", "NotFoundError"),
          409: namedErrorResponse("Command changed while its template was being read", "CommandProjectionChangedError"),
          500: namedErrorResponse("Command list failed", "UnknownError"),
        },
      }),
      validator("query", z.object({
        catalog: HttpQueryBoolean.optional(),
        experience: ConversationExperience.optional().describe("Limit project MCP prompts to connections assigned to this conversation product."),
      }).strict()),
      async (c) => {
        const { catalog, experience } = c.req.valid("query")
        const resolveHeader = c.req.header("x-opencorvus-command-resolve")
        if (resolveHeader !== undefined) {
          let requested: string
          try {
            requested = decodeURIComponent(resolveHeader).trim()
          } catch {
            return c.json(badRequestBody("Invalid x-opencorvus-command-resolve header"), 400)
          }
          if (!requested) {
            return c.json(badRequestBody("x-opencorvus-command-resolve header must not be blank"), 400)
          }
          const info = await Command.resolveInfo(requested, { experience })
          return c.json([info])
        }
        return c.json(catalog ? await Command.catalog({ experience }) : await Command.list({ experience }))
      },
    )
    .post(
      "/log",
      describeRoute({
        summary: "Write log batch",
        description: "Write one bounded ordered batch of log entries to the server logs.",
        operationId: "app.log",
        responses: {
          200: {
            description: "Log entry written successfully",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "json",
        z
          .object({
            entries: z
              .array(
                z
                  .object({
                    service: z.string().meta({ description: "Service name for the log entry" }),
                    level: z.enum(["debug", "info", "error", "warn"]).meta({ description: "Log level" }),
                    message: z.string().meta({ description: "Log message" }),
                    extra: z
                      .record(z.string(), z.unknown())
                      .optional()
                      .meta({ description: "Additional metadata for the log entry" }),
                  })
                  .strict(),
              )
              .min(1)
              .max(50),
          })
          .strict(),
      ),
      async (c) => {
        for (const { service, level, message, extra } of c.req.valid("json").entries) {
          const logger = Log.create({ service })
          switch (level) {
            case "debug":
              logger.debug(message, extra)
              break
            case "info":
              logger.info(message, extra)
              break
            case "error":
              logger.error(message, extra)
              break
            case "warn":
              logger.warn(message, extra)
              break
          }
        }

        return c.json(true)
      },
    )
    .get(
      "/log",
      describeRoute({
        summary: "Read logs",
        description: "Read the last N lines from the current or named server log file in the unified log directory.",
        operationId: "log.read",
        responses: {
          200: {
            description: "Log lines",
            content: {
              "application/json": {
                schema: resolver(LogReadResponse),
              },
            },
          },
          ...errors(400),
          404: LogFileNotFoundResponse,
        },
      }),
      validator("query", LogReadQuery),
      async (c) => {
        const query = c.req.valid("query")
        return c.json(await Log.read({ file: query.file, lines: query.n }))
      },
    )
    .get(
      "/log/files",
      describeRoute({
        summary: "List log files",
        description: "List server log files from the unified log directory.",
        operationId: "log.files",
        responses: {
          200: {
            description: "Log files",
            content: {
              "application/json": {
                schema: resolver(LogFilesResponse),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => {
        return c.json({
          directory: Log.directory(),
          current: Log.file(),
          files: await Log.files(),
        })
      },
    )
    .get(
      "/log/export",
      describeRoute({
        summary: "Export log support bundle",
        description:
          "Download every retained server log as a ZIP containing byte-exact raw files, formatted human-readable copies, and a structured diagnostic manifest.",
        operationId: "log.export",
        responses: {
          200: {
            description: "Log support bundle ZIP",
            content: {
              "application/zip": {
                schema: resolver(z.string()),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
      async () => {
        log.info("log support bundle export requested")
        const bundle = await buildLogSupportBundle()
        return new Response(bundle.bytes, {
          status: 200,
          headers: {
            "content-type": "application/zip",
            "content-disposition": `attachment; filename="${bundle.filename}"`,
            "content-length": String(bundle.bytes.byteLength),
            "x-opencorvus-log-file-count": String(bundle.manifest.totals.fileCount),
            "x-opencorvus-log-line-count": String(bundle.manifest.totals.lineCount),
          },
        })
      },
    )
    .get(
      "/log/tail",
      describeRoute({
        summary: "Read recent logs",
        description: "Read the last N lines from the current server log file.",
        operationId: "log.tail",
        responses: {
          200: {
            description: "Log lines",
            content: {
              "application/json": {
                schema: resolver(LogReadResponse),
              },
            },
          },
          ...errors(400),
          404: LogFileNotFoundResponse,
        },
      }),
      validator(
        "query",
        z
          .object({
            n: logLineCount,
          })
          .strict(),
      ),
      async (c) => {
        const n = c.req.valid("query").n
        return c.json(await Log.read({ lines: n }))
      },
    )
    .get(
      "/agent",
      describeRoute({
        summary: "List primary assistants",
        description: "Get the product-facing primary assistants available for direct user sessions.",
        operationId: "app.agents",
        responses: {
          200: {
            description: "List of primary assistants",
            content: {
              "application/json": {
                schema: resolver(NativeAgentInfoSchema.array()),
              },
            },
          },
          ...errors(400),
          409: StoredConfigConflictResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => {
        return c.json(await PrimaryAssistantRegistry.list())
      },
    )
    .get(
      "/formatter",
      describeRoute({
        summary: "Get formatter status",
        description: "Get formatter status",
        operationId: "formatter.status",
        responses: {
          200: {
            description: "Formatter status",
            content: {
              "application/json": {
                schema: resolver(Format.Status.array()),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => {
        return c.json(await Format.status())
      },
    )
    .get(
      "/event",
      describeRoute({
        summary: "Subscribe to events",
        description: "Get events",
        operationId: "event.subscribe",
        responses: {
          ...sseEncodingResponses,
          200: {
            description: "Event stream",
            content: {
              "text/event-stream": {
                schema: resolver(BusEvent.payloads()),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => {
        log.info("event connected")
        const directory = Instance.directory
        c.header("X-Accel-Buffering", "no")
        c.header("X-Content-Type-Options", "nosniff")
        return streamGlobalSSE(c, async (stream, bind) => {
          let heartbeat: ReturnType<typeof setInterval> | undefined
          let unsub = () => {}
          let finishStream = () => {}
          let closed = false
          const releaseWatcher = acquireExternalDeletionWatcher()
          const cleanup = (input?: { closeStream?: boolean; error?: unknown }) => {
            if (closed) return
            closed = true
            if (heartbeat) clearInterval(heartbeat)
            releaseWatcher()
            unsub()
            if (input?.error) {
              log.warn("event stream write failed", { error: errorMessage(input.error) })
            }
            if (input?.closeStream) stream.close()
            finishStream()
          }
          const finished = new Promise<void>((resolve) => {
            finishStream = resolve
          })
          const writer = createSerializedSSEWriter(stream, (error) => cleanup({ error }))
          const writeData = (data: string) => closed ? writer.idle() : writer.write(data)
          const listener = bind(
            createProjectEventSSEListener({
              directory,
              write: writeData,
              closeAfterDelivery: () => cleanup({ closeStream: true }),
            }),
          )
          try {
            GlobalBus.on("event", listener, {
              matches: (event) => matchesGlobalEventDirectory(event, directory),
            })
            unsub = () => GlobalBus.off("event", listener)

            await writeData(JSON.stringify(serverEventPayload(ServerEvent.Connected, {})))
            if (closed) {
              await writer.idle()
              return
            }

            heartbeat = setInterval(
              bind(() => {
                void writeData(JSON.stringify(serverEventPayload(ServerEvent.Heartbeat, {})))
              }),
              10_000,
            )
            heartbeat.unref?.()

            stream.onAbort(() => {
              cleanup()
              log.info("event disconnected")
            })
            await finished
            await writer.idle()
          } finally {
            cleanup()
          }
        })
      },
    )
}
