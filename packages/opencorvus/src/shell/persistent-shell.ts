import { Buffer } from "node:buffer"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { StringDecoder } from "node:string_decoder"
import { ProjectInstanceContext } from "@/project/instance-context"
import { State } from "@/project/state"
import { Filesystem } from "@/util/filesystem"
import { Log } from "@/util/log"
import { splitsSurrogatePair } from "@/util/utf8"
import { ProcessSupervisor } from "./process-supervisor"

const log = Log.create({ service: "persistent-shell" })

const MAX_SHELLS_PER_SESSION = 8
const MAX_TOTAL_SHELLS = 32
const MAX_RETAINED_STREAM_CHARS = 512 * 1024
const STREAM_TRIM_HIGH_WATER = MAX_RETAINED_STREAM_CHARS + 128 * 1024
const DEFAULT_IDLE_LEASE_MS = 60 * 60 * 1_000
const STANDALONE_STATE_KEY = "__standalone_persistent_shell_registry__"

export interface PersistentShellSnapshot {
  readonly sessionID: string
  readonly shellID: string
  readonly pid: number | null
  readonly shell: string
  readonly cwd: string
  readonly sandboxFingerprint?: string
  readonly sandboxBackend?: string
  readonly createdAt: number
  readonly lastUsedAt: number
  readonly commandCount: number
  readonly busy: boolean
}

export interface PersistentShellExecuteResult {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number | null
  readonly cwd: string
  readonly timedOut: boolean
  readonly aborted: boolean
  readonly shellID: string
  readonly shellExited: boolean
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
  readonly closeResources?: () => Promise<void>
  cwd: string
  readonly createdAt: number
  lastUsedAt: number
  commandCount: number
  busy: boolean
  closed: boolean
  idleTimer?: ReturnType<typeof setTimeout>
  activeFrame?: ActiveFrameHandler
  disposing?: Promise<void>
}

interface PersistentShellRegistryState {
  byKey: Map<string, ManagedPersistentShell>
  bySession: Map<string, Set<string>>
  keyQueues: Map<string, Promise<void>>
}

function currentScopeKey(): string {
  const active = ProjectInstanceContext.tryUse()
  return active ? Filesystem.resolve(active.directory) : STANDALONE_STATE_KEY
}

export type PersistentShellFlavor = "posix" | "powershell" | "unsupported"

export function detectPersistentShellFlavor(shellPath: string): PersistentShellFlavor {
  const base = path.basename(shellPath).replace(/\.exe$/i, "").toLowerCase()
  if (!base || base === "cmd") return "unsupported"
  if (base === "pwsh" || base === "powershell") return "powershell"
  return "posix"
}

export function isPosixPersistentShellSupported(shellPath: string): boolean {
  return detectPersistentShellFlavor(shellPath) === "posix"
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
    `  \\printf '\\n__OC_OUT_%s__:%d:%s\\n' "$__oc_tok" "$__oc_ec" "$PWD"`,
    `  \\printf '\\n__OC_ERR_%s__\\n' "$__oc_tok" >&2`,
    `done`,
  ].join("\n")
}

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
    `$__oc_utf8 = [System.Text.UTF8Encoding]::new($false)`,
    `[Console]::InputEncoding = $__oc_utf8`,
    `[Console]::OutputEncoding = $__oc_utf8`,
    `$OutputEncoding = $__oc_utf8`,
    `$ErrorActionPreference = 'Continue'`,
    `$__oc_in = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), $__oc_utf8)`,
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

async function destroyShellEntry(
  s: PersistentShellRegistryState,
  entry: ManagedPersistentShell,
  reason: string,
): Promise<void> {
  if (entry.disposing) return entry.disposing
  entry.closed = true
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer)
    entry.idleTimer = undefined
  }
  if (s.byKey.get(entry.key) === entry) {
    s.byKey.delete(entry.key)
    const ids = s.bySession.get(entry.sessionID)
    ids?.delete(entry.key)
    if (ids?.size === 0) s.bySession.delete(entry.sessionID)
  }
  entry.disposing = (async () => {
    const errors: unknown[] = []
    try {
      entry.supervisor.stdin?.end()
    } catch {
      // Ignore already-closed control pipe.
    }
    try {
      await ProcessSupervisor.terminateAndWaitForExit(entry.supervisor, `persistent shell (${entry.shellID}): ${reason}`)
    } catch (error) {
      errors.push(error)
    }
    if (entry.closeResources) {
      try {
        await entry.closeResources()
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
    }
  })()
  return entry.disposing
}

