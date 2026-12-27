import { afterEach, describe, expect, test } from "bun:test"
import type { IMarker, Terminal } from "@xterm/xterm"
import { captureApiAuthority } from "../src/services/api"
import { HOST_CAPABILITIES, type TransportRequest, type TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { createTerminalInput } from "../src/components/terminal/input"
import {
  createCommandBlockTracker,
  extractSubmittedCommandAndPrompt,
  type TerminalCommandBlock,
} from "../src/utils/terminal-shell-integration"
import { captureTerminalCommands } from "../src/services/terminal-command-capture"
import { createProxyDraftCache, proxyDraftKey } from "../src/components/settings/network-proxy-draft"
import {
  activeUnsavedExitGuardKeys,
  hasUnsavedSettingsDrafts,
  resetUnsavedExitGuardForTest,
  setUnsavedExitGuardState,
} from "../src/services/unsaved-exit-guard"
import { buildTableArtifactExports, tableArtifactCopyLabel } from "../src/services/artifact-table"
import { parseJupyterNotebook } from "../src/services/jupyter-notebook"
import { editorLanguage } from "../src/components/ui/code-editor-language"
import { textPreviewKind } from "../src/components/FileEditorPane.io"
import type { TerminalLaunch } from "../src/services/pty"

afterEach(() => {
  __setHostTransportForTest(undefined)
  resetUnsavedExitGuardForTest()
})

describe("Round 17 coherence: R17-01 terminal startup input buffering", () => {
  test("buffers keystrokes typed during starting phase and delivers them intact in FIFO order once running", async () => {
    const writes: string[] = []
    __setHostTransportForTest({
      kind: "browser",
      capabilities: HOST_CAPABILITIES.browser,
      async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
        if (request.path.endsWith("/input") && request.body?.kind === "json") {
          writes.push((request.body.value as { data: string }).data)
        }
        return { status: 200, ok: true, headers: {}, body: undefined as T }
      },
      openStream() {
        throw new Error("Unexpected stream")
      },
      async native() {
        throw new Error("Unexpected native operation")
      },
    })

    let status: "starting" | "running" | "exited" = "starting"
    let session: TerminalLaunch | undefined
    const errors: unknown[] = []
    const input = createTerminalInput({
      activeSession: () => session,
      disposed: () => false,
      running: () => status === "running",
      accepting: () => status === "starting" || status === "running",
      onError: (error) => errors.push(error),
    })

    // Type all 32 characters one by one before the PTY session exists.
    const expected = "echo MARKER_R17_READY_0123456789"
    for (const ch of expected) input.enqueueInput(ch)
    await Bun.sleep(0)
    expect(writes).toEqual([])

    // Bind the session and transition to running: buffered keystrokes flush intact.
    session = {
      launchEpoch: 1,
      ptyID: "pty-r17-split",
      directory: "C:/repo-bm",
      authority: captureApiAuthority(),
      exited: false,
    }
    status = "running"
    input.flushPendingInput()
    await Bun.sleep(0)

    expect(errors).toEqual([])
    expect(writes.join("")).toBe(expected)
  })

  test("prepends initial directory navigation ahead of keystrokes buffered during startup", async () => {
    const writes: string[] = []
    __setHostTransportForTest({
      kind: "browser",
      capabilities: HOST_CAPABILITIES.browser,
      async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
        if (request.path.endsWith("/input") && request.body?.kind === "json") {
          writes.push((request.body.value as { data: string }).data)
        }
        return { status: 200, ok: true, headers: {}, body: undefined as T }
      },
      openStream() {
        throw new Error("Unexpected stream")
      },
      async native() {
        throw new Error("Unexpected native operation")
      },
    })

    let status: "starting" | "running" = "starting"
    let session: TerminalLaunch | undefined
    const input = createTerminalInput({
      activeSession: () => session,
      disposed: () => false,
      running: () => status === "running",
      accepting: () => status === "starting" || status === "running",
      onError: () => undefined,
    })

    input.enqueueInput("git status\r")
    session = {
      launchEpoch: 1,
      ptyID: "pty-r17-dir",
      directory: "C:/repo-bm",
      authority: captureApiAuthority(),
      exited: false,
    }
    status = "running"
    input.prependInput("cd 'sub'\r")
    input.flushPendingInput()
    await Bun.sleep(0)

    expect(writes.join("")).toBe("cd 'sub'\rgit status\r")
  })
})

