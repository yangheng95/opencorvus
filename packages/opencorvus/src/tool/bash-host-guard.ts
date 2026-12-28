// Commands that kill processes by name — can destroy the host process (benchmark,
// server, other executors) when run inside an isolated worktree. Worktree isolation
// protects the filesystem but NOT the process namespace.
const HOST_KILLING_PATTERNS = [
  /\btaskkill\b.*\/IM\b/i, // taskkill /F /IM bun.exe
  /\bStop-Process\b.*-Name\b/i, // Stop-Process -Name 'bun'
  /\bkillall\b/i, // killall bun
  /\bpkill\b/i, // pkill bun
  /\bwmic\b.*process.*\bcall\b.*terminate/i, // wmic process where name="bun.exe" call terminate
  /\bxargs\s+kill\b/i, // ps | grep bun | xargs kill
  /\bxargs\s+.*\bkill\b/i, // ps | xargs -I{} kill {}
  /\bkill\b.*\$\(/i, // kill $(pgrep bun)
  /\bkill\b.*`/i, // kill `pgrep bun`
]

const SUBSHELL_EXECUTABLES = new Set(["bash", "sh", "zsh", "dash", "ksh", "pwsh", "powershell", "cmd"])

export function isHostKillingCommand(command: string): boolean {
  return HOST_KILLING_PATTERNS.some((pattern) => pattern.test(command))
}

/**
 * Inspect parsed Shell AST invocations for commands that kill processes by name.
 * Operating on AST invocations prevents false positives on commit messages, grep
 * patterns, or echo text while still blocking direct or subshell-wrapped kills.
 */
const KILL_COMMAND_QUERY_FLAGS = /^(?:-h|--help|-V|--version|-l|--list|-L|--list-signals)$/

function isReadOnlyKillQuery(args: readonly string[]): boolean {
  return args.length > 0 && args.every((arg) => KILL_COMMAND_QUERY_FLAGS.test(arg))
}

export function isHostKillingInvocations(
  invocations: ReadonlyArray<{ executable: string; arguments: readonly string[] }>,
): boolean {
  for (const inv of invocations) {
    const rawBase = inv.executable.trim().split(/[\\/]/).at(-1) ?? ""
    const execName = rawBase.replace(/\.exe$/i, "").toLowerCase()
    const args = inv.arguments
    if ((execName === "killall" || execName === "pkill") && !isReadOnlyKillQuery(args)) return true
    if (execName === "taskkill" && args.some((arg) => /^\/im(?:$|:|=)/i.test(arg))) return true
    if ((execName === "stop-process" || execName === "spps") && args.some((arg) => /^-(?:process)?name$/i.test(arg))) {
      return true
    }
    if (execName === "wmic") {
      const lowered = args.map((arg) => arg.toLowerCase())
      if (lowered.includes("process") && lowered.includes("call") && lowered.includes("terminate")) return true
    }
    if (
      execName === "xargs" &&
      args.some(
        (arg) =>
          !arg.startsWith("-") &&
          (arg.split(/[\\/]/).at(-1) ?? "").replace(/\.exe$/i, "").toLowerCase() === "kill",
      )
    ) {
      return true
    }
    if (execName === "kill" && args.some((arg) => arg.includes("$(") || arg.includes("`"))) return true
    if (execName === "eval" && isHostKillingCommand(args.join(" "))) return true
    if (SUBSHELL_EXECUTABLES.has(execName)) {
      for (let i = 0; i < args.length - 1; i++) {
        if (/^(?:-[a-z]*c|-command|\/c)$/i.test(args[i]!) && isHostKillingCommand(args[i + 1]!)) {
          return true
        }
      }
    }
  }
  return false
}
