import stripAnsi from "strip-ansi"

export const TERMINAL_BLOCK_OUTPUT_LIMIT = 8_000

export interface TerminalCommandBlock {
  id: string
  command: string
  output: string
  startedAt: number
  finishedAt?: number
  exitCode?: number | null
  status: "running" | "success" | "error"
  source: "osc" | "submitted"
}

export type OscShellMarker =
  | { kind: "prompt" }
  | { kind: "input" }
  | { kind: "execute" }
  | { kind: "finish"; exitCode: number | null }
  | { kind: "command"; command: string }

export function parseOscShellMarker(oscNumber: 133 | 633, data: string): OscShellMarker | null {
  const [code, value] = data.split(";", 2)
  switch (code) {
    case "A": return { kind: "prompt" }
    case "B": return { kind: "input" }
    case "C": return { kind: "execute" }
    case "D": {
      const exitCode = /^-?\d+$/.test(value) ? Number(value) : null
      return { kind: "finish", exitCode: Number.isSafeInteger(exitCode) ? exitCode : null }
    }
    case "E": {
      if (oscNumber !== 633 || value === undefined) return null
      // Decode once. A quoted backslash before literal 'x3b' must stay literal.
      const command = value.replace(/\\\\|\\x([0-9a-f]{2})/gi, (_, hex) =>
        hex ? String.fromCharCode(parseInt(hex, 16)) : "\\")
      return { kind: "command", command }
    }
    default: return null
  }
}

export function createCommandBlockTracker(options: { maxBlocks?: number; maxOutputChars?: number } = {}) {
  const maxBlocks = Math.max(1, options.maxBlocks ?? 20)
  const maxOutputChars = Math.max(1, options.maxOutputChars ?? TERMINAL_BLOCK_OUTPUT_LIMIT)
  let blocks: readonly TerminalCommandBlock[] = []
  let nextID = 0
  let pendingCommand = ""
  let submittedPrompt = ""

  function active() {
    return blocks[0]?.status === "running" ? blocks[0] : undefined
  }

  function update(block: TerminalCommandBlock) {
    blocks = [block, ...blocks.slice(1)]
  }

  function finish(exitCode: number | null, now: number) {
    const block = active()
    if (block) update({ ...block, exitCode, status: exitCode === 0 ? "success" : "error", finishedAt: now })
    pendingCommand = ""
    submittedPrompt = ""
  }

  function start(command: string, source: TerminalCommandBlock["source"], now: number) {
    if (!command.trim()) return
    finish(null, now)
    blocks = [
      { id: String(++nextID), command: command.trim(), output: "", startedAt: now, status: "running", source },
      ...blocks.slice(0, maxBlocks - 1),
    ]
  }

  return {
    recordSubmittedCommand(command: string, now = Date.now(), prompt = "") {
      if (!command.trim()) return
      start(command, "submitted", now)
      submittedPrompt = prompt
    },
    handleOscMarker(marker: OscShellMarker | null, now = Date.now()) {
      if (!marker) return
      switch (marker.kind) {
        case "prompt": return finish(null, now)
        case "input": pendingCommand = ""; return
        case "command": pendingCommand = marker.command.trim(); return
        case "execute": {
          const block = active()
          if (block?.source === "submitted") {
            // Replace the provisional echo at the actual execution boundary.
            update({ ...block, command: pendingCommand || block.command, output: "", source: "osc", startedAt: now })
          } else {
            start(pendingCommand, "osc", now)
          }
          pendingCommand = ""
          return
        }
        case "finish": return finish(marker.exitCode, now)
      }
    },
    appendOutput(chunk: string, now = Date.now()) {
      const block = active()
      if (!block || !chunk) return
      const cleaned = stripAnsi(chunk).replace(/\r\n?/g, "\n")
      const text = block.output + cleaned
      // An exact return of the observed prompt can close a submitted line.
      // Only the shell's D marker supplies an exit code.
      if (block.source === "submitted" && submittedPrompt &&
        (text === submittedPrompt || text.endsWith("\n" + submittedPrompt))) {
        update({ ...block, output: text.slice(0, -submittedPrompt.length).slice(-maxOutputChars) })
        finish(null, now)
      } else {
        update({ ...block, output: text.slice(-maxOutputChars) })
      }
    },
    latestBlock(): TerminalCommandBlock | undefined { return blocks[0] },
    listBlocks() { return blocks },
    clear() {
      blocks = []
      pendingCommand = ""
      submittedPrompt = ""
    },
  }
}