describe("Round 17 coherence: R17-02 pre-prompt shell command extraction and completion", () => {
  test("extracts command and shell prompt from PowerShell, cmd.exe, and POSIX lines without truncating redirects", () => {
    expect(
      extractSubmittedCommandAndPrompt(
        "PS C:\\Users\\hengu\\repo-bm> echo ORION_R17_TERM_TWO > out.txt",
        "",
      ),
    ).toEqual({
      command: "echo ORION_R17_TERM_TWO > out.txt",
      prompt: "PS C:\\Users\\hengu\\repo-bm> ",
    })

    expect(extractSubmittedCommandAndPrompt("C:\\repo-bm>dir /b > list.txt", "")).toEqual({
      command: "dir /b > list.txt",
      prompt: "C:\\repo-bm>",
    })

    expect(extractSubmittedCommandAndPrompt("dev@box:~/repo$ ls -la", "")).toEqual({
      command: "ls -la",
      prompt: "dev@box:~/repo$ ",
    })

    expect(extractSubmittedCommandAndPrompt("echo keep", "PS C:\\repo> ")).toEqual({
      command: "echo keep",
      prompt: "PS C:\\repo> ",
    })
  })

  test("closes pre-prompt PowerShell submission cleanly when the next idle prompt returns", () => {
    const tracker = createCommandBlockTracker()
    tracker.recordSubmittedCommand("PS C:\\work\\repo-bm> echo ORION_R17_TERM_TWO", 100, "")
    expect(tracker.latestBlock()).toMatchObject({
      command: "echo ORION_R17_TERM_TWO",
      status: "running",
      source: "submitted",
    })

    tracker.appendOutput("ORION_R17_TERM_TWO\r\nPS C:\\work\\repo-bm> ", 125)
    expect(tracker.latestBlock()).toMatchObject({
      command: "echo ORION_R17_TERM_TWO",
      output: "ORION_R17_TERM_TWO\n",
      finishedAt: 125,
      exitCode: null,
    })
    expect(tracker.latestBlock()?.status).not.toBe("running")
  })

  test("captureTerminalCommands skips pre-output PowerShell banner lines, captures wrapped prompt+command, and completes on idle prompt", () => {
    type BufferRow = { text: string; isWrapped: boolean }
    const rows: BufferRow[] = [{ text: "", isWrapped: false }]
    let cursorY = 0
    let cursorX = 0
    const lineFeedListeners: Array<() => void> = []

    const fakeTerm = {
      cols: 80,
      buffer: {
        active: {
          type: "normal" as const,
          get baseY() {
            return 0
          },
          get cursorY() {
            return cursorY
          },
          get cursorX() {
            return cursorX
          },
          getLine(index: number) {
            const row = rows[index]
            if (!row) return undefined
            return {
              isWrapped: row.isWrapped,
              translateToString(_trimRight?: boolean, startColumn = 0, endColumn?: number) {
                return row.text.slice(startColumn, endColumn)
              },
            }
          },
        },
        onBufferChange: () => ({ dispose() {} }),
      },
      registerMarker(): IMarker {
        const line = cursorY
        let disposed = false
        return {
          id: line,
          line,
          get isDisposed() {
            return disposed
          },
          onDispose: () => ({ dispose() {} }),
          dispose() {
            disposed = true
          },
        }
      },
      onLineFeed(listener: () => void) {
        lineFeedListeners.push(listener)
        return { dispose() {} }
      },
      parser: {
        registerOscHandler: () => ({ dispose() {} }),
      },
    } as unknown as Terminal

    const emitLine = (text: string, isWrapped = false, lineFeed = true) => {
      rows[cursorY] = { text, isWrapped }
      cursorX = text.length
      if (lineFeed) {
        cursorY += 1
        rows[cursorY] = { text: "", isWrapped: false }
        cursorX = 0
        for (const listener of lineFeedListeners) listener()
      }
    }

    let published: readonly TerminalCommandBlock[] = []
    const capture = captureTerminalCommands(fakeTerm, (blocks) => {
      published = blocks
    })

    // User submits command before PowerShell has printed even its startup banner.
    capture.onInput("echo ORION_R17_TERM_TWO\r")

    // PowerShell prints banner lines, then a soft-wrapped prompt + echoed command,
    // then output, then the next idle prompt.
    emitLine("Windows PowerShell")
    emitLine("Copyright (C) Microsoft Corporation. All rights reserved.")
    emitLine("")
    emitLine("Install the latest PowerShell for new features and improvements!")
    emitLine("")
    emitLine("PS C:\\Users\\hengu\\scratch\\round17-work\\", false, false)
    cursorY += 1
    emitLine("repo-bm> echo ORION_R17_TERM_TWO", true, true)
    emitLine("ORION_R17_TERM_TWO", false, true)
    emitLine("PS C:\\Users\\hengu\\scratch\\round17-work\\repo-bm> ", false, false)
    capture.afterWrite()

    expect(published).toHaveLength(1)
    expect(published[0]).toMatchObject({
      command: "echo ORION_R17_TERM_TWO",
      output: "ORION_R17_TERM_TWO\n",
      exitCode: null,
    })
    expect(published[0]?.status).not.toBe("running")
    capture.dispose()
  })

  test("captureTerminalCommands reconstructs ConPTY full-width wrapped PowerShell prompts with isWrapped=false", () => {
    type BufferRow = { text: string; isWrapped: boolean }
    const rows: BufferRow[] = [{ text: "", isWrapped: false }]
    let cursorY = 0
    let cursorX = 0
    const lineFeedListeners: Array<() => void> = []

    const fakeTerm = {
      cols: 48,
      buffer: {
        active: {
          type: "normal" as const,
          get baseY() { return 0 },
          get cursorY() { return cursorY },
          get cursorX() { return cursorX },
          getLine(index: number) {
            const row = rows[index]
            if (!row) return undefined
            return {
              isWrapped: row.isWrapped,
              translateToString(trimRight = false, startColumn = 0, endColumn?: number) {
                const slice = row.text.slice(startColumn, endColumn)
                return trimRight ? slice.trimEnd() : slice
              },
            }
          },
        },
        onBufferChange: () => ({ dispose() {} }),
      },
      registerMarker(cursorYOffset = 0): IMarker {
        const line = Math.max(0, cursorY + cursorYOffset)
        let disposed = false
        return {
          id: line,
          line,
          get isDisposed() { return disposed },
          onDispose: () => ({ dispose() {} }),
          dispose() { disposed = true },
        }
      },
      onLineFeed(listener: () => void) {
        lineFeedListeners.push(listener)
        return { dispose() {} }
      },
      parser: {
        registerOscHandler: () => ({ dispose() {} }),
      },
    } as unknown as Terminal

    const emitConPtyRow = (text: string, lineFeed = true) => {
      rows[cursorY] = { text, isWrapped: false }
      cursorX = text.length
      if (lineFeed) {
        cursorY += 1
        rows[cursorY] = { text: "", isWrapped: false }
        cursorX = 0
        for (const listener of lineFeedListeners) listener()
      }
    }

    let published: readonly TerminalCommandBlock[] = []
    const capture = captureTerminalCommands(fakeTerm, (blocks) => {
      published = blocks
    })

    // Exact Windows ConPTY 48-column hard-wrapped prompt layout from Round 17 verification.
    capture.onInput("echo ORION_R17_TERM_TWO\r")
    emitConPtyRow("PS C:\\Users\\hengu\\.gemini\\antigravity\\brain\\296f", true)
    emitConPtyRow("c3d2-5485-4602-add9-33a648df48a7\\scratch\\round17", true)
    emitConPtyRow("-work\\repo-bm> echo ORION_R17_TERM_TWO", true)
    emitConPtyRow("ORION_R17_TERM_TWO", true)
    emitConPtyRow("PS C:\\Users\\hengu\\.gemini\\antigravity\\brain\\296f", true)
    emitConPtyRow("c3d2-5485-4602-add9-33a648df48a7\\scratch\\round17", true)
    emitConPtyRow("-work\\repo-bm> ", false)
    capture.afterWrite()

    expect(published).toHaveLength(1)
    expect(published[0]).toMatchObject({
      command: "echo ORION_R17_TERM_TWO",
      output: "ORION_R17_TERM_TWO\n",
      exitCode: null,
    })
    expect(published[0]?.status).not.toBe("running")
    capture.dispose()
  })

  test("captureTerminalCommands captures and completes CUP-positioned ConPTY commands even with zero line feeds", () => {
    type BufferRow = { text: string; isWrapped: boolean }
    const rows: BufferRow[] = [{ text: "", isWrapped: false }]
    let cursorY = 0
    let cursorX = 0

    const fakeTerm = {
      cols: 48,
      buffer: {
        active: {
          type: "normal" as const,
          get baseY() { return 0 },
          get cursorY() { return cursorY },
          get cursorX() { return cursorX },
          getLine(index: number) {
            const row = rows[index]
            if (!row) return undefined
            return {
              isWrapped: row.isWrapped,
              translateToString(trimRight = false, startColumn = 0, endColumn?: number) {
                const slice = row.text.slice(startColumn, endColumn)
                return trimRight ? slice.trimEnd() : slice
              },
            }
          },
        },
        onBufferChange: () => ({ dispose() {} }),
      },
      registerMarker(cursorYOffset = 0): IMarker {
        const line = Math.max(0, cursorY + cursorYOffset)
        let disposed = false
        return {
          id: line,
          line,
          get isDisposed() { return disposed },
          onDispose: () => ({ dispose() {} }),
          dispose() { disposed = true },
        }
      },
      onLineFeed: () => ({ dispose() {} }),
      parser: {
        registerOscHandler: () => ({ dispose() {} }),
      },
    } as unknown as Terminal

    let published: readonly TerminalCommandBlock[] = []
    const capture = captureTerminalCommands(fakeTerm, (blocks) => {
      published = blocks
    })

    // Submit before first prompt, then paint every row via CUP without firing onLineFeed.
    capture.onInput("echo ORION_R17_TERM_TWO\r")
    const painted = [
      "PS C:\\Users\\hengu\\.gemini\\antigravity\\brain\\296f",
      "c3d2-5485-4602-add9-33a648df48a7\\scratch\\round17",
      "-work\\repo-bm> echo ORION_R17_TERM_TWO",
      "ORION_R17_TERM_TWO",
      "PS C:\\Users\\hengu\\.gemini\\antigravity\\brain\\296f",
      "c3d2-5485-4602-add9-33a648df48a7\\scratch\\round17",
      "-work\\repo-bm> ",
    ]
    for (let i = 0; i < painted.length; i++) {
      rows[i] = { text: painted[i]!, isWrapped: false }
    }
    cursorY = painted.length - 1
    cursorX = painted[cursorY]!.length
    capture.afterWrite()

    expect(published).toHaveLength(1)
    expect(published[0]).toMatchObject({
      command: "echo ORION_R17_TERM_TWO",
      output: "ORION_R17_TERM_TWO\n",
      exitCode: null,
    })
    expect(published[0]?.status).not.toBe("running")
    capture.dispose()
  })

  test("captureTerminalCommands recovers pre-prompt submission after xterm \\x1b[2J disposes initial marker and emits ConPTY blank-line padding", () => {
    type BufferRow = { text: string; isWrapped: boolean }
    const rows: BufferRow[] = Array.from({ length: 16 }, () => ({ text: "", isWrapped: false }))
    let cursorY = 0
    let cursorX = 0
    const lineFeedListeners: Array<() => void> = []
    const registeredMarkers: Array<{ dispose(): void }> = []

    const fakeTerm = {
      cols: 48,
      buffer: {
        active: {
          type: "normal" as const,
          get baseY() { return 0 },
          get cursorY() { return cursorY },
          get cursorX() { return cursorX },
          getLine(index: number) {
            const row = rows[index]
            if (!row) return undefined
            return {
              isWrapped: row.isWrapped,
              translateToString(trimRight = false, startColumn = 0, endColumn?: number) {
                const slice = row.text.slice(startColumn, endColumn)
                return trimRight ? slice.trimEnd() : slice
              },
            }
          },
        },
        onBufferChange: () => ({ dispose() {} }),
      },
      registerMarker(cursorYOffset = 0): IMarker {
        const line = Math.max(0, cursorY + cursorYOffset)
        let disposed = false
        const marker = {
          id: line,
          get line() { return disposed ? -1 : line },
          get isDisposed() { return disposed },
          onDispose: () => ({ dispose() {} }),
          dispose() { disposed = true },
        }
        registeredMarkers.push(marker)
        return marker
      },
      onLineFeed(listener: () => void) {
        lineFeedListeners.push(listener)
        return { dispose() {} }
      },
      parser: {
        registerOscHandler: () => ({ dispose() {} }),
      },
    } as unknown as Terminal

    const lineFeed = () => {
      cursorY += 1
      cursorX = 0
      for (const listener of lineFeedListeners) listener()
    }

    let published: readonly TerminalCommandBlock[] = []
    const capture = captureTerminalCommands(fakeTerm, (blocks) => {
      published = blocks
    })

    // 1. ConPTY sends invisible setup sequences (`\x1b[?9001h\x1b[?1004h`), then user submits command.
    capture.afterWrite()
    capture.onInput("echo ORION_R17_TERM_TWO\r")

    // 2. ConPTY sends `\x1b[2J` (disposing all existing xterm markers!), 13 blank `\r\n` padding lines, then `\x1b[H`.
    for (const marker of registeredMarkers) marker.dispose()
    for (let i = 0; i < 13; i++) lineFeed()
    cursorY = 0
    cursorX = 0
    capture.afterWrite()

    // 3. PowerShell renders wrapped prompt + echoed command, line-feeds, outputs result, and returns to idle prompt.
    rows[0] = { text: "PS C:\\Users\\hengu\\.gemini\\antigravity\\brain\\296f", isWrapped: false }
    rows[1] = { text: "c3d2-5485-4602-add9-33a648df48a7\\scratch\\round17", isWrapped: true }
    rows[2] = { text: "-work\\repo-bm> echo ORION_R17_TERM_TWO", isWrapped: true }
    cursorY = 2
    cursorX = rows[2]!.text.length
    lineFeed()
    rows[3] = { text: "ORION_R17_TERM_TWO", isWrapped: false }
    cursorY = 3
    cursorX = rows[3]!.text.length
    lineFeed()
    rows[4] = { text: "PS C:\\Users\\hengu\\.gemini\\antigravity\\brain\\296f", isWrapped: false }
    rows[5] = { text: "c3d2-5485-4602-add9-33a648df48a7\\scratch\\round17", isWrapped: true }
    rows[6] = { text: "-work\\repo-bm> ", isWrapped: true }
    cursorY = 6
    cursorX = rows[6]!.text.length
    capture.afterWrite()

    expect(published).toHaveLength(1)
    expect(published[0]).toMatchObject({
      command: "echo ORION_R17_TERM_TWO",
      output: "ORION_R17_TERM_TWO\n",
      exitCode: null,
    })
    expect(published[0]?.status).not.toBe("running")
    capture.dispose()
  })
})

