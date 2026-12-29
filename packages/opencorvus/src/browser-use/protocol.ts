import { stripVTControlCharacters } from "node:util"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"

export const BROWSER_RPC_TIMEOUT_MS = 60_000

export const BROWSER_USE_TOOL_IDS = [
  "browser_session",
  "browser_observe",
  "browser_act",
  "browser_eval",
] as const


export const BROWSER_USE_TOOL_ID_SET = new Set<string>(BROWSER_USE_TOOL_IDS)

export const BROWSER_USE_SCREENSHOT_TOOL_IDS = ["browser_observe", "browser_act"] as const

export const BrowserModeSchema = z.enum(["isolated", "extension", "remote_debugging", "attached_chrome", "cdp_endpoint"])
export type BrowserMode = z.infer<typeof BrowserModeSchema>

export const DEFAULT_BROWSER_USE_CONFIG = Object.freeze({
  enabled: true,
  mode: "isolated" as const,
  cdp_endpoint: null,
  allowed_origins: [] as string[],
  blocked_origins: [] as string[],
  allow_private_network: false,
})

const ALLOWED_CDP_ENDPOINT_PROTOCOLS = new Set(["http:", "https:", "ws:", "wss:"])

const CdpEndpointUrlSchema = z
  .string()
  .url()
  .refine(
    (value) => {
      try {
        const parsed = new URL(value)
        return ALLOWED_CDP_ENDPOINT_PROTOCOLS.has(parsed.protocol) && parsed.hostname.length > 0 &&
          (!(parsed.protocol === "ws:" || parsed.protocol === "wss:") || !value.includes("#"))
      } catch {
        return false
      }
    },
    { message: "browser.cdp_endpoint requires an HTTP(S) or WebSocket URL with a host. WebSocket fragments are invalid." },
  )

// Describe defaults for the published schema without applying them while parsing a config layer.
const resolvedBrowserConfig = z.strictObject({
  enabled: z.boolean().meta({ default: DEFAULT_BROWSER_USE_CONFIG.enabled }),
  mode: BrowserModeSchema.meta({ default: DEFAULT_BROWSER_USE_CONFIG.mode }),
  cdp_endpoint: CdpEndpointUrlSchema.nullable().optional(),
  allowed_origins: z.array(z.string().min(1)).meta({ default: DEFAULT_BROWSER_USE_CONFIG.allowed_origins }),
  blocked_origins: z.array(z.string().min(1)).meta({ default: DEFAULT_BROWSER_USE_CONFIG.blocked_origins }),
  allow_private_network: z.boolean().meta({ default: DEFAULT_BROWSER_USE_CONFIG.allow_private_network }),
  headless: z.boolean().optional(),
})

export const BrowserUseConfigSchema = resolvedBrowserConfig.partial()

// Partial layers can supply mode and endpoint independently. Validate after merging.
export const BrowserConnectionSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("cdp_endpoint"), cdp_endpoint: CdpEndpointUrlSchema }),
  z.object({
    mode: BrowserModeSchema.exclude(["cdp_endpoint"]),
    cdp_endpoint: resolvedBrowserConfig.shape.cdp_endpoint,
  }),
])
export type BrowserUseConfig = z.infer<typeof resolvedBrowserConfig>
export type ResolvedBrowserConnection = z.infer<typeof BrowserConnectionSchema>

export function resolveBrowserConnection(input: {
  mode: unknown
  cdp_endpoint?: unknown
}): ResolvedBrowserConnection {
  const parsed = BrowserConnectionSchema.safeParse(input)
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]
  const field = issue?.path.length ? issue.path.join(".") : "connection"
  const message =
    input.mode === "cdp_endpoint"
      ? `Configure a valid HTTP(S) or WebSocket URL for browser.${field} before opening a cdp_endpoint browser session.`
      : `Invalid browser.${field}: ${issue?.message ?? "connection configuration is invalid."}`
  throw new BrowserUseError("BROWSER_ATTACH_FAILED", message, {
    mode: input.mode,
    field,
    reason: issue?.message,
  })
}

export function resolveBrowserUseSettings(
  browser: z.infer<typeof BrowserUseConfigSchema> = {},
  preset?: "auto" | "read-only" | "full-access",
): BrowserUseConfig {
  const merged = {
    ...DEFAULT_BROWSER_USE_CONFIG,
    ...browser,
    allow_private_network: browser.allow_private_network ??
      (preset === "full-access" || DEFAULT_BROWSER_USE_CONFIG.allow_private_network),
  }
  const connection = resolveBrowserConnection(merged)
  return resolvedBrowserConfig.parse({ ...merged, ...connection })
}

