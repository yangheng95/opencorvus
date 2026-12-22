import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"

export const COMPUTER_USE_TOOL_IDS = [
  "computer_session",
  "computer_discover",
  "computer_observe",
  "computer_act",
] as const


export const COMPUTER_USE_TOOL_ID_SET = new Set<string>(COMPUTER_USE_TOOL_IDS)

export const ComputerCaptureScopeSchema = z.enum(["auto", "window"])
export type ComputerCaptureScope = z.infer<typeof ComputerCaptureScopeSchema>

export const DEFAULT_SENSITIVE_APP_DENYLIST = Object.freeze([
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
  "COMPUTER_BACKEND_ERROR",
])
export type ComputerErrorCode = z.infer<typeof ComputerErrorCodeSchema>

export class ComputerUseError extends NamedError.create("ComputerUseError", z.object({
  code: ComputerErrorCodeSchema,
  message: z.string(),
})) {
  constructor(
    code: ComputerErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {},
    options?: ErrorOptions,
  ) {
    super({ code, message }, options)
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

export const EscalateDesktopReasonSchema = z.enum([
  "ax_tree_pixel_mismatch",
  "background_delivery_failed",
  "foreground_ineffective",
  "no_window_target",
  "other",
])
export type EscalateDesktopReason = z.infer<typeof EscalateDesktopReasonSchema>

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
    window_id: z.number().int().optional(),
    include_screenshot: z.boolean().default(true),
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
      .optional()
      .describe("Zoom uses pixel coordinates from a recent screenshot of this window, not accessibility frame coordinates."),
  })
  .strict()
export type ComputerObserveParams = z.infer<typeof ComputerObserveParamsSchema>

const DeliveryModeSchema = z.enum(["background", "foreground"]).default("background")
const PointSchema = z.object({ x: z.number().nonnegative(), y: z.number().nonnegative() }).strict()

export const ComputerActionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("click"),
      scope: z.enum(["window", "desktop"]).default("window"),
      pid: z.number().int().positive().optional(),
      window_id: z.number().int().optional(),
      element_token: z.string().min(1).optional(),
      element_index: z.number().int().nonnegative().optional(),
      x: z.number().nonnegative().optional(),
      y: z.number().nonnegative().optional(),
      from_zoom: z.boolean().optional(),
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
      scope: z.enum(["window", "desktop"]).default("window"),
      pid: z.number().int().positive().optional(),
      window_id: z.number().int().optional(),
      element_token: z.string().min(1).optional(),
      element_index: z.number().int().nonnegative().optional(),
      x: z.number().nonnegative().optional(),
      y: z.number().nonnegative().optional(),
      from_zoom: z.boolean().optional(),
      delivery_mode: DeliveryModeSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("right_click"),
      scope: z.enum(["window", "desktop"]).default("window"),
      pid: z.number().int().positive().optional(),
      window_id: z.number().int().optional(),
      element_token: z.string().min(1).optional(),
      element_index: z.number().int().nonnegative().optional(),
      x: z.number().nonnegative().optional(),
      y: z.number().nonnegative().optional(),
      from_zoom: z.boolean().optional(),
      delivery_mode: DeliveryModeSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("set_value"),
      pid: z.number().int().positive(),
      window_id: z.number().int().optional(),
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
      window_id: z.number().int().optional(),
      element_token: z.string().min(1).optional(),
      element_index: z.number().int().nonnegative().optional(),
      x: z.number().nonnegative().optional(),
      y: z.number().nonnegative().optional(),
      text: z.string().max(100_000),
      delay_ms: z.number().int().min(0).max(200).optional(),
      delivery_mode: DeliveryModeSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("press_key"),
      scope: z.enum(["window", "desktop"]).default("window"),
      pid: z.number().int().positive().optional(),
      window_id: z.number().int().optional(),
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
      window_id: z.number().int().optional(),
      keys: z.array(z.string().min(1)).min(2).max(8),
      delivery_mode: DeliveryModeSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("scroll"),
      scope: z.enum(["window", "desktop"]).default("window"),
      pid: z.number().int().positive().optional(),
      window_id: z.number().int().optional(),
      x: z.number().nonnegative().optional(),
      y: z.number().nonnegative().optional(),
      direction: z.enum(["up", "down", "left", "right"]),
      amount: z.number().int().min(1).max(100).default(3),
    })
    .strict(),
  z
    .object({
      kind: z.literal("drag"),
      scope: z.enum(["window", "desktop"]).default("window"),
      pid: z.number().int().positive().optional(),
      window_id: z.number().int().optional(),
      from: PointSchema,
      to: PointSchema,
      duration_ms: z.number().int().min(50).max(10_000).default(500),
    })
    .strict(),
  z
    .object({
      kind: z.literal("bring_to_front"),
      pid: z.number().int().positive(),
      window_id: z.number().int().optional(),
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

export const ComputerActParamsSchema = z
  .object({
    session_id: z.string().min(1),
    snapshot_id: z.string().min(1).optional(),
    observation_digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    actions: z.array(ComputerActionSchema).min(1).max(15).describe(
      "One observation per batch. All window actions, including close_app, target that same window. Observe each other window before its own batch. Launching an app needs no observation.",
    ),
    return_observe: z.enum(["diff", "tree", "screenshot", "none"]).default("diff"),
  })
  .strict()
export type ComputerActParams = z.infer<typeof ComputerActParamsSchema>

export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface DiscoveredWindow {
  window_id: number
  pid: number
  app_name: string
  title: string
  bounds: WindowBounds
  z_index: number | null
  is_on_screen: boolean
  minimized: boolean
  window_kind: "browser" | "terminal" | "desktop"
  blocked_reason?: "self_control_protected" | "sensitive_app_denied"
}
