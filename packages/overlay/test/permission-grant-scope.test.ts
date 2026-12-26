import { describe, expect, test } from "bun:test"
import { describePermissionGrantScope, reusableGrantChoices } from "../src/utils/permission-grant-scope"

describe("permission-grant-scope (R4-01)", () => {
  test("workspace grants identify the matching root and operation independently of the request path", () => {
    const descriptor = describePermissionGrantScope({
      resource: { scope_type: "filesystem", paths: ["C:/repo/hello.txt"] },
      grant_pattern: { kind: "filesystem_workspace", operation: "edit", workspace_root: "C:/repo" },
    })
    expect(descriptor).toMatchObject({
      kind: "filesystem_workspace",
      broad: true,
      allowProjectKey: "interaction.allow_project_workspace",
      vars: { operation: "edit", workspaceRoot: "C:/repo" },
    })
  })

  test("R5-08: reusable grant eligibility follows the choices offered by the backend", () => {
    expect(reusableGrantChoices(["allow_once", "allow_task"])).toEqual(["allow_task"])
    expect(reusableGrantChoices(["allow_once", "allow_project"])).toEqual(["allow_project"])
    expect(reusableGrantChoices(["allow_once", "allow_task", "allow_project"])).toEqual(["allow_task", "allow_project"])
    expect(reusableGrantChoices(["allow_once", "deny"])).toEqual([])
  })

  test("exact and file-specific scopes retain their matching boundaries", () => {
    const exact = describePermissionGrantScope({ resource: { scope_type: "filesystem", paths: ["C:/repo/hello.txt"] } })
    expect(exact).toMatchObject({ kind: "exact", broad: false, allowProjectKey: "interaction.allow_project" })
    const path = describePermissionGrantScope({
      grant_pattern: { kind: "filesystem_path", operation: "read", paths: ["C:/outside/a.txt"] },
    })
    expect(path).toMatchObject({
      kind: "filesystem_path",
      broad: false,
      allowProjectKey: "interaction.allow_project",
      vars: { operation: "read", paths: "C:/outside/a.txt" },
    })
  })

  test("broad grant descriptors retain the matching fields for each resource kind", () => {
    const patterns = [
      { kind: "shell_prefix", working_directory: "C:/repo", prefixes: ["git status"], has_redirects: false },
      { kind: "network_origin", operation: "webfetch", origin: "https://example.com:443" },
      { kind: "tool_operation", tool_name: "websearch" },
      { kind: "tool_action", tool_name: "schedule", action: "create" },
      { kind: "browser_session_interact", session_id: "brw_1" },
      { kind: "computer_window_session", session_id: "win_1" },
      { kind: "provider_tool", provider_kind: "mcp", provider_id: "docs-server", tool_name: "search_docs" },
    ] satisfies Array<{ kind: ReturnType<typeof describePermissionGrantScope>["kind"] } & Record<string, unknown>>
    const grants = patterns.map((grant_pattern) => describePermissionGrantScope({ grant_pattern }))
    expect(grants.map(({ kind, broad }) => ({ kind, broad }))).toEqual(patterns.map(({ kind }) => ({ kind, broad: true })))
    expect(grants.map(({ vars }) => vars)).toEqual([
      { workingDirectory: "C:/repo", prefixes: ["git status"], redirects: false, sandboxEscalated: false },
      { operation: "webfetch", origin: "https://example.com:443" },
      { tool: "websearch" },
      { tool: "schedule", action: "create" },
      { sessionId: "brw_1" },
      { sessionId: "win_1" },
      { tool: "search_docs", provider: "docs-server" },
    ])
  })
})
