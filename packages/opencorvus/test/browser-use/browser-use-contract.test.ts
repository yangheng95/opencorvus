import { afterAll, describe, expect, test } from "bun:test"
import http from "node:http"
import type { AddressInfo } from "node:net"
import {
  BROWSER_USE_TOOL_IDS,
  BrowserUseError,
  DEFAULT_BROWSER_USE_CONFIG,
  type BrowserUseConfig,
} from "@/browser-use/protocol"
import {
  assertBrowserUrlAllowed,
  computeAriaSnapshotDiff,
  filterInteractiveAriaSnapshot,
  wrapUntrustedWebContent,
} from "@/browser-use/security"
import { BrowserUseTools } from "@/browser-use/tools"
import { BrowserRuntimeHost } from "@/browser-use/runtime-host"
import { BrowserUseService } from "@/browser-use/service"
import { isWorkspaceReadOnlyBuiltin, permissionDescriptor } from "@/permission/invocation"
import { builtInToolProviderState } from "@/tool/global-tools"
import { Instance } from "@/project/instance"
import { tmpdir } from "../fixture/fixture"

describe("Next-Gen Native Browser Use contract", () => {
  test("exposes 4 compact orthogonal tools with lean schema footprint", async () => {
    expect(BROWSER_USE_TOOL_IDS).toEqual(["browser_session", "browser_observe", "browser_act", "browser_eval"])
    expect(BrowserUseTools.map((tool) => tool.id)).toEqual([...BROWSER_USE_TOOL_IDS])

    let totalDescriptionChars = 0
    for (const tool of BrowserUseTools) {
      const initialized = await tool.init({})
      totalDescriptionChars += initialized.description.length
      expect(initialized.description.length).toBeGreaterThan(20)
    }
    expect(totalDescriptionChars).toBeLessThan(2_500)
    expect(builtInToolProviderState("browser_observe", {})).toBe("available")
  })

  test("enforces SSRF, disallowed schemes, and origin allowlist/denylist deterministically", () => {
    const allowed = assertBrowserUrlAllowed("https://Example.COM/docs?q=1", DEFAULT_BROWSER_USE_CONFIG)
    expect(allowed.origin).toBe("https://example.com")

    const expectErrorCode = (url: string, cfg: BrowserUseConfig, expectedCode: string) => {
      try {
        assertBrowserUrlAllowed(url, cfg)
        throw new Error(`Expected ${url} to throw ${expectedCode}`)
      } catch (error) {
        expect(error).toBeInstanceOf(BrowserUseError)
        expect((error as BrowserUseError).code).toBe(expectedCode)
      }
    }

    expectErrorCode("file:///etc/passwd", DEFAULT_BROWSER_USE_CONFIG, "BROWSER_SSRF_BLOCKED")
    expectErrorCode("http://169.254.169.254/latest/meta-data/", DEFAULT_BROWSER_USE_CONFIG, "BROWSER_SSRF_BLOCKED")
    expectErrorCode("http://127.0.0.1:8080/admin", DEFAULT_BROWSER_USE_CONFIG, "BROWSER_SSRF_BLOCKED")

    const withLoopback = assertBrowserUrlAllowed("http://127.0.0.1:8080/app", {
      ...DEFAULT_BROWSER_USE_CONFIG,
      allow_private_network: true,
    })
    expect(withLoopback.origin).toBe("http://127.0.0.1:8080")

    expectErrorCode(
      "https://evil.example/login",
      { ...DEFAULT_BROWSER_USE_CONFIG, blocked_origins: ["evil.example"] },
      "BROWSER_ORIGIN_BLOCKED",
    )
    expectErrorCode(
      "https://other.example/",
      { ...DEFAULT_BROWSER_USE_CONFIG, allowed_origins: ["https://trusted.example"] },
      "BROWSER_ORIGIN_BLOCKED",
    )
    expect(
      assertBrowserUrlAllowed("https://trusted.example/page", {
        ...DEFAULT_BROWSER_USE_CONFIG,
        allowed_origins: ["https://trusted.example"],
      }).origin,
    ).toBe("https://trusted.example")
  })

  test("computes incremental ARIA snapshot diffs, filters interactive controls, and fences untrusted data", () => {
    const initial = [
      '- main "Workspace":',
      '  - heading "Orders" [level=1]',
      '  - paragraph: Status pending',
      '  - textbox "Search" [ref=e1]',
      '  - button "Submit" [ref=e2]',
    ].join("\n")

    const updated = [
      '- main "Workspace":',
      '  - heading "Orders" [level=1]',
      '  - paragraph: Status submitted',
      '  - textbox "Search" [ref=e1]',
      '  - button "Submitted" [ref=e2]',
    ].join("\n")

    const first = computeAriaSnapshotDiff(undefined, initial)
    expect(first.kind).toBe("full")

    const unchanged = computeAriaSnapshotDiff(initial, initial)
    expect(unchanged.kind).toBe("diff")
    expect(unchanged.addedLines).toBe(0)
    expect(unchanged.removedLines).toBe(0)

    const delta = computeAriaSnapshotDiff(initial, updated)
    expect(delta.kind).toBe("diff")
    expect(delta.content).toContain('-   - button "Submit" [ref=e2]')
    expect(delta.content).toContain('+   - button "Submitted" [ref=e2]')

    const interactive = filterInteractiveAriaSnapshot(initial)
    expect(interactive).toContain('[ref=e1]')
    expect(interactive).toContain('[ref=e2]')
    expect(interactive).toContain('- main "Workspace":')

    const fenced = wrapUntrustedWebContent({
      origin: "https://example.com",
      url: "https://example.com/a",
      kind: "aria_full",
      body: initial,
    })
    expect(fenced.startsWith('<untrusted_web_data origin="https://example.com" url="https://example.com/a" kind="aria_full">')).toBe(true)
    expect(fenced.endsWith("</untrusted_web_data>")).toBe(true)
  })

  test("classifies browser tools with granular PermissionAuthority effect classes", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      async fn() {
        expect(isWorkspaceReadOnlyBuiltin("browser_observe", { session_id: "bs_1" })).toBe(true)
        expect(isWorkspaceReadOnlyBuiltin("browser_session", { action: "tabs", session_id: "bs_1" })).toBe(true)

        const tabsDesc = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "browser_session",
          toolName: "browser_session",
          args: { action: "tabs", session_id: "bs_1" },
        })
        expect(tabsDesc).toBeUndefined()

        const observeDesc = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "browser_observe",
          toolName: "browser_observe",
          args: { session_id: "bs_1", mode: "snapshot" },
        })
        expect(observeDesc?.effectClass).toBe("network_read")

        const navDesc = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "browser_act",
          toolName: "browser_act",
          args: { session_id: "bs_1", actions: [{ kind: "navigate", url: "https://example.com" }] },
        })
        expect(navDesc?.effectClass).toBe("network_read")

        const clickDesc = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "browser_act",
          toolName: "browser_act",
          args: { session_id: "bs_1", snapshot_id: "snap_1", actions: [{ kind: "click", ref: "e1" }] },
        })
        expect(clickDesc?.effectClass).toBe("external_effect")
        expect(clickDesc?.projectGrantEligible).toBe(false)

        const uploadDesc = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "browser_act",
          toolName: "browser_act",
          args: { session_id: "bs_1", snapshot_id: "snap_1", actions: [{ kind: "upload", ref: "e1", files: ["C:/a.txt"] }] },
        })
        expect(uploadDesc?.effectClass).toBe("credential_release")
        expect(uploadDesc?.scope.grant_pattern).toBeNull()

        const readEval = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "browser_eval",
          toolName: "browser_eval",
          args: { session_id: "bs_1", expression: "document.title", read_only: true },
        })
        expect(readEval?.effectClass).toBe("network_read")

        const mutatingEval = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "browser_eval",
          toolName: "browser_eval",
          args: { session_id: "bs_1", expression: "document.body.innerHTML = ''", read_only: false },
        })
        expect(mutatingEval?.effectClass).toBe("external_effect")
        expect(mutatingEval?.scope.grant_pattern).toBeNull()
      },
    })
  })

  describe("live Node Playwright worker end-to-end ARIA ref, diff, stale-ref, and takeover flow", () => {
    const host = new BrowserRuntimeHost()
    const service = new BrowserUseService(host)
    let server: http.Server | undefined
    let baseUrl = ""

    afterAll(async () => {
      await host.dispose()
      if (server) {
        await new Promise<void>((resolve) => server!.close(() => resolve()))
      }
    })

    test(
      "executes open -> ARIA snapshot -> batched fill+click -> diff -> stale rejection -> takeover/return",
      async () => {
        server = http.createServer((_req, res) => {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
          res.end(`<!doctype html>
<html>
  <head><title>OpenCorvus Browser Test</title></head>
  <body>
    <main>
      <h1>Greeting Form</h1>
      <label for="name">Your Name</label>
      <input id="name" aria-label="Your Name" type="text" />
      <button id="go" type="button" onclick="document.getElementById('out').textContent = 'Hello ' + document.getElementById('name').value">Say Hello</button>
      <p id="out" role="status">Waiting</p>
    </main>
  </body>
</html>`)
        })
        await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()))
        const addr = server.address() as AddressInfo
        baseUrl = `http://127.0.0.1:${addr.port}/`

        await using tmp = await tmpdir()
        await Instance.provide({
          directory: tmp.path,
          async fn() {
            const testConfig = {
              browser: {
                enabled: true,
                mode: "isolated" as const,
                allow_private_network: true,
                allowed_origins: [],
                blocked_origins: [],
                headless: true,
              },
            } as any

            const opened = await service.session(
              "ses_browser_e2e",
              { action: "open", url: baseUrl },
              { config: testConfig },
            )
            const openedPayload = JSON.parse(opened.output)
            const browserSessionId = openedPayload.session_id as string
            expect(browserSessionId.startsWith("bs_")).toBe(true)
            expect(openedPayload.mode).toBe("isolated")
            expect(openedPayload.live_view_ready).toBe(true)

            const observed = await service.observe(
              "ses_browser_e2e",
              {
                session_id: browserSessionId,
                mode: "snapshot",
                diff: true,
                interactive_only: false,
                screenshot: false,
                boxes: false,
              },
              { config: testConfig },
            )
            expect(observed.attachments).toBeUndefined()
            expect(observed.output).toContain("<untrusted_web_data")
            expect(observed.output).toContain("Greeting Form")

            const headerJson = observed.output.split("\n\n")[0]!
            const header = JSON.parse(headerJson)
            const snapshotId = header.snapshot_id as string
            expect(snapshotId.startsWith("snap_")).toBe(true)
            expect(header.snapshot_kind).toBe("full")

            const inputMatch = /textbox "Your Name" \[ref=(e\d+)\]/.exec(observed.output)
            const buttonMatch = /button "Say Hello" \[ref=(e\d+)\]/.exec(observed.output)
            expect(inputMatch?.[1]).toBeTruthy()
            expect(buttonMatch?.[1]).toBeTruthy()

            const acted = await service.act(
              "ses_browser_e2e",
              {
                session_id: browserSessionId,
                snapshot_id: snapshotId,
                actions: [
                  { kind: "fill", ref: inputMatch![1]!, value: "OpenCorvus" },
                  { kind: "click", ref: buttonMatch![1]! },
                ],
                return_snapshot: "diff",
                return_screenshot: false,
              },
              { config: testConfig },
            )
            expect(acted.metadata.ok).toBe(true)
            expect(acted.output).toContain("Hello OpenCorvus")
            const actHeader = JSON.parse(acted.output.split("\n\n")[0]!)
            expect(actHeader.completed_actions).toHaveLength(2)
            expect(actHeader.snapshot_id).not.toBe(snapshotId)

            // Reusing stale snapshot_id must fail with STALE_SNAPSHOT
            try {
              await service.act(
                "ses_browser_e2e",
                {
                  session_id: browserSessionId,
                  snapshot_id: snapshotId,
                  actions: [{ kind: "click", ref: buttonMatch![1]! }],
                  return_snapshot: "diff",
                  return_screenshot: false,
                },
                { config: testConfig },
              )
              throw new Error("Expected STALE_SNAPSHOT")
            } catch (error) {
              expect(error).toBeInstanceOf(BrowserUseError)
              expect((error as BrowserUseError).code).toBe("STALE_SNAPSHOT")
            }

            // Human takeover blocks agent actions; returning control invalidates snapshots
            const taken = await service.takeover(browserSessionId)
            expect(taken.ownership).toBe("human")
            try {
              await service.act(
                "ses_browser_e2e",
                {
                  session_id: browserSessionId,
                  snapshot_id: actHeader.snapshot_id,
                  actions: [{ kind: "click", ref: buttonMatch![1]! }],
                  return_snapshot: "diff",
                  return_screenshot: false,
                },
                { config: testConfig },
              )
              throw new Error("Expected BROWSER_HUMAN_TAKEOVER")
            } catch (error) {
              expect(error).toBeInstanceOf(BrowserUseError)
              expect((error as BrowserUseError).code).toBe("BROWSER_HUMAN_TAKEOVER")
            }

            const returned = await service.returnControl(browserSessionId)
            expect(returned.ownership).toBe("agent")
            expect(returned.freshObservationRequired).toBe(true)

            // WebMCP probe on a plain page honestly reports webmcp_available: false
            const webmcp = await service.observe(
              "ses_browser_e2e",
              {
                session_id: browserSessionId,
                mode: "webmcp",
                diff: false,
                interactive_only: false,
                screenshot: false,
                boxes: false,
              },
              { config: testConfig },
            )
            expect(webmcp.output).toContain('"webmcp_available": false')

            await service.session(
              "ses_browser_e2e",
              { action: "close", session_id: browserSessionId },
              { config: testConfig },
            )
          },
        })
      },
      45_000,
    )
  })
})
