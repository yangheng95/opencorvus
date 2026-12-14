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

function score(win: GuiScreenshotWindow, match?: string): number {
  const title = text(win.title)
  const app = text(win.appName)
  if (!title && !app) return -1

  const query = text(match)
  if (query) {
    const lower = query.toLowerCase()
    if ([title, app].some((item) => item.toLowerCase() === lower)) return 400 + (win.focused ? 10 : 0)
    return [title, app].some((item) => item.toLowerCase().includes(lower)) ? 320 + (win.focused ? 10 : 0) : -1
  }

  if (title === "OpenCorvus") return 300 + (win.focused ? 10 : 0)
  if (title.toLowerCase().startsWith("opencorvus")) return 260 + (win.focused ? 10 : 0)
  if (title.toLowerCase().includes("opencorvus")) return 220 + (win.focused ? 10 : 0)
  if (app.toLowerCase().includes("opencorvus")) return 180 + (win.focused ? 10 : 0)
  return -1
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
  match?: string,
): GuiScreenshotWindow | undefined {
  const matches = windows
    .filter(visible)
    .map((win) => ({ win, score: score(win, match) }))
    .filter((item) => item.score >= 0)
  const best = Math.max(...matches.map((item) => item.score))
  const candidates = frontmostCandidates(matches.filter((item) => item.score === best), (item) => item.win.zIndex)
  if (candidates.length > 1) {
    throw new Error("Multiple windows match and their stacking order is unknown. Specify a unique window title.")
  }
  return candidates[0]?.win
}

function parseStructured(structuredJson?: string): Record<string, unknown> {
  if (!structuredJson) return {}
  try {
    const parsed = JSON.parse(structuredJson)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function normalizeWindows(rawList: unknown[]): GuiScreenshotWindow[] {
  return rawList
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object")
    .map((entry) => {
      const bounds =
        entry.bounds && typeof entry.bounds === "object"
          ? (entry.bounds as Record<string, unknown>)
          : {}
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
    const rawList = Array.isArray(parsed.windows)
      ? parsed.windows
      : Array.isArray(parsed)
        ? parsed
        : []
    wins = normalizeWindows(rawList).filter(visible)
  } catch (error) {
    throw new Error(`Desktop screenshot capture unavailable: ${error instanceof Error ? error.message : String(error)}`)
  }

  const target = selectScreenshotWindow(wins, match)
  if (!target) {
    const query = text(match)
    const seen = wins
      .map((win) => win.title || win.appName)
      .filter(Boolean)
      .slice(0, 5)
    const scope = query ? ` matching "${query}"` : ""
    const tail = seen.length > 0 ? ` Available windows: ${seen.join(", ")}` : ""
    throw new Error(`No OpenCorvus GUI window found${scope}.${tail}`)
  }

  await requireScreenCapture(driver, "get_window_state")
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
