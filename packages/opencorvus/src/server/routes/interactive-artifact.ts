import { findInteractiveArtifact, McpAppLifecycleChanged } from "@/interactive-artifact/persist"
import { InteractiveArtifactRecord } from "@/interactive-artifact/schema"
import { handleMcpAppHostRequest, McpAppHostRequest } from "@/interactive-artifact/mcp-app-host"
import { GlobalBus } from "@/bus/global"
import { Identifier } from "@/id/id"
import { MCP } from "@/mcp"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { sessionExistsInProjectGeneration } from "@/session/retention-read"
import { SessionWakeHub } from "@/session/wake-hub"
import { NotFoundError } from "@/storage/db"
import { lazy } from "@opencorvus-ai/util/lazy"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import { errors, namedErrorResponse } from "../error"
import { HttpEmptyQuery } from "../query-schema"
import { sseEncodingResponses, createSerializedSSEWriter, streamGlobalSSE } from "../sse"
import { McpAppHostEvent } from "@opencorvus-ai/transport-protocol"

const SessionIDParam = Identifier.schema("session")

export const InteractiveArtifactRoutes = lazy(() =>
  new Hono()
    .get(
      "/session/:sessionID/interactive-artifact/:artifactID",
      describeRoute({
        summary: "Read session interactive artifact",
        description:
          "Return one message-owned interactive artifact from the producing session. The artifact payload is the only renderer content source.",
        operationId: "interactiveArtifact.readSessionArtifact",
        responses: {
          200: {
            description: "Interactive artifact",
            content: {
              "application/json": {
                schema: resolver(InteractiveArtifactRecord),
              },
            },
          },
          ...errors(400, 404),
          500: namedErrorResponse("Interactive artifact payload is corrupt", "InteractiveArtifactCorruptionError"),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionIDParam,
          artifactID: z.string().min(1),
        }),
      ),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const { sessionID, artifactID } = c.req.valid("param")
        const artifact = findInteractiveArtifact({
          sessionID,
          artifactID,
          projectID: Instance.project.id,
        })
        if (!artifact) throw new NotFoundError({ message: `Interactive artifact not found: ${artifactID}` })
        c.header("Cache-Control", "no-store")
        return c.json(artifact)
      },
    )
    .post(
      "/session/:sessionID/interactive-artifact/:artifactID/mcp-app/request",
      describeRoute({
        summary: "Forward an MCP App request",
        description:
          "Forward one stable MCP Apps request through the exact MCP server binding owned by the message artifact. The client cannot select a server.",
        operationId: "interactiveArtifact.requestMcpApp",
        responses: {
          200: {
            description: "MCP protocol result",
            content: {
              "application/json": {
                schema: resolver(z.record(z.string(), z.unknown())),
              },
            },
          },
          ...errors(400, 404),
          403: namedErrorResponse("MCP App request is outside the bound authority", "McpAppHostForbiddenError"),
          409: namedErrorResponse(
            "Interactive artifact context is immutable after assistant completion",
            "ImmutableContentError",
          ),
          500: namedErrorResponse(
            "Interactive artifact payload is corrupt or MCP App request failed",
            "InteractiveArtifactCorruptionError",
            "UnknownError",
          ),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionIDParam,
          artifactID: z.string().min(1),
        }),
      ),
      validator("query", HttpEmptyQuery),
      validator("json", McpAppHostRequest),
      async (c) => {
        const { sessionID, artifactID } = c.req.valid("param")
        try {
          return c.json(
            await handleMcpAppHostRequest({
              sessionID,
              artifactID,
              request: c.req.valid("json"),
              signal: c.req.raw.signal,
            }),
          )
        } catch (error) {
          if (error instanceof Session.ImmutableContentError) {
            return c.json(
              {
                name: "ImmutableContentError" as const,
                data: { code: error.code, message: error.message },
              },
              409,
            )
          }
          throw error
        }
      },
    )
    .get(
      "/session/:sessionID/interactive-artifact/:artifactID/mcp-app/events",
      describeRoute({
        summary: "Subscribe to MCP App capability changes",
        description:
          "Authorize each connection with a currently subscribed message-owned MCP App artifact, then stream session artifact lifecycle changes and project MCP capability changes for Overlay-side exact artifact and server filtering.",
        operationId: "interactiveArtifact.eventsMcpApp",
        responses: {
          ...sseEncodingResponses,
          200: {
            description: "MCP App Host event stream",
            content: { "text/event-stream": { schema: resolver(McpAppHostEvent) } },
          },
          ...errors(400, 404),
          500: namedErrorResponse("Interactive artifact payload is corrupt", "InteractiveArtifactCorruptionError"),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionIDParam,
          artifactID: z.string().min(1),
        }),
      ),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const { sessionID, artifactID } = c.req.valid("param")
        const artifact = findInteractiveArtifact({
          sessionID,
          artifactID,
          projectID: Instance.project.id,
        })
        if (!artifact) throw new NotFoundError({ message: `Interactive artifact not found: ${artifactID}` })
        if (artifact.payload.renderer !== "mcp-app@1") {
          throw new NotFoundError({ message: `Interactive artifact is not an MCP App: ${artifactID}` })
        }
        const directory = Instance.directory
        const projectID = Instance.project.id
        const projectGeneration = Instance.projectGeneration
        c.header("X-Accel-Buffering", "no")
        c.header("X-Content-Type-Options", "nosniff")
        return streamGlobalSSE(c, async (stream, bind) => {
          let heartbeat: ReturnType<typeof setInterval> | undefined
          let finishStream = () => {}
          let closed = false
          const stops: Array<() => void> = []
          const finished = new Promise<void>((resolve) => {
            finishStream = resolve
          })
          const cleanup = (closeStream = false) => {
            if (closed) return
            closed = true
            if (heartbeat) clearInterval(heartbeat)
            for (const stop of stops) stop()
            if (closeStream) stream.close()
            finishStream()
          }
          const writer = createSerializedSSEWriter(stream, () => cleanup())
          const write = (event: z.output<typeof McpAppHostEvent>) => {
            if (!closed) void writer.write(JSON.stringify(event))
          }
          const checkRetirement = bind(() => {
            if (!closed && !sessionExistsInProjectGeneration(sessionID, projectID, projectGeneration)) {
              cleanup(true)
            }
          })
          const subscribe = (
            event: typeof MCP.ToolsChanged | typeof MCP.ResourcesChanged | typeof MCP.PromptsChanged,
            type: Extract<McpAppHostEvent, { serverID: string }>["type"],
          ) => {
            const listener = bind((envelope: import("@/bus/global").GlobalEvent) => {
              const changedServerID = envelope.payload?.properties?.server
              if (typeof changedServerID !== "string") return
              write({ type, serverID: changedServerID })
            })
            GlobalBus.on("event", listener, {
              matches: (value) => value.directory === directory && value.payload?.type === event.type,
            })
            stops.push(() => GlobalBus.off("event", listener))
          }
          try {
            stops.push(
              SessionWakeHub.subscribe({
                sessionID,
                projectID,
                sources: ["deleted"],
                onWake: checkRetirement,
              }),
            )
            subscribe(MCP.ToolsChanged, "tools/list_changed")
            subscribe(MCP.ResourcesChanged, "resources/list_changed")
            subscribe(MCP.PromptsChanged, "prompts/list_changed")
            {
              const listener = bind((envelope: import("@/bus/global").GlobalEvent) => {
                const changedArtifactID = envelope.payload?.properties?.artifactID
                if (typeof changedArtifactID !== "string") return
                write({ type: "mcp-app.lifecycle_changed", artifactID: changedArtifactID })
              })
              GlobalBus.on("event", listener, {
                matches: (value) => value.directory === directory && value.payload?.type === McpAppLifecycleChanged.type
                  && value.payload?.properties?.sessionID === sessionID,
              })
              stops.push(() => GlobalBus.off("event", listener))
            }
            checkRetirement()
            if (!closed) {
              write({ type: "mcp-app.connected" })
              heartbeat = setInterval(bind(() => write({ type: "mcp-app.heartbeat" })), 10_000)
              heartbeat.unref?.()
            }
            stream.onAbort(() => cleanup())
            await finished
            await writer.idle()
          } finally {
            cleanup()
          }
        })
      },
    ),
)
