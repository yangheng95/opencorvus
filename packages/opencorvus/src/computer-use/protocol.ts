import { NamedError } from "@opencorvus-ai/util/error"
import type { ComputerCall, ComputerTarget, NativeComputerAction } from "@/provider/computer-tool"
import z from "zod"

export const COMPUTER_USE_TOOL_IDS = [
  "computer_session",
  "computer_discover",
  "computer_observe",
  "computer_act",
] as const


export const COMPUTER_USE_TOOL_ID_SET = new Set<string>(COMPUTER_USE_TOOL_IDS)

// Equal-length decimal strings compare lexically without rounding an HWND.
export const WindowIdSchema = z.string().regex(/^(?:0|[1-9][0-9]{0,19})$/)
  .refine(id => id.length < 20 || id <= "18446744073709551615", "Expected an unsigned 64-bit window ID")
  .describe("Exact decimal window_id string from computer_discover")
export type WindowId = z.infer<typeof WindowIdSchema>

const ComputerCaptureScopeSchema = z.enum(["auto", "window"])
export type ComputerCaptureScope = z.infer<typeof ComputerCaptureScopeSchema>

const DEFAULT_SENSITIVE_APP_DENYLIST = Object.freeze([
  "1password",
  "bitwarden",
  "keepass",
  "keepassxc",
  "lastpass",
  "dashlane",
  "keychain access",
  "credential manager",
  "securityagent",
  "coreservicesuiagent",
  "useraccountcontrol",
  "consent",
  "credentialuibroker",
  "polkit-gnome-authentication-agent",
  "polkit-kde-authentication-agent",
  "gcr-prompter",
  "seahorse",
])

export const ComputerUseConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    default_capture_scope: ComputerCaptureScopeSchema.default("auto"),
    agent_cursor: z.boolean().default(true),
    app_allowlist: z.array(z.string().min(1)).default([]),
    app_denylist: z.array(z.string().min(1)).default([...DEFAULT_SENSITIVE_APP_DENYLIST]),
  })
  .strict()

export type ComputerUseConfig = z.infer<typeof ComputerUseConfigSchema>

export const DEFAULT_COMPUTER_USE_CONFIG: Readonly<ComputerUseConfig> = Object.freeze({
  enabled: true,
  default_capture_scope: "auto",
  agent_cursor: true,
  app_allowlist: [],
  app_denylist: [...DEFAULT_SENSITIVE_APP_DENYLIST],
})

export const ComputerErrorCodeSchema = z.enum([
  "COMPUTER_DISABLED",
  "COMPUTER_SESSION_NOT_FOUND",
  "COMPUTER_SESSION_IDENTITY_MISMATCH",
  "STALE_OBSERVATION",
  "COMPUTER_INPUT_OUT_OF_BOUNDS",
  "COMPUTER_RUN_REVOKED",
  "COMPUTER_OUTCOME_UNKNOWN",
  "COMPUTER_SELF_CONTROL_FORBIDDEN",
  "COMPUTER_SENSITIVE_APP_DENIED",
  "COMPUTER_TARGET_OCCLUDED",
  "COMPUTER_DESKTOP_NOT_ESCALATED",
  "COMPUTER_BACKGROUND_UNAVAILABLE",
  "COMPUTER_UNSUPPORTED_ACTION",
  "COMPUTER_BACKEND_ERROR",
])
export type ComputerErrorCode = z.infer<typeof ComputerErrorCodeSchema>

export class ComputerUseError extends NamedError.create("ComputerUseError", z.object({
  code: ComputerErrorCodeSchema,
  message: z.string(),
  details: z.record(z.string(), z.unknown()),
})) {
  constructor(
    code: ComputerErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {},
    options?: ErrorOptions,
  ) {
    super({ code, message, details }, options)
    this.message = message
  }

  get code() {
    return this.data.code
  }
}

export function normalizeComputerError(error: unknown): ComputerUseError {
  if (error instanceof ComputerUseError) return error
  if (error && typeof error === "object" && "code" in error && "message" in error) {
    const candidate = error as { code: unknown; message: unknown; details?: Record<string, unknown> }
    const parsed = ComputerErrorCodeSchema.safeParse(candidate.code)
    if (parsed.success && typeof candidate.message === "string") {
      return new ComputerUseError(parsed.data, candidate.message, candidate.details ?? {})
    }
  }
  return new ComputerUseError(
    "COMPUTER_BACKEND_ERROR",
    error instanceof Error ? error.message : String(error),
  )
}

