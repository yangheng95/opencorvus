import { describe, expect, test } from "bun:test"
import type { IMarker, Terminal } from "@xterm/xterm"
import {
  recordSearchHistoryEntry,
  searchHistoryAccessibleLabel,
  searchHistoryModeBadges,
  type WorkspaceSearchHistoryEntry,
} from "../src/components/WorkspaceSearchPanel.history"
import { captureTerminalCommands } from "../src/services/terminal-command-capture"
import { editDelimitedDocument, readDelimitedDocument } from "../src/utils/delimited-text-edit"
import { HTML_PREVIEW_THEME_MESSAGE, injectAdaptiveHtmlThemeBridge } from "../src/utils/html-preview-theme"
import { extractSubmittedCommandAndPrompt, type TerminalCommandBlock } from "../src/utils/terminal-shell-integration"

function makeFakeTerminal(lines: string[], cols: number, cursorRow: number, cursorX: number) {
  let activeLines = [...lines]
  let curRow = cursorRow
  let curX = cursorX
  const lineFeedListeners: Array<() => void> = []

  const term = {
    cols,
    buffer: {
      active: {
        type: "normal",
        baseY: 0,
        get cursorY() {
          return curRow
        },
        get cursorX() {
          return curX
        },
        getLine(row: number) {
          const text = activeLines[row]
          if (text === undefined) return undefined
          return {
            isWrapped: false,
            translateToString(trimRight?: boolean, startColumn = 0, endColumn?: number) {
              const slice = text.slice(startColumn, endColumn)
              return trimRight ? slice.trimEnd() : slice
            },
          }
        },
      },
      onBufferChange: () => ({ dispose() {} }),
    },
    parser: {
      registerOscHandler: () => ({ dispose() {} }),
    },
    onLineFeed(cb: () => void) {
      lineFeedListeners.push(cb)
      return { dispose() {} }
    },
    registerMarker(offset = 0): IMarker {
      const markerLine = Math.max(0, curRow + offset)
      return {
        id: markerLine,
        line: markerLine,
        isDisposed: false,
        dispose() {},
        onDispose: () => ({ dispose() {} }),
      }
    },
    setBuffer(nextLines: string[], nextRow: number, nextX: number) {
      activeLines = [...nextLines]
      curRow = nextRow
      curX = nextX
    },
    emitLineFeed() {
      for (const cb of lineFeedListeners) cb()
    },
  }
  return term
}

