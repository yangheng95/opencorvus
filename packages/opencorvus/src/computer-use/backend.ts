import z from "zod"
import type { ActionResult, CuaDriverLike, ToolResult } from "@trycua/cua-driver"
import { win32 } from "node:path"
import { resolveRuntimeImport } from "@/runtime/package-require"
import {
  ComputerUseError,
  type ComputerAction,
  WindowIdSchema,
  validateDelivery,
  type WindowId,
  type WindowBounds,
} from "./protocol"
import { prepareComputerHostDpi } from "./windows-dpi"
import { windowZIndex } from "./window-order"

export interface RawWindowRecord {
  window_id: WindowId
  pid?: number
  app_name: string
  title: string
  bounds: WindowBounds
  z_index: number | string | null
  is_on_screen: boolean
  minimized: boolean
}

export interface RawWindowState {
  pid: number
  window_id: WindowId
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
  nativeSnapshotId?: string
  sinceStatus?: string
  treeDiff?: string
}

export interface RawDesktopState {
  captureId?: string
  display_id: string
  screenshotBase64: string
}

export interface ComputerBackend {
  startSession(input: { sessionId: string; agentCursor: boolean }): Promise<{ driverVersion: string }>
  getSession(sessionId: string): Promise<void>
  endSession(sessionId: string): Promise<void>
  healthReport(): Promise<Record<string, unknown>>
  listWindows(input?: { pid?: number; onScreenOnly?: boolean }): Promise<RawWindowRecord[]>
  listApps(): Promise<Array<Record<string, unknown>>>
  getWindowState(input: {
    sessionId?: string
    since?: string
    pid: number
    windowId: WindowId
    includeScreenshot: boolean
    query?: string
    maxElements?: number
    maxDepth?: number
    timeoutMs?: number
  }): Promise<RawWindowState>
  getDesktopState(sessionId: string): Promise<RawDesktopState>
  executeAction(input: { sessionId: string; action: ComputerAction; captureId?: string; displayId?: string }): Promise<Record<string, unknown>>
  dispose(): Promise<void>
}

type CuaSdk = typeof import("@trycua/cua-driver")
type OwnedCuaDriver = CuaDriverLike & { uniffiDestroy(): void }

export function nativeWindowId(id: WindowId): bigint {
  return BigInt(WindowIdSchema.parse(id))
}

export function publicWindowId(id: bigint): WindowId {
  return WindowIdSchema.parse(id.toString())
}

// The few driver-only commands still require JSON integer literals. Never
// round-trip their handles through a JavaScript floating point value.
function commandJSON(args: Record<string, unknown>) {
  return JSON.stringify(args, (key, value) => key === "window_id" && value !== undefined
    ? (JSON as JSON & { rawJSON(value: string): unknown }).rawJSON(WindowIdSchema.parse(value)) : value)
}

const elementIndexSchema = z.number().int().nonnegative()
const structuredObject = z.record(z.string(), z.unknown())
function structured(result: ToolResult): Record<string, unknown> {
  if (!result.structuredJson) return {}
  return structuredObject.parse(JSON.parse(result.structuredJson, (key, value, context?: { source?: string }) => {
    if (key === "window_id" && typeof value === "number") return WindowIdSchema.parse(context?.source)
    return value
  }))
}

function driverFailure(operation: string, code: string | undefined, message: string, detail: Record<string, unknown> = {}) {
  const stale = ["stale", "stale_revision", "stale_observation", "stale_element", "stale_element_token", "stale_capture", "window_not_found"]
  return new ComputerUseError(
    code === "background_unavailable" ? "COMPUTER_BACKGROUND_UNAVAILABLE"
      : code && stale.includes(code) ? "STALE_OBSERVATION" : "COMPUTER_BACKEND_ERROR",
    message || `CUA Driver ${operation} failed`, { operation, driverErrorCode: code, ...detail })
}

function assertOk(operation: string, result: ToolResult): ToolResult {
  if (result.isError) throw driverFailure(operation, result.errorCode, result.text, { degraded: result.degraded })
  return result
}

