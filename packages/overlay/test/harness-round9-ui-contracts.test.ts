import { describe, expect, test } from "bun:test"
import type { Terminal } from "@xterm/xterm"
import { artifactExports, artifactFilename } from "../src/services/artifact-export"
import { readRecentTerminalBufferText } from "../src/components/terminal/model"
import { isSameOriginBrowserEmbedTarget } from "../src/components/BrowserPreviewPanel.evidence"
import { formatMcpConnectionError } from "../src/components/settings/skill-market/presentation"
import { setLocale, setLocaleData, t } from "../src/utils/i18n"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"

describe("Round 9 Astra overlay non-UI contract remediation", () => {
  test("AE-01: artifactExports avoids duplicate extension suffixes and preserves portable JSON filenames", () => {
    const exports = artifactExports({
      schemaVersion: "1",
      renderer: "tree@1",
      title: "tree.json",
      nodes: [{ id: "root", label: "root" }],
    })
    expect(exports).toHaveLength(1)
    expect(exports[0]!.filename).toBe("tree.json")
    expect(artifactFilename("nested/tree.json")).toBe("tree.json")
  })

  test("AE-02: readRecentTerminalBufferText rejoins soft-wrapped terminal rows without synthetic newlines", () => {
    const rows = [
      { text: "header line   ", isWrapped: false },
      { text: "LONG_TOKEN_PART_1_WITH_SPACE ", isWrapped: false },
      { text: "LONG_TOKEN_PART_2_CONTINUED   ", isWrapped: true },
      { text: "final line  ", isWrapped: false },
    ]
    const mockTerm = {
      buffer: {
        active: {
          length: rows.length,
          getLine(index: number) {
            const row = rows[index]
            if (!row) return undefined
            return {
              isWrapped: row.isWrapped,
              translateToString(trimRight?: boolean) {
                return trimRight ? row.text.replace(/\s+$/, "") : row.text
              },
            }
          },
        },
      },
    } as unknown as Terminal

    expect(readRecentTerminalBufferText(mockTerm, 60)).toBe(
      "header line\nLONG_TOKEN_PART_1_WITH_SPACE LONG_TOKEN_PART_2_CONTINUED\nfinal line",
    )
    // Starting mid-wrap walks back to the logical line start.
    expect(readRecentTerminalBufferText(mockTerm, 2)).toBe(
      "LONG_TOKEN_PART_1_WITH_SPACE LONG_TOKEN_PART_2_CONTINUED\nfinal line",
    )
  })

  test("AE-06: isSameOriginBrowserEmbedTarget detects exact origin and loopback port aliases", () => {
    expect(isSameOriginBrowserEmbedTarget("http://127.0.0.1:18135/ui", "http://127.0.0.1:18135")).toBe(true)
    expect(isSameOriginBrowserEmbedTarget("http://localhost:18135/ui", "http://127.0.0.1:18135")).toBe(true)
    expect(isSameOriginBrowserEmbedTarget("http://[::1]:18135/", "http://127.0.0.1:18135")).toBe(true)
    expect(isSameOriginBrowserEmbedTarget("http://127.0.0.1:18140/", "http://127.0.0.1:18135")).toBe(false)
    expect(isSameOriginBrowserEmbedTarget("https://example.com/", "http://127.0.0.1:18135")).toBe(false)
  })

  test("AF-09: formatMcpConnectionError maps Streamable HTTP/SSE transport failures to localized summary while preserving HTTP status codes", async () => {
    setLocaleData("zh-CN", zhCN)
    setLocaleData("en-US", enUS)
    await setLocale("zh-CN")
    expect(formatMcpConnectionError("Streamable HTTP error: Failed to open SSE stream: Bad Gateway")).toBe(
      t("mcp.error.remote_transport_failed"),
    )
    expect(formatMcpConnectionError("Error POSTing to endpoint (HTTP 502): Bad Gateway")).toBe(
      t("mcp.error.remote_http_status", { status: "502" }),
    )

    await setLocale("en-US")
    expect(formatMcpConnectionError("Streamable HTTP error: Failed to open SSE stream: Bad Gateway")).toBe(
      t("mcp.error.remote_transport_failed"),
    )
    expect(formatMcpConnectionError("Error POSTing to endpoint (HTTP 502): Bad Gateway")).toBe(
      t("mcp.error.remote_http_status", { status: "502" }),
    )
  })
})
