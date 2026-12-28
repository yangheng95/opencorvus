import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { configureCorsOrigins, isAllowedRequestOrigin } from "../src/server/cors"
import { ParentWatchdog } from "../src/server/parent-watchdog"
import type { RuntimeProcessOccurrenceInfo } from "../src/runtime/process-occurrence"
import { Wildcard } from "../src/util/wildcard"

const PARENT: RuntimeProcessOccurrenceInfo = {
  pid: 9191,
  processInstanceID: "test:round12-parent-instance",
  occurrenceID: "test:round12-parent-occurrence",
}

describe("Round 12: server/cors origin validation contract", () => {
  afterEach(() => {
    configureCorsOrigins([])
  })

  function allowed(origin: string | undefined, url = "http://localhost:7878", host?: string) {
    const headers = new Headers()
    if (origin !== undefined) headers.set("origin", origin)
    if (host !== undefined) headers.set("host", host)
    return isAllowedRequestOrigin(new Request(url + "/global/health", { headers }))
  }

  test("admits native clients, exact desktop origins and the configured snapshot", () => {
    configureCorsOrigins()
    expect([allowed("tauri://localhost"), allowed("http://localhost:9999"), allowed("https://evil.example")]).toEqual([
      true,
      false,
      false,
    ])
    const custom = ["https://console.example.internal", "http://localhost:9999"]
    configureCorsOrigins(custom)
    custom.push("https://mutated.example")
    expect({
      native: allowed(undefined),
      tauri: allowed("tauri://localhost"),
      windows: allowed("http://tauri.localhost"),
      secure: allowed("https://tauri.localhost"),
      configured: allowed("https://console.example.internal"),
      configuredPort: allowed("http://localhost:9999"),
      mutation: allowed("https://mutated.example"),
    }).toEqual({
      native: true,
      tauri: true,
      windows: true,
      secure: true,
      configured: true,
      configuredPort: true,
      mutation: false,
    })
  })

  test("Vite and remote development origins require exact opt-in alongside server.cors", () => {
    const previous = process.env.OPENCORVUS_CORS
    try {
      process.env.OPENCORVUS_CORS = "http://localhost:5173, https://console.example"
      configureCorsOrigins(["http://[::1]:7878"])
      expect([
        allowed("http://localhost:5173"),
        allowed("https://console.example"),
        allowed("http://[::1]:7878"),
        allowed("http://127.0.0.1:5173"),
        allowed("http://localhost:5174"),
      ]).toEqual([true, true, true, false, false])
    } finally {
      if (previous === undefined) delete process.env.OPENCORVUS_CORS
      else process.env.OPENCORVUS_CORS = previous
    }
  })

  test("same-origin requires the canonical HTTP(S) scheme, host and port of the request", () => {
    expect({
      localhost: allowed("http://localhost:7878"),
      ipv4: allowed("http://127.0.0.1:7878", "http://127.0.0.1:7878"),
      ipv6: allowed("http://[::1]:7878", "http://[::1]:7878", "[::1]:7878"),
      http: allowed("http://example.com", "http://example.com", "example.com:80"),
      https: allowed("https://example.com", "https://example.com", "EXAMPLE.COM:443"),
      scheme: allowed("https://localhost:7878"),
      conflictingHost: allowed("http://localhost:7878", "http://localhost:7878", "localhost:9999"),
      conflictingUrl: allowed("http://localhost:9999", "http://localhost:7878", "localhost:9999"),
    }).toEqual({
      localhost: true,
      ipv4: true,
      ipv6: true,
      http: true,
      https: true,
      scheme: false,
      conflictingHost: false,
      conflictingUrl: false,
    })
  })
})

