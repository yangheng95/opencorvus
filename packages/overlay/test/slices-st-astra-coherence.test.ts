import { afterEach, describe, expect, test } from "bun:test"
import { ApiError } from "../src/services/api"
import { bumpMcpCatalogRevision, mcpCatalogRevision, MCP_ADD_TIMEOUT_MS } from "../src/services/mcp"
import {
  formatMcpConnectionError,
  parseMcpDeleteReferenceConflict,
  skillImportErrorKey,
} from "../src/components/settings/skill-market/presentation"
import { formatNetworkProxyTestFeedback } from "../src/components/settings/network-proxy-feedback"
import { expertSquadAgentCopy } from "../src/utils/expert-squad-description"
import { setLocale, tc } from "../src/utils/i18n"

afterEach(async () => {
  await setLocale("en-US")
})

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

  test("T-07: resolves reviewed Chinese agent labels for installed Academic Paper Review squad", async () => {
    await setLocale("zh-CN")
    const squad = {
      id: "academic-paper-review",
      source: { kind: "built_in" as const },
    }
    const planner = expertSquadAgentCopy(squad, {
      id: "paper-review-charter-planner",
      label: "Review Charter Planner",
    })
    expect(planner.label).toBe("审查章程规划师")

    const literature = expertSquadAgentCopy(squad, {
      id: "paper-literature-landscape-reviewer",
      label: "Literature Landscape Reviewer",
    })
    expect(literature.label).toBe("文献全景审查员")
  })

  test("T-09: localizes MCP transport errors and network proxy tunnel/connect failures in zh-CN while preserving raw details", async () => {
    await setLocale("zh-CN")
    expect(formatMcpConnectionError("SSE error: Non-200 status code (404)")).toBe("远程 MCP 服务返回 HTTP 404 错误。")
    expect(formatMcpConnectionError("connect ECONNREFUSED 127.0.0.1:9999")).toBe(
      "无法连接到 MCP 服务，请确认服务已启动且地址可达。",
    )

    const tunnel = formatNetworkProxyTestFeedback({
      ok: false,
      status: "error",
      targetUrl: "https://www.gstatic.com/generate_204",
      durationMs: 24,
      message: "Proxy refused to open a tunnel: 502 Bad Gateway",
    })
    expect(tunnel.message).toBe("代理服务器拒绝建立隧道连接（状态码 502）。")
    expect(tunnel.details).toContain("Proxy refused to open a tunnel: 502 Bad Gateway")
    expect(tunnel.details).toContain("https://www.gstatic.com/generate_204")

    const auth = formatNetworkProxyTestFeedback({
      ok: false,
      status: "error",
      targetUrl: "https://www.gstatic.com/generate_204",
      durationMs: 12,
      message: "Proxy refused to open a tunnel: 407 Proxy Authentication Required",
    })
    expect(auth.message).toBe("代理服务器身份验证失败（状态码 407），请检查用户名和密码。")
  })

  test("T-10: pluralizes MCP discovered tool counts properly in en-US and zh-CN", async () => {
    await setLocale("en-US")
    expect(tc("mcp.discovered_tools_count", 1)).toBe("1 tool")
    expect(tc("mcp.discovered_tools_count", 2)).toBe("2 tools")
    expect(tc("mcp.discovered_tools_count", 0)).toBe("0 tools")

    await setLocale("zh-CN")
    expect(tc("mcp.discovered_tools_count", 1)).toBe("1 个工具")
    expect(tc("mcp.discovered_tools_count", 3)).toBe("3 个工具")
  })
})
