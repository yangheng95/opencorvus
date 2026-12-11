// ── PID Guard ──
// Prevents executor child processes from killing the host/orchestrator process.
// Injects a shell `kill()` function override via BASH_ENV (bash) or ZDOTDIR (zsh)
// that checks target PIDs against OPENCORVUS_PROTECTED_PIDS before dispatching.

import path from "path"
import fs from "fs/promises"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"

// POSIX-compatible kill() wrapper — works in both bash and zsh.
// Skips signal flags (-9, -TERM), job specs (%1), and non-numeric args.
// If any target PID is in OPENCORVUS_PROTECTED_PIDS, refuse the entire command.
const GUARD_SCRIPT = `\
kill() {
  __oc_end_opts=0
  __oc_expect_sig=0
  __oc_seen_sig=0
  for __oc_a in "$@"; do
    if [ "$__oc_expect_sig" -eq 1 ]; then
      __oc_expect_sig=0
      __oc_seen_sig=1
      continue
    fi
    if [ "$__oc_end_opts" -eq 0 ]; then
      case "$__oc_a" in
        --) __oc_end_opts=1; continue ;;
        -l|-L) builtin kill "$@" 2>/dev/null || command kill "$@"; return $? ;;
        -s|-n) __oc_expect_sig=1; continue ;;
        -*)
          if [ "$__oc_seen_sig" -eq 0 ]; then
            __oc_seen_sig=1
            continue
          fi
          ;;
      esac
    fi
    case "$__oc_a" in %*) continue ;; esac
    __oc_pid="\${__oc_a#-}"
    case "$__oc_pid" in ''|*[!0-9]*) continue ;; esac
    case "$__oc_a" in
      0|-0|-1) echo "opencorvus: refused to kill broadcast/group process target $__oc_a" >&2; return 1 ;;
    esac
    case ",$OPENCORVUS_PROTECTED_PIDS," in
      *,"$__oc_pid",*) echo "opencorvus: refused to kill protected process $__oc_a" >&2; return 1 ;;
    esac
  done
  builtin kill "$@" 2>/dev/null || command kill "$@"
}
`

// zsh wrapper — chain-sources the user's original .zshenv before defining the guard.
const GUARD_ZSHENV = `\
if [ -n "$_OPENCORVUS_ORIGINAL_ZDOTDIR" ] && [ "$_OPENCORVUS_ORIGINAL_ZDOTDIR" != "$ZDOTDIR" ] && [ -f "$_OPENCORVUS_ORIGINAL_ZDOTDIR/.zshenv" ]; then
  . "$_OPENCORVUS_ORIGINAL_ZDOTDIR/.zshenv"
elif [ -z "$_OPENCORVUS_ORIGINAL_ZDOTDIR" ] && [ "$HOME" != "$ZDOTDIR" ] && [ -f "$HOME/.zshenv" ]; then
  . "$HOME/.zshenv"
fi
${GUARD_SCRIPT}`

export namespace PidGuard {
  let statePromise: Promise<{ bashEnvPath: string; zshDir: string }> | undefined

  // Write guard files once per process and recover if an earlier attempt failed.
  function ensureGuardFiles(): Promise<{ bashEnvPath: string; zshDir: string }> {
    statePromise ??= (async () => {
      const dir = Global.Path.state
      const bashEnvPath = path.join(dir, "pid-guard.sh")
      const zshDir = path.join(dir, "pid-guard-zsh")
      const zshEnvPath = path.join(zshDir, ".zshenv")
      await fs.mkdir(zshDir, { recursive: true })
      await Promise.all([Filesystem.write(bashEnvPath, GUARD_SCRIPT), Filesystem.write(zshEnvPath, GUARD_ZSHENV)])
      return { bashEnvPath, zshDir }
    })().catch((error) => {
      statePromise = undefined
      throw error
    })
    return statePromise
  }

  /** Comma-separated PIDs that must not be killed by child processes. */
  export function protectedPids(): string {
    const pids = new Set<number>()
    pids.add(process.pid)
    if (process.ppid > 0) pids.add(process.ppid)
    return Array.from(pids).join(",")
  }

  /**
   * Return env vars to inject into a child shell process for PID protection.
   * - bash/sh → sets BASH_ENV to source the guard script
   * - zsh → sets ZDOTDIR so .zshenv is sourced automatically
   * - cmd/powershell → only sets OPENCORVUS_PROTECTED_PIDS (kill is N/A)
   */
  export async function env(shellPath: string): Promise<Record<string, string>> {
    const base = (shellPath.split(/[\\/]/).pop() ?? "").replace(/\.exe$/i, "").toLowerCase()
    const result: Record<string, string> = {
      OPENCORVUS_PROTECTED_PIDS: protectedPids(),
    }
    if (base === "bash" || base === "sh") {
      const paths = await ensureGuardFiles()
      result.BASH_ENV = paths.bashEnvPath
    } else if (base === "zsh") {
      const paths = await ensureGuardFiles()
      result.ZDOTDIR = paths.zshDir
      const currentZdotdir = process.env.ZDOTDIR || ""
      result._OPENCORVUS_ORIGINAL_ZDOTDIR =
        currentZdotdir === paths.zshDir ? process.env._OPENCORVUS_ORIGINAL_ZDOTDIR || "" : currentZdotdir
    }
    return result
  }
}
