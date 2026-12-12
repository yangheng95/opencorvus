import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { Filesystem } from "@/util/filesystem"
import { forbiddenShellEnvironmentKeys } from "./environment"

interface SessionShellSnapshot {
  cwd?: string
  env: Record<string, string>
  updatedAt: number
}

const MAX_SESSIONS = 128
const MAX_ENV_VARS_PER_SESSION = 64
const MAX_ENV_VALUE_LENGTH = 4_096

const SECRET_ENV_KEY_PATTERN =
  /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|PRIVATE|BEARER|API_KEY|ACCESS_ID|SESSION_ID)/i

const VOLATILE_SHELL_KEYS = new Set([
  "PWD",
  "OLDPWD",
  "SHLVL",
  "_",
  "RANDOM",
  "LINENO",
  "SECONDS",
  "EPOCHSECONDS",
  "EPOCHREALTIME",
  "PROMPT_COMMAND",
  "PS1",
  "PS2",
  "PS4",
  "IFS",
  "OPTIND",
  "OPTARG",
  "PPID",
  "BASHPID",
  "BASH_EXECUTION_STRING",
  "OPENCORVUS_PROTECTED_PIDS",
  "BASH_ENV",
  "ZDOTDIR",
  "_OPENCORVUS_ORIGINAL_ZDOTDIR",
  "GIT_CEILING_DIRECTORIES",
])

const snapshots = new Map<string, SessionShellSnapshot>()

function normalizeKey(name: string): string {
  return process.platform === "win32" ? name.toUpperCase() : name
}

function isPersistableEnvKey(name: string): boolean {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return false
  const upper = name.toUpperCase()
  if (VOLATILE_SHELL_KEYS.has(upper)) return false
  if (SECRET_ENV_KEY_PATTERN.test(name)) return false
  for (const forbidden of forbiddenShellEnvironmentKeys()) {
    if (upper === forbidden.toUpperCase()) return false
  }
  return true
}

function evictOldestIfNeeded() {
  while (snapshots.size > MAX_SESSIONS) {
    const oldest = snapshots.keys().next().value
    if (!oldest) break
    snapshots.delete(oldest)
  }
}

function get(sessionID: string): SessionShellSnapshot | undefined {
  return snapshots.get(sessionID)
}

function getEnv(sessionID: string): Record<string, string> {
  return { ...(snapshots.get(sessionID)?.env ?? {}) }
}

function resolveCwd(sessionID: string, projectRoot: string): string {
  const saved = snapshots.get(sessionID)?.cwd
  if (!saved) return projectRoot
  const nativeSaved = process.platform === "win32" ? Filesystem.windowsPath(saved) : saved
  if (!Filesystem.contains(projectRoot, nativeSaved)) return projectRoot
  try {
    if (fs.statSync(nativeSaved).isDirectory()) return nativeSaved
  } catch {
    return projectRoot
  }
  return projectRoot
}

function update(
  sessionID: string,
  input: {
    cwd?: string
    envDelta?: Record<string, string>
    unsetKeys?: readonly string[]
    projectRoot: string
  },
): SessionShellSnapshot {
  const existing = snapshots.get(sessionID) ?? { env: {}, updatedAt: Date.now() }
  let nextCwd = existing.cwd
  if (input.cwd) {
    const candidate = path.resolve(process.platform === "win32" ? Filesystem.windowsPath(input.cwd) : input.cwd)
    if (Filesystem.contains(input.projectRoot, candidate)) {
      try {
        if (fs.statSync(candidate).isDirectory()) nextCwd = candidate
      } catch {}
    }
  }

  const nextEnv: Record<string, string> = { ...existing.env }
  const normToKey = new Map<string, string>()
  for (const existingKey of Object.keys(nextEnv)) {
    normToKey.set(normalizeKey(existingKey), existingKey)
  }
  for (const unsetKey of input.unsetKeys ?? []) {
    const norm = normalizeKey(unsetKey)
    const priorKey = normToKey.get(norm)
    if (priorKey !== undefined) {
      delete nextEnv[priorKey]
      normToKey.delete(norm)
    }
  }
  for (const [key, value] of Object.entries(input.envDelta ?? {})) {
    if (!isPersistableEnvKey(key)) continue
    if (value.length > MAX_ENV_VALUE_LENGTH) continue
    const norm = normalizeKey(key)
    const priorKey = normToKey.get(norm)
    if (priorKey === undefined && Object.keys(nextEnv).length >= MAX_ENV_VARS_PER_SESSION) continue
    if (priorKey !== undefined && priorKey !== key) delete nextEnv[priorKey]
    nextEnv[key] = value
    normToKey.set(norm, key)
  }

  const snapshot: SessionShellSnapshot = {
    ...(nextCwd ? { cwd: nextCwd } : {}),
    env: nextEnv,
    updatedAt: Date.now(),
  }
  snapshots.delete(sessionID)
  snapshots.set(sessionID, snapshot)
  evictOldestIfNeeded()
  return snapshot
}

function clear(sessionID: string): void {
  snapshots.delete(sessionID)
}

function createCaptureMarker(): string {
  return randomUUID().replace(/-/g, "")
}

