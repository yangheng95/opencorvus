import { Hono, type Context } from "hono"
import { BrowserConversation, BrowserSessionPath, BrowserTabPath, nativeControlPeer, type BrowserCommand } from "../native-control-peer"
import { sseEncodingResponses, streamGlobalSSE } from "../sse"
import { describeRoute, resolver } from "hono-openapi"
import { z } from "zod"
import {
  browserCancellation, BrowserModeSchema, BrowserOperatorInput, BrowserOperatorNewTab, BrowserOperatorOpen, BrowserOperatorScreenshot,
  BrowserOperatorViewport, BrowserUseError, BrowserErrorCodeSchema, BrowserOperatorAttachTab, BrowserScreencastFrame, type BrowserScreencastFrameEvent,
  BrowserOperatorPage as PageResponse, BrowserDevToolsInput, BrowserDevToolsClearInput, BrowserOperatorEvalInput,
  BrowserInspectElementInput, BrowserDevToolsSnapshot, BrowserDevToolsCleared, BrowserOperatorEvalResult, BrowserInspectResult,
} from "@/browser-use/protocol"
import { getBrowserUseService } from "@/browser-use/service"
import { BAD_REQUEST_SCHEMA, errors, namedErrorResponse, operatorErrorBody, operatorErrorSchema } from "../error"
import { HttpEmptyQuery } from "../query-schema"
import { assertActiveProjectSession } from "../active-project-session"
import { validateEmptyOptionalJsonBody, validator } from "../validator"
import { ArchivedSessionMutationError } from "@/session/archive-target"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Database, eq } from "@/storage/db"

const OperatorScope = BrowserConversation.extend({ directory: z.string().optional() })
const DiscoveryScope = OperatorScope.partial({ sessionID: true })
const OpenRequest = BrowserOperatorOpen.extend(BrowserConversation.shape)
const DevToolsQuery = OperatorScope.extend(BrowserDevToolsInput.shape)
const History = { canGoBack: z.boolean(), canGoForward: z.boolean() }
const MeasuredViewport = z.strictObject({ width: z.number().int().positive(), height: z.number().int().positive() })
const TabsResponse = z.strictObject({
  sessionId: z.string(), tabId: z.string(), mode: BrowserModeSchema, ownership: z.enum(["agent", "human"]),
  viewport: MeasuredViewport, ...History,
  tabs: z.array(z.strictObject({ tabId: z.string(), active: z.boolean(), url: z.string(), title: z.string() })),
})
const CloseResponse = z.strictObject({ sessionId: z.string(), closed: z.literal(true) })
const CloseTabResponse = z.union([TabsResponse, CloseResponse.extend({ tabs: TabsResponse.shape.tabs.max(0), viewport: MeasuredViewport })])
const InputResponse = PageResponse.extend({ ...History, ownership: z.literal("human") })
const ViewportResponse = PageResponse.extend({ viewport: MeasuredViewport, ownership: z.literal("human") })
const ScreenshotResponse = PageResponse.extend({
  ...MeasuredViewport.shape, attachmentUrl: z.string(), sha: z.string(), filename: z.string(),
  mime: z.literal("image/png"), dataBase64: z.string().min(1),
})

const BrowserFailure = operatorErrorSchema(BrowserErrorCodeSchema, "BrowserOperationError")

function failure(error: BrowserUseError) {
  return operatorErrorBody({ code: error.code, message: error.message, details: error.details })
}

function browserErrors() {
  return {
    ...errors(500),
    400: {
      description: "Invalid request or browser operation failure",
      content: { "application/json": { schema: resolver(z.union([BAD_REQUEST_SCHEMA, BrowserFailure])) } },
    },
  }
}