const EscalateDesktopReasonSchema = z.enum([
  "ax_tree_pixel_mismatch",
  "background_delivery_failed",
  "foreground_ineffective",
  "no_window_target",
  "other",
])

export const ComputerSessionParamsSchema = z
  .object({
    action: z.enum(["attach", "status", "escalate_desktop", "destroy", "health"]),
    session_id: z.string().min(1).optional(),
    capture_scope: ComputerCaptureScopeSchema.optional(),
    agent_cursor: z.boolean().optional(),
    reason: EscalateDesktopReasonSchema.optional(),
    detail: z.string().max(200).optional(),
  })
  .strict()
export type ComputerSessionParams = z.infer<typeof ComputerSessionParamsSchema>

export const ComputerDiscoverParamsSchema = z
  .object({
    action: z.enum(["list_windows", "list_apps", "desktop_tree"]).default("list_windows"),
    pid: z.number().int().positive().optional(),
    on_screen_only: z.boolean().default(false),
  })
  .strict()
export type ComputerDiscoverParams = z.infer<typeof ComputerDiscoverParamsSchema>

export const ComputerObserveParamsSchema = z
  .object({
    session_id: z.string().min(1),
    mode: z.enum(["window", "zoom", "desktop"]).default("window"),
    pid: z.number().int().positive().optional(),
    window_id: WindowIdSchema.optional(),
    snapshot_id: z.string().min(1).optional().describe("Zoom requires the source screenshot's current snapshot_id."),
    include_screenshot: z.boolean().default(false),
    diff: z.boolean().default(true),
    query: z.string().min(1).optional().describe("Case-insensitive substring with ancestors. Indices refer to the walked tree. Browser windows can expose inactive documents. Check the document ancestor of each match."),
    max_elements: z.number().int().positive().optional().describe("Requested node budget before filtering. Queries use at least the platform default. Increase it for node_budget truncation."),
    max_depth: z.number().int().min(1).max(30).optional().describe("Limit native tree traversal depth before filtering."),
    timeout_ms: z.number().int().min(100).max(120_000).optional().describe("Window accessibility walk budget in milliseconds. Increase for timeout truncation."),
    region: z
      .object({
        x1: z.number().nonnegative(),
        y1: z.number().nonnegative(),
        x2: z.number().positive(),
        y2: z.number().positive(),
      })
      .strict()
      .refine(({ x1, y1, x2, y2 }) => x2 > x1 && y2 > y1, "Zoom requires x2 > x1 and y2 > y1")
      .optional()
      .describe("Zoom uses pixel coordinates from a recent screenshot of this window, not accessibility frame coordinates."),
  })
  .strict()
export type ComputerObserveParams = z.infer<typeof ComputerObserveParamsSchema>

const DeliveryModeSchema = z.enum(["background", "foreground"])
const PointSchema = z.object({ x: z.number().nonnegative(), y: z.number().nonnegative() }).strict()

