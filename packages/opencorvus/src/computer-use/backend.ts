import type { CuaDriverLike, ToolResult } from "@trycua/cua-driver"
import { win32 } from "node:path"
import { resolveRuntimeImport } from "@/runtime/package-require"
import {
  ComputerUseError,
  type ComputerAction,
  type ComputerCaptureScope,
  type EscalateDesktopReason,
  type WindowBounds,
} from "./protocol"
import { prepareComputerHostDpi } from "./windows-dpi"
import { windowZIndex } from "./window-order"

export interface RawWindowRecord {
  window_id: number
  pid: number
  app_name: string
  title: string
  bounds: WindowBounds
  z_index: number | null
  is_on_screen: boolean
  minimized: boolean
}

export interface RawWindowState {
  pid: number
  window_id: number
  app_name: string
  title: string
  tree_markdown: string
  degraded?: boolean
  degradedReason?: string
  walk?: {
    elements_complete?: boolean
    truncated?: boolean
    truncation_reason?: string
    nodes_visited?: number
    nodes_pending?: number
  }
  elementCount: number
  elements: Array<Record<string, unknown>>
  screenshotBase64?: string
  width?: number
  height?: number
}

export interface RawZoomResult {
  screenshotBase64: string
  width?: number
  height?: number
  structured: Record<string, unknown>
}

export interface RawDesktopState {
  display_id: string
  platform: string
  width: number
  height: number
  screenshotBase64: string
}

export interface ComputerBackend {
  startSession(input: {
    sessionId: string
    captureScope: ComputerCaptureScope
    agentCursor: boolean
  }): Promise<{ driverVersion: string; effectiveScope: "window" | "desktop"; desktopUnlocked: boolean }>
  escalateSession(input: {
    sessionId: string
    reason: EscalateDesktopReason
    detail?: string
  }): Promise<{ effectiveScope: "window" | "desktop"; desktopUnlocked: boolean }>
  endSession(sessionId: string): Promise<void>
  healthReport(): Promise<Record<string, unknown>>
  listWindows(input?: { pid?: number; onScreenOnly?: boolean }): Promise<RawWindowRecord[]>
  listApps(): Promise<Array<Record<string, unknown>>>
  getDesktopAccessibilityTree(): Promise<Record<string, unknown>>
  getWindowState(input: {
    sessionId: string
    pid: number
    windowId: number
    includeScreenshot: boolean
    query?: string
    maxElements?: number
    maxDepth?: number
    timeoutMs?: number
  }): Promise<RawWindowState>
  zoom(input: {
    sessionId: string
    pid: number
    windowId: number
    x1: number
    y1: number
    x2: number
    y2: number
  }): Promise<RawZoomResult>
  getDesktopState(sessionId: string): Promise<RawDesktopState>
  executeAction(input: { sessionId: string; action: ComputerAction }): Promise<Record<string, unknown>>
  dispose(): Promise<void>
}

type CuaSdk = typeof import("@trycua/cua-driver")
type OwnedCuaDriver = CuaDriverLike & { uniffiDestroy(): void }

function parseStructured(result: ToolResult): Record<string, unknown> {
  if (result.structuredJson) {
    try {
      const parsed = JSON.parse(result.structuredJson)
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>
    } catch {}
  }
  if (result.rawJson) {
    try {
      const parsed = JSON.parse(result.rawJson)
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>
    } catch {}
  }
  return {}
}

function classifyToolError(operation: string, result: ToolResult): ComputerUseError {
  const errorCode = (result.errorCode ?? "").toLowerCase()
  const text = result.text || `CUA Driver ${operation} failed`
  if (errorCode.includes("background_unavailable") || text.toLowerCase().includes("background_unavailable")) {
    return new ComputerUseError("COMPUTER_BACKGROUND_UNAVAILABLE", text, {
      operation,
      driverErrorCode: result.errorCode,
    })
  }
  if (errorCode.includes("stale") || /\bstale\b/i.test(text)) {
    return new ComputerUseError("STALE_OBSERVATION", text, {
      operation,
      driverErrorCode: result.errorCode,
    })
  }
  return new ComputerUseError("COMPUTER_BACKEND_ERROR", text, {
    operation,
    driverErrorCode: result.errorCode,
    degraded: result.degraded,
  })
}

function assertOk(operation: string, result: ToolResult): ToolResult {
  if (result.isError) throw classifyToolError(operation, result)
  return result
}

type ToolDriver = Pick<CuaDriverLike, "callTool">

async function callNativeTool(driver: ToolDriver, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  let result: ToolResult
  try {
    result = await driver.callTool(name, JSON.stringify(args))
  } catch (error) {
    throw new ComputerUseError(
      "COMPUTER_OUTCOME_UNKNOWN",
      `CUA Driver call ${name} did not return a result: ${error instanceof Error ? error.message : String(error)}`,
      { operation: name },
      error instanceof Error ? { cause: error } : undefined,
    )
  }
  return assertOk(name, result)
}