async function disposeAllInState(s: PersistentShellRegistryState, reason: string): Promise<void> {
  const entries = [...s.byKey.values()]
  s.byKey.clear()
  s.bySession.clear()
  // Keep in-flight `keyQueues` chains intact so concurrent callers finish serializing
  // and self-clean via `.finally()` instead of racing past an active cold start.
  await Promise.allSettled(entries.map((entry) => destroyShellEntry(s, entry, reason)))
}

const registryState = State.create<PersistentShellRegistryState>(
  currentScopeKey,
  () => ({
    byKey: new Map(),
    bySession: new Map(),
    keyQueues: new Map(),
  }),
  async (s) => {
    await disposeAllInState(s, "instance disposed")
  },
  "persistent-shell-registry",
)

function serializeKeyOperation<T>(
  s: PersistentShellRegistryState,
  key: string,
  operation: () => Promise<T>,
): Promise<T> {
  const prev = s.keyQueues.get(key) ?? Promise.resolve()
  const run = prev.then(operation, operation)
  const settled = run.then(
    () => undefined,
    () => undefined,
  )
  s.keyQueues.set(key, settled)
  void settled.finally(() => {
    if (s.keyQueues.get(key) === settled) {
      s.keyQueues.delete(key)
    }
  })
  return run
}

function armIdleLease(s: PersistentShellRegistryState, entry: ManagedPersistentShell, leaseMs = DEFAULT_IDLE_LEASE_MS) {
  if (entry.idleTimer) clearTimeout(entry.idleTimer)
  entry.idleTimer = setTimeout(() => {
    if (!entry.busy && !entry.closed) {
      void destroyShellEntry(s, entry, "idle lease expired")
    }
  }, leaseMs)
  entry.idleTimer.unref?.()
}

function normalizeObservedPwd(rawPwd: string, fallbackCwd: string): string {
  const trimmed = rawPwd.trim()
  if (!trimmed) return fallbackCwd
  const nativePath = process.platform === "win32" ? Filesystem.windowsPath(trimmed) : trimmed
  return path.isAbsolute(nativePath) ? path.normalize(nativePath) : fallbackCwd
}

async function ensurePersistentShell(
  s: PersistentShellRegistryState,
  sessionID: string,
  shellID: string,
  spawnInput: PersistentShellSpawnInput,
): Promise<ManagedPersistentShell> {
  const key = shellKey(sessionID, shellID)
  const existing = s.byKey.get(key)
  if (existing && !existing.closed) {
    return existing
  }

  let sessionKeys = s.bySession.get(sessionID)
  if (sessionKeys && sessionKeys.size >= MAX_SHELLS_PER_SESSION) {
    const idleCandidate = [...sessionKeys]
      .map((k) => s.byKey.get(k))
      .filter((item): item is ManagedPersistentShell => Boolean(item && !item.busy))
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0]
    if (!idleCandidate) {
      throw new Error(
        `Session ${sessionID} already has ${MAX_SHELLS_PER_SESSION} active persistent shells; reset or close one before opening '${shellID}'.`,
      )
    }
    await destroyShellEntry(s, idleCandidate, "session shell cap eviction")
  }

  if (s.byKey.size >= MAX_TOTAL_SHELLS) {
    const globalIdleCandidate = [...s.byKey.values()]
      .filter((item) => !item.busy && !item.closed)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0]
    if (!globalIdleCandidate) {
      throw new Error(
        `Persistent shell registry already has ${MAX_TOTAL_SHELLS} active shells across sessions; wait for one to finish or reset an existing shell before opening '${shellID}'.`,
      )
    }
    await destroyShellEntry(s, globalIdleCandidate, "global shell cap eviction")
  }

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
    closeResources: spawnInput.closeResources,
    cwd: spawnInput.cwd,
    createdAt: now,
    lastUsedAt: now,
    commandCount: 0,
    busy: false,
    closed: false,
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
      void destroyShellEntry(s, entry, "worker exited")
    },
    (error) => {
      entry.closed = true
      entry.activeFrame?.onProcessError(error)
      void destroyShellEntry(s, entry, "worker error")
    },
  )

  s.byKey.set(key, entry)
  sessionKeys = s.bySession.get(sessionID)
  if (!sessionKeys) {
    sessionKeys = new Set()
    s.bySession.set(sessionID, sessionKeys)
  }
  sessionKeys.add(key)
  armIdleLease(s, entry)
  return entry
}