describe("Round 17 coherence: R17-03 per-project network proxy draft isolation", () => {
  test("preserves repo-bm draft across repo-bn round-trip while isolating repo-bn and maintaining exit guard", () => {
    const authority = { revision: 1 }
    let activeDirectory = "C:/work/repo-bm"
    const cache = createProxyDraftCache(
      () => proxyDraftKey(authority, activeDirectory),
      (dirty) => setUnsavedExitGuardState("settings:network-proxy", dirty),
    )

    const bmDraft = {
      llmProvider: false,
      webResearch: false,
      url: "http://r17-bm.invalid:12345",
      username: "",
      password: "",
    }
    cache.write(bmDraft)
    expect(activeUnsavedExitGuardKeys()).toEqual(["settings:network-proxy"])

    // Switch to repo-bn: repo-bn sees no draft, while repo-bm's draft and guard stay alive.
    activeDirectory = "C:/work/repo-bn"
    expect(cache.read()).toBeUndefined()
    expect(cache.size).toBe(1)
    expect(hasUnsavedSettingsDrafts()).toBe(true)

    // Switch back to repo-bm: exact draft restored.
    activeDirectory = "C:/work/repo-bm"
    expect(cache.read()?.draft).toEqual(bmDraft)
    expect(hasUnsavedSettingsDrafts()).toBe(true)

    // Clearing repo-bm removes the last unsaved draft and clears the exit guard.
    cache.clear()
    expect(cache.size).toBe(0)
    expect(hasUnsavedSettingsDrafts()).toBe(false)
  })
})

