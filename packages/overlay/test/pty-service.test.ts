import { afterEach, describe, expect, test } from "bun:test"
import { captureApiAuthority, renewApiAuthority } from "../src/services/api"
import { HOST_CAPABILITIES, type HostTransport, type TransportRequest, type TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import {
  clearTerminalTabState,
  createPtySession,
  loadTerminalProfiles,
  parsePtyOutputEvent,
  quoteDirectoryForShell,
  removePtySession,
  ownsTerminalInput,
  terminalStreamOutcome,
  resizePtySession,
  runningTerminalTabCount,
  setTerminalTabState,
  terminalProfileIconName,
  terminalTabState,
  writePtyInput,
} from "../src/services/pty"

afterEach(() => {
  __setHostTransportForTest(undefined)
  clearTerminalTabState("terminal:1")
  clearTerminalTabState("terminal:2")
})

describe("pty service", () => {
  test("parses valid PTY output SSE events and ignores malformed frames", () => {
    expect(parsePtyOutputEvent(JSON.stringify({ type: "data", data: "hello\r\n" }))).toEqual({
      type: "data",
      data: "hello\r\n",
    })
    expect(parsePtyOutputEvent(JSON.stringify({ type: "cursor", cursor: 42, from: 0, truncated: false }))).toEqual({
      type: "cursor",
      cursor: 42,
      from: 0,
      truncated: false,
    })
    expect(parsePtyOutputEvent(JSON.stringify({ type: "exit", exitCode: 0 }))).toEqual({
      type: "exit",
      exitCode: 0,
    })
    expect(parsePtyOutputEvent(JSON.stringify({ type: "exit", exitCode: null }))).toEqual({
      type: "exit",
      exitCode: null,
    })
    expect(parsePtyOutputEvent(JSON.stringify({ type: "close", code: 1000, reason: "PTY stream closed" }))).toEqual({
      type: "close",
      code: 1000,
      reason: "PTY stream closed",
    })
    expect(parsePtyOutputEvent("not-json")).toBeNull()
    expect(parsePtyOutputEvent(JSON.stringify({ type: "unknown" }))).toBeNull()
  })

  test("maps canonical PTY stream end events and remote status to terminal outcomes", () => {
    expect(terminalStreamOutcome({ type: "exit", exitCode: 0 })).toEqual({ status: "exited", exitCode: 0 })
    expect(terminalStreamOutcome({ type: "exit", exitCode: 127 })).toEqual({ status: "exited", exitCode: 127 })
    expect(terminalStreamOutcome({ type: "exit", exitCode: null })).toEqual({ status: "exited", exitCode: null })
    expect(terminalStreamOutcome({ type: "close", code: 1000, reason: "PTY stream closed" })).toEqual({
      status: "disconnected",
      exitCode: null,
    })
    expect(terminalStreamOutcome(undefined, "running")).toEqual({ status: "disconnected", exitCode: null })
    expect(terminalStreamOutcome(undefined, "exited")).toEqual({ status: "exited", exitCode: null })
  })

  test("delayed terminal input is delivered only to its original live launch", () => {
    const target = { ptyID: "original", directory: "/p", authority: captureApiAuthority(), launchEpoch: 1, exited: false }
    const next = { ...target, ptyID: "next", launchEpoch: 2 }
    const route = (active: typeof target, epoch: number) =>
      ownsTerminalInput(target, active, epoch) ? active.ptyID : "retired"
    expect([route(target, 1), route(next, 2), route(target, 2)]).toEqual(["original", "retired", "retired"])
    renewApiAuthority()
    expect(route(target, 1)).toBe("retired")
  })

  test("maps terminal profile icons and tracks running terminal tab counts", () => {
    expect(terminalProfileIconName("powershell")).toBe("terminal-powershell")
    expect(terminalProfileIconName("bash")).toBe("terminal-bash")
    expect(terminalProfileIconName("command-prompt")).toBe("terminal")
    expect(terminalProfileIconName(undefined)).toBe("terminal")

    setTerminalTabState("terminal:1", { status: "running", title: "PowerShell" })
    setTerminalTabState("terminal:2", { status: "exited", title: "Git Bash", exitCode: 0 })
    expect(runningTerminalTabCount()).toBe(1)
    expect(terminalTabState("terminal:1")?.title).toBe("PowerShell")

    clearTerminalTabState("terminal:1")
    expect(runningTerminalTabCount()).toBe(0)
  })

  test("dispatches project-scoped profile, create, resize, input, and delete HTTP requests", async () => {
    const requests: TransportRequest[] = []
    __setHostTransportForTest({
      kind: "browser",
      capabilities: HOST_CAPABILITIES.browser,
      async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
        requests.push(request)
        if (request.path === "terminal/profiles") {
          return {
            status: 200,
            ok: true,
            headers: {},
            body: { defaultProfileID: "pwsh", profiles: [{ id: "pwsh", label: "PowerShell", icon: "powershell" }] } as T,
          }
        }
        if (request.method === "POST" && request.path === "pty") {
          return {
            status: 200,
            ok: true,
            headers: {},
            body: {
              id: "pty_1",
              title: "PowerShell",
              command: "pwsh",
              args: ["-NoLogo"],
              cwd: "/repo",
              status: "running",
              pid: 1234,
            } as T,
          }
        }
        if (request.method === "PUT") {
          return {
            status: 200,
            ok: true,
            headers: {},
            body: {
              id: "pty_1",
              title: "PowerShell",
              command: "pwsh",
              args: ["-NoLogo"],
              cwd: "/repo",
              status: "running",
              pid: 1234,
            } as T,
          }
        }
        return { status: 200, ok: true, headers: {}, body: true as T }
      },
      openStream() {
        throw new Error("unused")
      },
      async native() {
        throw new Error("unused")
      },
    } as HostTransport)

    const profiles = await loadTerminalProfiles("/repo")
    expect(profiles.defaultProfileID).toBe("pwsh")

    const session = await createPtySession({ directory: "/repo", profileID: "pwsh", title: "PowerShell" })
    expect(session.id).toBe("pty_1")

    await resizePtySession({ directory: "/repo", ptyID: "pty_1", cols: 999, rows: 0 })
    await writePtyInput({ directory: "/repo", ptyID: "pty_1", data: "ls\r" })
    await removePtySession({ directory: "/repo", ptyID: "pty_1" })

    expect(requests.map((r) => [r.method ?? "GET", r.path, r.query])).toEqual([
      ["GET", "terminal/profiles", { directory: "/repo" }],
      ["POST", "pty", { directory: "/repo" }],
      ["PUT", "pty/pty_1", { directory: "/repo" }],
      ["POST", "pty/pty_1/input", { directory: "/repo" }],
      ["DELETE", "pty/pty_1", { directory: "/repo" }],
    ])
    // Verify clamped cols/rows
    expect(requests[2]?.body).toEqual({ kind: "json", value: { size: { cols: 500, rows: 1 } } })
  })

  test("quotes folder navigation commands safely for PowerShell, Command Prompt, and POSIX shells", () => {
    expect(quoteDirectoryForShell("packages/my app's", "powershell")).toBe(
      "Set-Location -LiteralPath 'packages/my app''s'",
    )
    expect(quoteDirectoryForShell('packages/my "app"', "command-prompt")).toBe(
      'cd /d "packages/my ""app"""',
    )
    expect(quoteDirectoryForShell("packages/my app's", "bash")).toBe(
      "cd 'packages/my app'\\''s'",
    )
  })
})
