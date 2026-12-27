import { afterEach, expect, test } from "bun:test"
import { lexMarkdown, renderMarkdownToken } from "../src/utils/markdown"
import {
  composerDraftModel,
  setComposerDraft,
  setComposerDraftModel,
  setComposerDraftStore,
  workspaceComposerDraftKey,
} from "../src/services/composer-draft"
import { restoreDraftComposerModel } from "../src/services/composer-model"
import { appStore, setAppStore } from "../src/store/app"
import { setSettingsStore } from "../src/store/settings"
import { permissionGrantScopeHint, permissionGrantScopeSummary } from "../src/utils/permission-grant-scope"
import { setLocale } from "../src/utils/i18n"

afterEach(() => {
  setComposerDraftStore("drafts", {})
  setSettingsStore({ directory: "", lastSelectedModel: "", lastSelectedVariant: "" })
  setAppStore({ composerModel: "", composerVariant: "" })
})

test("BL-02: userInput markdown preserves backslashes before dot-directories in Windows and UNC paths", () => {
  const plain = String.raw`BLPATH Compare C:\demo\.hidden\note.txt and \\server\share\.env with ` + "`" + String.raw`C:\demo\.hidden\note.txt` + "`"
  const tokens = lexMarkdown(plain, true)
  const html = tokens.map((token) => renderMarkdownToken(token, false)).join("")
  expect(html).toContain(String.raw`<p>BLPATH Compare C:\demo\.hidden\note.txt and \\server\share\.env with `)
  expect(html).toContain(String.raw`>C:\demo\.hidden\note.txt</a></code>`)
})

test("BL-06: populated project drafts retain their explicit model selection across project switches", () => {
  const betaDir = "C:\\workspaces\\ui-beta"
  const alphaDir = "C:\\workspaces\\ui-alpha"
  const freshDir = "C:\\workspaces\\ui-fresh"
  const betaKey = workspaceComposerDraftKey("", "", betaDir)
  const alphaKey = workspaceComposerDraftKey("", "", alphaDir)

  setSettingsStore({
    directory: betaDir,
    lastSelectedModel: "provider/astra-main",
    lastSelectedVariant: "high",
  })
  setComposerDraft(betaKey, "BETA DRAFT ONLY")
  setComposerDraftModel(betaKey, { model: "provider/astra-alt", variant: "medium" })
  expect(composerDraftModel(betaKey)).toEqual({ model: "provider/astra-alt", variant: "medium" })

  setSettingsStore({
    directory: alphaDir,
    lastSelectedModel: "provider/astra-main",
    lastSelectedVariant: "low",
  })
  setComposerDraft(alphaKey, "ALPHA DRAFT ONLY")
  setComposerDraftModel(alphaKey, { model: "provider/astra-main", variant: "low" })

  restoreDraftComposerModel(betaDir)
  expect(appStore.composerModel).toBe("provider/astra-alt")
  expect(appStore.composerVariant).toBe("medium")

  restoreDraftComposerModel(freshDir)
  expect(appStore.composerModel).toBe("provider/astra-main")
  expect(appStore.composerVariant).toBe("low")
})

test("BL-08: shell permission scope summaries render localized human labels in en-US and zh-CN", async () => {
  const scope = {
    grant_pattern: {
      kind: "shell_prefix",
      prefixes: ["echo"],
      working_directory: "C:\\demo\\ui-alpha",
      has_redirects: false,
      sandbox_escalated: true,
    },
  }

  await setLocale("en-US")
  const enHint = permissionGrantScopeHint(scope, ["allow_once", "allow_project"])
  const enSummary = permissionGrantScopeSummary(scope)
  expect(enHint).toContain("Working directory: C:\\demo\\ui-alpha")
  expect(enHint).toContain("Redirection: No")
  expect(enHint).toContain("Sandbox escalation: Yes")
  expect(enSummary).toContain("Redirection: No")
  expect(enSummary).toContain("Sandbox escalation: Yes")

  await setLocale("zh-CN")
  const zhHint = permissionGrantScopeHint(scope, ["allow_once", "allow_project"])
  const zhSummary = permissionGrantScopeSummary(scope)
  expect(zhHint).toContain("工作目录：C:\\demo\\ui-alpha")
  expect(zhHint).toContain("重定向：否")
  expect(zhHint).toContain("沙箱提权：是")
  expect(zhSummary).toContain("重定向：否")
  expect(zhSummary).toContain("沙箱提权：是")
})
