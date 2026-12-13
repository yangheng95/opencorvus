import type { CuaDriverLike, ToolResult } from "@trycua/cua-driver"
import {
  ComputerUseError,
  type ComputerAction,
  type ComputerCaptureScope,
  type EscalateDesktopReason,
  type WindowBounds,
} from "./protocol"
import { prepareComputerHostDpi } from "./windows-dpi"

export interface RawWindowRecord {
  window_id: number
  pid: number
  app_name: string
  title: string
  bounds: WindowBounds
  z_index: number
  is_on_screen: boolean
  minimized: boolean
}

export interface RawWindowState {
  pid: number
  window_id: number
  app_name: string
  title: string
  tree_markdown: string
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

export class NativeCuaComputerBackend implements ComputerBackend {
  private driverPromise: Promise<{ driver: CuaDriverLike; sdk: CuaSdk }> | null = null

  private async ensureDriver(): Promise<{ driver: CuaDriverLike; sdk: CuaSdk }> {
    if (this.driverPromise) return this.driverPromise
    this.driverPromise = (async () => {
      await prepareComputerHostDpi()
      const sdk = await import("@trycua/cua-driver")
      const driver = sdk.CuaDriver.create(sdk.DriverOptions.new({ claudeCodeCompatibility: false }))
      if (!driver.isAvailable()) {
        ;(driver as OwnedCuaDriver).uniffiDestroy()
        throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "The bundled @trycua/cua-driver is unavailable on this host.")
      }
      return { driver, sdk }
    })()
    try {
      return await this.driverPromise
    } catch (error) {
      this.driverPromise = null
      throw error
    }
  }

  private async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const { driver } = await this.ensureDriver()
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
    const meta = await driver.metadata()
    if (input.agentCursor) {
      await driver
        .callTool("set_agent_cursor_enabled", JSON.stringify({ session: input.sessionId, enabled: true }))
        .catch(() => {})
    }
    return {
      driverVersion: meta.driverVersion,
      effectiveScope: started.state.effectiveScope === sdk.EffectiveScope.Desktop ? "desktop" : "window",
      desktopUnlocked: started.state.desktopUnlocked,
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
    await driver.endSession(sdk.EndSessionInput.new({ session: sessionId })).catch(() => {})
  }

  async healthReport(): Promise<Record<string, unknown>> {
    const result = await this.call("health_report", {})
    return parseStructured(result)
  }