export const BrowserErrorCodeSchema = z.enum([
  "BROWSER_DISABLED",
  "BROWSER_SESSION_NOT_FOUND",
  "BROWSER_TAB_NOT_FOUND",
  "STALE_SNAPSHOT",
  "BROWSER_ORIGIN_BLOCKED",
  "BROWSER_SSRF_BLOCKED",
  "BROWSER_HUMAN_TAKEOVER",
  "BROWSER_REQUEST_CANCELLED",
  "BROWSER_STORAGE_EXPORT_FORBIDDEN",
  "BROWSER_ATTACH_FAILED",
  "BROWSER_WEBMCP_UNAVAILABLE",
  "BROWSER_ACTION_FAILED",
  "BROWSER_OPERATION_TIMEOUT",
  "BROWSER_WORKER_ERROR",
])
export type BrowserErrorCode = z.infer<typeof BrowserErrorCodeSchema>

export class BrowserUseError extends NamedError.create("BrowserUseError", z.object({
  code: BrowserErrorCodeSchema,
  message: z.string(),
})) {
  constructor(
    code: BrowserErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {},
    options?: ErrorOptions,
  ) {
    super({ code, message }, options)
    // The host reconstructs the worker's error. Preserve its message verbatim.
    this.message = message
  }

  get code() {
    return this.data.code
  }
}

const BrowserViewportSchema = z
  .object({
    width: z.number().int().min(320).max(3840),
    height: z.number().int().min(240).max(2160),
  })
  .strict()

const BrowserTabId = z.number().int().positive()

export const BrowserSessionParamsSchema = z
  .object({
    action: z.enum(["open", "tabs", "select", "new_tab", "attach_tab", "close", "status", "storage"]),
    browser_tab_id: BrowserTabId.optional(),
    session_id: z.string().min(1).optional(),
    mode: BrowserModeSchema.optional(),
    url: z.string().min(1).optional(),
    viewport: BrowserViewportSchema.optional(),
    tab_id: z.string().min(1).optional(),
    storage_op: z.enum(["export", "import"]).optional(),
    storage_state: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
export type BrowserSessionParams = z.infer<typeof BrowserSessionParamsSchema>

export const BrowserObserveParamsSchema = z
  .object({
    session_id: z.string().min(1),
    tab_id: z.string().min(1).optional(),
    mode: z.enum(["snapshot", "text", "diagnostics", "perf", "webmcp"]).default("snapshot"),
    diff: z.boolean().default(true),
    interactive_only: z.boolean().default(false),
    depth: z.number().int().min(1).max(30).optional(),
    scope_ref: z.string().min(1).optional(),
    frame: z.string().min(1).optional(),
    selector: z.string().min(1).optional(),
    attribute: z.string().min(1).optional(),
    screenshot: z.boolean().default(false),
    boxes: z.boolean().default(false),
  })
  .strict()
  .refine((input) => !(input.scope_ref && input.selector), {
    path: ["selector"],
    message: "Specify either a selector or a scope_ref for one observation.",
  })
export type BrowserObserveParams = z.infer<typeof BrowserObserveParamsSchema>

export const BrowserSelectorProbeSchema = z.union([
  z.object({ matches: z.literal(0) }).strict(),
  z.object({ matches: z.number().int().positive(), first_visible: z.boolean() }).strict(),
])
export type BrowserSelectorProbe = z.infer<typeof BrowserSelectorProbeSchema>

export const BrowserSnapshotObservationSchema = z.discriminatedUnion("snapshot_status", [
  z.object({
    snapshot_status: z.literal("captured"),
    snapshot_id: z.string().min(1),
    snapshot_kind: z.enum(["full", "diff"]),
    aria: z.string(),
  }),
  z.object({ snapshot_status: z.literal("target_missing") }),
])

export const BrowserTextObservationSchema = z.discriminatedUnion("text_status", [
  z.object({ text_status: z.literal("read"), text: z.string(), truncated: z.boolean() }),
  z.object({ text_status: z.literal("target_missing") }),
  z.object({ text_status: z.literal("attribute_missing") }),
])
export type BrowserTextObservation = z.infer<typeof BrowserTextObservationSchema>

const BrowserPointSchema = z.object({
  x: z.number(),
  y: z.number(),
})

const operatorButton = z.enum(["left", "right", "middle"]).optional()
const operatorModifiers = z.array(z.enum(["Alt", "Control", "Meta", "Shift"])).max(4).optional()
const pointer = { ...BrowserPointSchema.shape, button: operatorButton }
export const BrowserOperatorInputActionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("click"), ...pointer, modifiers: operatorModifiers }),
  z.strictObject({ kind: z.literal("dblclick"), ...pointer }),
  z.strictObject({ kind: z.literal("move"), ...BrowserPointSchema.shape }),
  z.strictObject({ kind: z.literal("mousedown"), ...pointer }),
  z.strictObject({ kind: z.literal("mouseup"), ...pointer }),
  z.strictObject({ kind: z.literal("wheel"), ...BrowserPointSchema.shape, deltaX: z.number(), deltaY: z.number() }),
  z.strictObject({ kind: z.literal("type"), text: z.string() }),
  z.strictObject({ kind: z.literal("key"), key: z.string().min(1), modifiers: operatorModifiers }),
  z.strictObject({ kind: z.literal("navigate"), url: z.string().min(1) }),
  z.strictObject({ kind: z.literal("back") }),
  z.strictObject({ kind: z.literal("forward") }),
  z.strictObject({ kind: z.literal("reload") }),
])
export type BrowserOperatorInputAction = z.infer<typeof BrowserOperatorInputActionSchema>

