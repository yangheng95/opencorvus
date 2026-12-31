import type { IMarker, Terminal } from "@xterm/xterm"
import {
  createCommandBlockTracker,
  extractSubmittedCommandAndPrompt,
  parseOscShellMarker,
  TERMINAL_BLOCK_OUTPUT_LIMIT,
  type TerminalCommandBlock,
} from "../utils/terminal-shell-integration"

// Startup banners (PowerShell, cmd.exe, MOTD) print several lines before the
// first prompt; bound pre-output deferral so promptless shells still capture.
const MAX_PRE_OUTPUT_BANNER_ROW = 12

/**
 * Reconcile a snippet/menu command's echoed input line across multi-chunk or
 * wrapped PowerShell / PSReadLine repaints before emitting visible output.
 */
export function reconcileSubmittedCommandEcho(
  command: string,
  buffered: string,
  options: { flush?: boolean } = {},
):
  | { status: "waiting" }
  | { status: "matched"; remainder: string }
  | { status: "unmatched"; text: string } {
  const normalizedCommand = command.trim()
  if (!normalizedCommand) return { status: "unmatched", text: buffered }
  const normalizedBuffer = buffered.replaceAll("\r\n", "\n").replaceAll("\r", "\n")
  const newlineIndex = normalizedBuffer.indexOf("\n")
  if (newlineIndex < 0) {
    if (!options.flush) {
      const trimmedBuf = normalizedBuffer.trim()
      if (
        !trimmedBuf ||
        normalizedCommand.startsWith(trimmedBuf) ||
        normalizedBuffer.length <= normalizedCommand.length + 160
      ) {
        return { status: "waiting" }
      }
    }
    const trimmedBuf = normalizedBuffer.trim()
    if (trimmedBuf === normalizedCommand || trimmedBuf.endsWith(normalizedCommand)) {
      return { status: "matched", remainder: "" }
    }
    return { status: "unmatched", text: buffered }
  }
  const firstLine = normalizedBuffer.slice(0, newlineIndex).trim()
  const remainder = normalizedBuffer.slice(newlineIndex + 1)
  if (firstLine === normalizedCommand || firstLine.endsWith(normalizedCommand)) {
    return { status: "matched", remainder }
  }
  // PSReadLine can repaint an earlier history line and overwrite its tail with
  // the submitted command before committing the newline.
  const tailLength = Math.min(normalizedCommand.length, 16)
  if (tailLength >= 10 && firstLine.endsWith(normalizedCommand.slice(-tailLength))) {
    return { status: "matched", remainder }
  }
  return { status: "unmatched", text: buffered }
}

