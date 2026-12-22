import { currentProcessPhysicalEvidence, observeRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { ManagedServerLifecycle } from "@/server/managed-server-lifecycle"
import { Buffer } from "node:buffer"
import { NativeCuaComputerBackend } from "../computer-use/backend"
import { WindowIdSchema, type WindowId } from "../computer-use/protocol"
import { frontmostCandidates } from "../computer-use/window-order"
import { readModelImageDimensions } from "@/session/model-image-input"
import { Instance } from "@/project/instance"
import { AttachmentStore } from "@/storage/attachment-store"

export interface GuiScreenshotWindow {
  windowId: WindowId
  pid?: number
  title: string
  appName: string
  width: number
  height: number
  zIndex: number | string | null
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
        WindowIdSchema.safeParse(win.windowId).success &&
        win.windowId !== "0" &&
        /^opencorvus(?:-overlay)?(?:\.exe)?$/i.test(win.appName),
    )
    .filter((win) => win.title.toLowerCase().includes(query))
    .map((win) => ({ win, score: (win.title.toLowerCase() === (query || "opencorvus") ? 2 : 0) }))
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

export async function captureWindowScreenshot(match?: string) {
  managedOverlayPid()
  const backend = new NativeCuaComputerBackend()
  try {
    const windows = await backend.listWindows({ onScreenOnly: true })
    const managedPid = managedOverlayPid()
    const target = selectScreenshotWindow(windows.map(win => ({
      windowId: win.window_id, pid: win.pid, appName: text(win.app_name), title: text(win.title),
      width: win.bounds.width, height: win.bounds.height, onScreen: win.is_on_screen,
      minimized: win.minimized, zIndex: win.z_index,
    })), managedPid, match)
    const state = await backend.getWindowState({
      pid: managedPid, windowId: target.windowId, includeScreenshot: true, maxElements: 1, maxDepth: 1,
    })
    const bytes = Buffer.from(state.screenshotBase64 ?? "", "base64")
    const image = readModelImageDimensions(bytes)
    if (!image) throw new Error("Desktop screenshot capture returned no valid image.")
    const title = target.title || target.appName || "OpenCorvus"
    const ref = await AttachmentStore.write(Instance.project.id, bytes, `image/${image.format}`, { generatedStem: safeFilename(title) })
    return { mime: ref.mime, filename: ref.filename, url: ref.url, title, app: target.appName, width: image.width, height: image.height }
  } finally {
    await backend.dispose()
  }
}