describe("Round 17 coherence: R17-04 embedded table full-table copy contract", () => {
  test("switches copy label to full original table when filtered or sorted while keeping full export in source order", () => {
    expect(tableArtifactCopyLabel(false, "Copy full original table")).toBeUndefined()
    expect(tableArtifactCopyLabel(true, "Copy full original table")).toBe("Copy full original table")

    const payload = {
      schemaVersion: "1" as const,
      renderer: "table@1" as const,
      title: "metrics.csv",
      columns: [
        { id: "service", label: "service", dataType: "string" as const },
        { id: "region", label: "region", dataType: "string" as const },
        { id: "latency_ms", label: "latency_ms", dataType: "number" as const },
      ],
      rows: [
        { service: "ingest", region: "us-east", latency_ms: 42 },
        { service: "publish", region: "us-west", latency_ms: 18 },
        { service: "score", region: "us-west", latency_ms: 65 },
      ],
    }

    const exports = buildTableArtifactExports({
      payload,
      currentRows: [{ service: "publish", region: "us-west", latency_ms: 18 }],
      currentResultsLabel: "Current results",
    })
    const fullCsv = exports[0]
    expect(fullCsv && "text" in fullCsv ? fullCsv.text : "").toBe(
      '"service","region","latency_ms"\r\n"ingest","us-east","42"\r\n"publish","us-west","18"\r\n"score","us-west","65"',
    )
  })
})