  async listWindows(input?: { pid?: number; onScreenOnly?: boolean }): Promise<RawWindowRecord[]> {
    const result = await this.call("list_windows", {
      ...(typeof input?.pid === "number" ? { pid: input.pid } : {}),
      ...(typeof input?.onScreenOnly === "boolean" ? { on_screen_only: input.onScreenOnly } : {}),
    })
    const parsed = parseStructured(result)
    const rawList = Array.isArray(parsed.windows)
      ? parsed.windows
      : Array.isArray(parsed)
        ? parsed
        : []
    return rawList
      .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object")
      .map((entry, idx) => {
        const bounds = (entry.bounds && typeof entry.bounds === "object"
          ? entry.bounds
          : { x: 0, y: 0, width: 0, height: 0 }) as Record<string, unknown>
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
          z_index: Number(entry.z_index ?? idx),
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
  }): Promise<RawWindowState> {
    const result = await this.call("get_window_state", {
      pid: input.pid,
      window_id: input.windowId,
      include_screenshot: input.includeScreenshot,
      ...(input.query ? { query: input.query } : {}),
      ...(typeof input.maxElements === "number" ? { max_elements: input.maxElements } : {}),
      ...(typeof input.maxDepth === "number" ? { max_depth: input.maxDepth } : {}),
    })
    const parsed = parseStructured(result)
    const image = result.images.find((candidate) => candidate.mimeType === "image/png")
    const elements = Array.isArray(parsed.elements)
      ? (parsed.elements as Array<Record<string, unknown>>)
      : []
    const treeMarkdown =
      typeof parsed.tree_markdown === "string"
        ? parsed.tree_markdown
        : result.text || ""
    return {
      pid: input.pid,
      window_id: input.windowId,
      app_name: String(parsed.app_name ?? ""),
      title: String(parsed.title ?? ""),
      tree_markdown: treeMarkdown,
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
    const result = await this.call("zoom", {
      pid: input.pid,
      window_id: input.windowId,
      x1: input.x1,
      y1: input.y1,
      x2: input.x2,
      y2: input.y2,
    })
    const image = result.images.find((candidate) => candidate.mimeType === "image/png")
    if (!image) {
      throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "CUA Driver zoom returned no PNG image.")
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
    const result = assertOk(
      "get_desktop_state",
      await driver.getDesktopState(sdk.GetDesktopStateInput.new({ session: sessionId })),
    )
    const image = result.images.find((candidate) => candidate.mimeType === "image/png")
    if (!image) {
      throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "CUA Driver get_desktop_state returned no PNG screenshot.")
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
    const { action, sessionId } = input
    switch (action.kind) {
      case "click":
      case "double_click":
      case "right_click": {
        const toolName =
          action.kind === "click" && action.button === "right"
            ? "right_click"
            : action.kind
        const payload: Record<string, unknown> = {
          session: sessionId,
          scope: action.scope,
          ...(typeof action.pid === "number" ? { pid: action.pid } : {}),
          ...(typeof action.window_id === "number" ? { window_id: action.window_id } : {}),
          ...(action.element_token ? { element_token: action.element_token } : {}),
          ...(typeof action.element_index === "number" ? { element_index: action.element_index } : {}),
          ...(typeof action.x === "number" ? { x: action.x } : {}),
          ...(typeof action.y === "number" ? { y: action.y } : {}),
          ...(action.from_zoom ? { from_zoom: true } : {}),
          ...(action.delivery_mode ? { delivery_mode: action.delivery_mode } : {}),
          ...(action.kind === "click" && action.modifiers ? { modifier: action.modifiers } : {}),
        }
        const res = await this.call(toolName, payload)
        return { text: res.text, verified: res.verified, ...parseStructured(res) }
      }
      case "set_value": {
        const res = await this.call("set_value", {
          session: sessionId,
          pid: action.pid,
          ...(typeof action.window_id === "number" ? { window_id: action.window_id } : {}),
          ...(action.element_token ? { element_token: action.element_token } : {}),
          ...(typeof action.element_index === "number" ? { element_index: action.element_index } : {}),
          value: action.value,
        })
        return { text: res.text, verified: res.verified, ...parseStructured(res) }
      }
      case "type_text": {
        const res = await this.call("type_text", {
          session: sessionId,
          scope: action.scope,
          text: action.text,
          ...(typeof action.pid === "number" ? { pid: action.pid } : {}),
          ...(typeof action.window_id === "number" ? { window_id: action.window_id } : {}),
          ...(action.element_token ? { element_token: action.element_token } : {}),
          ...(typeof action.element_index === "number" ? { element_index: action.element_index } : {}),
          ...(typeof action.x === "number" ? { x: action.x } : {}),
          ...(typeof action.y === "number" ? { y: action.y } : {}),
          ...(typeof action.delay_ms === "number" ? { delay_ms: action.delay_ms } : {}),
          ...(action.delivery_mode ? { delivery_mode: action.delivery_mode } : {}),
        })
        return { text: res.text, verified: res.verified, ...parseStructured(res) }
      }
      case "press_key": {
        const res = await this.call("press_key", {
          session: sessionId,
          scope: action.scope,
          key: action.key,
          ...(typeof action.pid === "number" ? { pid: action.pid } : {}),
          ...(typeof action.window_id === "number" ? { window_id: action.window_id } : {}),
          ...(action.modifiers ? { modifiers: action.modifiers } : {}),
          ...(action.delivery_mode ? { delivery_mode: action.delivery_mode } : {}),
        })
        return { text: res.text, verified: res.verified, ...parseStructured(res) }
      }
      case "hotkey": {
        const res = await this.call("hotkey", {
          session: sessionId,
          scope: action.scope,
          keys: action.keys,
          ...(typeof action.pid === "number" ? { pid: action.pid } : {}),
          ...(typeof action.window_id === "number" ? { window_id: action.window_id } : {}),
          ...(action.delivery_mode ? { delivery_mode: action.delivery_mode } : {}),
        })
        return { text: res.text, verified: res.verified, ...parseStructured(res) }
      }
      case "scroll": {
        const res = await this.call("scroll", {
          session: sessionId,
          scope: action.scope,
          direction: action.direction,
          amount: action.amount,
          ...(typeof action.pid === "number" ? { pid: action.pid } : {}),
          ...(typeof action.window_id === "number" ? { window_id: action.window_id } : {}),
          ...(typeof action.x === "number" ? { x: action.x } : {}),
          ...(typeof action.y === "number" ? { y: action.y } : {}),
        })
        return { text: res.text, verified: res.verified, ...parseStructured(res) }
      }
      case "drag": {
        const res = await this.call("drag", {
          session: sessionId,
          scope: action.scope,
          from_x: action.from.x,
          from_y: action.from.y,
          to_x: action.to.x,
          to_y: action.to.y,
          duration_ms: action.duration_ms,
          ...(typeof action.pid === "number" ? { pid: action.pid } : {}),
          ...(typeof action.window_id === "number" ? { window_id: action.window_id } : {}),
        })
        return { text: res.text, verified: res.verified, ...parseStructured(res) }
      }
      case "bring_to_front": {
        const res = await this.call("bring_to_front", {
          pid: action.pid,
          ...(typeof action.window_id === "number" ? { window_id: action.window_id } : {}),
        })
        return { text: res.text, ...parseStructured(res) }
      }
      case "launch_app": {
        const res = await this.call("launch_app", {
          app: action.app,
          ...(action.args ? { args: action.args } : {}),
        })
        return { text: res.text, ...parseStructured(res) }
      }
      case "close_app": {
        const res = await this.call("kill_app", { pid: action.pid })
        return { text: res.text, ...parseStructured(res) }
      }
    }
  }

  async dispose(): Promise<void> {
    const current = this.driverPromise
    this.driverPromise = null
    if (!current) return
    const { driver } = await current.catch(() => ({ driver: undefined }))
    if (!driver) return
    try {
      await driver.shutdown()
    } finally {
      ;(driver as OwnedCuaDriver).uniffiDestroy()
    }
  }
}