describe("Round 12: ParentWatchdog interval cleanup on orphan detection", () => {
  test("clears its polling interval immediately upon orphan detection without requiring stop()", async () => {
    const clearSpy = spyOn(globalThis, "clearInterval")
    let observeCount = 0
    const reasons: string[] = []
    let notifyOrphan!: () => void
    const orphaned = new Promise<void>((resolve) => {
      notifyOrphan = resolve
    })

    const watchdog = ParentWatchdog.start({
      parent: PARENT,
      intervalMs: 5,
      observe: () => {
        observeCount += 1
        return "dead_or_reused"
      },
      onOrphan: (reason) => {
        reasons.push(reason)
        notifyOrphan()
      },
    })

    try {
      await orphaned
      const clearsOnOrphan = clearSpy.mock.calls.length
      const observesAtOrphan = observeCount

      // Give several intervals to verify no further polling ticks occur even before stop().
      await new Promise((resolve) => setTimeout(resolve, 35))

      expect({
        reasons,
        clearsOnOrphan,
        observesAtOrphan,
        observesAfterWait: observeCount,
      }).toEqual({
        reasons: ["parent-watchdog: parent process occurrence exited or its identifier was reused"],
        clearsOnOrphan: 1,
        observesAtOrphan: 1,
        observesAfterWait: 1,
      })

      // Calling stop() after auto-clear is idempotent and clears no additional timer.
      watchdog.stop()
      expect(clearSpy.mock.calls.length).toBe(1)
    } finally {
      watchdog.stop()
      clearSpy.mockRestore()
    }
  })
})

describe("Round 12: Wildcard.match deterministic glob contract", () => {
  test("preserves exact glob, backslash normalization, newline, metacharacter, and optional trailing-wildcard semantics", () => {
    const cases = {
      exact: Wildcard.match("session.updated", "session.updated"),
      starMiddle: Wildcard.match("session.tool.executed", "session.*.executed"),
      questionSingle: Wildcard.match("v1", "v?"),
      questionMismatchLength: Wildcard.match("v12", "v?"),
      windowsSlashes: Wildcard.match("src\\util\\wildcard.ts", "src/util/*.ts"),
      multilineStar: Wildcard.match("line1\nline2\nline3", "line1*line3"),
      multilineQuestion: Wildcard.match("a\nb", "a?b"),
      regexMetacharsLiteral: Wildcard.match("a.b[0](x)+y^z$", "a.b[0](x)+y^z$"),
      plusIsLiteralNotQuantifier: Wildcard.match("aab", "a+b"),
      trailingOptionalBare: Wildcard.match("ls", "ls *"),
      trailingOptionalWithArgs: Wildcard.match("ls -la /tmp", "ls *"),
      trailingOptionalNoPrefixBoundary: Wildcard.match("lsfoo", "ls *"),
      trailingMultiStarOptional: Wildcard.match("ls", "ls ***"),
      emptyMatchesStar: Wildcard.match("", "*"),
      platformCase: Wildcard.match("FOO/Bar", "foo/*"),
    }

    expect(cases).toEqual({
      exact: true,
      starMiddle: true,
      questionSingle: true,
      questionMismatchLength: false,
      windowsSlashes: true,
      multilineStar: true,
      multilineQuestion: true,
      regexMetacharsLiteral: true,
      plusIsLiteralNotQuantifier: false,
      trailingOptionalBare: true,
      trailingOptionalWithArgs: true,
      trailingOptionalNoPrefixBoundary: false,
      trailingMultiStarOptional: true,
      emptyMatchesStar: true,
      platformCase: process.platform === "win32",
    })
  })

  test("terminates quickly on pathological repeated and alternating wildcard patterns", () => {
    const started = performance.now()
    const consecutiveStarMismatch = Wildcard.match("a".repeat(80) + "c", "a" + "*".repeat(60) + "b")
    const alternatingStarMismatch = Wildcard.match("a".repeat(80) + "c", "a" + "*a".repeat(35) + "*b")
    const alternatingStarMatch = Wildcard.match("a".repeat(80) + "b", "a" + "*a".repeat(35) + "*b")
    const elapsedMs = performance.now() - started

    expect({
      consecutiveStarMismatch,
      alternatingStarMismatch,
      alternatingStarMatch,
      withinBudget: elapsedMs < 100,
    }).toEqual({
      consecutiveStarMismatch: false,
      alternatingStarMismatch: false,
      alternatingStarMatch: true,
      withinBudget: true,
    })
  })
})