async function runFrameOnEntry(
  s: PersistentShellRegistryState,
  entry: ManagedPersistentShell,
  input: {
    command: string
    explicitWorkdir?: string
    timeoutMs: number
    abort: AbortSignal
    onOutput?: (stream: "stdout" | "stderr", chunk: string) => void
  },
): Promise<PersistentShellExecuteResult> {
  if (entry.closed || !entry.supervisor.stdin || !entry.supervisor.stdin.writable) {
    await destroyShellEntry(s, entry, "stale control pipe")
    throw new Error(`Persistent shell '${entry.shellID}' closed before command admission`)
  }

  entry.busy = true
  entry.lastUsedAt = Date.now()
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer)
    entry.idleTimer = undefined
  }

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
  let timedOut = false
  let aborted = false
  let shellExited = false

  const formatRetainedStream = (body: string, droppedBytes: number, streamName: "stdout" | "stderr"): string =>
    droppedBytes > 0
      ? `[... ${droppedBytes} bytes truncated from earlier persistent shell ${streamName} ...]\n${body}`
      : body

  const flushSafeLivePrefix = (stream: "stdout" | "stderr") => {
    if (!input.onOutput) return
    if (stream === "stdout" && !stdoutDone) {
      // Hold back enough tail characters so partial marker bytes never leak into live preview.
      const safeEndCursor = stdoutBufStart + stdoutBuf.length - (outMarkerPrefix.length + 512)
      if (safeEndCursor > stdoutEmittedCursor) {
        const fromLocal = Math.max(0, stdoutEmittedCursor - stdoutBufStart)
        const toLocal = Math.max(fromLocal, safeEndCursor - stdoutBufStart)
        const delta = stdoutBuf.slice(fromLocal, toLocal)
        stdoutEmittedCursor = stdoutBufStart + toLocal
        if (delta) input.onOutput("stdout", delta)
      }
    } else if (stream === "stderr" && !stderrDone) {
      const safeEndCursor = stderrBufStart + stderrBuf.length - (errMarkerMaxLen + 16)
      if (safeEndCursor > stderrEmittedCursor) {
        const fromLocal = Math.max(0, stderrEmittedCursor - stderrBufStart)
        const toLocal = Math.max(fromLocal, safeEndCursor - stderrBufStart)
        const delta = stderrBuf.slice(fromLocal, toLocal)
        stderrEmittedCursor = stderrBufStart + toLocal
        if (delta) input.onOutput("stderr", delta)
      }
    }
  }

  const clampTailToRetainedCap = (
    body: string,
    droppedBytes: number,
  ): { body: string; droppedBytes: number } => {
    if (body.length <= MAX_RETAINED_STREAM_CHARS) return { body, droppedBytes }
    let overflow = body.length - MAX_RETAINED_STREAM_CHARS
    if (splitsSurrogatePair(body, overflow)) overflow++
    return {
      body: body.slice(overflow),
      droppedBytes: droppedBytes + Buffer.byteLength(body.slice(0, overflow), "utf8"),
    }
  }

  const trimBoundedBuffer = (stream: "stdout" | "stderr", force = false) => {
    const threshold = force ? MAX_RETAINED_STREAM_CHARS : STREAM_TRIM_HIGH_WATER
    if (stream === "stdout" && !stdoutDone && stdoutBuf.length > threshold) {
      let overflow = stdoutBuf.length - MAX_RETAINED_STREAM_CHARS
      if (splitsSurrogatePair(stdoutBuf, overflow)) overflow++
      stdoutDroppedBytes += Buffer.byteLength(stdoutBuf.slice(0, overflow), "utf8")
      stdoutBuf = stdoutBuf.slice(overflow)
      stdoutBufStart += overflow
      if (stdoutEmittedCursor < stdoutBufStart) stdoutEmittedCursor = stdoutBufStart
      if (stdoutScanCursor < stdoutBufStart) stdoutScanCursor = stdoutBufStart
    } else if (stream === "stderr" && !stderrDone && stderrBuf.length > threshold) {
      let overflow = stderrBuf.length - MAX_RETAINED_STREAM_CHARS
      if (splitsSurrogatePair(stderrBuf, overflow)) overflow++
      stderrDroppedBytes += Buffer.byteLength(stderrBuf.slice(0, overflow), "utf8")
      stderrBuf = stderrBuf.slice(overflow)
      stderrBufStart += overflow
      if (stderrEmittedCursor < stderrBufStart) stderrEmittedCursor = stderrBufStart
      if (stderrScanCursor < stderrBufStart) stderrScanCursor = stderrBufStart
    }
  }

  return await new Promise<PersistentShellExecuteResult>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const finalize = (outcome: { destroyReason?: string; error?: unknown }) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      input.abort.removeEventListener("abort", onAbort)
      entry.activeFrame = undefined
      entry.busy = false
      entry.lastUsedAt = Date.now()
      entry.commandCount += 1

      const finish = async () => {
        if (outcome.destroyReason) {
          await destroyShellEntry(s, entry, outcome.destroyReason)
        } else if (!entry.closed) {
          entry.cwd = parsedPwd
          armIdleLease(s, entry)
        }
        if (outcome.error) {
          reject(outcome.error)
          return
        }
        if (!stdoutDone) trimBoundedBuffer("stdout", true)
        if (!stderrDone) trimBoundedBuffer("stderr", true)
        resolve({
          stdout: stdoutDone ? cleanStdout : formatRetainedStream(stdoutBuf, stdoutDroppedBytes, "stdout"),
          stderr: stderrDone ? cleanStderr : formatRetainedStream(stderrBuf, stderrDroppedBytes, "stderr"),
          exitCode: parsedExitCode,
          cwd: parsedPwd,
          timedOut,
          aborted,
          shellID: entry.shellID,
          shellExited,
        })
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
            if (input.onOutput) {
              const cleanEndCursor = stdoutBufStart + idx
              if (cleanEndCursor > stdoutEmittedCursor) {
                const fromLocal = Math.max(0, stdoutEmittedCursor - stdoutBufStart)
                input.onOutput("stdout", rawCleanBody.slice(fromLocal))
                stdoutEmittedCursor = cleanEndCursor
              }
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
          if (input.onOutput) {
            const cleanEndCursor = stderrBufStart + idx
            if (cleanEndCursor > stderrEmittedCursor) {
              const fromLocal = Math.max(0, stderrEmittedCursor - stderrBufStart)
              input.onOutput("stderr", rawCleanBody.slice(fromLocal))
              stderrEmittedCursor = cleanEndCursor
            }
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
        finalize({})
      }
    }

    const onAbort = () => {
      aborted = true
      finalize({ destroyReason: "command aborted" })
    }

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
        shellExited = true
        if (!stdoutDone) {
          if (input.onOutput) {
            const endCursor = stdoutBufStart + stdoutBuf.length
            if (endCursor > stdoutEmittedCursor) {
              const fromLocal = Math.max(0, stdoutEmittedCursor - stdoutBufStart)
              input.onOutput("stdout", stdoutBuf.slice(fromLocal))
              stdoutEmittedCursor = endCursor
            }
          }
          cleanStdout = formatRetainedStream(stdoutBuf, stdoutDroppedBytes, "stdout")
        }
        if (!stderrDone) {
          if (input.onOutput) {
            const endCursor = stderrBufStart + stderrBuf.length
            if (endCursor > stderrEmittedCursor) {
              const fromLocal = Math.max(0, stderrEmittedCursor - stderrBufStart)
              input.onOutput("stderr", stderrBuf.slice(fromLocal))
              stderrEmittedCursor = endCursor
            }
          }
          cleanStderr = formatRetainedStream(stderrBuf, stderrDroppedBytes, "stderr")
        }
        parsedExitCode ??= code
        finalize({ destroyReason: "shell exited during command" })
      },
      onProcessError(error) {
        shellExited = true
        finalize({ destroyReason: "shell process error", error })
      },
    }

    if (input.abort.aborted) {
      onAbort()
      return
    }
    input.abort.addEventListener("abort", onAbort, { once: true })

    timer = setTimeout(() => {
      timedOut = true
      finalize({ destroyReason: `timeout ${input.timeoutMs}ms` })
    }, input.timeoutMs)
    timer.unref?.()

    entry.supervisor.stdin!.write(wirePayload, "utf8", (err) => {
      if (err && !settled) {
        shellExited = true
        finalize({ destroyReason: "stdin write failed", error: err })
      }
    })
  })
}

