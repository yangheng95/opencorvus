import { Buffer } from "node:buffer"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { StringDecoder } from "node:string_decoder"
import { nodeProcessByteSink } from "@opencorvus-ai/util/process-node"
import { ProjectInstanceContext } from "@/project/instance-context"
import { State } from "@/project/state"
import { armDeadlineTimer } from "@/util/deadline-timer"
import { DEFAULT_BASH_BACKGROUND_LEASE_MS, PROCESS_WAIT_MAX_MS } from "./timeout"
import type { BackgroundProcessReadResult, BackgroundProcessSnapshot } from "./background-registry"
import { collectProcessReceipt, MAX_RETAINED_SHELL_OUTPUT_CHARS, ProcessOutput, type ProcessReadOptions } from "./process-output"
import { Filesystem } from "@/util/filesystem"
import { Log } from "@/util/log"
import { FifoPermitPool } from "@/util/queue"
import { sliceUtf16, splitsSurrogatePair } from "@/util/utf8"
import { ProcessSupervisor } from "./process-supervisor"

const log = Log.create({ service: "persistent-shell" })

const MAX_SHELLS_PER_SESSION = 8
const MAX_TOTAL_SHELLS = 32
const STREAM_TRIM_HIGH_WATER = MAX_RETAINED_SHELL_OUTPUT_CHARS + 128 * 1024
const DEFAULT_IDLE_LEASE_MS = 60 * 60 * 1_000
const STANDALONE_STATE_KEY = "__standalone_persistent_shell_registry__"

export interface PersistentShellSnapshot {
  readonly sessionID: string
  readonly shellID: string
  readonly commandID?: string
  readonly pid: number | null
  readonly shell: string
  readonly cwd: string
  readonly sandboxFingerprint?: string
  readonly sandboxBackend?: string
  readonly createdAt: number
  readonly lastUsedAt: number
  readonly commandCount: number
  readonly busy: boolean
  readonly outputBytes?: number
  readonly bufferStartCursor?: number
  readonly retainedChars?: number
  readonly lastExitCode?: number | null
}

export interface PersistentShellBackgroundSettledEvent {
  readonly sessionID: string
  readonly shellID: string
  readonly commandID: string
  readonly commandCount: number
  readonly termination?: "timeout"
  readonly closed: boolean
  readonly exitCode: number | null
  readonly cwd: string
  readonly outputTail: string
  readonly isCurrent: () => boolean
}

type BackgroundSettlementHandler = (event: PersistentShellBackgroundSettledEvent) => (() => void) | undefined

type FrameStop = { kind: "timeout" | "exit" } | { kind: "abort"; reason: unknown }

export interface PersistentShellExecuteResult {
  readonly commandID?: string
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number | null
  readonly cwd: string
  readonly shellID: string
  readonly pid: number | null
  readonly stopped?: FrameStop
  readonly yielded: boolean
  readonly backgrounded: boolean
  readonly nextCursor: number
}

export interface PersistentShellSpawnInput {
  readonly shell: string
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly sandboxFingerprint?: string
  readonly sandboxBackend?: string
  readonly wrapCommand?: (workerScript: string) => string
  readonly spawn: (options: {
    command: string
    shell: string
    cwd: string
    env: NodeJS.ProcessEnv
    stdin: "pipe"
    terminateChildrenOnRootExit: false
  }) => Promise<ProcessSupervisor.Handle>
  readonly closeResources?: () => Promise<void>
}

interface ActiveFrameHandler {
  readonly token: string
  onStdoutChunk(text: string): void
  onStderrChunk(text: string): void
  onProcessExit(exitCode: number | null): void
  onProcessError(error: unknown): void
}

interface ManagedPersistentShell {
  readonly key: string
  readonly sessionID: string
  readonly shellID: string
  readonly shell: string
  readonly sandboxFingerprint?: string
  readonly sandboxBackend?: string
  readonly supervisor: ProcessSupervisor.Handle
  readonly inputSink: ReturnType<typeof nodeProcessByteSink>
  closeResources?: () => Promise<void>
  cwd: string
  readonly createdAt: number
  lastUsedAt: number
  commandCount: number
  busy: boolean
  closed: boolean
  lastExitCode: number | null
  lastCommand: { text: string; startedAt: number; commandID?: string; termination?: "timeout"; collect?: () => void }
  readonly output: ProcessOutput
  idleTimer?: ReturnType<typeof setTimeout>
  activeFrame?: ActiveFrameHandler
  disposing?: Promise<void>
}

interface PersistentShellRegistryState {
  byKey: Map<string, ManagedPersistentShell>
  keyQueues: Map<string, {
    sessionID: string
    permits: FifoPermitPool
    starting: boolean
    controller: AbortController
    drained: ReturnType<typeof Promise.withResolvers<void>>
  }>
  retiring: Map<string | undefined, Promise<void>>
}

function currentScopeKey(directory = ProjectInstanceContext.tryUse()?.directory): string {
  return directory === undefined ? STANDALONE_STATE_KEY : Filesystem.resolve(directory)
}

export type PersistentShellFlavor = "posix" | "powershell" | "unsupported"

export function detectPersistentShellFlavor(shellPath: string): PersistentShellFlavor {
  const base = (shellPath.split(/[\\/]/).filter(Boolean).pop() ?? "").replace(/\.exe$/i, "").toLowerCase()
  if (!base || base === "cmd") return "unsupported"
  if (base === "pwsh" || base === "powershell") return "powershell"
  return "posix"
}

export function isPersistentShellSupported(shellPath: string): boolean {
  return detectPersistentShellFlavor(shellPath) !== "unsupported"
}

function posixShellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function powerShellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

/**
 * Pure-POSIX persistent command worker loop:
 * - Duplicates the host control pipe onto FD 3 and redirects command stdin (FD 0)
 *   to `/dev/null` so child processes never block on or steal bytes from the control stream;
 * - Enables alias expansion on Bash (`shopt -s expand_aliases`) while prefixing loop
 *   primitives with `\` so user aliases cannot shadow `read` or `printf`;
 * - Emits dual-stream completion sentinels on both stdout (FD 1, carrying `$?` and `$PWD`)
 *   and stderr (FD 2) so both kernel pipes drain deterministically in FIFO order without
 *   merging stdout and stderr.
 */