export const ComputerActionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("wait"), scope: z.enum(["window", "desktop"]),
    pid: z.number().int().positive().optional(), window_id: WindowIdSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("screenshot"), scope: z.enum(["window", "desktop"]),
    pid: z.number().int().positive().optional(), window_id: WindowIdSchema.optional(),
  }),
  z
    .object({
      kind: z.literal("click"),
      scope: z.enum(["window", "desktop"]).default("window"),
      pid: z.number().int().positive().optional(),
      window_id: WindowIdSchema.optional(),
      element_token: z.string().min(1).optional(),
      element_index: z.number().int().nonnegative().optional(),
      x: z.number().nonnegative().optional(),
      y: z.number().nonnegative().optional(),
      button: z.enum(["left", "right", "middle"]).default("left"),
      modifiers: z.array(z.string().min(1)).max(4).optional().describe(
        "Keys held during the click, e.g. ['ctrl'] or ['shift']. Windows requires foreground delivery for modified clicks.",
      ),
      delivery_mode: DeliveryModeSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("double_click"),
      modifiers: z.array(z.string().min(1)).max(4).optional(),
      scope: z.enum(["window", "desktop"]).default("window"),
      pid: z.number().int().positive().optional(),
      window_id: WindowIdSchema.optional(),
      element_token: z.string().min(1).optional(),
      element_index: z.number().int().nonnegative().optional(),
      x: z.number().nonnegative().optional(),
      y: z.number().nonnegative().optional(),
      delivery_mode: DeliveryModeSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("right_click"),
      scope: z.enum(["window", "desktop"]).default("window"),
      pid: z.number().int().positive().optional(),
      window_id: WindowIdSchema.optional(),
      element_token: z.string().min(1).optional(),
      element_index: z.number().int().nonnegative().optional(),
      x: z.number().nonnegative().optional(),
      y: z.number().nonnegative().optional(),
      delivery_mode: DeliveryModeSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("set_value"),
      pid: z.number().int().positive(),
      window_id: WindowIdSchema.optional(),
      element_token: z.string().min(1).optional(),
      element_index: z.number().int().nonnegative().optional(),
      value: z.string().max(100_000),
    })
    .strict(),
  z
    .object({
      kind: z.literal("type_text"),
      scope: z.enum(["window", "desktop"]).default("window"),
      pid: z.number().int().positive().optional(),
      window_id: WindowIdSchema.optional(),
      text: z.string().max(100_000),
      delivery_mode: DeliveryModeSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("press_key"),
      scope: z.enum(["window", "desktop"]).default("window"),
      pid: z.number().int().positive().optional(),
      window_id: WindowIdSchema.optional(),
      key: z.string().min(1),
      modifiers: z.array(z.string().min(1)).max(4).optional(),
      delivery_mode: DeliveryModeSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("hotkey"),
      scope: z.enum(["window", "desktop"]).default("window"),
      pid: z.number().int().positive().optional(),
      window_id: WindowIdSchema.optional(),
      keys: z.array(z.string().min(1)).min(2).max(8),
      delivery_mode: DeliveryModeSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("scroll"),
      scope: z.enum(["window", "desktop"]).default("window"),
      pid: z.number().int().positive().optional(),
      window_id: WindowIdSchema.optional(),
      x: z.number().nonnegative().optional(),
      y: z.number().nonnegative().optional(),
      delivery_mode: DeliveryModeSchema.optional(),
      direction: z.enum(["up", "down", "left", "right"]),
      amount: z.number().int().min(1).max(50).default(3),
    })
    .strict(),
  z
    .object({
      kind: z.literal("drag"),
      modifiers: z.array(z.string().min(1)).max(4).optional(),
      scope: z.enum(["window", "desktop"]).default("window"),
      pid: z.number().int().positive().optional(),
      window_id: WindowIdSchema.optional(),
      from: PointSchema,
      to: PointSchema,
      duration_ms: z.number().int().min(50).max(10_000).default(500),
      delivery_mode: DeliveryModeSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("move"),
      scope: z.enum(["window", "desktop"]).default("window"),
      pid: z.number().int().positive().optional(),
      window_id: WindowIdSchema.optional(),
      x: z.number().nonnegative(),
      y: z.number().nonnegative(),
    }).strict(),
  z.strictObject({
    kind: z.literal("set_window_frame"),
    pid: z.number().int().positive(),
    window_id: WindowIdSchema.optional(),
    frame: z.strictObject({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }),
  }),
  z.strictObject({ kind: z.literal("clipboard_read"), scope: z.literal("desktop") }),
  z.strictObject({ kind: z.literal("clipboard_write"), scope: z.literal("desktop"), text: z.string().max(100_000) }),
  z.strictObject({ kind: z.literal("get_screen_size"), scope: z.literal("desktop") }),
  z.strictObject({ kind: z.literal("get_cursor_position"), scope: z.literal("desktop") }),
  z
    .object({
      kind: z.literal("bring_to_front"),
      pid: z.number().int().positive(),
      window_id: WindowIdSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("launch_app"),
      app: z.string().trim().min(1).describe("App name, absolute executable path or Windows packaged app ID (AUMID). Use the packaged ID for a packaged app's real process and windows."),
      args: z.array(z.string()).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("close_app"),
      pid: z.number().int().positive(),
    })
    .strict(),
])