async function execute(input: {
  sessionID: string
  shellID: string
  reset?: boolean
  command: string
  explicitWorkdir?: string
  timeoutMs: number
  abort: AbortSignal
  spawnInput: PersistentShellSpawnInput
  onOutput?: (stream: "stdout" | "stderr", chunk: string) => void
}): Promise<PersistentShellExecuteResult> {
  if (!isPersistentShellSupported(input.spawnInput.shell)) {
    throw new Error(
      `Persistent shell sessions (shell_id='${input.shellID}') require a POSIX shell (bash/zsh/sh) or PowerShell (pwsh/powershell), but current shell is '${input.spawnInput.shell}'.`,
    )
  }
  const s = registryState()
  const key = shellKey(input.sessionID, input.shellID)
  // Serialize creation, reset/policy teardown, and frame execution per `(sessionID, shellID)`
  // so concurrent cold starts never leak orphan shells and `reset_shell` never kills an in-flight command.
  return serializeKeyOperation(s, key, async () => {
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
    const activeEntry = await ensurePersistentShell(s, input.sessionID, input.shellID, input.spawnInput)
    return runFrameOnEntry(s, activeEntry, {
      command: input.command,
      explicitWorkdir: input.explicitWorkdir,
      timeoutMs: input.timeoutMs,
      abort: input.abort,
      onOutput: input.onOutput,
    })
  })
}

