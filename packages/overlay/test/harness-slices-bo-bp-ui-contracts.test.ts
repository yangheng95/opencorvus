import { describe, expect, test } from "bun:test"
import { BlobReader, TextWriter, ZipReader } from "@zip.js/zip.js"
import {
  conversationExport,
  type ConversationExportInput,
  type ConversationExportLabels,
} from "../src/services/conversation-export"
import { createConversationBundle } from "../src/services/conversation-export-bundle"
import { canApplyMarkdownWritingCommand } from "../src/utils/markdown-writing-guard"
import {
  clearClosedRightDockHistory,
  closedTabScope,
  popClosedRightDockTab,
  recordClosedRightDockTab,
  remapClosedRightDockFileHistory,
  retireClosedRightDockFileHistory,
} from "../src/store/right-dock"
import {
  fileShortcutIDForEvent,
  resolveFileShortcut,
} from "../src/components/titlebar/file-shortcuts"
import {
  automationDraftValidationBlockers,
  canSubmitAutomationDraft,
} from "../src/components/settings/scheduled-automations/draft"
import { mermaidPieThemeVariables } from "../src/components/interactive-artifact/diagram-theme"

const EXPORT_LABELS: ConversationExportLabels = {
  sessionID: "Session ID",
  messageID: "Message ID",
  created: "Created",
  updated: "Updated",
  sessionData: "Session data",
  messageData: "Message data",
  structuredResponse: "Structured response",
  empty: "No messages",
  stopped: "Stopped",
  failed: "Failed",
  toolFailure: "Tool failure",
  toolSkipped: "Tool skipped",
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace("#", "")
  const channels = [0, 2, 4].map((offset) => {
    const normalized = parseInt(clean.slice(offset, offset + 2), 16) / 255
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!
}

function contrastRatio(a: string, b: string): number {
  const lumA = relativeLuminance(a)
  const lumB = relativeLuminance(b)
  const bright = Math.max(lumA, lumB)
  const dark = Math.min(lumA, lumB)
  return (bright + 0.05) / (dark + 0.05)
}

describe("Slices BO–BP + BO-2 overlay pure positive contracts", () => {
  test("BO2-03: conversationExport and createConversationBundle preserve canonical interactive artifact records", async () => {
    const snapshot: ConversationExportInput = {
      session: { id: "ses_bo203", title: "Artifact Export", time: { created: 1700000000000, updated: 1700000010000 } },
      messages: [
        {
          info: {
            id: "msg_1",
            sessionID: "ses_bo203",
            role: "assistant",
            author: "chat",
            time: { created: 1700000001000 },
          },
          parts: [
            { type: "text", text: "See sales pie below." },
            { type: "interactive-artifact", artifactID: "art_pie_1" },
          ],
        },
      ],
      artifacts: [
        {
          id: "art_pie_1",
          sessionID: "ses_bo203",
          messageID: "msg_1",
          payload: {
            schemaVersion: "1",
            renderer: "diagram@1",
            title: "Sales Share",
            source: 'pie title Sales\n  "East" : 60\n  "West" : 40',
          },
        },
      ],
    }

    const md = conversationExport(snapshot, {
      sessionID: "ses_bo203",
      attachmentDestination: { kind: "bundle", paths: new Map() },
      format: "markdown",
      locale: "en-US",
      timeZone: "UTC",
      labels: EXPORT_LABELS,
    })
    expect(md.text).toContain("### Sales Share (` diagram@1 `)")
    expect(md.text).toContain('"renderer": "diagram@1"')

    const bundle = await createConversationBundle(
      snapshot,
      { sessionID: "ses_bo203", locale: "en-US", timeZone: "UTC", labels: EXPORT_LABELS },
      [],
      async () => new Blob([]),
      new AbortController().signal,
    )
    const reader = new ZipReader(new BlobReader(bundle.blob))
    const entries = await reader.getEntries()
    const names = entries.map((entry) => entry.filename)
    expect(names).toEqual(["conversation.md", "conversation.json", "attachments.json", "artifacts.json"])
    const artifactsEntry = entries.find((entry) => entry.filename === "artifacts.json")
    const artifactsJson = JSON.parse(await artifactsEntry!.getData!(new TextWriter())) as {
      sessionID: string
      artifacts: Array<{ id: string; payload: { title: string } }>
    }
    expect(artifactsJson.sessionID).toBe("ses_bo203")
    expect(artifactsJson.artifacts[0]?.id).toBe("art_pie_1")
    expect(artifactsJson.artifacts[0]?.payload.title).toBe("Sales Share")
    await reader.close()
  })

  test("BP-01: Markdown writing commands require source/split view while checkbox tasks remain allowed in preview", () => {
    expect(canApplyMarkdownWritingCommand({ canMutate: true, textView: "preview", commandKind: "bold" })).toBe(false)
    expect(canApplyMarkdownWritingCommand({ canMutate: true, textView: "preview", commandKind: "check" })).toBe(true)
    expect(canApplyMarkdownWritingCommand({ canMutate: true, textView: "split", commandKind: "bold" })).toBe(true)
    expect(canApplyMarkdownWritingCommand({ canMutate: true, textView: "source", commandKind: "bold" })).toBe(true)
    expect(canApplyMarkdownWritingCommand({ canMutate: false, textView: "source", commandKind: "bold" })).toBe(false)
  })

  test("BP-02: closed right-dock file history remaps moved files and folder descendants and retires deleted files", () => {
    clearClosedRightDockHistory()
    const directory = "C:\\work\\demo"
    const scope = closedTabScope(directory)
    recordClosedRightDockTab(
      {
        ...scope,
        id: "file:1",
        panel: "file",
        title: "sales.md",
        payload: { kind: "file", target: { directory, path: "docs/sales.md" } },
      },
      directory,
    )
    recordClosedRightDockTab(
      {
        ...scope,
        id: "file:2",
        panel: "file",
        title: "obsolete.md",
        payload: { kind: "file", target: { directory, path: "notes/obsolete.md" } },
      },
      directory,
    )

    remapClosedRightDockFileHistory(directory, "docs/sales.md", "docs/sales-renamed.md")
    remapClosedRightDockFileHistory(directory, "docs", "reports")
    retireClosedRightDockFileHistory(directory, "notes/obsolete.md")

    const reopened = popClosedRightDockTab(directory)
    expect(reopened?.payload.kind).toBe("file")
    if (reopened?.payload.kind === "file") {
      expect(reopened.payload.target.path).toBe("reports/sales-renamed.md")
    }
    expect(reopened?.title).toBe("sales-renamed.md")
    expect(popClosedRightDockTab(directory)).toBeUndefined()
  })

  test("BP-03: web host resolves browser-safe Ctrl+Alt+N for new-chat while desktop retains Ctrl+N / ⌘N", () => {
    expect(resolveFileShortcut("new-chat", { nativeMacosMenu: false, webHost: true })).toEqual({
      key: "n",
      ctrl: true,
      alt: true,
      shift: false,
      display: "Ctrl+Alt+N",
      aria: "Control+Alt+N",
    })
    expect(resolveFileShortcut("new-window", { nativeMacosMenu: false, webHost: true })).toBeNull()
    expect(resolveFileShortcut("close", { nativeMacosMenu: false, webHost: true })).toBeNull()
    expect(resolveFileShortcut("settings", { nativeMacosMenu: false, webHost: true })?.display).toBe("Ctrl+,")
    expect(resolveFileShortcut("new-chat", { nativeMacosMenu: false, webHost: false })?.display).toBe("Ctrl+N")
    expect(resolveFileShortcut("new-chat", { nativeMacosMenu: true, webHost: false })?.display).toBe("⌘N")

    expect(
      fileShortcutIDForEvent(
        { key: "n", ctrlKey: true, altKey: true, shiftKey: false, metaKey: false },
        { webHost: true },
      ),
    ).toBe("new-chat")
    expect(
      fileShortcutIDForEvent(
        { key: "n", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false },
        { webHost: true },
      ),
    ).toBeNull()
    expect(
      fileShortcutIDForEvent(
        { key: "n", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false },
        { webHost: false },
      ),
    ).toBe("new-chat")
  })

  test("BP-06: automationDraftValidationBlockers surfaces exact blockers for whitespace prompt and required fields", () => {
    const base = {
      name: "Daily report",
      prompt: "   ",
      scope: "global" as const,
      sessionTargetID: "",
      selectedProjectCount: 0,
      preset: "daily" as const,
      advancedRule: "",
    }
    expect(automationDraftValidationBlockers(base)).toEqual(["prompt"])
    expect(canSubmitAutomationDraft({ ...base, busy: false, dirty: true })).toBe(false)
    expect(automationDraftValidationBlockers({ ...base, name: " ", scope: "project" })).toEqual([
      "name",
      "prompt",
      "projects",
    ])
    expect(automationDraftValidationBlockers({ ...base, prompt: "Summarize PRs" })).toEqual([])
    expect(canSubmitAutomationDraft({ ...base, prompt: "Summarize PRs", busy: false, dirty: true })).toBe(true)
  })

  test("BP-07: Mermaid pie palette maintains strong contrast against both dark and light card surfaces", () => {
    const darkPalette = mermaidPieThemeVariables(true)
    const lightPalette = mermaidPieThemeVariables(false)
    const darkCanvas = "#181c24"
    const lightCanvas = "#ffffff"

    for (const key of ["pie1", "pie2", "pie3", "pie4", "pie5", "pie6"] as const) {
      expect(contrastRatio(darkPalette[key], darkCanvas)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(lightPalette[key], lightCanvas)).toBeGreaterThanOrEqual(3.0)
    }
    expect(darkPalette.pieOpacity).toBe("0.92")
    expect(lightPalette.pieOpacity).toBe("0.92")
  })
})