export function buildPersistentPosixWorkerScript(): string {
  return [
    `exec 3<&0 </dev/null`,
    `if [ -n "\${BASH_VERSION:-}" ]; then shopt -s expand_aliases 2>/dev/null || true; fi`,
    `__oc_nl='`,
    `'`,
    `__oc_had_u=0`,
    `while IFS=' ' \\read -r __oc_tag __oc_tok __oc_lines <&3; do`,
    `  [ "$__oc_tag" = "__OC_BEGIN__" ] || continue`,
    `  __oc_cmd=""`,
    `  __oc_i=0`,
    `  while [ "$__oc_i" -lt "$__oc_lines" ]; do`,
    `    IFS= \\read -r __oc_line <&3 || break 2`,
    `    if [ "$__oc_i" -eq 0 ]; then`,
    `      __oc_cmd="$__oc_line"`,
    `    else`,
    `      __oc_cmd="\${__oc_cmd}\${__oc_nl}\${__oc_line}"`,
    `    fi`,
    `    __oc_i=$((__oc_i + 1))`,
    `  done`,
    `  [ "$__oc_had_u" = 1 ] && set -u`,
    `  { eval "$__oc_cmd"; } 3<&-`,
    `  __oc_ec=$?`,
    `  case "$-" in *u*) __oc_had_u=1; set +u ;; *) __oc_had_u=0 ;; esac`,
    `  __oc_pwd="$PWD"`,
    `  if [ -n "\${MSYSTEM:-}" ] || [ "\${OSTYPE:-}" = "msys" ] || [ "\${OSTYPE:-}" = "cygwin" ]; then`,
    `    __oc_win_pwd=$(builtin pwd -W 2>/dev/null) && [ -n "$__oc_win_pwd" ] && __oc_pwd="$__oc_win_pwd"`,
    `  fi`,
    `  \\printf '\\n__OC_OUT_%s__:%d:%s\\n' "$__oc_tok" "$__oc_ec" "$__oc_pwd"`,
    `  \\printf '\\n__OC_ERR_%s__\\n' "$__oc_tok" >&2`,
    `done`,
  ].join("\n")
}

export const POWERSHELL_UTF8 =
  "[Console]::InputEncoding = [Console]::OutputEncoding = $OutputEncoding = [System.Text.UTF8Encoding]::new($false)"

/**
 * Native PowerShell (`pwsh` 7+ and Windows PowerShell 5.1) persistent command worker loop:
 * - Forces UTF-8 without BOM across Console input, output, and native pipeline `$OutputEncoding`;
 * - Dot-sources each framed command block (`. ([scriptblock]::Create($__oc_cmd)) | Out-Default`)
 *   inside the persistent session scope so `$env:*`, local variables, functions, aliases,
 *   virtual environments, and `Set-Location` working directories survive across turns;
 * - Emits the identical dual-stream `__OC_OUT_<token>__:<exitCode>:<pwd>` and `__OC_ERR_<token>__`
 *   completion sentinels as the POSIX worker.
 */
export function buildPersistentPowerShellWorkerScript(): string {
  return [
    POWERSHELL_UTF8,
    `$ErrorActionPreference = 'Continue'`,
    `$__oc_in = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), [Console]::InputEncoding)`,
    `while ($true) {`,
    `  $__oc_hdr = $__oc_in.ReadLine()`,
    `  if ($null -eq $__oc_hdr) { break }`,
    `  if ($__oc_hdr -notmatch '^__OC_BEGIN__ ([A-Za-z0-9]+) (\\d+)$') { continue }`,
    `  $__oc_tok = $Matches[1]`,
    `  $__oc_n = [int]$Matches[2]`,
    `  $__oc_buf = [System.Collections.Generic.List[string]]::new($__oc_n)`,
    `  $__oc_eof = $false`,
    `  for ($__oc_i = 0; $__oc_i -lt $__oc_n; $__oc_i++) {`,
    `    $__oc_ln = $__oc_in.ReadLine()`,
    `    if ($null -eq $__oc_ln) { $__oc_eof = $true; break }`,
    `    $__oc_buf.Add($__oc_ln)`,
    `  }`,
    `  if ($__oc_eof) { break }`,
    `  $__oc_cmd = [string]::Join("` + "`n" + `", $__oc_buf)`,
    `  $__oc_err0 = $global:Error.Count`,
    `  $global:LASTEXITCODE = $null`,
    `  $__oc_threw = $false`,
    `  $__oc_ok = $true`,
    `  try {`,
    `    . ([scriptblock]::Create($__oc_cmd)) | Out-Default`,
    `    $__oc_ok = $?`,
    `  } catch {`,
    `    [Console]::Error.WriteLine(($_ | Out-String).TrimEnd())`,
    `    $__oc_threw = $true`,
    `  }`,
    `  if ($__oc_threw) {`,
    `    $__oc_ec = if ($null -ne $global:LASTEXITCODE -and [int]$global:LASTEXITCODE -ne 0) { [int]$global:LASTEXITCODE } else { 1 }`,
    `  } elseif ($null -ne $global:LASTEXITCODE) {`,
    `    $__oc_ec = [int]$global:LASTEXITCODE`,
    `  } elseif (-not $__oc_ok -or $global:Error.Count -gt $__oc_err0) {`,
    `    $__oc_ec = 1`,
    `  } else {`,
    `    $__oc_ec = 0`,
    `  }`,
    `  $__oc_loc = Get-Location`,
    `  $__oc_pwd = if ($__oc_loc.ProviderPath) { $__oc_loc.ProviderPath } else { $__oc_loc.Path }`,
    `  [Console]::Out.Flush()`,
    `  [Console]::Out.Write("` + "`n__OC_OUT_${__oc_tok}__:${__oc_ec}:${__oc_pwd}`n" + `")`,
    `  [Console]::Out.Flush()`,
    `  [Console]::Error.Flush()`,
    `  [Console]::Error.Write("` + "`n__OC_ERR_${__oc_tok}__`n" + `")`,
    `  [Console]::Error.Flush()`,
    `}`,
  ].join("\n")
}

function shellKey(sessionID: string, shellID: string): string {
  return `${sessionID}\0${shellID}`
}