function list(sessionID: string): PersistentShellSnapshot[] {
  const s = registryState()
  const keys = s.bySession.get(sessionID)
  if (!keys) return []
  return [...keys]
    .map((k) => s.byKey.get(k))
    .filter((entry): entry is ManagedPersistentShell => Boolean(entry && !entry.closed))
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((entry) => ({
      sessionID: entry.sessionID,
      shellID: entry.shellID,
      pid: entry.supervisor.pid ?? null,
      shell: entry.shell,
      cwd: entry.cwd,
      ...(entry.sandboxFingerprint !== undefined ? { sandboxFingerprint: entry.sandboxFingerprint } : {}),
      ...(entry.sandboxBackend !== undefined ? { sandboxBackend: entry.sandboxBackend } : {}),
      createdAt: entry.createdAt,
      lastUsedAt: entry.lastUsedAt,
      commandCount: entry.commandCount,
      busy: entry.busy,
    }))
}

async function reset(sessionID: string, shellID: string): Promise<boolean> {
  const s = registryState()
  const key = shellKey(sessionID, shellID)
  return serializeKeyOperation(s, key, async () => {
    const entry = s.byKey.get(key)
    if (!entry) return false
    await destroyShellEntry(s, entry, "explicit reset")
    return true
  })
}

async function disposeSession(sessionID: string): Promise<void> {
  const s = registryState()
  const keys = s.bySession.get(sessionID)
  if (!keys) return
  const entries = [...keys]
    .map((k) => s.byKey.get(k))
    .filter((entry): entry is ManagedPersistentShell => Boolean(entry))
  s.bySession.delete(sessionID)
  for (const entry of entries) {
    s.byKey.delete(entry.key)
  }
  await Promise.allSettled(entries.map((entry) => destroyShellEntry(s, entry, "session disposed")))
}

async function disposeAll(reason = "explicit disposeAll"): Promise<void> {
  await disposeAllInState(registryState(), reason)
}

export const PersistentShellRegistry = {
  MAX_SHELLS_PER_SESSION,
  MAX_TOTAL_SHELLS,
  execute,
  list,
  reset,
  disposeSession,
  disposeAll,
  detectPersistentShellFlavor,
  isPersistentShellSupported,
  isPosixPersistentShellSupported,
}
