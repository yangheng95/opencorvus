import path from "path"

import { Filesystem } from "@/util/filesystem"
import { Truncate } from "./truncation"
import { resolveThroughExistingAncestor } from "./external-directory"
import { forbiddenShellEnvironmentKeys } from "@/shell/environment"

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

const DIRECTORY_CHANGE_COMMANDS = new Set(["cd", "chdir", "set-location", "sl"])

export function directoryChangeTargets(invocation: { executable: string; arguments: readonly string[] }) {
  if (!DIRECTORY_CHANGE_COMMANDS.has(invocation.executable.toLowerCase())) return []
  return invocation.arguments.map((arg) => arg.replace(/^-(?:literal)?path:/i, "")).filter((arg) => !arg.startsWith("-"))
}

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