async function operate(c: Context, owner: string, command: BrowserCommand) {
  const peer = await nativeControlPeer(c.req.raw, { kind: "browserOperator", sessionID: owner, command })
  if (peer) return peer
  const service = getBrowserUseService()
  const signal = c.req.raw.signal
  try {
    signal.throwIfAborted()
    if (command.action === "open") return c.json(await service.operatorOpen(owner, command.body, signal))
    const id = command.browserSessionID
    switch (command.action) {
      case "close": return c.json(await service.operatorClose(id, owner, signal))
      case "tabs": return c.json(await service.operatorTabs(id, owner, signal))
      case "newTab": return c.json(await service.operatorNewTab(id, command.body, owner, signal))
      case "attachTab": return c.json(await service.operatorAttachTab(id, command.body, owner, signal))
      case "selectTab": return c.json(await service.operatorSelectTab(id, command.tabId, owner, signal))
      case "closeTab": return c.json(await service.operatorCloseTab(id, command.tabId, owner, signal))
      case "input": return c.json(await service.operatorInput(id, command.body, owner, signal))
      case "viewport": return c.json(await service.operatorViewport(id, command.body, owner, signal))
      case "screenshot": return c.json(await service.operatorScreenshot(id, command.body, owner, signal))
      case "devtools": return c.json(await service.operatorDevTools(id, command.tabId, owner, signal))
      case "devtoolsClear": return c.json(await service.operatorDevToolsClear(id, command.body, owner, signal))
      case "eval": return c.json(await service.operatorEval(id, command.body, owner, signal))
      case "inspect": return c.json(await service.operatorInspect(id, command.body, owner, signal))
    }
  } catch (error) {
    if (error instanceof BrowserUseError) return c.json(failure(error), 400)
    if (signal.aborted && error === signal.reason) return c.json(failure(browserCancellation("BROWSER_REQUEST_CANCELLED")), 400)
    throw error
  }
}

const BrowserOwnershipResponse = z
  .object({
    sessionId: z.string(),
    ownerSessionID: z.string(),
    ownership: z.enum(["agent", "human"]),
    freshObservationRequired: z.boolean().optional(),
    mode: z.string().optional(),
    url: z.string().optional(),
    title: z.string().optional(),
  })
  .strict()

// The event name travels in the SSE event field. The SDK yields the decoded data field.
const BrowserStreamData = z.union([
  BrowserOwnershipResponse.describe("ready"),
  BrowserScreencastFrame.describe("frame"),
])

const BrowserSessionListResponse = z
  .object({
    sessions: z.array(BrowserOwnershipResponse),
  })
  .strict()

async function control(c: Context, browserSessionID: string, sessionID: string, action: "takeover" | "return") {
  const peer = await nativeControlPeer(c.req.raw, { kind: "browser", action, sessionID, browserSessionID })
  if (peer) return peer
  const service = getBrowserUseService()
  try {
    c.req.raw.signal.throwIfAborted()
    return c.json(action === "takeover"
      ? await service.takeover(browserSessionID, sessionID)
      : await service.returnControl(browserSessionID, sessionID, c.req.raw.signal))
  } catch (error) {
    if (error instanceof BrowserUseError) return c.json(failure(error), 400)
    throw error
  }
}