function toShellProcessSnapshot(entry: ManagedPersistentShell): BackgroundProcessSnapshot {
  return {
    id: `shell:${entry.shellID}`,
    sessionID: entry.sessionID,
    pid: entry.supervisor.pid ?? null,
    command: entry.lastCommand.text,
    commandID: entry.lastCommand.commandID,
    description: `persistent shell ${entry.shellID}`,
    cwd: entry.cwd,
    tty: false,
    status: entry.busy ? "running" : entry.closed ? "stopped" : "exited",
    ...(entry.lastCommand.termination && { termination: entry.lastCommand.termination }),
    exitCode: entry.busy ? null : entry.lastExitCode,
    startedAt: entry.lastCommand.startedAt,
    endedAt: entry.busy ? null : entry.lastUsedAt,
    outputBytes: entry.output.outputBytes,
    retainedBytes: entry.output.retainedBytes,
    droppedBytes: entry.output.droppedBytes,
    canAcceptInput: !entry.closed && !entry.busy,
  }
}

async function destroyShellEntry(
  s: PersistentShellRegistryState,
  entry: ManagedPersistentShell,
  reason: string,
  retainOutput = false,
): Promise<void> {
  // A finished frame can still have unread pages. Keep its single bounded
  // stream until replacement, capacity eviction or session retirement.
  if (entry.disposing) {
    await entry.disposing
    if (!retainOutput && s.byKey.get(entry.key) === entry) s.byKey.delete(entry.key)
    return
  }
  entry.closed = true
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer)
    entry.idleTimer = undefined
  }
  entry.disposing = (async () => {
    const errors: unknown[] = []
    // Start termination before joining a pending write to a stalled worker.
    const inputClosed = entry.supervisor.stdin?.writable
      ? entry.inputSink?.close().catch((error) => { errors.push(error) })
      : undefined
    try {
      await ProcessSupervisor.terminateAndWaitForExit(entry.supervisor, `persistent shell (${entry.shellID}): ${reason}`)
    } catch (error) {
      errors.push(error)
    }
    await inputClosed
    if (entry.closeResources) {
      try {
        await entry.closeResources()
        entry.closeResources = undefined
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length > 0) {
      log.warn("persistent shell cleanup encountered error", {
        sessionID: entry.sessionID,
        shellID: entry.shellID,
        reason,
        error: errors.map((e) => (e instanceof Error ? e.message : String(e))).join("; "),
      })
      throw new AggregateError(errors, `Persistent shell ${entry.shellID} cleanup failed: ${reason}`)
    }
  })()
  try {
    await entry.disposing
    if (!retainOutput && s.byKey.get(entry.key) === entry) s.byKey.delete(entry.key)
  } catch (error) {
    entry.disposing = undefined
    throw error
  }
}

function disposeInState(s: PersistentShellRegistryState, reason: string, sessionID?: string): Promise<void> {
  const pending = s.retiring.get(undefined) ?? s.retiring.get(sessionID)
  if (pending) return pending
  const work = sessionID === undefined ? [...s.retiring.values()] : []
  const done = Promise.withResolvers<void>()
  const retirement = done.promise.finally(() => s.retiring.delete(sessionID))
  s.retiring.set(sessionID, retirement)
  const error = new DOMException(reason, "AbortError")
  for (const queue of s.keyQueues.values()) {
    if (sessionID !== undefined && queue.sessionID !== sessionID) continue
    queue.controller.abort(error)
    work.push(queue.drained.promise)
  }
  for (const entry of s.byKey.values()) {
    if (sessionID === undefined || entry.sessionID === sessionID) work.push(destroyShellEntry(s, entry, reason))
  }
  void Promise.allSettled(work).then((results) => {
    const errors = results.flatMap((result) => result.status === "rejected" ? [result.reason] : [])
    if (errors.length) done.reject(new AggregateError(errors, "Persistent shell retirement failed"))
    else done.resolve()
  })
  return retirement
}

const registryState = State.create<PersistentShellRegistryState>(
  currentScopeKey,
  () => ({
    byKey: new Map(),
    retiring: new Map(),
    keyQueues: new Map(),
  }),
  async (s) => {
    await disposeInState(s, "instance disposed")
  },
  "persistent-shell-registry",
)

async function serializeKeyOperation<T>(
  s: PersistentShellRegistryState,
  owner: { sessionID: string; shellID: string },
  operation: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (s.retiring.has(undefined) || s.retiring.has(owner.sessionID)) {
    throw new DOMException("Persistent shell session is closing", "AbortError")
  }
  const key = shellKey(owner.sessionID, owner.shellID)
  let queue = s.keyQueues.get(key)
  if (!queue) {
    queue = {
      sessionID: owner.sessionID,
      permits: new FifoPermitPool(1),
      starting: false,
      controller: new AbortController(),
      drained: Promise.withResolvers<void>(),
    }
    s.keyQueues.set(key, queue)
  }
  const lifetime = queue.controller.signal
  const abort = signal ? AbortSignal.any([signal, lifetime]) : lifetime
  try {
    return await queue.permits.run(() => {
      abort.throwIfAborted()
      return operation(abort)
    }, abort)
  } finally {
    const { active, pending } = queue.permits.snapshot
    if (!active && !pending && s.keyQueues.get(key) === queue) {
      s.keyQueues.delete(key)
      queue.drained.resolve()
    }
  }
}

function armIdleLease(s: PersistentShellRegistryState, entry: ManagedPersistentShell, leaseMs = DEFAULT_IDLE_LEASE_MS) {
  if (entry.idleTimer) clearTimeout(entry.idleTimer)
  entry.idleTimer = setTimeout(() => {
    if (!entry.busy && !entry.closed) {
      void destroyShellEntry(s, entry, "idle lease expired").catch((error) => log.error("Persistent shell cleanup failed", { error }))
    }
  }, leaseMs)
  entry.idleTimer.unref?.()
}

function normalizeObservedPwd(rawPwd: string, fallbackCwd: string): string {
  const trimmed = rawPwd.trim()
  if (!trimmed) return fallbackCwd
  const nativePath = process.platform === "win32" ? Filesystem.windowsPath(trimmed) : trimmed
  if (process.platform === "win32") {
    const normalized = path.normalize(nativePath)
    if (!/^[A-Za-z]:[\\/]/.test(normalized) && !normalized.startsWith("\\\\")) return fallbackCwd
    return normalized
  }
  return path.isAbsolute(nativePath) ? path.normalize(nativePath) : fallbackCwd
}

function evictionOrder(a: ManagedPersistentShell, b: ManagedPersistentShell) {
  return Number(b.closed) - Number(a.closed) || a.lastUsedAt - b.lastUsedAt
}

