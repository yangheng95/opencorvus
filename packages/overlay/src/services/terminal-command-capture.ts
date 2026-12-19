import type { IMarker, Terminal } from "@xterm/xterm"
import {
  createCommandBlockTracker, parseOscShellMarker, TERMINAL_BLOCK_OUTPUT_LIMIT, type TerminalCommandBlock,
} from "../utils/terminal-shell-integration"

// Use xterm's parser order, including when a single write contains C, output and D.
// Read echoed buffer cells only. The PTY stream does not advertise echo mode.
export function captureTerminalCommands(term: Terminal, publish: (blocks: readonly TerminalCommandBlock[]) => void) {
  const tracker = createCommandBlockTracker()
  let input: { marker: IMarker; column: number; prompt: string } | undefined
  let submitted = false
  let menuEcho = ""
  let output: { marker: IMarker; column: number } | undefined
  let executing = false
  const sync = () => publish(tracker.listBlocks())
  const normal = () => term.buffer.active.type === "normal"

  function resetInput() {
    input?.marker.dispose()
    input = undefined
    submitted = false
  }

  function currentPrompt() {
    const buffer = term.buffer.active
    const end = buffer.baseY + buffer.cursorY
    let text = buffer.getLine(end)?.translateToString(false, 0, buffer.cursorX) ?? ""
    for (let row = end; row > 0 && buffer.getLine(row)?.isWrapped; row--) {
      text = buffer.getLine(row - 1)!.translateToString(false) + text
    }
    return text.trim() ? text : ""
  }

  function beginInput() {
    resetInput()
    const marker = term.registerMarker()
    if (marker) input = { marker, column: term.buffer.active.cursorX, prompt: currentPrompt() }
  }

  function markOutput() {
    output?.marker.dispose()
    output = { marker: term.registerMarker(), column: term.buffer.active.cursorX }
  }

  function captureEcho(end: number) {
    if (input && !input.marker.isDisposed && end >= input.marker.line) {
      const buffer = term.buffer.active
      let text = ""
      for (let row = input.marker.line; row <= end; row++) {
        const line = buffer.getLine(row)
        if (!line || (row > input.marker.line && !line.isWrapped)) break
        text += line.translateToString(row === end, row === input.marker.line ? input.column : 0)
      }
      if (text.trim() && !/^[*•●]+$/.test(text.trim())) tracker.recordSubmittedCommand(text, Date.now(), input.prompt)
    }
    resetInput()
    markOutput()
  }

  // ConPTY may advance with cursor positioning instead of line feeds. Read the
  // parsed range since the last write, including soft wraps and partial lines.
  function appendVisibleOutput() {
    if (!normal() || input || !output || tracker.latestBlock()?.status !== "running") return
    const buffer = term.buffer.active
    const end = buffer.baseY + buffer.cursorY
    const start = output.marker.isDisposed ? 0 : output.marker.line
    if (start === end && (menuEcho || buffer.cursorX <= output.column)) return
    let text = ""
    for (let row = end; row >= start && text.length < TERMINAL_BLOCK_OUTPUT_LIMIT; row--) {
      const line = buffer.getLine(row)
      if (!line) break
      const from = row === start && !output.marker.isDisposed ? output.column : 0
      const through = row === end ? buffer.cursorX : undefined
      const wrapped = row < end && buffer.getLine(row + 1)?.isWrapped
      text = line.translateToString(row < end && !wrapped, from, through) + (row < end && !wrapped ? "\n" : "") + text
    }
    if (menuEcho && text.startsWith(menuEcho + "\n")) {
      text = text.slice(menuEcho.length + 1)
    }
    menuEcho = ""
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
      menuEcho = ""
      markOutput()
    }
    tracker.handleOscMarker(marker)
    return true
  }))

  function clear() {
    resetInput()
    output?.marker.dispose()
    output = undefined
    menuEcho = ""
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
      if (!input && (/^[^\x00-\x1f\x7f]/.test(data) || /^\x1b\[(?:[AB]|200~)/.test(data))) beginInput()
      if (input && data.includes("\r")) submitted = true
    },
    onCommand(command: string) {
      if (!normal()) return
      resetInput()
      menuEcho = command.trim()
      markOutput()
      tracker.recordSubmittedCommand(command, Date.now(), currentPrompt())
      sync()
    },
    afterWrite() {
      appendVisibleOutput()
      sync()
    },
    finish() {
      appendVisibleOutput()
      tracker.handleOscMarker({ kind: "finish", exitCode: null })
      sync()
    },
    clear,
    dispose() {
      resetInput()
      output?.marker.dispose()
      lineFeed.dispose()
      bufferChange.dispose()
      for (const handler of handlers) handler.dispose()
    },
  }
}
