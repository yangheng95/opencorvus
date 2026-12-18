import { describe, expect, test } from "bun:test"
import {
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

  test("merges recent URLs ahead of default local dev entries without duplicates", () => {
    const merged = mergeBrowserQuickUrls(["http://localhost:5173", "http://127.0.0.1:9000/app"], "http://127.0.0.1:4100")
    expect(merged.slice(0, 3)).toEqual([
      { url: "http://localhost:5173", recent: true },
      { url: "http://127.0.0.1:9000/app", recent: true },
      { url: "http://127.0.0.1:4100/ui", recent: false },
    ])
    expect(merged.filter((item) => item.url === "http://localhost:5173")).toHaveLength(1)
  })
})
