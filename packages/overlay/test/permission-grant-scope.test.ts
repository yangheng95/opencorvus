import { describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { getLocale, setLocale, setLocaleData } from "../src/utils/i18n"
import {
  describePermissionGrantScope,
  permissionAllowProjectLabel,
  permissionGrantScopeHint,
  permissionGrantScopeSummary,
} from "../src/utils/permission-grant-scope"
import { interactionReplyLabel } from "../src/utils/transcript"

describe("permission-grant-scope (R4-01)", () => {
  test("surfaces workspace-wide edit grants accurately in en-US and zh-CN", async () => {
    const previousLocale = getLocale()
    setLocaleData("en-US", enUS)
    setLocaleData("zh-CN", zhCN)
    const workspaceScope = {
      resource: { scope_type: "filesystem", paths: ["C:/repo/hello.txt"] },
      grant_pattern: {
        kind: "filesystem_workspace",
        operation: "edit",
        workspace_root: "C:/repo",
      },
    }
    try {
      const descriptor = describePermissionGrantScope(workspaceScope)
      expect(descriptor.kind).toBe("filesystem_workspace")
      expect(descriptor.broad).toBe(true)
      expect(descriptor.allowProjectKey).toBe("interaction.allow_project_workspace")

      await setLocale("en-US")
      expect(permissionAllowProjectLabel(workspaceScope)).toBe("Always Allow in Workspace")
      expect(permissionGrantScopeHint(workspaceScope)).toContain("C:/repo")
      expect(permissionGrantScopeHint(workspaceScope)).toContain("edit")
      expect(permissionGrantScopeHint(workspaceScope, ["allow_once", "allow_project"])).toBe(
        "Choosing “Always Allow in Workspace” approves future edit operations on any file inside C:/repo. Choose “Allow Once” to approve only this exact request.",
      )
      expect(permissionGrantScopeSummary(workspaceScope)).toBe("All edit operations inside C:/repo")
      expect(interactionReplyLabel("allow_project", workspaceScope)).toBe(
        "Approved for matching scope in this project",
      )

      await setLocale("zh-CN")
      expect(permissionAllowProjectLabel(workspaceScope)).toBe("始终允许工作区内修改")
      expect(permissionGrantScopeHint(workspaceScope)).toContain("C:/repo")
      expect(permissionGrantScopeHint(workspaceScope, ["allow_once", "allow_project"])).toBe(
        "选择“始终允许工作区内修改”将放行工作区 C:/repo 内任意文件的后续 edit 操作。若仅批准当前这一次请求，请选择“本次允许”。",
      )
      expect(permissionGrantScopeSummary(workspaceScope)).toBe("工作区 C:/repo 内的全部 edit 操作")
      expect(interactionReplyLabel("allow_project", workspaceScope)).toBe("已批准项目内匹配范围")
    } finally {
      await setLocale(previousLocale)
    }
  })

  test("aligns grant scope hints strictly with the actually offered choices (R5-08)", async () => {
    const previousLocale = getLocale()
    setLocaleData("en-US", enUS)
    setLocaleData("zh-CN", zhCN)
    const dispatchScope = {
      grant_pattern: { kind: "tool_operation", tool_name: "dispatch_agents" },
    }
    const workspaceScope = {
      grant_pattern: { kind: "filesystem_workspace", operation: "edit", workspace_root: "C:/repo" },
    }
    try {
      await setLocale("zh-CN")
      expect(permissionGrantScopeHint(dispatchScope, ["allow_once", "allow_task"])).toBe(
        "选择“本任务允许”将放行相同影响级别的后续 dispatch_agents 调用（含不同参数）。若仅批准当前这一次请求，请选择“本次允许”。",
      )
      expect(permissionGrantScopeHint(workspaceScope, ["allow_once", "allow_task", "allow_project"])).toBe(
        "选择“本任务允许”或“始终允许工作区内修改”将放行工作区 C:/repo 内任意文件的后续 edit 操作。若仅批准当前这一次请求，请选择“本次允许”。",
      )
      expect(permissionGrantScopeHint(dispatchScope, ["allow_once"])).toBeUndefined()

      await setLocale("en-US")
      expect(permissionGrantScopeHint(dispatchScope, ["allow_once", "allow_task"])).toBe(
        "Choosing “Allow for Task” approves future dispatch_agents calls with the same effect class (including different arguments). Choose “Allow Once” to approve only this exact request.",
      )
      expect(permissionGrantScopeHint(workspaceScope, ["allow_once", "allow_task", "allow_project"])).toBe(
        "Choosing “Allow for Task” or “Always Allow in Workspace” approves future edit operations on any file inside C:/repo. Choose “Allow Once” to approve only this exact request.",
      )
      expect(permissionGrantScopeHint(dispatchScope, ["allow_once"])).toBeUndefined()
    } finally {
      await setLocale(previousLocale)
    }
  })

  test("maps all remaining grant patterns and keeps exact/path-bound scopes exact", async () => {
    const previousLocale = getLocale()
    setLocaleData("en-US", enUS)
    setLocaleData("zh-CN", zhCN)
    try {
      await setLocale("en-US")

      const exactScope = { resource: { scope_type: "filesystem", paths: ["C:/repo/hello.txt"] } }
      expect(describePermissionGrantScope(exactScope).broad).toBe(false)
      expect(permissionAllowProjectLabel(exactScope)).toBe("Always Allow Exact Scope")
      expect(permissionGrantScopeHint(exactScope)).toBeUndefined()
      expect(interactionReplyLabel("allow_project", exactScope)).toBe("Approved for this project's exact scope")

      const pathScope = {
        grant_pattern: { kind: "filesystem_path", operation: "read", paths: ["C:/outside/a.txt"] },
      }
      expect(describePermissionGrantScope(pathScope).broad).toBe(false)
      expect(permissionAllowProjectLabel(pathScope)).toBe("Always Allow Exact Scope")
      expect(permissionGrantScopeSummary(pathScope)).toBe("read on C:/outside/a.txt")

      const shellScope = {
        grant_pattern: {
          kind: "shell_prefix",
          working_directory: "C:/repo",
          prefixes: ["git status"],
        },
      }
      expect(describePermissionGrantScope(shellScope).broad).toBe(true)
      expect(permissionAllowProjectLabel(shellScope)).toBe("Always Allow Command Prefix")
      expect(permissionGrantScopeSummary(shellScope)).toBe("Commands starting with git status in C:/repo")

      const networkScope = {
        grant_pattern: { kind: "network_origin", operation: "webfetch", origin: "https://example.com:443" },
      }
      expect(describePermissionGrantScope(networkScope).broad).toBe(true)
      expect(permissionAllowProjectLabel(networkScope)).toBe("Always Allow Matching Scope")
      expect(permissionGrantScopeSummary(networkScope)).toBe("All webfetch requests to https://example.com:443")

      const toolOpScope = {
        grant_pattern: { kind: "tool_operation", tool_name: "websearch" },
      }
      expect(describePermissionGrantScope(toolOpScope).broad).toBe(true)
      expect(permissionGrantScopeSummary(toolOpScope)).toBe("All matching websearch calls")

      const toolActionScope = {
        grant_pattern: { kind: "tool_action", tool_name: "schedule", action: "create" },
      }
      expect(describePermissionGrantScope(toolActionScope).broad).toBe(true)
      expect(permissionGrantScopeSummary(toolActionScope)).toBe("All schedule (create) calls")

      const browserScope = {
        grant_pattern: { kind: "browser_session_interact", session_id: "brw_1" },
      }
      expect(describePermissionGrantScope(browserScope).broad).toBe(true)
      expect(permissionGrantScopeSummary(browserScope)).toBe("Interactive actions in browser session brw_1")

      const desktopScope = {
        grant_pattern: { kind: "computer_window_session", session_id: "win_1" },
      }
      expect(describePermissionGrantScope(desktopScope).broad).toBe(true)
      expect(permissionGrantScopeSummary(desktopScope)).toBe("Window actions in desktop session win_1")

      const providerScope = {
        grant_pattern: {
          kind: "provider_tool",
          provider_kind: "mcp",
          provider_id: "docs-server",
          tool_name: "search_docs",
        },
      }
      expect(describePermissionGrantScope(providerScope).broad).toBe(true)
      expect(permissionGrantScopeSummary(providerScope)).toContain("search_docs")
      expect(permissionGrantScopeSummary(providerScope)).toContain("docs-server")
    } finally {
      await setLocale(previousLocale)
    }
  })
})