type ToolDriver = Pick<CuaDriverLike, "callTool">
const NativeChecks = z.array(z.object({ name: z.string(), status: z.string() }))
export const ComputerHealthReport = z.object({
  schema_version: z.string(),
  driver_version: z.string(),
  platform: z.string(),
  overall: z.string(),
  build: z.object({ version: z.string(), git_sha: z.string(), exe_sha256: z.string() }),
  checks: z.array(NativeChecks.element.extend({ message: z.string() })),
  readiness: z.object({ discovery: z.boolean(), capture: z.boolean(), control: z.boolean() }),
}).meta({ ref: "ComputerHealthReport" })

function remediation(name: string, platform: string, identityMissing: boolean) {
  if (name === "bundle_identity" || (identityMissing && ["tcc_accessibility", "tcc_screen_recording", "ax_capability", "windowserver_connection"].includes(name))) {
    return "OpenCorvus could not verify the executing bundle identity. Launch the signed OpenCorvus installation and recheck its identity before granting permissions."
  }
  if (name === "tcc_accessibility" || (name === "ax_capability" && platform === "darwin")) {
    return "Enable Accessibility for the executing OpenCorvus bundle in System Settings > Privacy & Security, then reopen OpenCorvus."
  }
  if (name === "tcc_screen_recording" || (name === "screen_capture_capability" && platform === "darwin")) {
    return "Enable Screen Recording for the executing OpenCorvus bundle in System Settings > Privacy & Security, then reopen OpenCorvus."
  }
  if (name === "windowserver_connection") return "Open OpenCorvus in the active macOS desktop session and recheck window control."
  if (name === "screen_capture_capability") return "Allow screen capture for OpenCorvus in the active desktop session and recheck display access."
  if (name === "ax_capability") return "Allow OpenCorvus to control applications in the active desktop session."
  return `Recheck ${name} in the active OpenCorvus installation.`
}

/** The embedded driver reports standalone-app advice in both text and data.
 * Only typed diagnostic facts cross the OpenCorvus health boundary. */
export function normalizeComputerHealth(report: Record<string, unknown>) {
  const checks = NativeChecks.parse(report.checks)
  const blocked = new Set(checks.filter(check => check.status !== "pass" && check.status !== "skip").map(check => check.name))
  const ready = (...names: string[]) => names.every(name => !blocked.has(name)) &&
    checks.some(check => names.includes(check.name) && check.status === "pass")
  const identityMissing = blocked.has("bundle_identity")
  const discovery = ready("binary_version", "window_discovery")
  return ComputerHealthReport.parse({
    ...report,
    readiness: {
      discovery,
      capture: discovery && !identityMissing && ready("tcc_screen_recording", "screen_capture_capability"),
      control: discovery && !identityMissing && !blocked.has("windowserver_connection") && ready("tcc_accessibility", "ax_capability"),
    },
    checks: checks.map(({ name, status }) => ({
      name, status,
      message: blocked.has(name) ? remediation(name, String(report.platform), identityMissing) : `${name}: ${status}`,
    })),
  })
}