async function ensurePersistentShell(
  s: PersistentShellRegistryState,
  sessionID: string,
  shellID: string,
  spawnInput: PersistentShellSpawnInput,
  signal: AbortSignal,
): Promise<ManagedPersistentShell> {
  signal.throwIfAborted()
  const key = shellKey(sessionID, shellID)
  const existing = s.byKey.get(key)
  if (existing && !existing.closed) return existing
  if (existing) await destroyShellEntry(s, existing, "replaced closed shell")

  signal.throwIfAborted()
  const entries = [...s.byKey.values()]
  const local = entries.filter((entry) => entry.sessionID === sessionID)
  let total = entries.length
  let owned = local.length
  for (const [other, queue] of s.keyQueues) {
    if (!queue.starting || s.byKey.has(other)) continue
    total++
    if (queue.sessionID === sessionID) owned++
  }
  const sessionFull = owned >= MAX_SHELLS_PER_SESSION
  let evict: ManagedPersistentShell | undefined
  if (sessionFull || total >= MAX_TOTAL_SHELLS) {
    evict = (sessionFull ? local : entries)
      .filter((entry) => entry.closed || (!entry.busy && !s.keyQueues.has(entry.key)))
      .sort(evictionOrder)[0]
    if (!evict) {
      throw new Error(
        sessionFull
          ? `Session ${sessionID} already has ${MAX_SHELLS_PER_SESSION} active persistent shells; reset or close one before opening '${shellID}'.`
          : `Persistent shell registry already has ${MAX_TOTAL_SHELLS} active shells across sessions; wait for one to finish or reset an existing shell before opening '${shellID}'.`,
      )
    }
  }

  // Reserve before either physical cleanup or startup yields to another key.
  const queue = s.keyQueues.get(key)!
  queue.starting = true
  try {
    if (evict) await destroyShellEntry(s, evict, sessionFull ? "session shell cap eviction" : "global shell cap eviction")
    signal.throwIfAborted()
    return await startPersistentShell(s, sessionID, shellID, spawnInput, signal)
  } finally {
    queue.starting = false
  }
}

async function startPersistentShell(
  s: PersistentShellRegistryState,
  sessionID: string,
  shellID: string,
  spawnInput: PersistentShellSpawnInput,
  signal: AbortSignal,
): Promise<ManagedPersistentShell> {
  const key = shellKey(sessionID, shellID)
  const flavor = detectPersistentShellFlavor(spawnInput.shell)
  const rawWorker =
    flavor === "powershell" ? buildPersistentPowerShellWorkerScript() : buildPersistentPosixWorkerScript()
  const effectiveWorker = spawnInput.wrapCommand ? spawnInput.wrapCommand(rawWorker) : rawWorker
  const supervisor = await spawnInput.spawn({
    command: effectiveWorker,
    shell: spawnInput.shell,
    cwd: spawnInput.cwd,
    env: spawnInput.env,
    stdin: "pipe",
    terminateChildrenOnRootExit: false,
  })
  supervisor.unref()

  const now = Date.now()
  const entry: ManagedPersistentShell = {
    key,
    sessionID,
    shellID,
    shell: spawnInput.shell,
    sandboxFingerprint: spawnInput.sandboxFingerprint,
    sandboxBackend: spawnInput.sandboxBackend,
    supervisor,
    inputSink: nodeProcessByteSink(supervisor.stdin),
    closeResources: spawnInput.closeResources,
    cwd: spawnInput.cwd,
    createdAt: now,
    lastUsedAt: now,
    commandCount: 0,
    busy: false,
    closed: false,
    lastExitCode: null,
    lastCommand: { text: spawnInput.shell, startedAt: now },
    output: new ProcessOutput(),
  }

  const stdoutDecoder = new StringDecoder("utf8")
  const stderrDecoder = new StringDecoder("utf8")

  supervisor.stdout?.on("data", (chunk: Buffer) => {
    const text = stdoutDecoder.write(chunk)
    if (text) entry.activeFrame?.onStdoutChunk(text)
  })
  supervisor.stderr?.on("data", (chunk: Buffer) => {
    const text = stderrDecoder.write(chunk)
    if (text) entry.activeFrame?.onStderrChunk(text)
  })
  supervisor.exited.then(
    (code) => {
      const remOut = stdoutDecoder.end()
      if (remOut) entry.activeFrame?.onStdoutChunk(remOut)
      const remErr = stderrDecoder.end()
      if (remErr) entry.activeFrame?.onStderrChunk(remErr)
      entry.closed = true
      entry.activeFrame?.onProcessExit(code)
      if (!entry.disposing) void destroyShellEntry(s, entry, "worker exited").catch((error) => log.error("Persistent shell cleanup failed", { error }))
    },
    (error) => {
      entry.closed = true
      entry.activeFrame?.onProcessError(error)
      if (!entry.disposing) void destroyShellEntry(s, entry, "worker error").catch((error) => log.error("Persistent shell cleanup failed", { error }))
    },
  )

  s.byKey.set(key, entry)
  if (signal.aborted) {
    await destroyShellEntry(s, entry, "cancelled during shell startup")
    signal.throwIfAborted()
  }
  armIdleLease(s, entry)
  return entry
}

type FrameInput = {
  command: string
  explicitWorkdir?: string
  abort: AbortSignal
  onOutput?: (stream: "stdout" | "stderr", chunk: string) => void
  onBackgroundSettled?: BackgroundSettlementHandler
} & (
  | { timeoutMs: number; handoff?: never }
  | { handoff: { afterMs: number; leaseMs: number; yielded: boolean }; timeoutMs?: never }
)