export type ComputerAction = z.infer<typeof ComputerActionSchema>

export function validateDelivery(action: ComputerAction, platform = process.platform) {
  if (action.kind === "move" && action.scope === "window") {
    throw new ComputerUseError(
      "COMPUTER_UNSUPPORTED_ACTION",
      "Window-scoped move only updates the agent cursor overlay and does not deliver real hover input",
      { operation: action.kind, scope: action.scope },
    )
  }
  if ("scope" in action && action.scope === "desktop" && "delivery_mode" in action && action.delivery_mode === "background") {
    throw new ComputerUseError(
      "COMPUTER_BACKGROUND_UNAVAILABLE",
      'Desktop-scoped input actions require foreground delivery; omit delivery_mode or set delivery_mode: "foreground".',
      { operation: action.kind, required_delivery_mode: "foreground" },
    )
  }
  if ((action.kind === "click" || action.kind === "double_click") && action.modifiers?.length &&
      platform === "win32" && action.delivery_mode !== "foreground") {
    throw new ComputerUseError("COMPUTER_BACKGROUND_UNAVAILABLE", 'Windows modifier clicks require explicit delivery_mode: "foreground".',
      { operation: action.kind, required_delivery_mode: "foreground", modifiers: action.modifiers })
  }
}

export const MAX_COMPUTER_ACTIONS_PER_BATCH = 30

export const ComputerActParamsSchema = z
  .object({
    session_id: z.string().min(1),
    snapshot_id: z.string().min(1).optional(),
    observation_digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    actions: z.array(ComputerActionSchema).min(1).max(MAX_COMPUTER_ACTIONS_PER_BATCH).describe(
      "One observation per batch. All window actions, including close_app, target that same window. Observe each other window before its own batch. Launching an app needs no observation.",
    ),
    return_observe: z.enum(["diff", "tree", "screenshot", "none"]).default("diff"),
  })
  .strict()
export type ComputerActParams = z.infer<typeof ComputerActParamsSchema>

function nativeKey(key: string, platform: NodeJS.Platform) {
  const normalized = key.toLowerCase()
  const keys = new Map([
    ["control", "ctrl"], ["return", "enter"], ["esc", "escape"], ["option", "alt"],
    ["cmd", platform === "darwin" ? "cmd" : "ctrl"], ["command", platform === "darwin" ? "cmd" : "ctrl"],
    ["meta", platform === "darwin" ? "cmd" : platform === "win32" ? "win" : "super"],
    ["arrowup", "up"], ["arrowdown", "down"], ["arrowleft", "left"], ["arrowright", "right"],
    [" ", "space"],
  ])
  return keys.get(normalized) ?? normalized
}