async function driverHealthReport(driver: ToolDriver) {
  const result = assertOk("health_report", await driver.callTool("health_report", "{}"))
  return z.looseObject({ checks: z.array(z.looseObject({ name: z.string(), status: z.string() })) }).parse(structured(result))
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
const requireScreenCapture = nativeHealth.requireScreenCapture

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

export function nativeLaunchArguments(action: Extract<ComputerAction, { kind: "launch_app" }>, platform = process.platform) {
  const { app, args } = action
  const target = platform === "win32" && win32.isAbsolute(app)
    ? { path: app }
    : platform === "win32" && /^[\w.-]+_[\w]+![\w.-]+$/.test(app)
      ? { aumid: app }
      : { name: app }
  return { ...target, ...(args?.length ? { additional_arguments: args } : {}) }
}

function actionEvidence(sdk: CuaSdk, action: ActionResult) {
  return {
    ...action,
    effect: sdk.ActionEffect[action.effect],
    route: sdk.ActionRoute[action.route],
    ...(action.committed !== undefined ? { committed: sdk.ActionCommit[action.committed] } : {}),
  }
}

type ActionInput = Parameters<ComputerBackend["executeAction"]>[0]

async function dispatch(driver: CuaDriverLike, sdk: CuaSdk, input: ActionInput): Promise<ToolResult | ActionResult> {
  if (input.action.kind === "wait" || input.action.kind === "screenshot") {
    throw new ComputerUseError("COMPUTER_UNSUPPORTED_ACTION", "Observation and waiting require the desktop session lock.")
  }
  const { sessionId: session, action } = input
  switch (action.kind) {
    case "launch_app":
      return driver.callTool("launch_app", commandJSON(nativeLaunchArguments(action)))
    case "close_app":
      return driver.callTool("kill_app", commandJSON({ pid: action.pid }))
    case "bring_to_front":
      return driver.callTool("bring_to_front", commandJSON({ session, pid: action.pid, window_id: action.window_id }))
    case "set_value":
      return driver.callTool("set_value", commandJSON({
        session, pid: action.pid, window_id: action.window_id, element_token: action.element_token, value: action.value,
      }))
    case "clipboard_read": return driver.clipboardRead({ session, includeText: true })
    case "clipboard_write": return driver.clipboardWrite({ session, text: action.text })
    case "get_screen_size": return driver.getScreenSize({ session })
    case "get_cursor_position": return driver.getCursorPosition({ session })
    case "set_window_frame":
      return driver.setWindowFrame({ session, pid: action.pid, windowId: nativeWindowId(action.window_id!), ...action.frame })
  }
  const toolTarget = action.scope === "desktop"
    ? { kind: "desktop", display_id: input.displayId ?? "primary" }
    : { kind: "window", pid: action.pid!, window_id: action.window_id! }
  const target = action.scope === "desktop"
    ? new sdk.ActionTarget.Desktop({ displayId: input.displayId ?? "primary" })
    : new sdk.ActionTarget.Window({ pid: action.pid!, windowId: nativeWindowId(action.window_id!) })
  const effectiveDeliveryMode =
    action.scope === "desktop" || ("delivery_mode" in action && action.delivery_mode === "foreground")
      ? "foreground"
      : "background"
  const deliveryMode =
    effectiveDeliveryMode === "foreground"
      ? sdk.InputDeliveryMode.Foreground
      : sdk.InputDeliveryMode.Background
  switch (action.kind) {
    case "double_click":
    case "right_click":
    case "click": {
      const button = action.kind === "click" ? action.button : action.kind === "right_click" ? "right" : "left"
      const count = action.kind === "double_click" ? 2 : 1
      if ("modifiers" in action && action.modifiers?.length) {
        return driver.callTool("click", commandJSON({
          session,
          target: toolTarget,
          ...(action.element_token
            ? { element_token: action.element_token }
            : { x: action.x!, y: action.y!, ...(input.captureId ? { capture_id: input.captureId } : {}) }),
          button,
          count,
          modifier: action.modifiers,
          delivery_mode: effectiveDeliveryMode,
        }))
      }
      const point = { x: action.x!, y: action.y! }
      const position = action.element_token
        ? new sdk.ClickPosition.Element({ elementToken: action.element_token })
        : input.captureId
          ? new sdk.ClickPosition.CapturedCoordinates({ ...point, captureId: input.captureId })
          : new sdk.ClickPosition.Coordinates(point)
      return driver.click({ session, target, position, deliveryMode,
        button: { left: sdk.ClickButton.Left, right: sdk.ClickButton.Right, middle: sdk.ClickButton.Middle }[button],
        count })
    }
    case "move": return driver.moveCursor({ session, target, x: action.x, y: action.y })
    case "drag":
      if (effectiveDeliveryMode === "foreground") {
        return driver.callTool("drag", commandJSON({
          session,
          target: toolTarget,
          from_x: action.from.x,
          from_y: action.from.y,
          to_x: action.to.x,
          to_y: action.to.y,
          duration_ms: action.duration_ms,
          ...(action.modifiers?.length ? { modifier: action.modifiers } : {}),
          delivery_mode: "foreground",
        }))
      }
      return driver.drag({ session, target, fromX: action.from.x, fromY: action.from.y,
        toX: action.to.x, toY: action.to.y, durationMs: BigInt(action.duration_ms), modifier: action.modifiers })
    case "scroll": {
      if (action.x === undefined && action.y === undefined) {
        return driver.callTool("scroll", commandJSON({
          session,
          target: toolTarget,
          direction: action.direction,
          amount: action.amount,
          delivery_mode: effectiveDeliveryMode,
        }))
      }
      if (action.x === undefined || action.y === undefined) {
        throw new ComputerUseError("COMPUTER_INPUT_OUT_OF_BOUNDS", "Scroll coordinates require both x and y.")
      }
      const { Up, Down, Left, Right } = sdk.ScrollDirection
      return driver.scroll({ session, target, deliveryMode, x: action.x, y: action.y, amount: BigInt(action.amount),
        direction: { up: Up, down: Down, left: Left, right: Right }[action.direction] })
    }
    case "type_text":
      if (effectiveDeliveryMode === "foreground") {
        return driver.callTool("type_text", commandJSON({
          session, target: toolTarget, text: action.text, literal: true, delivery_mode: "foreground",
        }))
      }
      return driver.typeText({ session, target, text: action.text })
    case "press_key":
      if (effectiveDeliveryMode === "foreground") {
        return driver.callTool("press_key", commandJSON({
          session, target: toolTarget, key: action.key,
          ...(action.modifiers?.length ? { modifiers: action.modifiers } : {}),
          delivery_mode: "foreground",
        }))
      }
      return driver.pressKey({ session, target, key: action.key, modifiers: action.modifiers })
    case "hotkey":
      if (effectiveDeliveryMode === "foreground") {
        return driver.callTool("hotkey", commandJSON({
          session, target: toolTarget, keys: action.keys, delivery_mode: "foreground",
        }))
      }
      return driver.hotkey({ session, target, keys: action.keys })
  }
}

export async function executeNativeAction(driver: CuaDriverLike, sdk: CuaSdk, input: ActionInput) {
  const operation = input.action.kind
  validateDelivery(input.action)
  let result: ToolResult | ActionResult
  try {
    result = await dispatch(driver, sdk, input)
  } catch (error) {
    if (error instanceof ComputerUseError) throw error
    if (sdk.DriverError.instanceOf(error)) {
      if (error.tag === "Tool") throw driverFailure(operation, error.inner.errorCode, error.inner.message)
      if (error.tag === "InvalidArguments" || error.tag === "Configuration") throw driverFailure(operation, undefined, error.message)
      if (error.tag === "ActionInterrupted") {
        if (error.inner.completion === sdk.ActionCompletion.Completed) return { completed: true, interruption: error.inner.reason }
        if (error.inner.completion === sdk.ActionCompletion.NotStarted) throw new ComputerUseError("COMPUTER_RUN_REVOKED", error.inner.reason)
      }
    }
    throw new ComputerUseError("COMPUTER_OUTCOME_UNKNOWN",
      `CUA Driver ${operation} did not return a result: ${error instanceof Error ? error.message : String(error)}`, { operation })
  }
  const action = "isError" in result ? result.action : result
  const evidence = action ? actionEvidence(sdk, action) : undefined
  if (action?.error || action?.effect === sdk.ActionEffect.Refused) {
    throw driverFailure(operation, action.error?.code, action.summary ?? action.error?.hint ?? "Action refused", { action: evidence })
  }
  if (!("isError" in result)) return evidence!
  assertOk(operation, result)
  try {
    return { text: result.text, ...structured(result), ...(evidence ? { action: evidence } : {}) }
  } catch (cause) {
    throw new ComputerUseError("COMPUTER_OUTCOME_UNKNOWN", "The native action returned an invalid receipt.", { operation }, { cause })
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

  async startSession(input: { sessionId: string; agentCursor: boolean }) {
    const { driver } = await this.ensureDriver()
    const session = input.sessionId
    const started = await driver.startSession({ session })
    try {
      if (!started.active || started.state.session !== session || started.revived) {
        throw new ComputerUseError("COMPUTER_SESSION_IDENTITY_MISMATCH", "Expected a fresh native computer session.")
      }
      const meta = await driver.metadata()
      assertOk("set_agent_cursor_enabled", await driver.setAgentCursorEnabled({ session, enabled: input.agentCursor }))
      return { driverVersion: meta.driverVersion }
    } catch (startup) {
      try {
        await this.endSession(session)
      } catch (cleanup) {
        throw new NativeSessionCleanupError(session, startup, cleanup)
      }
      throw startup
    }
  }

  async getSession(session: string) {
    const { driver, sdk } = await this.ensureDriver()
    const state = await driver.getSession({ session }).catch(error => {
      if (sdk.DriverError.instanceOf(error) && error.tag === "Tool" && error.inner.errorCode === "session_ended") {
        throw new ComputerUseError("COMPUTER_SESSION_NOT_FOUND", error.inner.message, { sessionId: session })
      }
      throw error
    })
    if (state.session !== session || state.state !== sdk.SessionLifecycleState.Active) {
      throw new ComputerUseError("COMPUTER_SESSION_NOT_FOUND", "The native computer session has ended. Attach again.")
    }
  }

  async endSession(session: string) {
    if (!this.driverPromise) return
    const { driver } = await this.driverPromise
    await driver.endSession({ session })
  }

  async healthReport() {
    return normalizeComputerHealth(await nativeHealth.read((await this.ensureDriver()).driver))
  }

  async listWindows(input: { pid?: number; onScreenOnly?: boolean } = {}): Promise<RawWindowRecord[]> {
    const { driver } = await this.ensureDriver()
    const { windows } = await driver.listWindows(input)
    return windows.map(win => ({
      window_id: publicWindowId(win.windowId),
      pid: win.pid,
      app_name: win.appName,
      title: win.title,
      bounds: win.bounds,
      z_index: windowZIndex(win.zIndex),
      is_on_screen: win.isOnScreen,
      minimized: win.minimized ?? false,
    }))
  }

  async listApps() {
    const { driver } = await this.ensureDriver()
    return (await driver.listApps({})).apps.map(({ name, ...app }) => ({ ...app, app_name: name }))
  }

  async getWindowState(input: Parameters<ComputerBackend["getWindowState"]>[0]): Promise<RawWindowState> {
    const { driver, sdk } = await this.ensureDriver()
    if (input.includeScreenshot) await requireScreenCapture(driver, "get_window_state")
    const state = await driver.getWindowState({
      session: input.sessionId, pid: input.pid, windowId: nativeWindowId(input.windowId),
      includeScreenshot: input.includeScreenshot, maxImageDimension: 0, treeFormat: "both",
      query: input.query, maxElements: input.maxElements, maxDepth: input.maxDepth,
      timeoutMs: input.timeoutMs, since: input.since,
    }).catch(error => {
      if (sdk.DriverError.instanceOf(error) && error.tag === "Tool") {
        throw driverFailure("get_window_state", error.inner.errorCode, error.inner.message)
      }
      throw error
    })
    if (state.pid !== input.pid || state.windowId !== nativeWindowId(input.windowId)) {
      throw new ComputerUseError("STALE_OBSERVATION", "The driver returned another window.")
    }
    if (input.includeScreenshot && state.screenshotFrameValid === false) {
      throw new ComputerUseError("COMPUTER_TARGET_OCCLUDED", "The captured window frame is invalid.")
    }
    const elements = (state.elements ?? []).map(({ elementIndex, elementToken, parentIndex, ...row }) => ({
      ...row, element_index: elementIndexSchema.parse(Number(elementIndex)), element_token: elementToken,
      ...(parentIndex !== undefined ? { parent_index: elementIndexSchema.parse(Number(parentIndex)) } : {}),
    }))
    return {
      pid: state.pid, window_id: publicWindowId(state.windowId), app_name: state.appName ?? "", title: state.windowTitle ?? "",
      nativeSnapshotId: state.snapshotId, tree_markdown: state.treeMarkdown ?? "", sinceStatus: state.sinceStatus, treeDiff: state.treeDiff,
      degraded: state.degraded, degradedReason: state.degradedReason,
      walk: { elements_complete: state.elementsComplete, truncated: state.truncated, truncation_reason: state.truncationReason },
      elementCount: Number(state.totalElementCount ?? state.elementCount ?? elements.length), elements,
      screenshotBase64: state.images[0]?.dataBase64,
    }
  }

  async getDesktopState(session: string): Promise<RawDesktopState> {
    const { driver } = await this.ensureDriver()
    await requireScreenCapture(driver, "get_desktop_state")
    const result = assertOk("get_desktop_state", await driver.getDesktopState({ session, maxImageDimension: 0 }))
    const [image] = result.images
    if (!image) throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "Desktop capture returned no screenshot.")
    // The bytes are authoritative for the raster, including mixed-DPI displays.
    const data = z.object({ display: z.string().default("primary"), capture_id: z.string().optional() })
      .parse(structured(result))
    return { display_id: data.display, captureId: data.capture_id, screenshotBase64: image.dataBase64 }
  }

  async executeAction(input: ActionInput) {
    const { driver, sdk } = await this.ensureDriver()
    return executeNativeAction(driver, sdk, input)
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