export const BrowserOperatorNewTab = z.strictObject({ url: z.string().min(1).optional() })
export const BrowserOperatorAttachTab = z.strictObject({ browserTabId: BrowserTabId })
export const BrowserOperatorOpen = BrowserOperatorNewTab.extend({
  browserTabId: BrowserTabId.optional(),
  viewport: BrowserViewportSchema.optional(),
  mode: BrowserModeSchema.optional(),
  headless: z.boolean().optional(),
  ownership: z.enum(["human", "agent"]).optional(),
})
const operatorTab = z.string().min(1).optional()
export const BrowserOperatorInput = z.strictObject({ tabId: operatorTab, action: BrowserOperatorInputActionSchema })
export const BrowserOperatorViewport = z.union([
  BrowserViewportSchema.extend({ tabId: operatorTab }),
  z.strictObject({ tabId: operatorTab, reset: z.literal(true) }),
])
export const BrowserOperatorScreenshot = z.strictObject({ tabId: operatorTab, fullPage: z.boolean().optional() })

export const BrowserDevToolsInput = z.strictObject({ tabId: operatorTab })
const BrowserDevToolsScope = z.enum(["console", "network", "all"])
export const BrowserDevToolsClearInput = BrowserDevToolsInput.extend({ scope: BrowserDevToolsScope.optional() })
export const BROWSER_EXPRESSION_LIMIT = 16_000
export const BrowserOperatorEvalInput = BrowserDevToolsInput.extend({
  expression: z.string().trim().min(1).max(BROWSER_EXPRESSION_LIMIT),
})
export const BrowserInspectElementInput = BrowserDevToolsInput.extend({
  x: z.number().optional(), y: z.number().optional(), selector: z.string().trim().min(1).max(4096).optional(),
}).refine(({ x, y, selector }) => selector === undefined
  ? x !== undefined && y !== undefined
  : x === undefined && y === undefined, "Provide either x and y or a CSS selector.")

const entryIdentity = { id: z.string(), timestamp: z.number() }
const BrowserConsoleEntrySchema = z.strictObject({
  ...entryIdentity, level: z.enum(["log", "info", "debug", "warning", "error"]), text: z.string(),
  url: z.string().optional(), lineNumber: z.number().optional(), columnNumber: z.number().optional(),
})
const BrowserPageErrorEntrySchema = z.strictObject({
  ...entryIdentity, message: z.string(), stack: z.string().optional(),
})
const BrowserNetworkEntrySchema = z.strictObject({
  ...entryIdentity, method: z.string(), url: z.string(), resourceType: z.string(),
  status: z.number().optional(), statusText: z.string().optional(), ok: z.boolean().optional(),
  durationMs: z.number().optional(), sizeBytes: z.number().optional(), failureReason: z.string().optional(),
})
export type BrowserConsoleEntry = z.infer<typeof BrowserConsoleEntrySchema>
export type BrowserPageErrorEntry = z.infer<typeof BrowserPageErrorEntrySchema>
export type BrowserNetworkEntry = z.infer<typeof BrowserNetworkEntrySchema>

