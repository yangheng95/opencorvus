import path from "path"

import { Filesystem } from "@/util/filesystem"
import { Truncate } from "./truncation"
import { resolveThroughExistingAncestor } from "./external-directory"
import { forbiddenShellEnvironmentKeys } from "@/shell/environment"
import { shellResultOutput } from "@opencorvus-ai/util/shell-result"
import { toolOutputRecoveryHint } from "@/session/tool-output-authority"

const DYNAMIC_PATH_PATTERN = /[*?[\]{}$`~]/

export function foregroundLifecycleHint(timeout: number) {
  return [
    `foreground command lifecycle: this non-background command has completed or stopped; OpenCorvus disposed its process tree before returning this tool result`,
    `foreground command timeout for this call: ${timeout} ms`,
    `child/background processes started inside this foreground command, including servers started with shell '&', do not survive for later screenshot/browser tools`,
    `for dev/preview/serve servers that must survive later tools, run the command with bash parameter background: true instead of shell '&'`,
  ]
}

export function canAppendForegroundLifecycleHint(output: string) {
  if (output.length >= Truncate.MAX_BYTES) return false
  if (output.length === 0) return true
  let lineCount = 1
  for (let i = 0; i < output.length; i++) {
    if (output.charCodeAt(i) === 10) {
      lineCount += 1
      if (lineCount >= Truncate.MAX_LINES) return false
    }
  }
  return true
}

function logicalStreamLineCount(text: string): number {
  if (!text) return 0
  let lines = 1
  const end = text.endsWith("\n") ? text.length - 1 : text.length
  for (let i = 0; i < end; i++) {
    if (text.charCodeAt(i) === 10) lines += 1
  }
  return lines
}

function trimStreamTailToBudget(
  text: string,
  maxLines: number,
  maxBytes: number,
): { text: string; keptLines: number; totalLines: number } {
  if (!text) return { text: "", keptLines: 0, totalLines: 0 }
  const trailingNewline = text.endsWith("\n")
  const body = trailingNewline ? text.slice(0, -1) : text
  const lines = body.split("\n")
  const totalLines = lines.length
  const jsonBytes = (value: string) => Buffer.byteLength(JSON.stringify(value), "utf8")
  if (totalLines <= maxLines && jsonBytes(text) <= maxBytes) {
    return { text, keptLines: totalLines, totalLines }
  }
  const kept: string[] = []
  let usedBytes = trailingNewline ? 2 : 0
  const lineBudget = Math.max(1, maxLines)
  for (let i = lines.length - 1; i >= 0 && kept.length < lineBudget; i--) {
    const line = lines[i]!
    const sep = kept.length > 0 ? 2 : 0
    const encoded = jsonBytes(line) - 2
    if (usedBytes + sep + encoded + 2 <= maxBytes) {
      kept.push(line)
      usedBytes += sep + encoded
      continue
    }
    if (kept.length === 0) {
      const room = Math.max(0, maxBytes - usedBytes - 2)
      if (room > 0) {
        let slice = line.slice(-Math.min(line.length, room))
        while (slice.length > 0 && jsonBytes(slice) - 2 + usedBytes + 2 > maxBytes) {
          slice = slice.slice(Math.max(1, Math.floor(slice.length / 4)))
        }
        if (slice) kept.push(slice)
      }
    }
    break
  }
  kept.reverse()
  const joined = kept.join("\n") + (trailingNewline && kept.length > 0 ? "\n" : "")
  return { text: joined, keptLines: kept.length, totalLines }
}

/**
 * Formats a shell tool result preserving the canonical `{ stdout, stderr }` JSON +
 * `<bash_metadata>` receipt while enforcing `Truncate.MAX_LINES` against real
 * logical stdout/stderr lines and emitting valid line-aligned JSON on truncation.
 */
export function prepareShellToolOutput(input: {
  stdout: string
  stderr: string
  exitCode: number | null
  details?: readonly string[]
  earlierDroppedBytes?: number
}): {
  output: string
  logicalLines: number
  summarize: (outputPath?: string) => string
} {
  const body =
    input.stdout || input.stderr ? JSON.stringify({ stdout: input.stdout, stderr: input.stderr }, null, 2) : ""
  const output = shellResultOutput(body, input.exitCode, input.details)
  const stdoutLines = logicalStreamLineCount(input.stdout)
  const stderrLines = logicalStreamLineCount(input.stderr)
  const logicalLines = stdoutLines + stderrLines
  const totalBytes = Buffer.byteLength(output, "utf8")
  const metadataTail = shellResultOutput("", input.exitCode, input.details)
  return {
    output,
    logicalLines,
    summarize: (outputPath?: string) => {
      const hint = outputPath
        ? toolOutputRecoveryHint(outputPath, { earlierDroppedBytes: input.earlierDroppedBytes })
        : "Active execution surface cannot read a saved copy — narrow your command or filter output if you need the omitted earlier lines."
      const envelopeOverhead = Buffer.byteLength(metadataTail, "utf8") + Buffer.byteLength(hint, "utf8") + 192
      const availableBytes = Math.max(2048, Truncate.MAX_BYTES - envelopeOverhead)
      const stderrBudgetBytes = input.stderr
        ? Math.min(
            Math.floor(availableBytes * 0.35),
            Math.max(1024, Buffer.byteLength(JSON.stringify(input.stderr), "utf8")),
          )
        : 0
      const stdoutBudgetBytes = Math.max(1024, availableBytes - stderrBudgetBytes)
      const stderrMaxLines = input.stderr
        ? Math.min(stderrLines, Math.max(100, Math.floor(Truncate.MAX_LINES * 0.25)))
        : 0
      const stdoutMaxLines = Math.max(1, Truncate.MAX_LINES - stderrMaxLines)
      const stderrTail = trimStreamTailToBudget(input.stderr, stderrMaxLines, stderrBudgetBytes)
      const stdoutTail = trimStreamTailToBudget(input.stdout, stdoutMaxLines, stdoutBudgetBytes)
      const previewBody =
        stdoutTail.text || stderrTail.text
          ? JSON.stringify({ stdout: stdoutTail.text, stderr: stderrTail.text }, null, 2)
          : ""
      const previewBytes = Buffer.byteLength(previewBody, "utf8")
      const omittedLines = Math.max(0, logicalLines - (stdoutTail.keptLines + stderrTail.keptLines))
      const omittedBytes = Math.max(0, totalBytes - previewBytes - Buffer.byteLength(metadataTail, "utf8"))
      const header =
        omittedLines > 0
          ? `...${omittedLines} lines (${omittedBytes} bytes) truncated...`
          : `...${omittedBytes} bytes truncated...`
      return shellResultOutput(
        `${header}\n\n${hint}${previewBody ? `\n\n${previewBody}` : ""}`,
        input.exitCode,
        input.details,
      )
    },
  }
}

export { directoryChangeTargets } from "@/permission/shell-scope"

function stripShellQuotes(value: string) {
  const trimmed = value.trim()
  if (!trimmed) return ""
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

export async function resolveStaticPathArg(arg: string, cwd: string) {
  const cleaned = stripShellQuotes(arg)
  if (!cleaned || DYNAMIC_PATH_PATTERN.test(cleaned)) return undefined

  // On win32, translate Git Bash / Cygwin / WSL mount paths (`/c/Users/...`,
  // `/mnt/c/...`, etc.) to native Windows form BEFORE path.resolve. node's
  // path.resolve treats `/c/...` as a POSIX absolute path rooted at the
  // current drive, producing the `C:\c\Users\...` duplication that previously
  // forced two bash-permission tests to be skipped.
  const normalizedArg = process.platform === "win32" ? Filesystem.windowsPath(cleaned) : cleaned
  const normalizedCwd = process.platform === "win32" ? Filesystem.windowsPath(cwd) : cwd
  const absolute = path.resolve(normalizedCwd, normalizedArg)
  const real = await resolveThroughExistingAncestor(absolute)
  return process.platform === "win32" ? Filesystem.windowsPath(real).replace(/\//g, "\\") : real
}

export function createBashSpawnDiagnostics(input: {
  shell: string
  cwd: string
  shellEnv: Record<string, string>
  guardEnv: Record<string, string>
  childEnv: NodeJS.ProcessEnv
}) {
  const shellStat = Filesystem.stat(input.shell)
  const cwdStat = Filesystem.stat(input.cwd)
  return {
    shell: input.shell,
    cwd: input.cwd,
    shellExists: Boolean(shellStat),
    shellIsFile: shellStat?.isFile(),
    cwdExists: Boolean(cwdStat),
    cwdIsDirectory: cwdStat?.isDirectory(),
    envShell: input.childEnv.SHELL,
    envPath: input.childEnv.PATH,
    shellEnvKeys: Object.keys(input.shellEnv).sort(),
    guardEnvKeys: Object.keys(input.guardEnv).sort(),
    removedForbiddenEnvKeys: forbiddenShellEnvironmentKeys()
      .filter((key) => process.env[key] !== undefined)
      .sort(),
  }
}

// Compare the diagnostic, preserving business timestamps, measurements and
// addresses. Persistent shells frame stdout/stderr as JSON with escaped lines.
export function failedCommandDiagnostic(output: string) {
  return output
    .replace(
      /(^|\\n|^  "(?:stdout|stderr)": ")\[\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?\](?=[ \t]+\S)/gm,
      "$1",
    )
    .replace(
      /(\b(?:elapsed|duration|took|finished in|completed in):?[ \t]+)\d+(?:\.\d+)?[ \t]*(?:ns|µs|ms|s|sec|seconds?)(?=\\[rn]|"$|$)/gim,
      "$1<duration>",
    )
}
