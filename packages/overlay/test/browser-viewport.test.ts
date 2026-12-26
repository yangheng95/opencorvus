import { describe, expect, test } from "bun:test"
import {
  clampCustomBrowserViewport,
  mapLiveCanvasPointToViewport,
  mapViewportRectToCanvas,
  getWebEmbedViewportPreset,
  mergeBrowserQuickUrls,
  normalizeRecentBrowserUrl,
  readRecentBrowserUrls,
  recordRecentBrowserUrl,
} from "../src/utils/browser-viewport"

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.get(key) ?? null
    },
    key(index: number) {
      return [...store.keys()][index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, value)
    },
  }
}

describe("browser-viewport", () => {
  test("projects viewport geometry relative to the canvas and clips to the contained image", () => {
    const project = (width: number, height: number, rect = { x: 320, y: 200, width: 80, height: 60 }) =>
      mapViewportRectToCanvas({ imageRect: { left: 20, top: 10, width, height }, viewportWidth: 1280, viewportHeight: 800, rect })
    expect(project(640, 400)).toEqual({ left: 160, top: 100, width: 40, height: 30 })
    expect(project(640, 640)).toEqual({ left: 160, top: 220, width: 40, height: 30 })
    expect(project(800, 400)).toEqual({ left: 240, top: 100, width: 40, height: 30 })
    expect(project(800, 400, { x: -20, y: 780, width: 80, height: 60 })).toEqual({ left: 80, top: 390, width: 30, height: 10 })
  })

  test("clamps and rounds custom dimensions independently", () => {
    expect(clampCustomBrowserViewport(12, 2400)).toEqual({ width: 320, height: 2160 })
    expect(clampCustomBrowserViewport(4000, 2)).toEqual({ width: 3840, height: 240 })
    expect(clampCustomBrowserViewport(641.6, 799.1)).toEqual({ width: 642, height: 799 })
  })

  test("maps scaled and letterboxed frames into exact CSS pixels", () => {
    const point = (width: number, height: number, clientX: number, clientY: number) =>
      mapLiveCanvasPointToViewport({ clientX, clientY, imageRect: { left: 20, top: 10, width, height },
        viewportWidth: 1280, viewportHeight: 800 })
    expect(point(640, 400, 180, 110)).toEqual({ x: 320, y: 200 })
    expect(point(640, 640, 180, 230)).toEqual({ x: 320, y: 200 })
    expect(point(800, 400, 260, 110)).toEqual({ x: 320, y: 200 })
    expect(point(800, 400, 820, 410)).toEqual({ x: 1279, y: 799 })
    expect(point(640, 640, 20, 10)).toEqual({ x: 0, y: 0 })
  })

  test("resolves viewport presets with accurate device widths", () => {
    expect(getWebEmbedViewportPreset("responsive").widthPx).toBeNull()
    expect(getWebEmbedViewportPreset("desktop").widthPx).toBe(1280)
    expect(getWebEmbedViewportPreset("tablet").widthPx).toBe(768)
    expect(getWebEmbedViewportPreset("mobile").widthPx).toBe(390)
  })

  test("normalizes valid http/https URLs and records deduplicated recent history", () => {
    const storage = createMemoryStorage()
    expect(normalizeRecentBrowserUrl("http://localhost:4321/")).toBe("http://localhost:4321")
    expect(normalizeRecentBrowserUrl("javascript:alert(1)")).toBeNull()

    recordRecentBrowserUrl("http://localhost:4321", storage)
    recordRecentBrowserUrl("http://127.0.0.1:8787/docs", storage)
    const updated = recordRecentBrowserUrl("http://localhost:4321/", storage)

    expect(updated).toEqual(["http://localhost:4321", "http://127.0.0.1:8787/docs"])
    expect(readRecentBrowserUrls(storage)).toEqual(["http://localhost:4321", "http://127.0.0.1:8787/docs"])
  })

  test("merges recent URLs ahead of default local dev entries while excluding the OpenCorvus server origin", () => {
    const merged = mergeBrowserQuickUrls(
      ["http://localhost:5173", "http://127.0.0.1:4100/ui", "http://127.0.0.1:9000/app"],
      "http://127.0.0.1:4100",
    )
    expect(merged.slice(0, 3)).toEqual([
      { url: "http://localhost:5173", recent: true },
      { url: "http://127.0.0.1:9000/app", recent: true },
      { url: "http://localhost:3000", recent: false },
    ])
    expect(merged.filter((item) => item.url === "http://localhost:5173")).toHaveLength(1)
  })
})