function startFrameOnEntry(
  s: PersistentShellRegistryState,
  entry: ManagedPersistentShell,
  input: FrameInput & { eof?: boolean },
): { immediate: Promise<PersistentShellExecuteResult>; frameDone: Promise<void> } {
  input.abort.throwIfAborted()
  const inputSink = entry.inputSink
  if (entry.closed || !inputSink || !entry.supervisor.stdin?.writable) {
    const fail = destroyShellEntry(s, entry, "stale control pipe").then(() => {
      throw new Error(`Persistent shell '${entry.shellID}' closed before command admission`)
    })
    return { immediate: fail, frameDone: fail.catch(() => undefined) }
  }

  entry.busy = true
  entry.lastUsedAt = Date.now()
  entry.lastCommand = { text: input.command, startedAt: entry.lastUsedAt }
  const outputStart = entry.output.end
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer)
    entry.idleTimer = undefined
  }

  const worker = { shellID: entry.shellID, pid: entry.supervisor.pid ?? null }
  const token = randomUUID().replace(/-/g, "")
  const outMarkerPrefix = `\n__OC_OUT_${token}__:`
  const errMarker = `\n__OC_ERR_${token}__\n`
  const crlfErrMarker = `\n__OC_ERR_${token}__\r\n`
  const errMarkerMaxLen = Math.max(errMarker.length, crlfErrMarker.length)

  const flavor = detectPersistentShellFlavor(entry.shell)
  const combinedCommand = input.explicitWorkdir
    ? flavor === "powershell"
      ? `Set-Location -LiteralPath ${powerShellSingleQuote(input.explicitWorkdir)}; if ($?) {\n${input.command}\n}`
      : `cd -- ${posixShellQuote(
          process.platform === "win32" ? input.explicitWorkdir.replace(/\\/g, "/") : input.explicitWorkdir,
        )} && {\n${input.command}\n}`
    : input.command
  const normalizedLines = combinedCommand.replace(/\r\n/g, "\n").split("\n")
  const wirePayload = `__OC_BEGIN__ ${token} ${normalizedLines.length}\n${normalizedLines.join("\n")}\n`

  let stdoutBuf = ""
  let stderrBuf = ""
  let stdoutBufStart = 0
  let stderrBufStart = 0
  let stdoutDroppedBytes = 0
  let stderrDroppedBytes = 0
  let stdoutEmittedCursor = 0
  let stderrEmittedCursor = 0
  let stdoutScanCursor = 0
  let stderrScanCursor = 0
  let stdoutDone = false
  let stderrDone = false
  let cleanStdout = ""
  let cleanStderr = ""
  let parsedExitCode: number | null = null
  let parsedPwd = entry.cwd
  let activeOutputObserver = input.onOutput

  const emitCleanDelta = (stream: "stdout" | "stderr", delta: string) => {
    if (!delta) return
    entry.output.append(delta)
    activeOutputObserver?.(stream, delta)
  }

  const formatRetainedStream = (body: string, droppedBytes: number, streamName: "stdout" | "stderr"): string =>
    droppedBytes > 0
      ? `[... ${droppedBytes} bytes truncated from earlier persistent shell ${streamName} ...]\n${body}`
      : body

  const flushSafeLivePrefix = (stream: "stdout" | "stderr") => {
    const stdout = stream === "stdout"
    if (stdout ? stdoutDone : stderrDone) return
    const text = stdout ? stdoutBuf : stderrBuf
    const start = stdout ? stdoutEmittedCursor - stdoutBufStart : stderrEmittedCursor - stderrBufStart
    // Keep the pending marker and any split character for the next chunk.
    const end = text.length - (stdout ? outMarkerPrefix.length + 512 : errMarkerMaxLen + 16)
    if (end <= start) return
    const delta = sliceUtf16(text, start, end)
    if (stdout) stdoutEmittedCursor += delta.length
    else stderrEmittedCursor += delta.length
    emitCleanDelta(stream, delta)
  }

  const clampTailToRetainedCap = (
    body: string,
    droppedBytes: number,
  ): { body: string; droppedBytes: number } => {
    if (body.length <= MAX_RETAINED_SHELL_OUTPUT_CHARS) return { body, droppedBytes }
    let overflow = body.length - MAX_RETAINED_SHELL_OUTPUT_CHARS
    if (splitsSurrogatePair(body, overflow)) overflow++
    return {
      body: body.slice(overflow),
      droppedBytes: droppedBytes + Buffer.byteLength(body.slice(0, overflow), "utf8"),
    }
  }

  const trimBoundedBuffer = (stream: "stdout" | "stderr", force = false) => {
    const threshold = force ? MAX_RETAINED_SHELL_OUTPUT_CHARS : STREAM_TRIM_HIGH_WATER
    if (stream === "stdout" && !stdoutDone && stdoutBuf.length > threshold) {
      let overflow = stdoutBuf.length - MAX_RETAINED_SHELL_OUTPUT_CHARS
      if (splitsSurrogatePair(stdoutBuf, overflow)) overflow++
      stdoutDroppedBytes += Buffer.byteLength(stdoutBuf.slice(0, overflow), "utf8")
      stdoutBuf = stdoutBuf.slice(overflow)
      stdoutBufStart += overflow
      if (stdoutEmittedCursor < stdoutBufStart) stdoutEmittedCursor = stdoutBufStart
      if (stdoutScanCursor < stdoutBufStart) stdoutScanCursor = stdoutBufStart
    } else if (stream === "stderr" && !stderrDone && stderrBuf.length > threshold) {
      let overflow = stderrBuf.length - MAX_RETAINED_SHELL_OUTPUT_CHARS
      if (splitsSurrogatePair(stderrBuf, overflow)) overflow++
      stderrDroppedBytes += Buffer.byteLength(stderrBuf.slice(0, overflow), "utf8")
      stderrBuf = stderrBuf.slice(overflow)
      stderrBufStart += overflow
      if (stderrEmittedCursor < stderrBufStart) stderrEmittedCursor = stderrBufStart
      if (stderrScanCursor < stderrBufStart) stderrScanCursor = stderrBufStart
    }
  }

  let resolveFrameDone!: () => void
  const frameDone = new Promise<void>((resolve) => {
    resolveFrameDone = resolve
  })

  const immediate = new Promise<PersistentShellExecuteResult>((resolve, reject) => {
    let settled = false
    const command = entry.lastCommand
    let cancelTimeout: (() => void) | undefined
    let detachTimer: ReturnType<typeof setTimeout> | undefined
    const expireAfter = (ms: number) => armDeadlineTimer(Date.now() + ms, () => finalize({ kind: "timeout" }), true)

    const snapshotEmittedStream = (stream: "stdout" | "stderr"): string => {
      if (stream === "stdout") {
        if (stdoutDone) return cleanStdout
        const emittedEndLocal = Math.max(0, Math.min(stdoutBuf.length, stdoutEmittedCursor - stdoutBufStart))
        return formatRetainedStream(stdoutBuf.slice(0, emittedEndLocal), stdoutDroppedBytes, "stdout")
      }
      if (stderrDone) return cleanStderr
      const emittedEndLocal = Math.max(0, Math.min(stderrBuf.length, stderrEmittedCursor - stderrBufStart))
      return formatRetainedStream(stderrBuf.slice(0, emittedEndLocal), stderrDroppedBytes, "stderr")
    }

    const detachToBackground = (handoff: NonNullable<FrameInput["handoff"]>) => {
      if (settled || command.commandID) return
      command.commandID = randomUUID()
      if (handoff.yielded) cancelTimeout = expireAfter(handoff.leaseMs)
      activeOutputObserver = undefined
      input.abort.removeEventListener("abort", onAbort)
      resolve({
        stdout: snapshotEmittedStream("stdout"),
        commandID: command.commandID,
        stderr: snapshotEmittedStream("stderr"),
        exitCode: null,
        cwd: entry.cwd,
        ...worker,
        yielded: handoff.yielded,
        backgrounded: true,
        nextCursor: entry.output.end,
      })
    }

    const finalize = (stop?: FrameStop | { kind: "error"; error: unknown }) => {
      if (settled) return
      settled = true
      cancelTimeout?.()
      if (detachTimer) clearTimeout(detachTimer)
      input.abort.removeEventListener("abort", onAbort)
      entry.activeFrame = undefined
      // An exit observed during an existing stop or reset belongs to that
      // operation. A command that exits its own worker still owes a receipt.
      const closing = Boolean(entry.disposing)

      const finish = async () => {
        try {
          if (stop || input.eof) {
            await destroyShellEntry(s, entry, stop?.kind ?? "eof requested via process input", true)
          } else if (!entry.closed) {
            entry.cwd = parsedPwd
            armIdleLease(s, entry)
          }
          entry.busy = false
          entry.lastUsedAt = Date.now()
          entry.lastExitCode = parsedExitCode
          entry.commandCount += 1
          if (!closing && stop?.kind === "timeout") command.termination = stop.kind
          if (command.commandID) {
            if (!closing && (!stop || stop.kind === "timeout" || stop.kind === "exit") && input.onBackgroundSettled) {
              const outputTail = entry.output.notificationTail(outputStart)
              const settledEvent: PersistentShellBackgroundSettledEvent = {
                sessionID: entry.sessionID,
                shellID: entry.shellID,
                commandID: command.commandID,
                commandCount: entry.commandCount,
                termination: command.termination,
                closed: entry.closed,
                exitCode: parsedExitCode,
                cwd: entry.cwd,
                outputTail,
                isCurrent: () => s.byKey.get(entry.key) === entry && entry.lastCommand === command,
              }
              // Bind the receipt before a woken reader can observe this frame.
              try {
                command.collect = input.onBackgroundSettled(settledEvent)
              } catch {
                // An observer failure cannot change the physical command result.
              }
            }
            return
          }
          if (stop?.kind === "error") {
            reject(stop.error)
            return
          }
          if (!stdoutDone) trimBoundedBuffer("stdout", true)
          if (!stderrDone) trimBoundedBuffer("stderr", true)
          resolve({
            stdout: stdoutDone ? cleanStdout : formatRetainedStream(stdoutBuf, stdoutDroppedBytes, "stdout"),
            stderr: stderrDone ? cleanStderr : formatRetainedStream(stderrBuf, stderrDroppedBytes, "stderr"),
            exitCode: parsedExitCode,
            cwd: parsedPwd,
            ...worker,
            stopped: stop,
            yielded: false,
            backgrounded: false,
            nextCursor: entry.output.end,
          })
        } catch (error) {
          entry.busy = false
          const failure = stop?.kind === "error"
            ? new AggregateError([stop.error, error], "Persistent shell command and cleanup failed")
            : error
          // A detached frame has already returned its handle. Its failed cleanup
          // remains owned by the registry for explicit stop or retirement.
          if (command.commandID) log.error("Background shell settlement failed", { shellID: entry.shellID, error: failure })
          else reject(failure)
        } finally {
          // Readers waiting at the end need the settled page and its delivery callback.
          entry.output.notify()
          resolveFrameDone()
        }
      }
      void finish()
    }

    const tryCompleteFromMarkers = () => {
      if (!stdoutDone) {
        const searchFrom = Math.max(0, stdoutScanCursor - stdoutBufStart)
        const idx = stdoutBuf.indexOf(outMarkerPrefix, searchFrom)
        if (idx !== -1) {
          const lineEnd = stdoutBuf.indexOf("\n", idx + outMarkerPrefix.length)
          if (lineEnd !== -1) {
            const meta = stdoutBuf.slice(idx + outMarkerPrefix.length, lineEnd).replace(/\r$/, "")
            const colonIdx = meta.indexOf(":")
            if (colonIdx !== -1) {
              const codeNum = Number.parseInt(meta.slice(0, colonIdx), 10)
              parsedExitCode = Number.isFinite(codeNum) ? codeNum : 0
              parsedPwd = normalizeObservedPwd(meta.slice(colonIdx + 1), entry.cwd)
            } else {
              const codeNum = Number.parseInt(meta, 10)
              parsedExitCode = Number.isFinite(codeNum) ? codeNum : 0
            }
            // Strip `\n__OC_OUT_<token>__:<code...>\n` — if `idx === 0`, command emitted 0 bytes.
            const rawCleanBody = stdoutBuf.slice(0, idx)
            const cleanEndCursor = stdoutBufStart + idx
            if (cleanEndCursor > stdoutEmittedCursor) {
              const fromLocal = Math.max(0, stdoutEmittedCursor - stdoutBufStart)
              emitCleanDelta("stdout", rawCleanBody.slice(fromLocal))
              stdoutEmittedCursor = cleanEndCursor
            }
            const boundedStdout = clampTailToRetainedCap(rawCleanBody, stdoutDroppedBytes)
            stdoutDroppedBytes = boundedStdout.droppedBytes
            cleanStdout = formatRetainedStream(boundedStdout.body, stdoutDroppedBytes, "stdout")
            stdoutDone = true
          }
        } else {
          // Advance scan cursor linearly while preserving enough overlap for split markers.
          stdoutScanCursor = Math.max(stdoutScanCursor, stdoutBufStart + stdoutBuf.length - outMarkerPrefix.length)
        }
      }
      if (!stderrDone) {
        const searchFrom = Math.max(0, stderrScanCursor - stderrBufStart)
        let idx = stderrBuf.indexOf(errMarker, searchFrom)
        if (idx === -1) idx = stderrBuf.indexOf(crlfErrMarker, searchFrom)
        if (idx !== -1) {
          const rawCleanBody = stderrBuf.slice(0, idx)
          const cleanEndCursor = stderrBufStart + idx
          if (cleanEndCursor > stderrEmittedCursor) {
            const fromLocal = Math.max(0, stderrEmittedCursor - stderrBufStart)
            emitCleanDelta("stderr", rawCleanBody.slice(fromLocal))
            stderrEmittedCursor = cleanEndCursor
          }
          const boundedStderr = clampTailToRetainedCap(rawCleanBody, stderrDroppedBytes)
          stderrDroppedBytes = boundedStderr.droppedBytes
          cleanStderr = formatRetainedStream(boundedStderr.body, stderrDroppedBytes, "stderr")
          stderrDone = true
        } else {
          stderrScanCursor = Math.max(stderrScanCursor, stderrBufStart + stderrBuf.length - errMarkerMaxLen)
        }
      }
      if (stdoutDone && stderrDone) {
        finalize()
      }
    }

    // Capture the first signal before cleanup can trigger another cancellation.
    const onAbort = () => finalize({ kind: "abort", reason: input.abort.reason })

    entry.activeFrame = {
      token,
      onStdoutChunk(chunk) {
        stdoutBuf += chunk
        tryCompleteFromMarkers()
        flushSafeLivePrefix("stdout")
        trimBoundedBuffer("stdout")
      },
      onStderrChunk(chunk) {
        stderrBuf += chunk
        tryCompleteFromMarkers()
        flushSafeLivePrefix("stderr")
        trimBoundedBuffer("stderr")
      },
      onProcessExit(code) {
        if (!stdoutDone) {
          const endCursor = stdoutBufStart + stdoutBuf.length
          if (endCursor > stdoutEmittedCursor) {
            const fromLocal = Math.max(0, stdoutEmittedCursor - stdoutBufStart)
            emitCleanDelta("stdout", stdoutBuf.slice(fromLocal))
            stdoutEmittedCursor = endCursor
          }
          cleanStdout = formatRetainedStream(stdoutBuf, stdoutDroppedBytes, "stdout")
        }
        if (!stderrDone) {
          const endCursor = stderrBufStart + stderrBuf.length
          if (endCursor > stderrEmittedCursor) {
            const fromLocal = Math.max(0, stderrEmittedCursor - stderrBufStart)
            emitCleanDelta("stderr", stderrBuf.slice(fromLocal))
            stderrEmittedCursor = endCursor
          }
          cleanStderr = formatRetainedStream(stderrBuf, stderrDroppedBytes, "stderr")
        }
        parsedExitCode ??= code
        finalize({ kind: "exit" })
      },
      onProcessError(error) {
        finalize({ kind: "error", error })
      },
    }

    input.abort.addEventListener("abort", onAbort, { once: true })

    const { handoff } = input
    if (handoff) {
      // Explicit background starts its lease now. A yield starts it only on handoff.
      if (!handoff.yielded) cancelTimeout = expireAfter(handoff.leaseMs)
      detachTimer = setTimeout(() => detachToBackground(handoff), handoff.afterMs)
      detachTimer.unref?.()
    } else {
      cancelTimeout = expireAfter(input.timeoutMs)
    }

    void inputSink.write(Buffer.from(wirePayload)).catch((error) => {
      if (!settled) finalize({ kind: "error", error })
    })
  })

  return { immediate, frameDone }
}