describe("Round 39 Wave 198 — Overlay pure-logic contracts (ET-02, ET-03, ET-09, ET-11)", () => {
  test("ET-02: snippet command echo repainted farther left than initial cursor column yields clean output only", () => {
    const promptRow = "PS C:\\scratch\\r39\\slice-et\\Atlas> "
    const fake = makeFakeTerminal([promptRow], 80, 0, promptRow.length)
    let blocks: readonly TerminalCommandBlock[] = []
    const capture = captureTerminalCommands(fake as unknown as Terminal, (next) => {
      blocks = next
    })

    // User executes saved snippet "Write-Output 177"
    capture.onCommand("Write-Output 177")
    // PowerShell repaints prompt slightly left, shifting the echoed command left of original column
    fake.setBuffer(
      [
        "PS C:\\scratch\\r39\\slice-et\\AWrite-Output 177",
        "177",
        promptRow,
      ],
      2,
      promptRow.length,
    )
    capture.afterWrite()

    expect(blocks.length).toBe(1)
    expect(blocks[0]!.command).toBe("Write-Output 177")
    expect(blocks[0]!.output.trim()).toBe("177")
    capture.dispose()
  })

  test("ET-11: ConPTY reflow duplicate prompt tail is stripped for ordinary commands while preserving user redirection", () => {
    // 1. Direct helper contract: PowerShell reflow gap strips duplicate `> ` when stripReflowPromptTail is true
    const reflowed = extractSubmittedCommandAndPrompt(
      'PS C:\\scratch\\Atlas>     > Write-Output ("ET" + 742)',
      "PS C:\\scratch\\Atlas> ",
      { stripReflowPromptTail: true },
    )
    expect(reflowed.command).toBe('Write-Output ("ET" + 742)')

    // 2. Genuine user-typed redirection preserves leading `>` when stripReflowPromptTail is false
    const redirected = extractSubmittedCommandAndPrompt(
      "PS C:\\scratch\\Atlas> > out.txt",
      "PS C:\\scratch\\Atlas> ",
      { stripReflowPromptTail: false },
    )
    expect(redirected.command).toBe("> out.txt")

    // 3. End-to-end capture after reflow leaves clean command
    const initialPrompt = "PS C:\\scratch\\Atlas> "
    const fake = makeFakeTerminal([initialPrompt], 80, 0, initialPrompt.length)
    let blocks: readonly TerminalCommandBlock[] = []
    const capture = captureTerminalCommands(fake as unknown as Terminal, (next) => {
      blocks = next
    })
    capture.onInput('Write-Output ("ET" + 742)\r')
    fake.setBuffer(
      [
        'PS C:\\scratch\\Atlas>     > Write-Output ("ET" + 742)',
        "ET742",
        initialPrompt,
      ],
      2,
      initialPrompt.length,
    )
    capture.afterWrite()

    expect(blocks.length).toBe(1)
    expect(blocks[0]!.command).toBe('Write-Output ("ET" + 742)')
    capture.dispose()
  })

  test("ET-03: Workspace Search history preserves, deduplicates, and labels include/exclude globs and openEditorsOnly", () => {
    let entries: WorkspaceSearchHistoryEntry[] = []
    entries = recordSearchHistoryEntry(entries, {
      pattern: "Atlas",
      caseSensitive: true,
      wholeWord: true,
      regex: true,
      include: " *.md ",
      exclude: " src/** ",
      openEditorsOnly: true,
    })
    entries = recordSearchHistoryEntry(entries, {
      pattern: "Atlas",
      caseSensitive: true,
      wholeWord: true,
      regex: true,
      include: "*.ts",
      exclude: "",
      openEditorsOnly: false,
    })
    // Different file scopes stay distinct history entries
    expect(entries.length).toBe(2)
    expect(entries[1]).toEqual({
      pattern: "Atlas",
      caseSensitive: true,
      wholeWord: true,
      regex: true,
      include: "*.md",
      exclude: "src/**",
      openEditorsOnly: true,
    })

    const badges = searchHistoryModeBadges(entries[1]!)
    expect(badges).toEqual(["Aa", "ab", ".*", "*.md", "!src/**"])

    const label = searchHistoryAccessibleLabel(entries[1]!, (key, vars) => {
      const dict: Record<string, string> = {
        "workspace_search.case_sensitive": "Match case",
        "workspace_search.whole_word": "Match whole word",
        "workspace_search.use_regex": "Use regular expression",
        "workspace_search.open_editors_only": "Open editors only",
        "workspace_search.include_label": "Files to include",
        "workspace_search.exclude_label": "Files to exclude",
        "workspace_search.history_mode_separator": ", ",
      }
      if (key === "workspace_search.history_chip_label") return `${vars?.pattern} (${vars?.modes})`
      return dict[key] ?? key
    })
    expect(label).toContain("Files to include: *.md")
    expect(label).toContain("Files to exclude: src/**")
    expect(label).toContain("Open editors only")
  })

  test("ET-09: appending a row to an LF CSV file preserves LF line endings instead of mixing CRLF", () => {
    const lfCsv = "Name,Count,Formula\nAtlas 270,271,=B272*2\nAtlas 271,272,=B273*2"
    const doc = readDelimitedDocument(lfCsv, "csv")
    const owner = { file: "records.csv", loadGeneration: 1, draftRevision: 0 }
    const appended = editDelimitedDocument(doc, { kind: "append" }, owner, owner)
    expect(appended).toBe("Name,Count,Formula\nAtlas 270,271,=B272*2\nAtlas 271,272,=B273*2\n,,")

    // CRLF CSV preserves CRLF
    const crlfCsv = "Name,Count\r\nAlpha,1\r\nBeta,2\r\n"
    const crlfDoc = readDelimitedDocument(crlfCsv, "csv")
    const crlfAppended = editDelimitedDocument(crlfDoc, { kind: "append" }, owner, owner)
    expect(crlfAppended).toBe("Name,Count\r\nAlpha,1\r\nBeta,2\r\n,\r\n")

    // Single-line header-only CSV (no prior separator) uses CSV RFC 4180 CRLF default
    const singleLine = "Name,Count"
    const singleDoc = readDelimitedDocument(singleLine, "csv")
    const singleAppended = editDelimitedDocument(singleDoc, { kind: "append" }, owner, owner)
    expect(singleAppended).toBe("Name,Count\r\n,")
  })

  test("ET-05: injectAdaptiveHtmlThemeBridge syncs adaptive HTML previews with the active scheme and leaves light-only documents unchanged", () => {
    const adaptive = `<!doctype html><html><head><meta name="color-scheme" content="light dark"><title>Lab</title></head><body><h1>Lab</h1></body></html>`
    const darkDoc = injectAdaptiveHtmlThemeBridge(adaptive, "dark")
    expect(darkDoc).toContain('<style id="oc-theme-bridge">:root,body{color-scheme:dark !important;}</style>')
    expect(darkDoc).toContain(HTML_PREVIEW_THEME_MESSAGE)

    const lightOnly = `<!doctype html><html><head><title>Paper</title></head><body><h1>Paper</h1></body></html>`
    expect(injectAdaptiveHtmlThemeBridge(lightOnly, "dark")).toBe(lightOnly)
  })
})