async function driverHealthReport(driver: ToolDriver) {
  return parseStructured(await callNativeTool(driver, "health_report", {}))
}

function failedCheck(report: Record<string, unknown>, name: string) {
  if (!Array.isArray(report.checks)) return
  return report.checks.find((check) => check?.name === name && check.status === "fail")
}

// Share an in-flight display probe. Each later request must see changes to
// the compositor and capture portal, including recovery after a failure.
export function createDriverHealth(platform = process.platform) {
  let current: Promise<Record<string, unknown>> | undefined
  function read(driver: ToolDriver) {
    if (platform !== "linux") return driverHealthReport(driver)
    if (current) return current
    current = driverHealthReport(driver).finally(() => {
      current = undefined
    })
    return current
  }

  async function requireScreenCapture(driver: ToolDriver, operation: string) {
    if (platform !== "linux") return
    const report = await read(driver)
    const failure = failedCheck(report, "screen_capture_capability")
    if (failure) {
      throw new ComputerUseError("COMPUTER_BACKEND_ERROR", failure.message || "Screen capture unavailable", {
        operation, capability: failure.name, status: failure.status,
      })
    }
  }

  return { read, requireScreenCapture }
}

const nativeHealth = createDriverHealth()
export const requireScreenCapture = nativeHealth.requireScreenCapture

// The driver package exposes an ECMAScript module import condition only.
export function loadNativeDriverSdk(): Promise<CuaSdk> {
  return import(resolveRuntimeImport("@trycua/cua-driver"))
}

export async function createNativeDriver() {
  await prepareComputerHostDpi()
  const sdk = await loadNativeDriverSdk()
  const driver = sdk.CuaDriver.create({ embedded: true, claudeCodeCompatibility: false })
  if (!driver.isAvailable()) {
    ;(driver as OwnedCuaDriver).uniffiDestroy()
    throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "The bundled @trycua/cua-driver is unavailable on this host.")
  }
  return { driver, sdk }
}

export async function disposeNativeDriver(driver: CuaDriverLike) {
  try {
    await driver.shutdown()
  } finally {
    ;(driver as OwnedCuaDriver).uniffiDestroy()
  }
}

function mapReasonToEnum(sdk: CuaSdk, reason: EscalateDesktopReason) {
  switch (reason) {
    case "ax_tree_pixel_mismatch":
      return sdk.EscalationReason.AxTreePixelMismatch
    case "background_delivery_failed":
      return sdk.EscalationReason.BackgroundDeliveryFailed
    case "foreground_ineffective":
      return sdk.EscalationReason.ForegroundIneffective
    case "no_window_target":
      return sdk.EscalationReason.NoWindowTarget
    default:
      return sdk.EscalationReason.Other
  }
}

export function nativeActionRequest(
  session: string,
  action: ComputerAction,
  platform = process.platform,
): { name: string; args: Record<string, unknown> } {
  switch (action.kind) {
    case "launch_app": {
      const { app, args } = action
      const target =
        platform === "win32" && win32.isAbsolute(app)
          ? { path: app }
          : platform === "win32" && /^[\w.-]+_[\w]+![\w.-]+$/.test(app)
            ? { aumid: app }
            : { name: app }
      return { name: action.kind, args: { ...target, ...(args?.length ? { additional_arguments: args } : {}) } }
    }
    case "close_app":
      return { name: "kill_app", args: { pid: action.pid } }
    case "bring_to_front": {
      const { kind, ...args } = action
      return { name: kind, args }
    }
    case "click": {
      const { kind, modifiers, ...target } = action
      return { name: kind, args: { session, ...target, ...(modifiers ? { modifier: modifiers } : {}) } }
    }
    case "right_click":
    case "double_click": {
      const { kind, ...target } = action
      const double = kind === "double_click"
      return { name: "click", args: { session, ...target, button: double ? "left" : "right", count: double ? 2 : 1 } }
    }
    case "drag": {
      const { kind, from, to, ...target } = action
      return { name: kind, args: { session, ...target, from_x: from.x, from_y: from.y, to_x: to.x, to_y: to.y } }
    }
    case "set_value":
    case "type_text":
    case "press_key":
    case "hotkey":
    case "scroll": {
      const { kind, ...target } = action
      return { name: kind, args: { session, ...target } }
    }
  }
}

export class NativeSessionCleanupError extends AggregateError {
  constructor(readonly sessionId: string, startup: unknown, cleanup: unknown) {
    super([startup,cleanup], "Native session startup and compensating cleanup failed", {cause: startup})
  }
}

export class NativeCuaComputerBackend implements ComputerBackend {
  private driverPromise: Promise<{ driver: CuaDriverLike; sdk: CuaSdk }> | null = null