async function execute(input: FrameInput & {
  sessionID: string
  shellID: string
  reset?: boolean
  spawnInput: PersistentShellSpawnInput
}): Promise<PersistentShellExecuteResult> {
  input.abort.throwIfAborted()
  if (!isPersistentShellSupported(input.spawnInput.shell)) {
    throw new Error(
      `Persistent shell sessions (shell_id='${input.shellID}') require a POSIX shell (bash/zsh/sh) or PowerShell (pwsh/powershell), but current shell is '${input.spawnInput.shell}'.`,
    )
  }
  const s = registryState()
  const key = shellKey(input.sessionID, input.shellID)
  // Interrupt a detached frame immediately, but register the new operation
  // before waiting for cleanup so retirement also owns a pending reset.
  const running = input.reset ? s.byKey.get(key) : undefined
  const interrupt = running?.busy && !running.closed
    ? Promise.allSettled([destroyShellEntry(s, running, "explicit reset_shell")])
    : undefined
  return new Promise<PersistentShellExecuteResult>((resolve, reject) => {
    void serializeKeyOperation(s, input, async (abort) => {
      if (interrupt) {
        const [settlement] = await interrupt
        if (settlement.status === "rejected") throw settlement.reason
        abort.throwIfAborted()
      }
      const existing = s.byKey.get(key)
      const policyDrifted = Boolean(
        existing &&
          !existing.closed &&
          input.spawnInput.sandboxFingerprint !== undefined &&
          existing.sandboxFingerprint !== input.spawnInput.sandboxFingerprint,
      )
      if (existing && (input.reset || policyDrifted)) {
        await destroyShellEntry(s, existing, input.reset ? "explicit reset_shell" : "sandbox policy changed")
      }
      const activeEntry = await ensurePersistentShell(s, input.sessionID, input.shellID, input.spawnInput, abort)
      if (abort.aborted && activeEntry !== existing) {
        await destroyShellEntry(s, activeEntry, "cancelled during shell startup")
      }
      const frame = startFrameOnEntry(s, activeEntry, { ...input, abort })
      frame.immediate.then(resolve, reject)
      await frame.frameDone
    }, input.abort).catch(reject)
  })
}

