import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { configureCorsOrigins, isAllowedCorsOrigin, isAllowedRequestOrigin } from "../src/server/cors"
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

  test("accepts canonical loopback, Tauri, opencorvus.ai, and configured origins", () => {
    const custom = ["https://console.example.internal"]
    configureCorsOrigins(custom)
    // Mutating caller's input array must not alter configured origins.
    custom.push("https://mutated.attacker.example")

    const results = {
      missing: isAllowedCorsOrigin(undefined),
      empty: isAllowedCorsOrigin(""),
      localhostDefaultPort: isAllowedCorsOrigin("http://localhost"),
      localhostPort: isAllowedCorsOrigin("http://localhost:3000"),
      ipv4DefaultPort: isAllowedCorsOrigin("http://127.0.0.1"),
      ipv4Port: isAllowedCorsOrigin("http://127.0.0.1:7878"),
      tauriCustomScheme: isAllowedCorsOrigin("tauri://localhost"),
      tauriHttp: isAllowedCorsOrigin("http://tauri.localhost"),
      tauriHttps: isAllowedCorsOrigin("https://tauri.localhost"),
      opencorvusRoot: isAllowedCorsOrigin("https://opencorvus.ai"),
      opencorvusSubdomain: isAllowedCorsOrigin("https://app.opencorvus.ai"),
      configured: isAllowedCorsOrigin("https://console.example.internal"),
      mutatedCallerEntry: isAllowedCorsOrigin("https://mutated.attacker.example"),
    }

    expect(results).toEqual({
      missing: true,
      empty: true,
      localhostDefaultPort: true,
      localhostPort: true,
      ipv4DefaultPort: true,
      ipv4Port: true,
      tauriCustomScheme: true,
      tauriHttp: true,
      tauriHttps: true,
      opencorvusRoot: true,
      opencorvusSubdomain: true,
      configured: true,
      mutatedCallerEntry: false,
    })
  })

  test("rejects prefix-spoofed, userinfo, non-HTTP(S), and path-bearing origins", () => {
    const cases = {
      localhostUserinfoSpoof: isAllowedCorsOrigin("http://localhost:80@evil.com"),
      localhostSubdomainSpoof: isAllowedCorsOrigin("http://localhost:3000.evil.com"),
      ipv4UserinfoSpoof: isAllowedCorsOrigin("http://127.0.0.1:80@evil.com"),
      ipv4SubdomainSpoof: isAllowedCorsOrigin("http://127.0.0.1:7878.evil.com"),
      localhostSuffixHost: isAllowedCorsOrigin("http://localhost.evil.com:3000"),
      emptyPortColon: isAllowedCorsOrigin("http://localhost:"),
      trailingSlash: isAllowedCorsOrigin("http://localhost:3000/"),
      pathSmuggling: isAllowedCorsOrigin("http://localhost:3000/api"),
      querySmuggling: isAllowedCorsOrigin("http://localhost:3000?next=evil"),
      hashSmuggling: isAllowedCorsOrigin("http://localhost:3000#frag"),
      userinfoBeforeLoopback: isAllowedCorsOrigin("http://user@localhost:3000"),
      httpsLoopback: isAllowedCorsOrigin("https://localhost:3000"),
      ftpScheme: isAllowedCorsOrigin("ftp://localhost:3000"),
      javascriptScheme: isAllowedCorsOrigin("javascript://localhost:3000"),
    }

    expect(cases).toEqual({
      localhostUserinfoSpoof: false,
      localhostSubdomainSpoof: false,
      ipv4UserinfoSpoof: false,
      ipv4SubdomainSpoof: false,
      localhostSuffixHost: false,
      emptyPortColon: false,
      trailingSlash: false,
      pathSmuggling: false,
      querySmuggling: false,
      hashSmuggling: false,
      userinfoBeforeLoopback: false,
      httpsLoopback: false,
      ftpScheme: false,
      javascriptScheme: false,
    })
  })

  test("enforces canonical HTTP(S) same-host matching in isAllowedRequestOrigin", () => {
    const cases = {
      exactHttpHostPort: isAllowedRequestOrigin("http://example.com:8080", "example.com:8080"),
      caseInsensitiveHost: isAllowedRequestOrigin("https://example.com:8443", "EXAMPLE.COM:8443"),
      httpsDefaultPort: isAllowedRequestOrigin("https://example.com", "example.com:443"),
      httpDefaultPort: isAllowedRequestOrigin("http://example.com", "example.com:80"),
      mismatchedDefaultPort: isAllowedRequestOrigin("http://example.com", "example.com:443"),
      nonHttpSchemeSameHost: isAllowedRequestOrigin("ftp://example.com:8080", "example.com:8080"),
      userinfoSameHost: isAllowedRequestOrigin("http://user@example.com:8080", "example.com:8080"),
      pathSameHost: isAllowedRequestOrigin("http://example.com:8080/api", "example.com:8080"),
      spoofedLoopbackWithOtherHost: isAllowedRequestOrigin("http://localhost:80@evil.com", "example.com:8080"),
    }

    expect(cases).toEqual({
      exactHttpHostPort: true,
      caseInsensitiveHost: true,
      httpsDefaultPort: true,
      httpDefaultPort: true,
      mismatchedDefaultPort: false,
      nonHttpSchemeSameHost: false,
      userinfoSameHost: false,
      pathSameHost: false,
      spoofedLoopbackWithOtherHost: false,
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