  private async ensureDriver(): Promise<{ driver: CuaDriverLike; sdk: CuaSdk }> {
    if (this.driverPromise) return this.driverPromise
    this.driverPromise = createNativeDriver()
    try {
      return await this.driverPromise
    } catch (error) {
      this.driverPromise = null
      throw error
    }
  }

  private async call(name: string, args: Record<string, unknown>, options?: { capture: boolean }): Promise<ToolResult> {
    const { driver } = await this.ensureDriver()
    if (options?.capture) await requireScreenCapture(driver, name)
    return callNativeTool(driver, name, args)
  }

  async startSession(input: {
    sessionId: string
    captureScope: ComputerCaptureScope
    agentCursor: boolean
  }): Promise<{ driverVersion: string; effectiveScope: "window" | "desktop"; desktopUnlocked: boolean }> {
    const { driver, sdk } = await this.ensureDriver()
    const started = await driver.startSession(
      sdk.StartSessionInput.new({
        session: input.sessionId,
        captureScope: input.captureScope === "window" ? sdk.CaptureScope.Window : sdk.CaptureScope.Auto,
      }),
    )
    try {
      const meta = await driver.metadata()
      if (input.agentCursor) {
        await driver
          .callTool("set_agent_cursor_enabled", JSON.stringify({ cursor_id: input.sessionId, enabled: true }))
          .catch(() => {})
      }
      return {
        driverVersion: meta.driverVersion,
        effectiveScope: started.state.effectiveScope === sdk.EffectiveScope.Desktop ? "desktop" : "window",
        desktopUnlocked: started.state.desktopUnlocked,
      }
    } catch (startup) {
      try {
        await this.endSession(input.sessionId)
      } catch (cleanup) {
        throw new NativeSessionCleanupError(input.sessionId, startup, cleanup)
      }
      throw startup
    }
  }

  async escalateSession(input: {
    sessionId: string
    reason: EscalateDesktopReason
    detail?: string
  }): Promise<{ effectiveScope: "window" | "desktop"; desktopUnlocked: boolean }> {
    const { driver, sdk } = await this.ensureDriver()
    const state = await driver.escalateSession(
      sdk.EscalateSessionInput.new({
        session: input.sessionId,
        reason: mapReasonToEnum(sdk, input.reason),
        ...(input.detail ? { detail: input.detail } : {}),
      }),
    )
    return {
      effectiveScope: state.effectiveScope === sdk.EffectiveScope.Desktop ? "desktop" : "window",
      desktopUnlocked: state.desktopUnlocked,
    }
  }

  async endSession(sessionId: string): Promise<void> {
    if (!this.driverPromise) return
    const { driver, sdk } = await this.driverPromise
    await driver.endSession(sdk.EndSessionInput.new({ session: sessionId }))
  }

  async healthReport(): Promise<Record<string, unknown>> {
    const { driver } = await this.ensureDriver()
    return nativeHealth.read(driver)
  }

  async listWindows(input?: { pid?: number; onScreenOnly?: boolean }): Promise<RawWindowRecord[]> {
    const result = await this.call("list_windows", {
      ...(typeof input?.pid === "number" ? { pid: input.pid } : {}),
      ...(typeof input?.onScreenOnly === "boolean" ? { on_screen_only: input.onScreenOnly } : {}),
    })
    const parsed = parseStructured(result)
    const rawList = Array.isArray(parsed.windows) ? parsed.windows : Array.isArray(parsed) ? parsed : []
    return rawList
      .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object")
      .map((entry) => {
        const bounds = (
          entry.bounds && typeof entry.bounds === "object" ? entry.bounds : { x: 0, y: 0, width: 0, height: 0 }
        ) as Record<string, unknown>
        return {
          window_id: Number(entry.window_id ?? entry.id ?? 0),
          pid: Number(entry.pid ?? 0),
          app_name: String(entry.app_name ?? entry.appName ?? ""),
          title: String(entry.title ?? ""),
          bounds: {
            x: Number(bounds.x ?? 0),
            y: Number(bounds.y ?? 0),
            width: Number(bounds.width ?? 0),
            height: Number(bounds.height ?? 0),
          },
          z_index: windowZIndex(entry.z_index),
          is_on_screen: entry.is_on_screen !== false,
          minimized: Boolean(entry.minimized),
        }
      })
  }

  async listApps(): Promise<Array<Record<string, unknown>>> {
    const result = await this.call("list_apps", {})
    const parsed = parseStructured(result)
    const list = Array.isArray(parsed.apps) ? parsed.apps : Array.isArray(parsed) ? parsed : []
    return list.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
  }

  async getDesktopAccessibilityTree(): Promise<Record<string, unknown>> {
    const result = await this.call("get_accessibility_tree", {})
    return {
      text: result.text,
      ...parseStructured(result),
    }
  }