function* openShells(sessionID: string) {
  for (const entry of registryState().byKey.values()) {
    if (entry.sessionID === sessionID && !entry.closed) yield entry
  }
}

function openCount(sessionID: string) {
  let count = 0
  for (const _shell of openShells(sessionID)) count++
  return count
}

function list(sessionID: string): PersistentShellSnapshot[] {
  return [...openShells(sessionID)]
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(shellSnapshot)
}

function findEntry(sessionID: string, identifier: string | number, includeClosed = false): ManagedPersistentShell | undefined {
  const s = registryState()
  if (typeof identifier === "string") {
    const trimmed = identifier.trim()
    if (!trimmed) return undefined
    const shellID = trimmed.startsWith("shell:") ? trimmed.slice("shell:".length).trim() : trimmed
    if (shellID) {
      const exact = s.byKey.get(shellKey(sessionID, shellID))
      if (exact && (!exact.closed || includeClosed)) return exact
    }
    if (!/^\d+$/.test(trimmed)) return undefined
    identifier = Number(trimmed)
  }
  if (!Number.isInteger(identifier) || identifier <= 0) return undefined
  return [...s.byKey.values()].findLast((entry) =>
    entry.sessionID === sessionID && (!entry.closed || includeClosed) && entry.supervisor.pid === identifier,
  )
}

