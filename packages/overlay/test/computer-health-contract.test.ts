import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ApiAuthorityChangedError, captureApiAuthority, configure, getServerUrl } from "../src/services/api"
import { getComputerHealth, summarizeComputerHealth } from "../src/services/computer"

describe("computer driver health and macOS Info.plist contracts", () => {
  test("summarizeComputerHealth marks Windows passing and skipped checks as ok", () => {
    const summary = summarizeComputerHealth({
      readiness: { discovery: true, capture: true, control: true },
      driver_version: "0.47.24",
      platform: "win32",
      overall: "ok",
      checks: [
        { name: "tcc_accessibility", status: "skip", message: "not applicable on Windows" },
        { name: "tcc_screen_recording", status: "skip", message: "not applicable on Windows" },
        { name: "ax_capability", status: "pass", message: "UIAutomation is reachable" },
        { name: "screen_capture_capability", status: "pass", message: "D3D11 device reachable" },
      ],
    })

    expect(summary).toEqual({
      status: "ok",
      overall: "ok",
      version: "0.47.24",
      platform: "win32",
      readiness: { discovery: true, capture: true, control: true },
      issues: [],
    })
  })

  test("summarizeComputerHealth exposes macOS TCC and Linux capture permission failures as degraded", () => {
    const macSummary = summarizeComputerHealth({
      driver_version: "0.47.24",
      platform: "darwin",
      overall: "degraded",
      readiness: { discovery: true, capture: false, control: false },
      checks: [
        { name: "tcc_accessibility", status: "fail", message: "Enable Accessibility for OpenCorvus." },
        { name: "tcc_screen_recording", status: "fail", message: "Enable Screen Recording for OpenCorvus." },
        { name: "binary_version", status: "pass", message: "cua-driver 0.47.24" },
      ],
    })

    expect(macSummary.status).toBe("degraded")
    expect(macSummary).toMatchObject({ remediationKey: "automation.computer.readiness.macos" })
    expect(macSummary.readiness).toEqual({ discovery: true, capture: false, control: false })
    expect(macSummary.issues).toEqual([
      { name: "tcc_accessibility", status: "fail", message: "Enable Accessibility for OpenCorvus." },
      { name: "tcc_screen_recording", status: "fail", message: "Enable Screen Recording for OpenCorvus." },
    ])

    const linuxSummary = summarizeComputerHealth({
      driver_version: "0.47.24",
      platform: "linux",
      overall: "ok",
      readiness: { discovery: true, capture: false, control: true },
      checks: [
        { name: "wayland_backend", status: "pass", message: "Wayland active" },
        { name: "screen_capture_capability", status: "warn", message: "Portal requires user authorization" },
      ],
    })

    expect(linuxSummary.status).toBe("degraded")
    expect(linuxSummary.readiness).toEqual({ discovery: true, capture: false, control: true })
    expect(linuxSummary.issues).toEqual([
      { name: "screen_capture_capability", status: "warn", message: "Portal requires user authorization" },
    ])
  })

  test.each([
    ["bundle_identity", "identity"],
    ["windowserver_connection", "desktop_session"],
    ["tcc_accessibility", "accessibility"],
    ["tcc_screen_recording", "screen_recording"],
  ])("maps the driver's %s issue to its permission guidance", (name, guidance) => {
    const report = {
      platform: "darwin", driver_version: "1", overall: "ok",
      checks: [{ name, message: "OpenCorvus", status: "fail" }],
      readiness: { discovery: true, capture: false, control: false },
    }
    expect(summarizeComputerHealth(report)).toMatchObject({
      status: "degraded", readiness: report.readiness, issues: report.checks,
      remediationKey: `automation.computer.readiness.${guidance}`,
    })
  })

  test("macOS Info.plist declares all required privacy usage descriptions without overriding CFBundle keys", async () => {
    const plistPath = path.resolve(import.meta.dir, "../src-tauri/Info.plist")
    const xml = await fs.readFile(plistPath, "utf8")
    const keys = [...xml.matchAll(/<key>([^<]+)<\/key>\s*<string>([^<]+)<\/string>/g)].map(([, key, value]) => ({
      key,
      value: value!.trim(),
    }))

    expect(keys.map((entry) => entry.key)).toEqual([
      "NSDesktopFolderUsageDescription",
      "NSDocumentsFolderUsageDescription",
      "NSDownloadsFolderUsageDescription",
      "NSLocalNetworkUsageDescription",
      "NSAppleEventsUsageDescription",
      "NSAccessibilityUsageDescription",
      "NSScreenCaptureUsageDescription",
    ])
    for (const entry of keys) {
      expect(entry.value.length).toBeGreaterThan(20)
    }
    expect(keys.every((entry) => entry.key.startsWith("NS"))).toBe(true)
  })

  test("getComputerHealth binds requests to the captured directory and authority and forwards AbortSignal cancellation", async () => {
    const originalServer = getServerUrl()
    const payload = {
      schema_version: "1", driver_version: "0.47.24", platform: "win32", overall: "ok", checks: [],
      readiness: { discovery: true, capture: true, control: true },
      build: { version: "0.47.24", git_sha: "local", exe_sha256: "local" },
    }
    const seenDirectories: Array<string | null> = []
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === "/computer/health") {
          seenDirectories.push(url.searchParams.get("directory"))
          return Response.json(payload)
        }
        return new Response("Not Found", { status: 404 })
      },
    })
    configure({ serverUrl: server.url.origin })
    try {
      const authority = captureApiAuthority()
      const directory = "/workspace/project-a"
      const report = await getComputerHealth({ directory, authority })
      expect(report).toEqual(payload)
      expect(seenDirectories).toEqual([directory])

      const abortReason = new DOMException("Health probe cancelled", "AbortError")
      await expect(
        getComputerHealth({ directory, authority, signal: AbortSignal.abort(abortReason) }),
      ).rejects.toThrow("Health probe cancelled")

      configure({ serverUrl: "http://127.0.0.1:1" })
      await expect(getComputerHealth({ directory, authority })).rejects.toBeInstanceOf(ApiAuthorityChangedError)
    } finally {
      await server.stop(true)
      configure({ serverUrl: originalServer })
    }
  })
})