const BrowserPerfMetricsSchema = z.strictObject({
  ttfbMs: z.number().nullable(), domContentLoadedMs: z.number().nullable(), loadMs: z.number().nullable(),
  resourceCount: z.number(), transferBytes: z.number().nullable(), jsHeapUsedBytes: z.number().nullable(),
})
const BrowserInspectedElementSchema = z.strictObject({
  tag: z.string(), id: z.string().optional(), classes: z.array(z.string()), selector: z.string(),
  role: z.string().optional(), accessibleName: z.string().optional(), textPreview: z.string().max(240).optional(),
  attributes: z.record(z.string(), z.string()),
  rect: z.strictObject({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
  computedStyles: z.strictObject({
    display: z.string(), position: z.string(), color: z.string(), backgroundColor: z.string(),
    fontSize: z.string(), fontFamily: z.string(), fontWeight: z.string(), padding: z.string(),
    margin: z.string(), borderRadius: z.string(), width: z.string(), height: z.string(),
  }),
})
export type BrowserInspectedElement = z.infer<typeof BrowserInspectedElementSchema>

const operatorIdentity = z.strictObject({ sessionId: z.string(), tabId: z.string() })
export const BROWSER_TELEMETRY_LIMITS = { console: 150, pageErrors: 100, network: 150 } as const
export const BrowserOperatorPage = operatorIdentity.extend({
  url: z.string(),
  title: z.string(),
  navigation: z.number().int().nonnegative().optional(),
})
export const BrowserDevToolsSnapshot = BrowserOperatorPage.extend({
  console: z.array(BrowserConsoleEntrySchema).max(BROWSER_TELEMETRY_LIMITS.console),
  pageErrors: z.array(BrowserPageErrorEntrySchema).max(BROWSER_TELEMETRY_LIMITS.pageErrors),
  network: z.array(BrowserNetworkEntrySchema).max(BROWSER_TELEMETRY_LIMITS.network), perf: BrowserPerfMetricsSchema,
})
export const BrowserDevToolsCleared = operatorIdentity.extend({ cleared: BrowserDevToolsScope })
export const BrowserInspectResult = BrowserOperatorPage.extend({
  found: z.boolean(), element: BrowserInspectedElementSchema.optional(),
})
const evaluation = operatorIdentity.extend({ durationMs: z.number(), ownership: z.literal("human") })
export const BrowserOperatorEvalResult = z.discriminatedUnion("ok", [
  evaluation.extend({ ok: z.literal(true), valuePreview: z.string() }),
  evaluation.extend({ ok: z.literal(false), error: z.string() }),
])

const BrowserActionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("navigate"),
      url: z.string().min(1),
      wait_until: z.enum(["load", "domcontentloaded", "networkidle", "commit"]).optional(),
    })
    .strict(),
  z.object({ kind: z.literal("back") }).strict(),
  z.object({ kind: z.literal("forward") }).strict(),
  z.object({ kind: z.literal("reload") }).strict(),
  z
    .object({
      kind: z.literal("click"),
      ref: z.string().min(1).optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      button: z.enum(["left", "right", "middle"]).optional(),
      modifiers: z.array(z.enum(["Alt", "Control", "Meta", "Shift"])).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("dblclick"),
      ref: z.string().min(1).optional(),
      x: z.number().optional(),
      y: z.number().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("hover"),
      ref: z.string().min(1).optional(),
      x: z.number().optional(),
      y: z.number().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("fill"),
      ref: z.string().min(1),
      value: z.string(),
      submit: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("type"),
      ref: z.string().min(1).optional(),
      text: z.string(),
      delay_ms: z.number().int().min(0).max(200).optional(),
      submit: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("press"),
      key: z.string().min(1),
      ref: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("select"),
      ref: z.string().min(1),
      values: z.array(z.string()).min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("check"),
      ref: z.string().min(1),
      checked: z.boolean().default(true),
    })
    .strict(),
  z
    .object({
      kind: z.literal("scroll"),
      ref: z.string().min(1).optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      delta_x: z.number().default(0),
      delta_y: z.number().default(400),
    })
    .strict(),
  z
    .object({
      kind: z.literal("drag"),
      from_ref: z.string().min(1).optional(),
      to_ref: z.string().min(1).optional(),
      from: BrowserPointSchema.optional(),
      to: BrowserPointSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("upload"),
      ref: z.string().min(1),
      files: z.array(z.string().min(1)).min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("download"),
      ref: z.string().min(1),
      destination_dir: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("dialog"),
      decision: z.enum(["accept", "dismiss"]),
      prompt_text: z.string().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("wait"),
      ref: z.string().min(1).optional(),
      text: z.string().min(1).optional(),
      url: z.string().min(1).optional(),
      state: z.enum(["load", "domcontentloaded", "networkidle"]).optional(),
      timeout_ms: z.number().int().min(100).max(30_000).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("webmcp_call"),
      tool_name: z.string().min(1),
      args: z.record(z.string(), z.unknown()).default({}),
    })
    .strict(),
])

export type BrowserAction = z.infer<typeof BrowserActionSchema>