function find(sessionID: string, identifier: string | number): PersistentShellSnapshot | undefined {
  const entry = findEntry(sessionID, identifier)
  return entry && shellSnapshot(entry)
}

function planWorkdir(root: string, input: { workdir?: string; shell_id?: string }, sessionID?: string) {
  const existing = sessionID && input.shell_id ? find(sessionID, "shell:" + input.shell_id) : undefined
  const raw = input.workdir || existing?.cwd || root
  const native = process.platform === "win32" ? Filesystem.windowsPath(raw) : raw
  return { cwd: path.resolve(root, native), existing }
}

function shellSnapshot(entry: ManagedPersistentShell): PersistentShellSnapshot {
  return {
    sessionID: entry.sessionID,
    shellID: entry.shellID,
    commandID: entry.lastCommand.commandID,
    pid: entry.supervisor.pid ?? null,
    shell: entry.shell,
    cwd: entry.cwd,
    ...(entry.sandboxFingerprint !== undefined ? { sandboxFingerprint: entry.sandboxFingerprint } : {}),
    ...(entry.sandboxBackend !== undefined ? { sandboxBackend: entry.sandboxBackend } : {}),
    createdAt: entry.createdAt,
    lastUsedAt: entry.lastUsedAt,
    commandCount: entry.commandCount,
    busy: entry.busy,
    outputBytes: entry.output.outputBytes,
    bufferStartCursor: entry.output.start,
    retainedChars: entry.output.end - entry.output.start,
    lastExitCode: entry.lastExitCode,
  }
}

async function readOutput(input: ProcessReadOptions & {
  sessionID: string
  shellID: string | number
}): Promise<BackgroundProcessReadResult | undefined> {
  const entry = findEntry(input.sessionID, input.shellID, true)
  if (!entry) return
  const wait = entry.output.waitAtEnd(`Persistent shell 'shell:${entry.shellID}'`, entry.busy, input)
  if (wait) await wait
  return outputPage(entry, input.cursor ?? 0, input)
}

function outputPage(entry: ManagedPersistentShell, cursor: number, input: ProcessReadOptions): BackgroundProcessReadResult {
  const page = { snapshot: toShellProcessSnapshot(entry), ...entry.output.page(cursor, input.maxChars) }
  if (!entry.busy) collectProcessReceipt(entry.lastCommand.collect, input.delivery)
  return page
}

async function writeInput(input: Omit<ProcessReadOptions, "cursor"> & {
  sessionID: string
  shellID: string | number
  data: string
  eof?: boolean
  onBackgroundSettled?: BackgroundSettlementHandler
}): Promise<BackgroundProcessReadResult | undefined> {
  const entry = findEntry(input.sessionID, input.shellID)
  if (!entry) return undefined
  if (entry.busy) {
    throw new Error(
      `Persistent shell 'shell:${entry.shellID}' is busy. Input starts a new command only when the shell is idle. ` +
        `To wait for new output, call process(action='output', process_id='shell:${entry.shellID}', cursor=${entry.output.end}, wait_ms=15000).`,
    )
  }
  const s = registryState()
  return new Promise<BackgroundProcessReadResult>((resolve, reject) => {
    void serializeKeyOperation(s, entry, async (abort) => {
      if (entry.closed) {
        throw new Error(`Persistent shell 'shell:${entry.shellID}' closed before input admission.`)
      }
      const cursor = entry.output.end
      if (input.eof && input.data.trim().length === 0) {
        await destroyShellEntry(s, entry, "eof requested via process input")
        resolve(outputPage(entry, cursor, input))
        return
      }
      const frame = startFrameOnEntry(s, entry, {
        command: input.data.replace(/\r?\n$/, ""),
        handoff: {
          afterMs: Math.max(50, Math.min(input.waitMs ?? 1_000, PROCESS_WAIT_MAX_MS)),
          leaseMs: DEFAULT_BASH_BACKGROUND_LEASE_MS,
          yielded: true,
        },
        eof: input.eof,
        onBackgroundSettled: input.onBackgroundSettled,
        abort,
      })
      try {
        await frame.immediate
        resolve(outputPage(entry, cursor, input))
      } finally {
        await frame.frameDone
      }
    }, input.abort).catch(reject)
  })
}

async function stop(sessionID: string, identifier: string | number, { abort, delivery }: Pick<ProcessReadOptions, "abort" | "delivery"> = {}) {
  abort?.throwIfAborted()
  const entry = findEntry(sessionID, identifier, true)
  if (!entry) return
  const s = registryState()
  // A queued reset can replace this name. Only stop the worker we resolved.
  const close = () => destroyShellEntry(s, entry, "process tool stop")
  if (entry.busy) await close()
  else await serializeKeyOperation(s, entry, close, abort)
  collectProcessReceipt(entry.lastCommand.collect, delivery)
  return entry.shellID
}

function disposeSession(sessionID: string, reason = "session disposed", directory?: string) {
  const s = registryState.peek(currentScopeKey(directory))
  return s ? disposeInState(s, reason, sessionID) : Promise.resolve()
}

function* busySessionIDs() {
  for (const { state } of registryState.inspectAll()) {
    for (const queue of state.keyQueues.values()) yield queue.sessionID
  }
}

function bindDisposeAll(reason = "explicit disposeAll") {
  const scope = currentScopeKey()
  return () => {
    const s = registryState.peek(scope)
    return s ? disposeInState(s, reason) : Promise.resolve()
  }
}

export const PersistentShellRegistry = {
  MAX_SHELLS_PER_SESSION,
  MAX_TOTAL_SHELLS,
  execute,
  openCount,
  list,
  find,
  planWorkdir,
  busySessionIDs,
  readOutput,
  writeInput,
  stop,
  disposeSession,
  bindDisposeAll,
  disposeAll: (reason?: string) => bindDisposeAll(reason)(),
  detectPersistentShellFlavor,
  isPersistentShellSupported,
}
