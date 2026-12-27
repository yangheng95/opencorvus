import { describe, expect, test } from "bun:test"
import { ApiError } from "../src/services/api"
import { bumpMcpCatalogRevision, mcpCatalogRevision, MCP_ADD_TIMEOUT_MS } from "../src/services/mcp"
import {
  parseMcpDeleteReferenceConflict,
  skillImportErrorKey,
} from "../src/components/settings/skill-market/presentation"
import { formatNetworkProxyTestFeedback } from "../src/components/settings/network-proxy-feedback"
import { getLocale, loadLocale } from "../src/utils/i18n"

await loadLocale(getLocale())

describe("Slices S-T Overlay Coherence Contracts", () => {
  test("T-02 and T-03: MCP catalog revision signal increments monotonically and add timeout exceeds default 15s", () => {
    const before = mcpCatalogRevision()
    bumpMcpCatalogRevision()
    expect(mcpCatalogRevision()).toBe(before + 1)
    expect(MCP_ADD_TIMEOUT_MS).toBeGreaterThanOrEqual(45_000)
  })

  test("T-04: parses ConversationCapabilityInvalidAssignmentError into structured product and server name", () => {
    const chatErr = new ApiError(
      400,
      "/mcp",
      {
        name: "ConversationCapabilityInvalidAssignmentError",
        data: { message: "chat mcp_servers references an unknown MCP server: qa_remote" },
      },
      {},
      "DELETE",
    )
    expect(parseMcpDeleteReferenceConflict(chatErr)).toEqual({
      experience: "chat",
      serverName: "qa_remote",
    })

    const workErr = new ApiError(
      400,
      "/mcp",
      {
        name: "ConversationCapabilityInvalidAssignmentError",
        data: { message: "work mcp_servers references an unknown MCP server: alpha_mcp" },
      },
      {},
      "DELETE",
    )
    expect(parseMcpDeleteReferenceConflict(workErr)).toEqual({
      experience: "work",
      serverName: "alpha_mcp",
    })

    // Canonical BadRequestError payload returned by DELETE /mcp
    const badRequestErr = new ApiError(
      400,
      "/mcp",
      {
        data: { message: "chat mcp_servers references an unknown MCP server: live_one_tool" },
        error: [{ message: "chat mcp_servers references an unknown MCP server: live_one_tool" }],
        success: false,
      },
      {},
      "DELETE",
    )
    expect(parseMcpDeleteReferenceConflict(badRequestErr)).toEqual({
      experience: "chat",
      serverName: "live_one_tool",
    })
  })

  test("T-06: maps typed SkillImportError reasons to localized skill import error keys", () => {
    for (const [reason, expectedKey] of [
      ["invalid_zip", "skill.error.invalid_zip"],
      ["invalid_archive", "skill.error.invalid_archive"],
      ["missing_skill_md", "skill.error.missing_skill_md"],
      ["duplicate_identity", "skill.error.duplicate_identity"],
      ["invalid_name", "skill.error.invalid_name"],
    ] as const) {
      const err = new ApiError(
        400,
        "/skill/import-file",
        { name: "SkillImportError", data: { reason, message: "bad input" } },
        {},
        "POST",
      )
      expect(skillImportErrorKey(err)).toBe(expectedKey)
    }
  })

  test("T-09: proxy failures retain transport diagnostics and target", () => {
    const tunnel = formatNetworkProxyTestFeedback({
      ok: false,
      status: "error",
      targetUrl: "https://www.gstatic.com/generate_204",
      durationMs: 24,
      message: "Proxy refused to open a tunnel: 502 Bad Gateway",
    })
    expect(tunnel.details).toContain("Proxy refused to open a tunnel: 502 Bad Gateway")
    expect(tunnel.details).toContain("https://www.gstatic.com/generate_204")

    const auth = formatNetworkProxyTestFeedback({
      ok: false,
      status: "error",
      targetUrl: "https://www.gstatic.com/generate_204",
      durationMs: 12,
      message: "Proxy refused to open a tunnel: 407 Proxy Authentication Required",
    })
    expect(auth.details).toContain("Proxy refused to open a tunnel: 407 Proxy Authentication Required")
    expect(auth.details).toContain("https://www.gstatic.com/generate_204")
  })
})