export function BrowserRoutes() {
  return new Hono()
    .post(
      "/sessions/open",
      describeRoute({
        summary: "Open a browser session for a conversation",
        operationId: "browser.open",
        responses: {
          200: { description: "Open a browser session for a conversation", content: { "application/json": { schema: resolver(TabsResponse) } } },
          ...errors(404),
          409: namedErrorResponse("Session or bound task is archived", ArchivedSessionMutationError.Schema),
          ...browserErrors(),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", OpenRequest),
      async (c) => {
        const { sessionID, ...body } = c.req.valid("json")
        const session = await assertActiveProjectSession(sessionID)
        if (session.time.archived !== undefined) {
          throw new ArchivedSessionMutationError({
            sessionID: session.id,
            archivedAt: session.time.archived,
            message: `Session ${session.id} is archived and cannot open a browser session until restored`,
          })
        }
        const boundTaskID = taskIDForSession(session.id)
        if (boundTaskID) {
          const archivedTask = Database.use((db) =>
            db
              .select({ archivedAt: EngineTaskTable.time_archived })
              .from(EngineTaskTable)
              .where(eq(EngineTaskTable.id, boundTaskID))
              .get(),
          )
          if (archivedTask?.archivedAt !== null && archivedTask?.archivedAt !== undefined) {
            throw new ArchivedSessionMutationError({
              sessionID: session.id,
              archivedAt: archivedTask.archivedAt,
              message: `Task ${boundTaskID} is archived and cannot open a browser session until restored`,
            })
          }
        }
        return operate(c, sessionID, { action: "open", body })
      },
    )
    .post(
      "/:browserSessionID/close",
      describeRoute({
        summary: "Close a browser session and its managed tabs",
        operationId: "browser.close",
        responses: {
          200: { description: "Close a browser session and its managed tabs", content: { "application/json": { schema: resolver(CloseResponse) } } },
          ...browserErrors(),
        },
      }),
      validator("param", BrowserSessionPath),
      validator("query", OperatorScope),
      validateEmptyOptionalJsonBody,
      (c) => {
        return operate(c, c.req.valid("query").sessionID, {
          action: "close", ...c.req.valid("param"),
        })
      },
    )
    .get(
      "/:browserSessionID/tabs",
      describeRoute({
        summary: "List managed tabs, selection, viewport and navigation history",
        operationId: "browser.tabs",
        responses: {
          200: { description: "List managed tabs, selection, viewport and navigation history", content: { "application/json": { schema: resolver(TabsResponse) } } },
          ...browserErrors(),
        },
      }),
      validator("param", BrowserSessionPath),
      validator("query", OperatorScope),
      (c) => {
        return operate(c, c.req.valid("query").sessionID, {
          action: "tabs", ...c.req.valid("param"),
        })
      },
    )
    .post(
      "/:browserSessionID/tabs",
      describeRoute({
        summary: "Open and select a new browser tab",
        operationId: "browser.newTab",
        responses: {
          200: { description: "Open and select a new browser tab", content: { "application/json": { schema: resolver(TabsResponse) } } },
          ...browserErrors(),
        },
      }),
      validator("param", BrowserSessionPath),
      validator("query", OperatorScope),
      validator("json", BrowserOperatorNewTab.optional()),
      (c) => {
        return operate(c, c.req.valid("query").sessionID, {
          action: "newTab", ...c.req.valid("param"), body: c.req.valid("json") ?? {},
        })
      },
    )
    .post(
      "/:browserSessionID/tabs/attach",
      describeRoute({
        summary: "Attach and select an existing real browser tab",
        operationId: "browser.attachTab",
        responses: {
          200: { description: "Managed tabs after attachment", content: { "application/json": { schema: resolver(TabsResponse) } } },
          ...browserErrors(),
        },
      }),
      validator("param", BrowserSessionPath),
      validator("query", OperatorScope),
      validator("json", BrowserOperatorAttachTab),
      (c) => operate(c, c.req.valid("query").sessionID, {
        action: "attachTab", ...c.req.valid("param"), body: c.req.valid("json"),
      }),
    )
    .post(
      "/:browserSessionID/tabs/:tabId/select",
      describeRoute({
        summary: "Select the active browser tab",
        operationId: "browser.selectTab",
        responses: {
          200: { description: "Select the active browser tab", content: { "application/json": { schema: resolver(TabsResponse) } } },
          ...browserErrors(),
        },
      }),
      validator("param", BrowserTabPath),
      validator("query", OperatorScope),
      validateEmptyOptionalJsonBody,
      (c) => {
        return operate(c, c.req.valid("query").sessionID, {
          action: "selectTab", ...c.req.valid("param"),
        })
      },
    )
    .delete(
      "/:browserSessionID/tabs/:tabId",
      describeRoute({
        summary: "Close a browser tab and report the surviving selection",
        operationId: "browser.closeTab",
        responses: {
          200: { description: "Close a browser tab and report the surviving selection", content: { "application/json": { schema: resolver(CloseTabResponse) } } },
          ...browserErrors(),
        },
      }),
      validator("param", BrowserTabPath),
      validator("query", OperatorScope),
      validateEmptyOptionalJsonBody,
      (c) => {
        return operate(c, c.req.valid("query").sessionID, {
          action: "closeTab", ...c.req.valid("param"),
        })
      },
    )
    .post(
      "/:browserSessionID/input",
      describeRoute({
        summary: "Take control and send browser input or navigation",
        operationId: "browser.input",
        responses: {
          200: { description: "Take control and send browser input or navigation", content: { "application/json": { schema: resolver(InputResponse) } } },
          ...browserErrors(),
        },
      }),
      validator("param", BrowserSessionPath),
      validator("query", OperatorScope),
      validator("json", BrowserOperatorInput),
      (c) => {
        return operate(c, c.req.valid("query").sessionID, {
          action: "input", ...c.req.valid("param"), body: c.req.valid("json"),
        })
      },
    )
    .post(
      "/:browserSessionID/viewport",
      describeRoute({
        summary: "Resize the viewport in CSS pixels or restore the native browser viewport",
        operationId: "browser.viewport",
        responses: {
          200: { description: "Resize the browser viewport in CSS pixels", content: { "application/json": { schema: resolver(ViewportResponse) } } },
          ...browserErrors(),
        },
      }),
      validator("param", BrowserSessionPath),
      validator("query", OperatorScope),
      validator("json", BrowserOperatorViewport),
      (c) => {
        return operate(c, c.req.valid("query").sessionID, {
          action: "viewport", ...c.req.valid("param"), body: c.req.valid("json"),
        })
      },
    )
    .get(
      "/:browserSessionID/devtools",
      describeRoute({
        summary: "Read tab logs, requests and performance without taking control",
        operationId: "browser.devtools",
        responses: {
          200: { description: "Bounded tab telemetry and live timings", content: { "application/json": { schema: resolver(BrowserDevToolsSnapshot) } } },
          ...browserErrors(),
        },
      }),
      validator("param", BrowserSessionPath),
      validator("query", DevToolsQuery),
      (c) => {
        const { sessionID, tabId } = c.req.valid("query")
        return operate(c, sessionID, { action: "devtools", ...c.req.valid("param"), tabId })
      },
    )
    .post(
      "/:browserSessionID/devtools/clear",
      describeRoute({
        summary: "Clear tab console, network or all telemetry without taking control",
        operationId: "browser.devtoolsClear",
        responses: {
          200: { description: "Cleared telemetry scope", content: { "application/json": { schema: resolver(BrowserDevToolsCleared) } } },
          ...browserErrors(),
        },
      }),
      validator("param", BrowserSessionPath),
      validator("query", OperatorScope),
      validator("json", BrowserDevToolsClearInput.optional()),
      (c) => {
        return operate(c, c.req.valid("query").sessionID, {
          action: "devtoolsClear", ...c.req.valid("param"), body: c.req.valid("json") ?? {},
        })
      },
    )
    .post(
      "/:browserSessionID/eval",
      describeRoute({
        summary: "Take human control and evaluate a JavaScript expression in the tab",
        operationId: "browser.eval",
        responses: {
          200: { description: "Value preview or JavaScript exception and execution time", content: { "application/json": { schema: resolver(BrowserOperatorEvalResult) } } },
          ...browserErrors(),
        },
      }),
      validator("param", BrowserSessionPath),
      validator("query", OperatorScope),
      validator("json", BrowserOperatorEvalInput),
      (c) => {
        return operate(c, c.req.valid("query").sessionID, {
          action: "eval", ...c.req.valid("param"), body: c.req.valid("json"),
        })
      },
    )
    .post(
      "/:browserSessionID/inspect",
      describeRoute({
        summary: "Inspect an element by viewport coordinates or CSS selector without taking control",
        operationId: "browser.inspect",
        responses: {
          200: { description: "Element identity, geometry, attributes and computed styles", content: { "application/json": { schema: resolver(BrowserInspectResult) } } },
          ...browserErrors(),
        },
      }),
      validator("param", BrowserSessionPath),
      validator("query", OperatorScope),
      validator("json", BrowserInspectElementInput),
      (c) => {
        return operate(c, c.req.valid("query").sessionID, {
          action: "inspect", ...c.req.valid("param"), body: c.req.valid("json"),
        })
      },
    )
    .post(
      "/:browserSessionID/screenshot",
      describeRoute({
        summary: "Capture and store a PNG screenshot of a browser tab",
        operationId: "browser.screenshot",
        responses: {
          200: { description: "Capture and store a PNG screenshot of a browser tab", content: { "application/json": { schema: resolver(ScreenshotResponse) } } },
          ...browserErrors(),
        },
      }),
      validator("param", BrowserSessionPath),
      validator("query", OperatorScope),
      validator("json", BrowserOperatorScreenshot.optional()),
      (c) => {
        return operate(c, c.req.valid("query").sessionID, {
          action: "screenshot", ...c.req.valid("param"), body: c.req.valid("json") ?? {},
        })
      },
    )
    .get(
      "/sessions",
      describeRoute({
        summary: "Discover browser sessions in the selected Project",
        description: "Omit sessionID to list only this Project instance's local sessions. Supply sessionID to list one conversation's sessions on its owning process. Individual operations require that conversation ID.",
        operationId: "browser.sessions",
        responses: {
          200: {
            description: "Active browser sessions",
            content: { "application/json": { schema: resolver(BrowserSessionListResponse) } },
          },
          ...errors(400, 500),
        },
      }),
      validator("query", DiscoveryScope),
      async (c) => {
        const { sessionID } = c.req.valid("query")
        if (sessionID) {
          const result = await nativeControlPeer(c.req.raw, { kind: "list", sessionID })
          if (result) return result
        }
        return c.json({
          sessions: sessionID
            ? getBrowserUseService().listSessionsForConversation(sessionID)
            : getBrowserUseService().listAllSessions(),
        })
      },
    )
    .post(
      "/:browserSessionID/takeover",
      describeRoute({
        summary: "Take over a Browser Use session for human co-browsing",
        operationId: "browser.takeover",
        responses: {
          200: {
            description: "Updated browser ownership",
            content: { "application/json": { schema: resolver(BrowserOwnershipResponse) } },
          },
          ...browserErrors(),
        },
      }),
      validator("param", BrowserSessionPath),
      validator("query", OperatorScope),
      validateEmptyOptionalJsonBody,
      (c) => control(c, c.req.valid("param").browserSessionID, c.req.valid("query").sessionID, "takeover"),
    )
    .post(
      "/:browserSessionID/return",
      describeRoute({
        summary: "Return a Browser Use session to agent control",
        operationId: "browser.return",
        responses: {
          200: {
            description: "Updated browser ownership",
            content: { "application/json": { schema: resolver(BrowserOwnershipResponse) } },
          },
          ...browserErrors(),
        },
      }),
      validator("param", BrowserSessionPath),
      validator("query", OperatorScope),
      validateEmptyOptionalJsonBody,
      (c) => control(c, c.req.valid("param").browserSessionID, c.req.valid("query").sessionID, "return"),
    )
    .get(
      "/:browserSessionID/stream",
      describeRoute({
        summary: "Stream live CDP screencast frames for a Browser Use session over SSE",
        operationId: "browser.stream",
        responses: {
          ...sseEncodingResponses,
          200: {
            description: "Server-Sent Events with ready (ownership) followed by frame (screencast image) events",
            content: { "text/event-stream": { schema: resolver(BrowserStreamData) } },
          },
          ...browserErrors(),
        },
      }),
      validator("param", BrowserSessionPath),
      validator("query", OperatorScope),
      async (c) => {
        const { browserSessionID } = c.req.valid("param")
        const { sessionID } = c.req.valid("query")
        const peer = await nativeControlPeer(c.req.raw, { kind: "browser", action: "stream", sessionID, browserSessionID })
        if (peer) return peer
        const service = getBrowserUseService()
        let existing
        try {
          existing = service.getOwnership(browserSessionID, sessionID)
        } catch (error) {
          if (error instanceof BrowserUseError) return c.json(failure(error), 400)
          throw error
        }
        return streamGlobalSSE(c, async (stream, bind) => {
          const consumer = new AbortController()
          const done = Promise.withResolvers<void>()
          let closed = false
          const finish = () => {
            closed = true
            consumer.abort()
            done.resolve()
          }
          stream.onAbort(finish)
          // A late subscriber can receive the current frame immediately. Keep one
          // latest frame while writing ready or waiting on a slow connection.
          let pending: BrowserScreencastFrameEvent["payload"] | undefined
          let writing = true
          async function flush() {
            writing = true
            while (!closed && pending) {
              const frame = pending
              pending = undefined
              await stream.writeSSE({ event: "frame", data: JSON.stringify(BrowserScreencastFrame.parse(frame)) })
            }
            writing = false
          }
          const unsubscribe = await service.subscribeScreencast(
            browserSessionID, sessionID,
            bind((frame) => {
              if (closed) return
              pending = frame
              if (!writing) void flush().catch(finish)
            }),
            bind(finish),
            AbortSignal.any([c.req.raw.signal, consumer.signal]),
          )
          try {
            if (!closed) await stream.writeSSE({ event: "ready", data: JSON.stringify(BrowserOwnershipResponse.parse(existing)) })
            void flush().catch(finish)
            await done.promise
          } finally {
            await unsubscribe()
          }
        })
      },
    )
}