function wrapCommandForCapture(command: string, marker: string): string {
  const startTag = `___OC_SHELL_STATE_${marker}_START___`
  const endTag = `___OC_SHELL_STATE_${marker}_END___`
  // Use a POSIX EXIT trap so state capture still runs when the user command calls `exit N`
  // or aborts early under `set -e`, chain user-installed EXIT traps on Bash/Zsh via a
  // `builtin trap` shim so user cleanup scripts cannot overwrite state capture, and emit
  // NUL-delimited `env -0` records when supported so multiline values never corrupt parsing.
  return [
    `__oc_user_exit_trap=""`,
    `__oc_state_capture() {`,
    `  __oc_rc=$?`,
    `  if [ -n "\${BASH_VERSION:-}\${ZSH_VERSION:-}" ]; then`,
    `    unset -f trap 2>/dev/null || true`,
    `  fi`,
    `  trap - EXIT`,
    `  if [ -n "$__oc_user_exit_trap" ]; then`,
    `    eval "$__oc_user_exit_trap"`,
    `  fi`,
    `  printf '\\n%s\\n' '${startTag}'`,
    `  printf 'CWD=%s\\0' "$(pwd)"`,
    `  if env -0 >/dev/null 2>&1; then env -0; else env; fi`,
    `  printf '\\0%s\\n' '${endTag}'`,
    `  exit $__oc_rc`,
    `}`,
    `trap '__oc_state_capture' EXIT`,
    `if [ -n "\${BASH_VERSION:-}\${ZSH_VERSION:-}" ]; then`,
    `  trap() {`,
    `    if [ "$#" -ge 2 ]; then`,
    `      __oc_last=""`,
    `      for __oc_arg in "$@"; do __oc_last="$__oc_arg"; done`,
    `      case "$__oc_last" in`,
    `        EXIT|0|SIGEXIT)`,
    `          if [ "$1" = "-" ]; then`,
    `            __oc_user_exit_trap=""`,
    `          elif [ "$1" != "-p" ] && [ "$1" != "-l" ]; then`,
    `            __oc_user_exit_trap="$1"`,
    `          else`,
    `            builtin trap "$@"`,
    `            return $?`,
    `          fi`,
    `          builtin trap '__oc_state_capture' EXIT`,
    `          return 0`,
    `          ;;`,
    `      esac`,
    `    fi`,
    `    builtin trap "$@"`,
    `  }`,
    `fi`,
    command,
  ].join("\n")
}

function extractAndApply(input: {
  sessionID: string
  stdout: string
  marker: string
  baselineEnv: NodeJS.ProcessEnv
  projectRoot: string
}): { cleanStdout: string; capturedCwd?: string; envDeltaCount: number; unsetCount: number } {
  const startTag = `___OC_SHELL_STATE_${input.marker}_START___`
  const endTag = `___OC_SHELL_STATE_${input.marker}_END___`
  const startIdx = input.stdout.lastIndexOf(startTag)
  if (startIdx === -1) {
    return { cleanStdout: input.stdout, envDeltaCount: 0, unsetCount: 0 }
  }
  const endIdx = input.stdout.indexOf(endTag, startIdx + startTag.length)
  if (endIdx === -1) {
    return { cleanStdout: input.stdout, envDeltaCount: 0, unsetCount: 0 }
  }

  const block = input.stdout.slice(startIdx + startTag.length, endIdx)
  const before = input.stdout.slice(0, startIdx).replace(/\r?\n$/, "")
  const after = input.stdout.slice(endIdx + endTag.length).replace(/^\r?\n/, "")
  const cleanStdout = after ? (before ? `${before}\n${after}` : after) : before

  const baselineByNorm = new Map<string, string>()
  for (const [key, value] of Object.entries(input.baselineEnv)) {
    if (value !== undefined) baselineByNorm.set(normalizeKey(key), value)
  }

  let capturedCwd: string | undefined
  const envDelta: Record<string, string> = {}
  const observedNormKeys = new Set<string>()
  const usesNul = block.includes("\0")
  const records = usesNul
    ? block.replace(/^\r?\n/, "").split("\0")
    : block.split(/\r?\n/).map((line) => line.trimEnd())
  for (const rawRecord of records) {
    const record = usesNul ? rawRecord.replace(/^\r?\n/, "") : rawRecord
    if (!record) continue
    if (record.startsWith("CWD=") && capturedCwd === undefined) {
      capturedCwd = record.slice(4).trimEnd()
      continue
    }
    const eqIdx = record.indexOf("=")
    if (eqIdx <= 0) continue
    const key = record.slice(0, eqIdx)
    const value = record.slice(eqIdx + 1)
    if (!isPersistableEnvKey(key)) continue
    observedNormKeys.add(normalizeKey(key))
    if (baselineByNorm.get(normalizeKey(key)) === value) continue
    envDelta[key] = value
  }

  const unsetKeys: string[] = []
  if (capturedCwd !== undefined) {
    const priorEnv = snapshots.get(input.sessionID)?.env ?? {}
    for (const savedKey of Object.keys(priorEnv)) {
      if (!observedNormKeys.has(normalizeKey(savedKey))) {
        unsetKeys.push(savedKey)
      }
    }
  }

  const saved = update(input.sessionID, {
    cwd: capturedCwd,
    envDelta,
    unsetKeys,
    projectRoot: input.projectRoot,
  })
  return {
    cleanStdout,
    capturedCwd: saved.cwd,
    envDeltaCount: Object.keys(envDelta).length,
    unsetCount: unsetKeys.length,
  }
}

export const ShellSessionState = {
  isPersistableEnvKey,
  get,
  getEnv,
  resolveCwd,
  update,
  clear,
  createCaptureMarker,
  wrapCommandForCapture,
  extractAndApply,
}
