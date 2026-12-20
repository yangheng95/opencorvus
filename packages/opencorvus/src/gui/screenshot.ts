import { currentProcessPhysicalEvidence, observeRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { ManagedServerLifecycle } from "@/server/managed-server-lifecycle"
import { Buffer } from "node:buffer"
import type { CuaDriverLike } from "@trycua/cua-driver"
import { createNativeDriver, disposeNativeDriver, requireScreenCapture } from "../computer-use/backend"
import { frontmostCandidates, windowZIndex } from "../computer-use/window-order"
import { Instance } from "@/project/instance"
import { AttachmentStore } from "@/storage/attachment-store"

export interface GuiScreenshotWindow {
  windowId: number
  pid: number
  title: string
  appName: string
  width: number
  height: number
  zIndex: number | null
  focused: boolean
  minimized: boolean
  onScreen: boolean
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function visible(win: GuiScreenshotWindow): boolean {
  return !win.minimized && win.onScreen && win.width > 0 && win.height > 0
}

export class ManagedWindowUnavailable extends Error {
  readonly code = "PANEL_MANAGED_WINDOW_UNAVAILABLE"
  constructor(cause?: unknown) {
    super("No matching managed OpenCorvus desktop window is available.", { cause })
  }
}

function managedOverlayPid() {
  const index = process.argv.indexOf("--parent-process-instance-id")
  const pid = process.argv.indexOf("--parent-pid")
  if (index < 0 || pid < 0 || Number(process.argv[pid + 1]) !== process.ppid) throw new ManagedWindowUnavailable()
  try {
    const managed = ManagedServerLifecycle.parentInput({
      pid: process.ppid,
      processInstanceID: process.argv[index + 1],
    })
    if (
      managed &&
      currentProcessPhysicalEvidence().kind === "managed_process_occurrence" &&
      observeRuntimeProcessOccurrence(managed.parent) === "exact_live"
    )
      return managed.parent.pid
  } catch (cause) {
    throw new ManagedWindowUnavailable(cause)
  }
  throw new ManagedWindowUnavailable()
}

function safeFilename(value: string): string {
  const safe = value
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
  return safe || "opencorvus-gui"
}

export function selectScreenshotWindow(
  windows: readonly GuiScreenshotWindow[],
  managedPid: number,
  match?: string,
): GuiScreenshotWindow {
  if (!Number.isSafeInteger(managedPid) || managedPid <= 0) throw new ManagedWindowUnavailable()
  const query = text(match).toLowerCase()
  const matches = windows
    .filter(
      (win) =>
        visible(win) &&
        win.pid === managedPid &&
        Number.isSafeInteger(win.windowId) &&
        win.windowId > 0 &&
        /^opencorvus(?:-overlay)?(?:\.exe)?$/i.test(win.appName),
    )
    .filter((win) => win.title.toLowerCase().includes(query))
    .map((win) => ({ win, score: (win.title.toLowerCase() === (query || "opencorvus") ? 2 : 0) + Number(win.focused) }))
  if (!matches.length) throw new ManagedWindowUnavailable()
  const best = Math.max(...matches.map((item) => item.score))
  const candidates = frontmostCandidates(
    matches.filter((item) => item.score === best),
    (item) => item.win.zIndex,
  )
  if (candidates.length > 1) {
    throw new Error("Multiple windows match and their stacking order is unknown. Specify a unique window title.")
  }
  return candidates[0]!.win
}

function parseStructured(structuredJson?: string): Record<string, unknown> {
  if (!structuredJson) return {}
  try {
    const parsed = JSON.parse(structuredJson)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function normalizeWindows(rawList: unknown[]): GuiScreenshotWindow[] {
  return rawList
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object")
    .map((entry) => {
      const bounds = entry.bounds && typeof entry.bounds === "object" ? (entry.bounds as Record<string, unknown>) : {}
      return {
        windowId: Number(entry.window_id ?? entry.id ?? 0),
        pid: Number(entry.pid ?? 0),
        title: text(entry.title),
        appName: text(entry.app_name ?? entry.appName),
        width: Number(bounds.width ?? entry.width ?? 0),
        height: Number(bounds.height ?? entry.height ?? 0),
        zIndex: windowZIndex(entry.z_index),
        focused: Boolean(entry.is_focused ?? entry.focused),
        minimized: Boolean(entry.minimized),
        onScreen: entry.is_on_screen !== false,
      }
    })
}

export async function captureWindowScreenshot(match?: string) {
  managedOverlayPid()
  let driver: CuaDriverLike
  try {
    driver = (await createNativeDriver()).driver
  } catch (error) {
    throw new Error(`Desktop screenshot capture unavailable: ${error instanceof Error ? error.message : String(error)}`)
  }

  try {
    return await captureWithDriver(driver, match)
  } finally {
    await disposeNativeDriver(driver)
  }
}

async function captureWithDriver(driver: CuaDriverLike, match?: string) {
  let wins: GuiScreenshotWindow[]
  try {
    const listResult = await driver.callTool("list_windows", JSON.stringify({ on_screen_only: true }))
    if (listResult.isError) {
      throw new Error(listResult.text || "list_windows failed")
    }
    const parsed = parseStructured(listResult.structuredJson)
    const rawList = Array.isArray(parsed.windows) ? parsed.windows : Array.isArray(parsed) ? parsed : []
    wins = normalizeWindows(rawList).filter(visible)
  } catch (error) {
    throw new Error(`Desktop screenshot capture unavailable: ${error instanceof Error ? error.message : String(error)}`)
  }

  await requireScreenCapture(driver, "get_window_state")
  const target = selectScreenshotWindow(wins, managedOverlayPid(), match)
  const stateResult = await driver.callTool(
    "get_window_state",
    JSON.stringify({
      pid: target.pid,
      window_id: target.windowId,
      include_screenshot: true,
      max_elements: 1,
      max_depth: 1,
    }),
  )
  if (stateResult.isError) {
    throw new Error(`Desktop screenshot capture failed: ${stateResult.text || "get_window_state failed"}`)
  }
  const image = stateResult.images.find((candidate) => candidate.mimeType === "image/png")
  if (!image) {
    throw new Error(`Desktop screenshot capture returned no PNG image for window "${target.title || target.appName}".`)
  }

  const stateMeta = parseStructured(stateResult.structuredJson)
  const png = Buffer.from(image.dataBase64, "base64")
  const title = target.title || target.appName || "OpenCorvus"
  const width =
    typeof stateMeta.screenshot_width === "number" && stateMeta.screenshot_width > 0
      ? stateMeta.screenshot_width
      : target.width
  const height =
    typeof stateMeta.screenshot_height === "number" && stateMeta.screenshot_height > 0
      ? stateMeta.screenshot_height
      : target.height
  const ref = await AttachmentStore.write(Instance.project.id, png, "image/png", { generatedStem: safeFilename(title) })
  return {
    mime: ref.mime,
    filename: ref.filename,
    url: ref.url,
    title,
    app: target.appName,
    width,
    height,
  }
}
