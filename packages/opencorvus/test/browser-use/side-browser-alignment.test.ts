import { describe, expect, test } from "bun:test"
import { Config } from "@/config/config"
import { BrowserRuntimeHost } from "@/browser-use/runtime-host"
import { BrowserUseService } from "@/browser-use/service"
import { shouldRunHeadless } from "@/browser-use/worker-entry.launch"

describe("Codex-aligned Side Browser backend behavior", () => {
  test("shouldRunHeadless defaults to true while respecting explicit options and environment overrides", () => {
    expect(shouldRunHeadless(undefined, {})).toBe(true)
    expect(shouldRunHeadless(true, { BROWSER_HEADLESS: "false" })).toBe(true)
    expect(shouldRunHeadless(false, { BROWSER_HEADLESS: "true" })).toBe(false)
    expect(shouldRunHeadless(undefined, { BROWSER_HEADLESS: "false" })).toBe(false)
    expect(shouldRunHeadless(undefined, { OPENCORVUS_BROWSER_HEADLESS: "0" })).toBe(false)
    expect(shouldRunHeadless(undefined, { BROWSER_HEADLESS: "true" })).toBe(true)
    expect(shouldRunHeadless(undefined, { OPENCORVUS_BROWSER_HEADLESS: "1" })).toBe(true)
  })

  test("browser_session(open) reuses an active agent-owned session of the same mode and opens tabs inside it", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    let openedCount = 0
    const host = new (class extends BrowserRuntimeHost {
      override async request(_owner: string, method: string, params: Record<string, unknown> = {}) {
        calls.push({ method, params })
        if (method === "session" && params.action === "open") {
          openedCount += 1
          return {
            session_id: `bs_${openedCount}`,
            tab_id: "tab_1",
            active_tab_id: "tab_1",
            url: String(params.url ?? "about:blank"),
            title: "First",
            mode: params._resolvedMode,
            viewport: { width: 1280, height: 800 },
            tabs: [{ tab_id: "tab_1", active: true, url: String(params.url ?? "about:blank"), title: "First" }],
          }
        }
        if (method === "session" && params.action === "new_tab") {
          return {
            session_id: params.session_id,
            tab_id: "tab_2",
            active_tab_id: "tab_2",
            url: String(params.url ?? "about:blank"),
            title: "Second",
            mode: "isolated",
            selection_revision: 2,
            viewport: params.viewport ?? { width: 1280, height: 800 },
            tabs: [
              { tab_id: "tab_1", active: false, url: "https://first.example/", title: "First" },
              { tab_id: "tab_2", active: true, url: String(params.url ?? "about:blank"), title: "Second" },
            ],
          }
        }
        if (method === "set_viewport") {
          return { session_id: params.session_id, tab_id: "tab_2", viewport: params.viewport }
        }
        if (method === "session" && params.action === "tabs") {
          return {
            session_id: params.session_id,
            active_tab_id: "tab_2",
            url: "https://second.example/",
            title: "Second",
            mode: "isolated",
            viewport: { width: 900, height: 600 },
            tabs: [
              { tab_id: "tab_1", active: false, url: "https://first.example/", title: "First" },
              { tab_id: "tab_2", active: true, url: "https://second.example/", title: "Second" },
            ],
          }
        }
        throw new Error(`Unexpected worker call: ${method} ${JSON.stringify(params)}`)
      }
    })()

    const service = new BrowserUseService(host)
    const config = Config.Info.parse({ browser: { enabled: true, mode: "isolated" } })
    try {
      const first = await service.session("ses_side", { action: "open", url: "https://first.example/" }, { config })
      expect(first.metadata.browser).toMatchObject({
        sessionId: "bs_1",
        tabId: "tab_1",
        mode: "isolated",
        url: "https://first.example/",
        liveViewReady: true,
      })

      // Opening another URL in the same conversation & mode reuses bs_1 via new_tab instead of spawning bs_2.
      const second = await service.session(
        "ses_side",
        { action: "open", url: "https://second.example/", viewport: { width: 900, height: 600 } },
        { config },
      )
      expect(second.title).toBe("Browser session reused (isolated)")
      expect(second.metadata.browser).toMatchObject({
        sessionId: "bs_1",
        tabId: "tab_2",
        mode: "isolated",
        url: "https://second.example/",
        liveViewReady: true,
        reused: true,
      })
      expect(JSON.parse(second.output)).toMatchObject({
        session_id: "bs_1",
        tab_id: "tab_2",
        reused: true,
        live_view_ready: true,
      })
      expect(host.getOwnership("bs_1")).toMatchObject({
        url: "https://second.example/",
        title: "Second",
      })

      // Reusing with viewport and no URL resizes and reads tabs with strictly monotonic network generations.
      const third = await service.session(
        "ses_side",
        { action: "open", viewport: { width: 900, height: 600 } },
        { config },
      )
      expect(third.metadata.browser).toMatchObject({
        sessionId: "bs_1",
        tabId: "tab_2",
        reused: true,
      })
      const viewportCall = calls.find((entry) => entry.method === "set_viewport")!
      const tabsCall = calls.find((entry) => entry.method === "session" && entry.params.action === "tabs")!
      expect(Number(tabsCall.params._networkGeneration)).toBeGreaterThan(Number(viewportCall.params._networkGeneration))

      // Status projects url and title when known on active sessions.
      const listed = JSON.parse((await service.session("ses_side", { action: "status" }, { config })).output)
      expect(listed.sessions).toEqual([
        {
          session_id: "bs_1",
          mode: "isolated",
          ownership: "agent",
          fresh_observation_required: false,
          url: "https://second.example/",
          title: "Second",
        },
      ])

      // Human-taken-over sessions are never silently hijacked by browser_session(open).
      await service.takeover("bs_1", "ses_side")
      const separate = await service.session("ses_side", { action: "open", url: "https://third.example/" }, { config })
      expect(separate.metadata.browser).toMatchObject({
        sessionId: "bs_2",
        tabId: "tab_1",
        mode: "isolated",
        url: "https://third.example/",
      })
      expect(openedCount).toBe(2)
    } finally {
      await host.dispose()
    }
  })
})
