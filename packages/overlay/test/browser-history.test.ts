import { describe, expect, test } from "bun:test"
import {
  canGoBack,
  canGoForward,
  createBrowserHistory,
  currentBrowserHistoryUrl,
  pushBrowserHistory,
  stepBrowserHistory,
} from "../src/utils/browser-history"
import { clampWebEmbedZoom, resolveWebEmbedViewportSize } from "../src/utils/browser-viewport"

describe("browser-history and web-embed viewport helpers", () => {
  test("pushes unique consecutive URLs and navigates back and forward accurately", () => {
    let state = createBrowserHistory()
    expect(canGoBack(state)).toBe(false)
    expect(canGoForward(state)).toBe(false)

    state = pushBrowserHistory(state, "http://localhost:3000")
    state = pushBrowserHistory(state, "http://localhost:3000")
    state = pushBrowserHistory(state, "http://localhost:5173")
    state = pushBrowserHistory(state, "http://localhost:8080")
    expect(state.entries).toEqual([
      "http://localhost:3000",
      "http://localhost:5173",
      "http://localhost:8080",
    ])
    expect(currentBrowserHistoryUrl(state)).toBe("http://localhost:8080")
    expect(canGoBack(state)).toBe(true)
    expect(canGoForward(state)).toBe(false)

    const back1 = stepBrowserHistory(state, -1)
    expect(back1.url).toBe("http://localhost:5173")
    expect(canGoBack(back1.state)).toBe(true)
    expect(canGoForward(back1.state)).toBe(true)

    const back2 = stepBrowserHistory(back1.state, -1)
    expect(back2.url).toBe("http://localhost:3000")
    expect(canGoBack(back2.state)).toBe(false)

    const fwd = stepBrowserHistory(back2.state, 1)
    expect(fwd.url).toBe("http://localhost:5173")

    // Pushing a new URL from the middle truncates the stale forward branch.
    const branched = pushBrowserHistory(fwd.state, "http://localhost:9000")
    expect(branched.entries).toEqual(["http://localhost:3000", "http://localhost:5173", "http://localhost:9000"])
    expect(canGoForward(branched)).toBe(false)
  })

  test("resolves portrait and landscape viewport dimensions and clamps web zoom", () => {
    expect(resolveWebEmbedViewportSize("mobile", false)).toEqual({ widthPx: 390, heightPx: 844 })
    expect(resolveWebEmbedViewportSize("mobile", true)).toEqual({ widthPx: 844, heightPx: 390 })
    expect(resolveWebEmbedViewportSize("tablet", true)).toEqual({ widthPx: 1024, heightPx: 768 })
    expect(resolveWebEmbedViewportSize("responsive", true)).toEqual({ widthPx: null, heightPx: null })

    expect(clampWebEmbedZoom(0.2)).toBe(0.5)
    expect(clampWebEmbedZoom(1.14)).toBe(1.1)
    expect(clampWebEmbedZoom(2.4)).toBe(1.5)
  })
})