// Use xterm's parser order, including when a single write contains C, output and D.
// Read echoed buffer cells only. The PTY stream does not advertise echo mode.
export function captureTerminalCommands(term: Terminal, publish: (blocks: readonly TerminalCommandBlock[]) => void) {
  const tracker = createCommandBlockTracker()
  let input: {
    marker: IMarker
    column: number
    prompt: string
    preOutput: boolean
    typedLeadingRedirect: boolean
  } | undefined
  let submitted = false
  let hasRenderedOutput = false
  let pendingMenuEcho: { command: string; startMarker: IMarker; buffered: string } | undefined
  let output: { marker: IMarker; column: number } | undefined
  let executing = false
  const sync = () => publish(tracker.listBlocks())
  const normal = () => term.buffer.active.type === "normal"

  function resetInput() {
    input?.marker.dispose()
    input = undefined
    submitted = false
  }

  function clearPendingMenuEcho() {
    pendingMenuEcho?.startMarker.dispose()
    pendingMenuEcho = undefined
  }

  function isContinuedRow(row: number): boolean {
    if (row <= 0) return false
    const buffer = term.buffer.active
    const line = buffer.getLine(row)
    if (!line) return false
    if (line.isWrapped) return true
    // Windows ConPTY renders wrapped lines via explicit cursor positioning
    // rather than auto-wrap, leaving `isWrapped === false` even when the
    // previous row fills the full viewport width.
    const previous = buffer.getLine(row - 1)
    if (!previous || term.cols <= 0) return false
    const prevText = previous.translateToString(true)
    const currText = line.translateToString(true)
    if (!currText) return false
    if (prevText.length >= term.cols) return true
    return prevText.length === term.cols - 1 && prevText.endsWith(">")
  }

  function currentPrompt() {
    const buffer = term.buffer.active
    const end = buffer.baseY + buffer.cursorY
    let text = buffer.getLine(end)?.translateToString(false, 0, buffer.cursorX) ?? ""
    for (let row = end; row > 0 && isContinuedRow(row); row--) {
      text = buffer.getLine(row - 1)!.translateToString(false) + text
    }
    return text.trim() ? text : ""
  }

  function bufferHasVisibleText(): boolean {
    const buffer = term.buffer.active
    const end = buffer.baseY + buffer.cursorY
    const start = Math.max(0, end - 30)
    for (let row = end; row >= start; row--) {
      if (buffer.getLine(row)?.translateToString(true)) return true
    }
    return false
  }

  function beginInput(initialData = "") {
    resetInput()
    const prompt = currentPrompt()
    if (initialData && tracker.inputTarget(prompt) === "process") return
    const marker = term.registerMarker()
    if (marker) {
      input = {
        marker,
        column: term.buffer.active.cursorX,
        prompt,
        preOutput: !prompt && !hasRenderedOutput,
        typedLeadingRedirect: initialData.trimStart().startsWith(">"),
      }
    }
  }

  function readLogicalLineForSubmission(startRow: number, endRow: number, markerLine: number, markerCol: number): string {
    const buffer = term.buffer.active
    let logicalStart = startRow
    while (logicalStart > 0 && isContinuedRow(logicalStart)) {
      logicalStart -= 1
    }
    // Always read from column 0 of the logical line when a prompt was observed
    // (or wrapped before the marker) so terminal resize/font-size reflow never
    // leaves a trailing prompt delimiter inside the extracted command slice.
    let fullLine = ""
    for (let i = logicalStart; i <= endRow; i++) {
      const line = buffer.getLine(i)
      if (!line) break
      fullLine += line.translateToString(i === endRow, 0)
    }
    if (input?.prompt) {
      const extracted = extractSubmittedCommandAndPrompt(fullLine, input.prompt, {
        stripReflowPromptTail: !input.typedLeadingRedirect,
      })
      if (extracted.command !== fullLine.trim() || logicalStart < markerLine || markerCol === 0) {
        return fullLine
      }
    }
    const fromCol = startRow === markerLine ? markerCol : 0
    let text = ""
    for (let i = startRow; i <= endRow; i++) {
      const line = buffer.getLine(i)
      if (!line) break
      text += line.translateToString(i === endRow, i === startRow ? fromCol : 0)
    }
    return text
  }

  function markOutput() {
    output?.marker.dispose()
    output = { marker: term.registerMarker(), column: term.buffer.active.cursorX }
  }

  function markOutputAt(row: number, column: number) {
    output?.marker.dispose()
    const buffer = term.buffer.active
    const currentRow = buffer.baseY + buffer.cursorY
    output = { marker: term.registerMarker(row - currentRow), column }
  }

  function captureSubmittedAfterWrite() {
    if (!normal() || !submitted || !input) return
    if (input.marker.isDisposed && input.prompt) return
    const buffer = term.buffer.active
    const cursorRow = buffer.baseY + buffer.cursorY
    const markerLine = input.marker.isDisposed ? 0 : input.marker.line
    const markerCol = input.marker.isDisposed ? 0 : input.column
    if (cursorRow <= markerLine) return
    // ConPTY frequently advances rows via cursor positioning (CUP) without
    // emitting line feeds, so onLineFeed may never fire for a submitted line.
    let row = markerLine
    while (row < cursorRow) {
      let endRow = row
      while (endRow + 1 <= cursorRow && isContinuedRow(endRow + 1)) {
        endRow += 1
      }
      if (endRow >= cursorRow) return
      const text = readLogicalLineForSubmission(row, endRow, markerLine, markerCol)
      const trimmed = text.trim()
      // Windows ConPTY initializes fresh viewports with `\x1b[2J\x1b[H` plus
      // `rows - 1` blank `\r\n` feeds before `\x1b[H` and the first prompt.
      // Skip empty padding lines without retiring the pending pre-prompt input.
      if (!input.prompt && !trimmed) {
        row = endRow + 1
        continue
      }
      const extracted = extractSubmittedCommandAndPrompt(text, input.prompt, {
        stripReflowPromptTail: !input.typedLeadingRedirect,
      })
      if (input.preOutput && !extracted.prompt && endRow < MAX_PRE_OUTPUT_BANNER_ROW) {
        row = endRow + 1
        continue
      }
      if (trimmed && !/^[*•●]+$/.test(trimmed)) {
        tracker.recordSubmittedCommand(extracted.command, Date.now(), extracted.prompt, extracted.identified)
      }
      resetInput()
      markOutputAt(endRow + 1, 0)
      return
    }
  }

  function captureEcho(end: number) {
    // Windows ConPTY emits `\x1b[2J` (Erase in Display) during initial boot,
    // which disposes markers registered before the first prompt painted.
    // Recover pre-prompt submissions from row 0 instead of dropping them.
    const canRecoverPrePrompt = Boolean(input && !input.prompt && input.marker.isDisposed)
    const markerLine = !input ? 0 : canRecoverPrePrompt ? 0 : input.marker.line
    const markerCol = !input ? 0 : canRecoverPrePrompt ? 0 : input.column
    if (input && (!input.marker.isDisposed || canRecoverPrePrompt) && end >= markerLine) {
      const buffer = term.buffer.active
      // Walk back across soft-wrapped and ConPTY full-width wrapped rows from
      // `end` so a pre-prompt marker still captures the complete prompt+command
      // logical line ending at `end`.
      let logicalStart = end
      while (logicalStart > markerLine && isContinuedRow(logicalStart)) {
        logicalStart -= 1
      }
      const fromRow = logicalStart > markerLine ? logicalStart : markerLine
      const text = readLogicalLineForSubmission(fromRow, end, markerLine, markerCol)
      const trimmed = text.trim()
      // Windows ConPTY initializes fresh viewports with `\x1b[2J\x1b[H` plus
      // `rows - 1` blank `\r\n` feeds before `\x1b[H` and the first prompt.
      // Never consume a pre-prompt submission on empty padding lines.
      if (!input.prompt && !trimmed) {
        return
      }
      const extracted = extractSubmittedCommandAndPrompt(text, input.prompt, {
        stripReflowPromptTail: !input.typedLeadingRedirect,
      })
      const partialWrappedPrompt =
        !input.prompt &&
        !extracted.prompt &&
        term.cols > 0 &&
        (buffer.getLine(end)?.translateToString(true).length ?? 0) >= term.cols &&
        /^(?:PS\s|[A-Za-z]:\\)/.test(trimmed) &&
        !trimmed.includes(">")
      // When typing began before any shell output arrived (or while a ConPTY
      // wrapped prompt is still painting its prefix rows), keep `input` alive
      // until the complete prompted command line finishes echoing.
      if (partialWrappedPrompt || (input.preOutput && !extracted.prompt && end < MAX_PRE_OUTPUT_BANNER_ROW)) {
        return
      }
      if (trimmed && !/^[*•●]+$/.test(trimmed)) {
        tracker.recordSubmittedCommand(extracted.command, Date.now(), extracted.prompt, extracted.identified)
      }
    }
    resetInput()
    markOutput()
  }

  function flushPendingMenuEcho() {
    if (!pendingMenuEcho) return
    const pending = pendingMenuEcho
    clearPendingMenuEcho()
    const reconciled = reconcileSubmittedCommandEcho(pending.command, pending.buffered, { flush: true })
    if (reconciled.status === "matched") {
      if (reconciled.remainder) tracker.appendOutput(reconciled.remainder)
    } else if (reconciled.status === "unmatched" && reconciled.text) {
      tracker.appendOutput(reconciled.text)
    }
  }

  // ConPTY may advance with cursor positioning instead of line feeds. Read the
  // parsed range since the last write, including soft wraps, ConPTY full-width
  // wraps, and partial lines.
  function appendVisibleOutput() {
    if (!normal() || input || !output || tracker.latestBlock()?.status !== "running") return
    const buffer = term.buffer.active
    const end = buffer.baseY + buffer.cursorY
    if (pendingMenuEcho) {
      let start = pendingMenuEcho.startMarker.isDisposed ? 0 : pendingMenuEcho.startMarker.line
      if (start === end) return
      while (start > 0 && isContinuedRow(start)) {
        start -= 1
      }
      let snapshot = ""
      for (let row = end; row >= start && snapshot.length < TERMINAL_BLOCK_OUTPUT_LIMIT; row--) {
        const line = buffer.getLine(row)
        if (!line) break
        const through = row === end ? buffer.cursorX : undefined
        const wrapped = row < end && isContinuedRow(row + 1)
        snapshot = line.translateToString(row < end && !wrapped, 0, through) + (row < end && !wrapped ? "\n" : "") + snapshot
      }
      pendingMenuEcho.buffered = snapshot
      const reconciled = reconcileSubmittedCommandEcho(pendingMenuEcho.command, snapshot)
      if (reconciled.status === "waiting") return
      clearPendingMenuEcho()
      markOutput()
      if (reconciled.status === "matched") {
        if (reconciled.remainder) tracker.appendOutput(reconciled.remainder)
      } else if (reconciled.text) {
        tracker.appendOutput(reconciled.text)
      }
      return
    }
    const start = output.marker.isDisposed ? 0 : output.marker.line
    if (start === end && buffer.cursorX <= output.column) return
    let text = ""
    for (let row = end; row >= start && text.length < TERMINAL_BLOCK_OUTPUT_LIMIT; row--) {
      const line = buffer.getLine(row)
      if (!line) break
      const from = row === start && !output.marker.isDisposed ? output.column : 0
      const through = row === end ? buffer.cursorX : undefined
      const wrapped = row < end && isContinuedRow(row + 1)
      text = line.translateToString(row < end && !wrapped, from, through) + (row < end && !wrapped ? "\n" : "") + text
    }
    tracker.appendOutput(text)
    markOutput()
  }

  const lineFeed = term.onLineFeed(() => {
    if (normal() && submitted) captureEcho(term.buffer.active.baseY + term.buffer.active.cursorY - 1)
  })
  const bufferChange = term.buffer.onBufferChange(resetInput)
  const handlers = ([133, 633] as const).map(number => term.parser.registerOscHandler(number, data => {
    const marker = parseOscShellMarker(number, data)
    if (!marker || !normal()) return false
    if (marker.kind === "finish" || marker.kind === "prompt") {
      appendVisibleOutput()
      flushPendingMenuEcho()
      output?.marker.dispose()
      output = undefined
      executing = false
      resetInput()
    } else if (marker.kind === "input") {
      beginInput()
    } else if (marker.kind === "command") {
      resetInput()
    } else if (marker.kind === "execute") {
      if (input) captureEcho(term.buffer.active.baseY + term.buffer.active.cursorY)
      resetInput()
      executing = true
      clearPendingMenuEcho()
      markOutput()
    }
    tracker.handleOscMarker(marker)
    return true
  }))

  function clear() {
    resetInput()
    output?.marker.dispose()
    output = undefined
    hasRenderedOutput = false
    clearPendingMenuEcho()
    executing = false
    tracker.clear()
    sync()
  }

  return {
    onInput(data: string) {
      if (!normal() || executing || data === "\x03" || data === "\x15") {
        resetInput()
        return
      }
      if (!input && (/^[^\x00-\x1f\x7f]/.test(data) || /^\x1b\[(?:[AB]|200~)/.test(data))) beginInput(data)
      if (input && data.includes("\r")) submitted = true
    },
    onCommand(command: string) {
      if (!normal()) return
      resetInput()
      clearPendingMenuEcho()
      const trimmed = command.trim()
      pendingMenuEcho = trimmed ? { command: trimmed, startMarker: term.registerMarker(), buffered: "" } : undefined
      markOutput()
      tracker.recordSubmittedCommand(command, Date.now(), currentPrompt(), true)
      sync()
    },
    afterWrite() {
      if (!hasRenderedOutput && bufferHasVisibleText()) hasRenderedOutput = true
      captureSubmittedAfterWrite()
      appendVisibleOutput()
      sync()
    },
    finish() {
      appendVisibleOutput()
      flushPendingMenuEcho()
      tracker.handleOscMarker({ kind: "finish", exitCode: null })
      sync()
    },
    clear,
    dispose() {
      resetInput()
      clearPendingMenuEcho()
      output?.marker.dispose()
      lineFeed.dispose()
      bufferChange.dispose()
      for (const handler of handlers) handler.dispose()
    },
  }
}