describe("Round 17 coherence: R17-05 Jupyter .ipynb notebook preview and JSON language support", () => {
  test("registers .ipynb as notebook preview and JSON source language", () => {
    expect(textPreviewKind("demo/analysis.ipynb")).toBe("notebook")
    expect(textPreviewKind("artifact.bin", "application/x-ipynb+json")).toBe("notebook")
    expect(editorLanguage("demo/analysis.ipynb")?.name).toBe("JSON")
  })

  test("parses nbformat v4 cells, streams, execute_result, display_data media, and ANSI error tracebacks", () => {
    const raw = JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {
        kernelspec: { display_name: "Python 3", language: "python", name: "python3" },
        language_info: { name: "python", version: "3.12.0" },
      },
      cells: [
        {
          cell_type: "markdown",
          source: ["# Orion Round 17 Notebook Analysis\n", "\n", "Summary body.\n"],
        },
        {
          cell_type: "code",
          execution_count: 1,
          metadata: {},
          source: ["print('ORION_R17_NOTEBOOK_TOTAL=85ms')\n"],
          outputs: [
            {
              output_type: "stream",
              name: "stdout",
              text: ["ORION_R17_NOTEBOOK_TOTAL=85ms\n"],
            },
            {
              output_type: "display_data",
              metadata: {},
              data: {
                "image/png": "iVBORw0KGgo=",
                "text/plain": "<Figure>",
              },
            },
          ],
        },
        {
          cell_type: "code",
          execution_count: 2,
          metadata: {},
          source: ["1 / 0"],
          outputs: [
            {
              output_type: "error",
              ename: "ZeroDivisionError",
              evalue: "division by zero",
              traceback: ["\x1b[31mZeroDivisionError\x1b[0m: division by zero"],
            },
          ],
        },
        {
          cell_type: "raw",
          metadata: {},
          source: "raw note",
        },
      ],
    })

    const payload = parseJupyterNotebook("analysis.ipynb", raw)
    expect(payload.renderer).toBe("notebook@1")
    expect(payload.title).toBe("analysis.ipynb")
    expect(payload.cells).toHaveLength(4)
    expect(payload.cells[0]).toEqual({
      kind: "markdown",
      markdown: "# Orion Round 17 Notebook Analysis\n\nSummary body.\n",
    })
    expect(payload.cells[1]).toMatchObject({
      kind: "code",
      language: "python",
      executionCount: 1,
      source: "print('ORION_R17_NOTEBOOK_TOTAL=85ms')\n",
      outputs: [
        { kind: "text", name: "stdout", text: "ORION_R17_NOTEBOOK_TOTAL=85ms\n" },
        {
          kind: "media",
          source: {
            mime: "image/png",
            url: "data:image/png;base64,iVBORw0KGgo=",
            filename: "cell-2-output-2.png",
          },
        },
      ],
    })
    expect(payload.cells[2]).toMatchObject({
      kind: "code",
      language: "python",
      executionCount: 2,
      outputs: [{ kind: "text", name: "stderr", text: "ZeroDivisionError: division by zero" }],
    })
    expect(payload.cells[3]).toEqual({
      kind: "code",
      language: "plaintext",
      source: "raw note",
      outputs: [],
    })
  })

  test("parses nbformat v3 worksheets and rejects malformed JSON or missing cells", () => {
    const v3 = JSON.stringify({
      nbformat: 3,
      metadata: { name: "legacy" },
      worksheets: [
        {
          cells: [
            { cell_type: "heading", level: 2, source: "Legacy Section" },
            {
              cell_type: "code",
              language: "python",
              prompt_number: 3,
              input: ["x = 42"],
              outputs: [{ output_type: "pyout", text: "42" }],
            },
          ],
        },
      ],
    })

    const parsed = parseJupyterNotebook("legacy.ipynb", v3)
    expect(parsed.cells).toEqual([
      { kind: "markdown", markdown: "## Legacy Section" },
      {
        kind: "code",
        language: "python",
        executionCount: 3,
        source: "x = 42",
        outputs: [{ kind: "text", text: "42" }],
      },
    ])

    expect(() => parseJupyterNotebook("broken.ipynb", "{not-json")).toThrow()
    expect(() => parseJupyterNotebook("missing-cells.ipynb", JSON.stringify({ nbformat: 4 }))).toThrow(
      "Jupyter notebook JSON must contain a cells array.",
    )
  })
})