  async getWindowState(input: {
    sessionId: string
    pid: number
    windowId: number
    includeScreenshot: boolean
    query?: string
    maxElements?: number
    maxDepth?: number
    timeoutMs?: number
  }): Promise<RawWindowState> {
    const result = await this.call(
      "get_window_state",
      {
        session: input.sessionId,
        full_output: true,
        pid: input.pid,
        window_id: input.windowId,
        include_screenshot: input.includeScreenshot,
        ...(input.query ? { query: input.query } : {}),
        ...(typeof input.maxElements === "number" ? { max_elements: input.maxElements } : {}),
        ...(typeof input.maxDepth === "number" ? { max_depth: input.maxDepth } : {}),
        ...(typeof input.timeoutMs === "number" ? { timeout_ms: input.timeoutMs } : {}),
      },
      { capture: input.includeScreenshot },
    )
    const parsed = parseStructured(result)
    const [image] = result.images
    const elements = Array.isArray(parsed.elements) ? (parsed.elements as Array<Record<string, unknown>>) : []
    const treeMarkdown = typeof parsed.tree_markdown === "string" ? parsed.tree_markdown : result.text || ""
    return {
      pid: input.pid,
      window_id: input.windowId,
      app_name: String(parsed.app_name ?? ""),
      title: String(parsed.window_title ?? ""),
      tree_markdown: treeMarkdown,
      ...(result.degraded || parsed.degraded === true ? { degraded: true } : {}),
      ...(typeof parsed.degraded_reason === "string" ? { degradedReason: parsed.degraded_reason } : {}),
      walk: {
        ...(typeof parsed.elements_complete === "boolean" ? { elements_complete: parsed.elements_complete } : {}),
        ...(typeof parsed.truncated === "boolean" ? { truncated: parsed.truncated } : {}),
        ...(typeof parsed.truncation_reason === "string" ? { truncation_reason: parsed.truncation_reason } : {}),
        ...(typeof parsed.nodes_visited === "number" ? { nodes_visited: parsed.nodes_visited } : {}),
        ...(typeof parsed.nodes_pending === "number" ? { nodes_pending: parsed.nodes_pending } : {}),
      },
      elementCount: Number(parsed.total_element_count),
      elements,
      ...(image ? { screenshotBase64: image.dataBase64 } : {}),
      ...(typeof parsed.screenshot_width === "number" ? { width: parsed.screenshot_width } : {}),
      ...(typeof parsed.screenshot_height === "number" ? { height: parsed.screenshot_height } : {}),
    }
  }

  async zoom(input: {
    sessionId: string
    pid: number
    windowId: number
    x1: number
    y1: number
    x2: number
    y2: number
  }): Promise<RawZoomResult> {
    const result = await this.call(
      "zoom",
      {
        session: input.sessionId,
        pid: input.pid,
        window_id: input.windowId,
        x1: input.x1,
        y1: input.y1,
        x2: input.x2,
        y2: input.y2,
      },
      { capture: true },
    )
    const [image] = result.images
    if (!image) {
      throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "CUA Driver zoom returned no image.")
    }
    const structured = parseStructured(result)
    return {
      screenshotBase64: image.dataBase64,
      width: typeof structured.width === "number" ? structured.width : undefined,
      height: typeof structured.height === "number" ? structured.height : undefined,
      structured,
    }
  }

  async getDesktopState(sessionId: string): Promise<RawDesktopState> {
    const { driver, sdk } = await this.ensureDriver()
    await requireScreenCapture(driver, "get_desktop_state")
    const result = assertOk(
      "get_desktop_state",
      await driver.getDesktopState(sdk.GetDesktopStateInput.new({ session: sessionId })),
    )
    const [image] = result.images
    if (!image) {
      throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "CUA Driver get_desktop_state returned no screenshot.")
    }
    const parsed = parseStructured(result)
    return {
      display_id: String(parsed.display ?? "primary"),
      platform: String(parsed.platform ?? process.platform),
      width: Number(parsed.screenshot_width ?? parsed.screen_width ?? 0),
      height: Number(parsed.screenshot_height ?? parsed.screen_height ?? 0),
      screenshotBase64: image.dataBase64,
    }
  }

  async executeAction(input: { sessionId: string; action: ComputerAction }): Promise<Record<string, unknown>> {
    const { name, args } = nativeActionRequest(input.sessionId, input.action)
    const result = await this.call(name, args)
    return { text: result.text, ...parseStructured(result) }
  }

  async dispose(): Promise<void> {
    const current = this.driverPromise
    this.driverPromise = null
    if (!current) return
    const { driver } = await current.catch(() => ({ driver: undefined }))
    if (!driver) return
    await disposeNativeDriver(driver)
  }
}
