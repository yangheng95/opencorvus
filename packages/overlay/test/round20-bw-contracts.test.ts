import { expect, test } from "bun:test"
import { parse, type DefaultTreeAdapterMap } from "parse5"
import { releasePreviewNotes } from "@opencorvus-ai/util/changelog"
import { unicodeCaseInsensitiveGlob } from "@opencorvus-ai/util/unicode-search"
import { canonicalForkSearchPattern } from "../../opencorvus/src/work-ledger/projection"
import { descendantSuffix, isProjectFileForDirectory } from "../src/services/file-workbench/mutations"
import {
  activeFileTab, closeFileTab, dirtyOpenFilePathsForDirectory, dirtyOpenFileTabsMatchingTargets,
  moveFileItem, openFileEditor, registerFileEditorBeforeNavigate, requestOpenFileDiskCheck,
} from "../src/services/file-workbench"
import { normalizeWorkLedgerSearch } from "../src/services/work-ledger"
import { resolveClearableSearchEscape } from "../src/utils/keyboard"
import {
  HTML_PREVIEW_THEME_MESSAGE, prepareHtmlPreviewDocument, prepareThemedHtmlSrcdoc, previewThemeScheme,
} from "../src/utils/html-preview-theme"
import { liveRawStageFromMessageInfo, livePartHasDisplay } from "../src/store/conversation-agents/live-identity"

// Type-only checks keep the seven module boundaries callable without loading a renderer.
type Callable<T extends (...args: never[]) => unknown> = T
export type SplitContracts = [
  Callable<typeof import("../src/components/FileExplorerPanel.copy-delete").createExplorerCopyDelete>,
  Callable<typeof import("../src/components/ComposerReferenceSelector.options").createReferenceOptions>,
  Callable<typeof import("../src/components/App.sidebar").AppSidebar>,
  Callable<typeof import("../src/components/MemoryPanel.reads").createMemoryReads>,
  Callable<typeof import("../src/components/ui/editor-reveal").createEditorReveal>,
  Callable<typeof import("../src/store/conversation-agents/live-identity").upsertLiveConversationAgentIdentity>,
  Callable<typeof import("../src/components/settings/skill-market/market-install").createMarketInstall>,
]

test("BW-01 project identity and descendant remapping preserve original filename spelling", () => {
  const target = { directory: "C:\\Repo\\Src", path: "Docs/ReadMe.MD" }
  const projects = ["c:/REPO/./src/", "C:/Repo/Other", " C:\\Repo\\src "]
  expect(projects.filter(directory => isProjectFileForDirectory(target, directory))).toEqual([projects[0]!, projects[2]!])
  expect(descendantSuffix(target.path, "docs\\README.md", target.directory)).toBe("")
  expect(descendantSuffix("DOCS\\Drafts\\Résumé.TXT", "./docs", "//Host/Share/Work")).toBe("Drafts/Résumé.TXT")
  const files = ["Docs/ReadMe", "docs/A", "docs2/B", "docs/Archived/File"]
  const descendants = (root: string) => files.map(path => descendantSuffix(path, "docs", root)).filter(s => s !== null)
  expect(descendants(target.directory)).toEqual(["ReadMe", "A", "Archived/File"])
  expect(descendants("/repo")).toEqual(["A", "Archived/File"])
})

test("BW-01 dirty owners and preview disk checks use the same project scope", async () => {
  const directory = "C:\\Studio\\Project"
  const alias = "c:/studio/PROJECT/"
  await openFileEditor("Docs/Report.HTML", { directory })
  const tab = activeFileTab()!
  const checks: (readonly string[] | undefined)[] = []
  const unregister = registerFileEditorBeforeNavigate({
    getRevision: () => 3, isBusy: () => false, isDirty: () => true, confirmLeave: async () => null,
    previewPaths: () => ["Assets/Photo.PNG", "Assets2/Other.JPG"],
    requestDiskCheck: paths => checks.push(paths),
  }, tab.id)
  try {
    expect(dirtyOpenFilePathsForDirectory(alias)).toEqual(["Docs/Report.HTML"])
    expect(dirtyOpenFileTabsMatchingTargets([{ path: "DOCS" }], alias)).toEqual([tab])
    await expect(moveFileItem(
      { path: "dOcS", entryKind: "directory", entryIdentity: "docs" }, "ReNamed", { directory: alias },
    )).rejects.toMatchObject({ name: "AbortError", reason: "cancelled" })
    expect(activeFileTab()?.target.path).toBe("Docs/Report.HTML")
    requestOpenFileDiskCheck({ directory: alias, path: "assets" })
    requestOpenFileDiskCheck({ directory: alias, path: "docs\\report.html" })
    expect(checks).toEqual([["Assets/Photo.PNG"], undefined])
  } finally {
    unregister()
    await closeFileTab(tab.id)
  }
})

