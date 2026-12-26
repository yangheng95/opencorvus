import { describe, expect, test } from "bun:test"
import { createTauriTransport } from "../src/services/tauri-transport"

interface OpenCall {
  url: string
  target: string
  features: string
}

function browserHost() {
  const calls: OpenCall[] = []
  const transport = createTauriTransport("browser", { browser: {
    openExternal(url, target, features) {
      calls.push({ url, target, features })
      return null
    },
  } })
  return { transport, calls }
}

describe("browser host open-url", () => {
  test("opens the exact URL in a new tab, severed from this page", async () => {
    const { transport, calls } = browserHost()

    await expect(transport.native({ kind: "open-url", url: "https://opencorvus.com/market/" })).resolves.toBe(true)

    expect(calls).toEqual([
      { url: "https://opencorvus.com/market/", target: "_blank", features: "noopener,noreferrer" },
    ])
  })

  test("resolves even though window.open returns null under noopener", async () => {
    const { transport } = browserHost()

    // The fake returns null, as a real browser does here. Resolving true is the
    // contract: with noopener set there is no return value that could tell an
    // opened tab from a blocked one.
    await expect(transport.native({ kind: "open-url", url: "https://example.com/" })).resolves.toBe(true)
  })

  test("normalises the target before handing it over", async () => {
    const { transport, calls } = browserHost()

    await transport.native({ kind: "open-url", url: "  https://example.com/a?b=1#c  " })

    expect(calls[0]?.url).toBe("https://example.com/a?b=1#c")
  })

  test("rejects a scheme that would execute in this page", async () => {
    const { transport } = browserHost()

    await expect(transport.native({ kind: "open-url", url: "javascript:alert(1)" })).rejects.toThrow(
      /Only http\(s\) URLs/,
    )
  })

  test("rejects a URL carrying embedded credentials", async () => {
    const { transport } = browserHost()

    await expect(transport.native({ kind: "open-url", url: "https://user:secret@example.com/" })).rejects.toThrow(
      /embedded credentials/,
    )
  })
})

describe("tauri desktop host open-url", () => {
  function nativeHost() {
    const calls: unknown[] = []
    const transport = createTauriTransport("tauri", { native: {
      async invoke(command, args) {
        calls.push({ command, args })
        return true
      },
    } })
    return { transport, calls }
  }

  test("normalizes valid http(s) targets before invoking overlay_open_url", async () => {
    const { transport, calls } = nativeHost()

    await expect(transport.native({ kind: "open-url", url: "  https://opencorvus.ai/docs?x=1  " })).resolves.toBe(true)
    expect(calls).toEqual([{ command: "overlay_open_url", args: { url: "https://opencorvus.ai/docs?x=1" } }])
  })

  test("rejects dangerous OS opener schemes and embedded credentials by explicit error contract", async () => {
    const { transport } = nativeHost()

    for (const blocked of [
      "file:///C:/Windows/System32/calc.exe",
      "file:///etc/passwd",
      "ms-msdt:/id%20PCWDiagnostic",
      "search-ms:query=secrets",
      "smb://evil.example/share",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
    ]) {
      await expect(transport.native({ kind: "open-url", url: blocked })).rejects.toThrow(/Only http\(s\) URLs/)
    }

    await expect(transport.native({ kind: "open-url", url: "https://user:secret@example.com/" })).rejects.toThrow(
      /embedded credentials/,
    )
  })
})
