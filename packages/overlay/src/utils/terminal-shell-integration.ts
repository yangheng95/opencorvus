import stripAnsi from "strip-ansi"

export const TERMINAL_BLOCK_OUTPUT_LIMIT = 8_000

export interface TerminalCommandBlock {
  id: string
  command: string
  commandIdentified?: boolean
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

function looksLikeUnstrippedPromptPrefix(text: string): boolean {
  return (
    /^PS\s+(?:[A-Za-z]:\\|\/)/i.test(text) ||
    /^[A-Za-z]:\\[^\s]*[\\/]/i.test(text) ||
    /^[^\s@\r\n]+@[^\s:\r\n]+:/.test(text)
  )
}

export function extractSubmittedCommandAndPrompt(
  rawCommand: string,
  observedPrompt = "",
  options: { stripReflowPromptTail?: boolean } = {},
): { command: string; prompt: string; identified: boolean } {
  const stripPromptTail = (candidate: string, promptText: string): string => {
    const trimmed = candidate.trim()
    if (!options.stripReflowPromptTail || !promptText.trimEnd().endsWith(">")) return trimmed
    const dup = /^>\s+(.+)$/.exec(trimmed)
    return dup ? dup[1]!.trim() : trimmed
  }
  const normalized = rawCommand.replace(/^\s+/, "")
  // Strip leading interactive shell prompts captured from the full logical row
  // (including when typing starts before the first prompt or after ConPTY reflow).
  const promptPatterns = [
    /^(PS [^>\r\n]+>+\s+)(.+)$/,
    /^([A-Za-z]:\\[^>\r\n]*>\s*)(.+)$/,
    /^([^\s@\r\n]+@[^\s:\r\n]+:[^$#%\r\n]*[$#%]\s+)(.+)$/,
  ]
  if (observedPrompt) {
    if (rawCommand.startsWith(observedPrompt)) {
      return {
        command: stripPromptTail(rawCommand.slice(observedPrompt.length), observedPrompt),
        prompt: observedPrompt,
        identified: true,
      }
    }
    const trimmedPrompt = observedPrompt.trim()
    if (trimmedPrompt && normalized.startsWith(trimmedPrompt)) {
      return {
        command: stripPromptTail(normalized.slice(trimmedPrompt.length), observedPrompt),
        prompt: observedPrompt,
        identified: true,
      }
    }
    for (const pattern of promptPatterns) {
      const match = pattern.exec(normalized)
      if (match) {
        return { command: stripPromptTail(match[2]!, match[1]!), prompt: match[1]!, identified: true }
      }
    }
    const fallback = stripPromptTail(rawCommand, observedPrompt)
    return {
      command: fallback,
      prompt: observedPrompt,
      identified: !looksLikeUnstrippedPromptPrefix(fallback),
    }
  }
  for (const pattern of promptPatterns) {
    const match = pattern.exec(normalized)
    if (match) {
      return { command: stripPromptTail(match[2]!, match[1]!), prompt: match[1]!, identified: true }
    }
  }
  const trimmed = rawCommand.trim()
  return { command: trimmed, prompt: "", identified: !looksLikeUnstrippedPromptPrefix(trimmed) }
}

function isStandalonePathPrompt(line: string): boolean {
  return (
    /^PS (?:[A-Za-z]:\\|\/)[^>\r\n]*>+\s*$/.test(line) ||
    /^[A-Za-z]:\\[^>\r\n]*>\s*$/.test(line)
  )
}

function matchedSubmittedPromptLength(text: string, submittedPrompt: string): number {
  const lastLine = text.slice(text.lastIndexOf("\n") + 1)
  if (!lastLine) return 0
  if (!submittedPrompt) {
    return isStandalonePathPrompt(lastLine) ? lastLine.length : 0
  }
  if (text === submittedPrompt || text.endsWith("\n" + submittedPrompt)) return submittedPrompt.length
  // PowerShell prompt (e.g. "PS C:\\repo> " -> "PS C:\\repo\\src> " after `cd src`).
  if (/^PS [^>\r\n]+>+\s*$/.test(submittedPrompt) && /^PS [^>\r\n]+>+\s*$/.test(lastLine)) {
    return lastLine.length
  }
  // Windows cmd.exe prompt (e.g. "C:\\repo>" -> "C:\\repo\\src>").
  if (/^[A-Za-z]:\\[^>\r\n]*>\s*$/.test(submittedPrompt) && /^[A-Za-z]:\\[^>\r\n]*>\s*$/.test(lastLine)) {
    return lastLine.length
  }
  // Standard POSIX prompt carrying a stable prefix before cwd and a trailing sigil (e.g. "user@host:~/dir$ ").
  const posix = /^([^\r\n:]+:)[^\r\n]*([$#%]\s*)$/.exec(submittedPrompt)
  if (posix && lastLine.startsWith(posix[1]!) && lastLine.endsWith(posix[2]!)) {
    return lastLine.length
  }
  return 0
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

  function start(command: string, source: TerminalCommandBlock["source"], now: number, commandIdentified = true) {
    if (!command.trim()) return
    finish(null, now)
    blocks = [
      { id: String(++nextID), command: command.trim(), commandIdentified, output: "", startedAt: now, status: "running", source },
      ...blocks.slice(0, maxBlocks - 1),
    ]
  }

  return {
    inputTarget(prompt: string): "shell" | "process" {
      const block = active()
      if (!block) return "shell"
      // A program can ask for input before the shell returns. Its reply
      // belongs to the same command, even on shells without OSC markers.
      return block.source === "submitted" && matchedSubmittedPromptLength(prompt, submittedPrompt) > 0
        ? "shell"
        : "process"
    },
    recordSubmittedCommand(command: string, now = Date.now(), prompt = "", identified?: boolean) {
      const extracted = extractSubmittedCommandAndPrompt(command, prompt)
      if (!extracted.command) return
      start(extracted.command, "submitted", now, identified ?? extracted.identified)
      submittedPrompt = extracted.prompt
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
            update({
              ...block,
              command: pendingCommand || block.command,
              commandIdentified: Boolean(pendingCommand) || block.commandIdentified !== false,
              output: "",
              source: "osc",
              startedAt: now,
            })
          } else {
            start(pendingCommand, "osc", now, true)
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
      // A return of the observed shell prompt (including a changed directory
      // prompt of the same shell family after `cd`) closes a submitted line.
      // Only the shell's D marker supplies an exit code.
      const matchedPromptLength =
        block.source === "submitted" ? matchedSubmittedPromptLength(text, submittedPrompt) : 0
      if (matchedPromptLength > 0) {
        update({ ...block, output: text.slice(0, -matchedPromptLength).slice(-maxOutputChars) })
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