export function nativeComputerActions(
  action: NativeComputerAction,
  target: ComputerTarget,
  platform = process.platform,
): ComputerAction[] {
  const bound = target.scope === "desktop" ? { scope: target.scope } :
    { scope: target.scope, pid: target.pid, window_id: target.windowId }
  const keys = "keys" in action ? action.keys?.map(key => nativeKey(key, platform)) : undefined
  const modifiers = keys?.length ? { modifiers: keys } : {}
  const delivery_mode: "foreground" | "background" = target.scope === "desktop" ? "foreground" : "background"
  const unsupported = (reason: string): never => {
    throw new ComputerUseError("COMPUTER_UNSUPPORTED_ACTION", reason, { action })
  }
  switch (action.type) {
    case "click":
    case "double_click": {
      const position = { ...bound, x: action.x, y: action.y, delivery_mode, ...modifiers } as const
      if (action.type === "double_click") return [{ kind: "double_click", ...position }]
      if (action.button === "back" || action.button === "forward") return unsupported("Unsupported native mouse button")
      return [{ kind: "click", ...position, button: action.button === "wheel" ? "middle" : action.button }]
    }
    case "move":
      if (keys?.length) return unsupported("MoveCursorInput cannot hold keys")
      if (target.scope === "window") {
        return unsupported("Window-scoped move only updates the agent cursor overlay and does not deliver real hover input")
      }
      return [{ kind: "move", ...bound, x: action.x, y: action.y }]
    case "drag":
      // Releasing and pressing at each vertex changes drag-and-drop semantics.
      if (action.path.length !== 2) return unsupported("DragInput requires exactly two path points")
      return [{ kind: "drag", ...bound, delivery_mode, ...modifiers, from: action.path[0]!, to: action.path[1]!, duration_ms: 500 }]
    case "scroll": {
      if (keys?.length) return unsupported("ScrollInput cannot hold modifier keys")
      if (!Number.isFinite(action.scrollX) || !Number.isFinite(action.scrollY) ||
          (action.scrollX === 0 && action.scrollY === 0)) {
        return unsupported("Scroll requires a finite non-zero scrollX or scrollY delta")
      }
      // Map standard 40px line deltas (120px = 3 lines = 1 wheel notch) onto driver line ticks (1..50).
      const ticks = (delta: number) => Math.min(50, Math.max(1, Math.round(Math.abs(delta) / 40)))
      const scrolls: ComputerAction[] = []
      if (action.scrollY !== 0) {
        scrolls.push({
          kind: "scroll", ...bound, x: action.x, y: action.y, delivery_mode,
          direction: action.scrollY > 0 ? "down" : "up", amount: ticks(action.scrollY),
        })
      }
      if (action.scrollX !== 0) {
        scrolls.push({
          kind: "scroll", ...bound, x: action.x, y: action.y, delivery_mode,
          direction: action.scrollX > 0 ? "right" : "left", amount: ticks(action.scrollX),
        })
      }
      return scrolls
    }
    case "type": return [{ kind: "type_text", ...bound, delivery_mode, text: action.text }]
    case "keypress":
      if (!keys?.length) return unsupported("keypress requires a key")
      return [
        keys.length === 1
          ? { kind: "press_key", ...bound, delivery_mode, key: keys[0]! }
          : { kind: "hotkey", ...bound, delivery_mode, keys },
      ]
    case "wait":
    case "screenshot": return [{ kind: action.type, ...bound }]
  }
}

export function nativeComputerParams(call: ComputerCall): ComputerActParams {
  const target = call.target
  if (!target) throw new ComputerUseError("COMPUTER_SESSION_NOT_FOUND",
    "Attach a session and observe a window or explicitly escalate desktop capture before requesting computer actions.")
  if (!target.observationId && !(call.actions.length === 1 && call.actions[0]?.type === "screenshot")) {
    throw new ComputerUseError("STALE_OBSERVATION", "A fresh computer screenshot is required.")
  }
  const expanded: ComputerAction[] = []
  let firstOverflowIndex: number | undefined
  for (let index = 0; index < call.actions.length; index++) {
    const mapped = nativeComputerActions(call.actions[index]!, target)
    expanded.push(...mapped)
    if (firstOverflowIndex === undefined && expanded.length > MAX_COMPUTER_ACTIONS_PER_BATCH) {
      firstOverflowIndex = index
    }
  }
  if (expanded.length > MAX_COMPUTER_ACTIONS_PER_BATCH) {
    throw new ComputerUseError(
      "COMPUTER_UNSUPPORTED_ACTION",
      `Computer action batch expands ${call.actions.length} incoming actions into ${expanded.length} driver operations (limit ${MAX_COMPUTER_ACTIONS_PER_BATCH}; first overflowing action index ${firstOverflowIndex}). Split diagonal scrolls or reduce the batch size and re-observe between batches.`,
      {
        incomingCount: call.actions.length,
        expandedCount: expanded.length,
        limit: MAX_COMPUTER_ACTIONS_PER_BATCH,
        firstOverflowIndex,
      },
    )
  }
  return ComputerActParamsSchema.parse({
    session_id: target.desktopSessionId, snapshot_id: target.observationId ?? undefined,
    actions: expanded, return_observe: "screenshot",
  })
}

export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface DiscoveredWindow {
  window_id: WindowId
  pid?: number
  app_name: string
  title: string
  bounds: WindowBounds
  z_index: number | string | null
  is_on_screen: boolean
  minimized: boolean
  window_kind: "browser" | "terminal" | "desktop"
  blocked_reason?: "self_control_protected" | "sensitive_app_denied"
}