function previewHead(source: string) {
  type Element = DefaultTreeAdapterMap["element"]
  const root = parse(prepareHtmlPreviewDocument(source, "dark")).childNodes
    .find((node): node is Element => "tagName" in node && node.tagName === "html")!
  return root.childNodes.find((node): node is Element => "tagName" in node && node.tagName === "head")!
    .childNodes.filter((node): node is Element => "tagName" in node)
}

test("BW-02 local preview policy precedes scripts in explicit and implied document heads", () => {
  for (const source of ["<!doctype html><!-- <head> --><html><head><script>0</script></head>", "<script>0</script>"]) {
    const head = previewHead(source)
    const [policy] = head
    expect(head.map(node => node.tagName)).toEqual(["meta", "script"])
    const attributes = Object.fromEntries(policy!.attrs.map(attr => [attr.name, attr.value]))
    expect(attributes["http-equiv"]).toBe("Content-Security-Policy")
    expect(attributes.content!.split("; ")).toEqual(expect.arrayContaining([
      "default-src 'none'", "script-src 'unsafe-inline' blob: data:", "style-src 'unsafe-inline' blob: data:",
      "connect-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-src 'none'", "object-src 'none'",
    ]))
  }
})

test("BW-02 adaptive metadata and declarations are parsed separately from examples", () => {
  for (const html of [
    '<META content="LIGHT   dark" name=color-scheme>',
    '<style>body { color-scheme: dark /* and */ light !important }</style>',
    '<body style="color-scheme:light dark">',
  ]) {
    expect(previewHead(html).slice(0, 3).map(tag => tag.tagName)).toEqual(["meta", "style", "script"])
  }
  const fixed = '<!-- <meta name=color-scheme content="light dark"> --><style>/*color-scheme:light dark*/</style>' +
    '<script>const example = "color-scheme:light dark"</script><pre><code>color-scheme: dark light</code></pre>'
  expect(prepareThemedHtmlSrcdoc(fixed, "dark")).toBe(fixed)
})

test("BW-02 only the owning parent supplies validated preview schemes", () => {
  const parent = {}
  const type = HTML_PREVIEW_THEME_MESSAGE
  const events = [
    { source: parent, data: { type, scheme: "dark" } },
    { source: {}, data: { type, scheme: "dark" } },
    { source: parent, data: { type: "unrelated", scheme: "dark" } },
    { source: parent, data: { type, scheme: "auto" } },
    { source: parent, data: { type, scheme: "light" } },
  ]
  expect(events.map(event => previewThemeScheme(event, parent, type)).filter(Boolean)).toEqual(["dark", "light"])
})

test("BW-03 localized archive terms map to stored fork suffixes", () => {
  for (const [query, term] of [
    ["分支", "fork #"], ["分支 #32", "fork #32"], ["任务（分支 #32）", "任务 (fork #32)"],
    ["Example (FORK#12)", "Example (fork #12)"], ["Example（分支", "Example (fork #"],
  ] as const) {
    expect(canonicalForkSearchPattern(query)).toBe(unicodeCaseInsensitiveGlob(term))
  }
})

test("BW-04 whitespace owns Escape while the ledger retains its normalized query", () => {
  expect(["", "   ", "  notes  "].map(raw => [resolveClearableSearchEscape(raw), normalizeWorkLedgerSearch(raw)]))
    .toEqual([["close", ""], ["clear", ""], ["clear", "notes"]])
})

test("BW-05 bilingual release previews preserve Markdown and skip nested upgrade guidance", () => {
  for (const heading of ["Before upgrading", "Before you upgrade", "升级前请读", "升级前必读", "更新前须知"]) {
    const markdown = [
      "#### " + heading, "- Instructions", "##### Notes", "- Backup", "#### Changes",
      "```md", "- Example", "```", "", "- **Reports** open", "  faster.", "- 支持导出。",
    ].join("\n")
    expect(releasePreviewNotes(markdown)).toEqual([
      { markdown: "**Reports** open\nfaster.", text: "Reports open faster." },
      { markdown: "支持导出。", text: "支持导出。" },
    ])
  }
})

test("BW-S6 live identity derives agent stage and visible activity facts", () => {
  expect(liveRawStageFromMessageInfo({ channel: " architect " })).toBe("architect")
  expect(livePartHasDisplay({ type: "text", text: "A result" })).toBe(true)
})