export const BrowserActParamsSchema = z
  .object({
    session_id: z.string().min(1),
    tab_id: z.string().min(1).optional(),
    snapshot_id: z.string().min(1).optional(),
    actions: z.array(BrowserActionSchema).min(1).max(20),
    return_snapshot: z.enum(["diff", "full", "none"]).default("diff"),
    return_screenshot: z.boolean().default(false),
  })
  .strict()
export type BrowserActParams = z.infer<typeof BrowserActParamsSchema>

export const BrowserEvalParamsSchema = z
  .object({
    session_id: z.string().min(1),
    tab_id: z.string().min(1).optional(),
    expression: z.string().min(1),
  })
  .strict()
export type BrowserEvalParams = z.infer<typeof BrowserEvalParamsSchema>

export const BrowserScreencastFrame = z.strictObject({
  sessionId: z.string(),
  tabId: z.string(),
  mimeType: z.enum(["image/jpeg", "image/webp", "image/png"]),
  dataBase64: z.string(),
  width: z.number(),
  height: z.number(),
  url: z.string(),
  title: z.string(),
  timestamp: z.number(),
  navigation: z.number().int().nonnegative().optional(),
})

export interface BrowserScreencastFrameEvent {
  type: "event"
  event: "screencast.frame"
  occurrence: string
  payload: z.infer<typeof BrowserScreencastFrame>
}

interface BrowserSessionClosedEvent {
  type: "event"
  event: "session.closed"
  payload: {
    ownerKey: string
    sessionId: string
    reason: string
  }
}

export type BrowserWorkerEvent =
  | BrowserScreencastFrameEvent
  | { type: "event"; event: "session.active_tab"; payload: { ownerKey: string; sessionId: string; url: string; title: string; revision: number } }
  | { type: "event"; event: "screencast.closed"; occurrence: string; payload: { sessionId: string } }
  | BrowserSessionClosedEvent

export interface BrowserWorkerRequest {
  type: "request"
  id: string
  method:
    | "ping"
    | "session"
    | "observe"
    | "act"
    | "eval"
    | "operator_input"
    | "devtools_snapshot"
    | "devtools_clear"
    | "operator_eval"
    | "inspect_element"
    | "set_viewport"
    | "capture_screenshot"
    | "sync_selection"
    | "start_screencast"
    | "stop_screencast"
    | "dispose_owner"
    | "shutdown"
  ownerKey: string
  params?: Record<string, unknown>
  deadlineMs?: number
}

export interface BrowserWorkerCancel {
  type: "cancel"
  id: string
  ownerKey: string
  code: "BROWSER_HUMAN_TAKEOVER" | "BROWSER_REQUEST_CANCELLED" | "BROWSER_SESSION_NOT_FOUND" | "BROWSER_OPERATION_TIMEOUT"
}

export function browserCancellation(code: BrowserWorkerCancel["code"]): BrowserUseError {
  if (code === "BROWSER_OPERATION_TIMEOUT") return new BrowserUseError(code, "Browser operation timed out.")
  if (code === "BROWSER_HUMAN_TAKEOVER") {
    return new BrowserUseError(code, "Browser control changed. Wait for the user to return control and observe again.")
  }
  if (code === "BROWSER_SESSION_NOT_FOUND") return new BrowserUseError(code, "The browser session has ended.")
  return new BrowserUseError(code, "Browser request cancelled. Check the current page before retrying.")
}

export interface BrowserWorkerResponse {
  type: "response"
  id: string
  ok: boolean
  result?: Record<string, unknown>
  error?: {
    code: BrowserErrorCode
    message: string
    details?: Record<string, unknown>
  }
}

export function normalizeBrowserError(error: unknown): BrowserUseError {
  if (error instanceof BrowserUseError) return error
  // Playwright wraps the request's abort reason when cancelling a driver call.
  if (error instanceof Error && error.name === "AbortError" && error.cause instanceof BrowserUseError) {
    return error.cause
  }
  if (error && typeof error === "object" && "code" in error && "message" in error) {
    const candidate = error as { code: unknown; message: unknown; details?: Record<string, unknown> }
    const parsedCode = BrowserErrorCodeSchema.safeParse(candidate.code)
    if (parsedCode.success && typeof candidate.message === "string") {
      return new BrowserUseError(parsedCode.data, candidate.message, candidate.details ?? {})
    }
  }
  const code = error instanceof Error && error.name === "TimeoutError"
    ? "BROWSER_OPERATION_TIMEOUT"
    : "BROWSER_WORKER_ERROR"
  return new BrowserUseError(code, stripVTControlCharacters(error instanceof Error ? error.message : String(error)))
}
