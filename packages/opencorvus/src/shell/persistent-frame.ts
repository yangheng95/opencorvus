import { Shell } from "./shell"
import { posixShellQuote, powerShellSingleQuote } from "./persistent-worker"
import { Buffer } from "node:buffer"
import { randomUUID } from "node:crypto"
import path from "node:path"
import type { nodeProcessByteSink } from "@opencorvus-ai/util/process-node"
import { armDeadlineTimer } from "@/util/deadline-timer"
import { MAX_RETAINED_SHELL_OUTPUT_CHARS, type ProcessOutput } from "./process-output"
import { Filesystem } from "@/util/filesystem"
import { Log } from "@/util/log"
import type { FifoPermitPool } from "@/util/queue"
import { sliceUtf16, splitsSurrogatePair } from "@/util/utf8"
import { ProcessSupervisor } from "./process-supervisor"

export const log = Log.create({ service: "persistent-shell" })
const STREAM_TRIM_HIGH_WATER = MAX_RETAINED_SHELL_OUTPUT_CHARS + 128 * 1024
const DEFAULT_IDLE_LEASE_MS = 60 * 60 * 1_000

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

export type BackgroundSettlementHandler = (event: PersistentShellBackgroundSettledEvent) => (() => void) | undefined

type TimeoutStop = {
  kind: "timeout"
  elapsedMs: number
  firstOutMs?: number
  firstErrMs?: number
  stdoutDone: boolean
  stderrDone: boolean
}
type FrameStop = TimeoutStop | { kind: "exit" } | { kind: "abort"; reason: unknown }

export interface PersistentShellExecuteResult {
  readonly reused?: boolean
  readonly policyDrifted?: boolean
  readonly sandboxBackend?: string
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
  readonly deadlineAt?: number
  readonly acquireResources?: () => Promise<() => Promise<void>>
  readonly wrapCommand?: (workerScript: string) => string
  readonly spawn: (options: {
    command: string
    signal: AbortSignal
    deadlineAt?: number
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
  onProcessExit(exitCode: number | null, failure?: unknown): void
}

export interface ManagedPersistentShell {
  readonly occurrence: string
  evicting?: boolean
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
  drained?: Promise<void>
}

export interface PersistentShellRegistryState {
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

export type PersistentShellFlavor = "posix" | "powershell" | "unsupported"

export function detectPersistentShellFlavor(shellPath: string): PersistentShellFlavor {
  const base = (shellPath.split(/[\\/]/).filter(Boolean).pop() ?? "").replace(/\.exe$/i, "").toLowerCase()
  if (!base || base === "cmd" || Shell.isBlacklistedShell(base)) return "unsupported"
  if (base === "pwsh" || base === "powershell") return "powershell"
  return "posix"
}

export function isPersistentShellSupported(shellPath: string): boolean {
  return detectPersistentShellFlavor(shellPath) !== "unsupported"
}

export async function destroyShellEntry(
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
      await entry.drained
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

export function armIdleLease(s: PersistentShellRegistryState, entry: ManagedPersistentShell, leaseMs = DEFAULT_IDLE_LEASE_MS) {
  if (entry.idleTimer) clearTimeout(entry.idleTimer)
  entry.idleTimer = setTimeout(() => {
    if (!entry.busy && !entry.closed) {
      void destroyShellEntry(s, entry, "idle lease expired").catch((error) => log.error("Persistent shell cleanup failed", { error }))
    }
  }, leaseMs)
  entry.idleTimer.unref?.()
}

function normalizeObservedPwd(rawPwd: string, fallbackCwd: string): string {
  const nativePath = process.platform === "win32" ? Filesystem.windowsPath(rawPwd) : rawPwd
  if (process.platform === "win32") {
    const normalized = path.normalize(nativePath)
    if (!/^[A-Za-z]:[\\/]/.test(normalized) && !normalized.startsWith("\\\\")) return fallbackCwd
    return normalized
  }
  return path.isAbsolute(nativePath) ? nativePath : fallbackCwd
}

export type FrameInput = {
  command: string
  explicitWorkdir?: string
  abort: AbortSignal
  onOutput?: (stream: "stdout" | "stderr", chunk: string) => void
  onBackgroundSettled?: BackgroundSettlementHandler
} & (
  | { timeoutMs: number; handoff?: never }
  | { handoff: { afterMs: number; leaseMs: number; yielded: boolean }; timeoutMs?: never }
)

export function startFrameOnEntry(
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
  // Native Windows PowerShell ignores wildcard-bearing initial cwd (e.g. `AU [draft]`)
  // and starts in System32\WindowsPowerShell\v1.0. Explicitly set the planned directory
  // via `-LiteralPath` on a fresh PowerShell worker's first frame while preserving
  // session-mutated directories on subsequent frames unless explicitWorkdir is given.
  const targetWorkdir =
    input.explicitWorkdir ?? (flavor === "powershell" && entry.commandCount === 0 ? entry.cwd : undefined)
  const combinedCommand = targetWorkdir
    ? flavor === "powershell"
      ? `Set-Location -LiteralPath ${powerShellSingleQuote(targetWorkdir)}; if ($?) {\n${input.command}\n}`
      : `cd -- ${posixShellQuote(
          process.platform === "win32" ? targetWorkdir.replace(/\\/g, "/") : targetWorkdir,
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
  const started = performance.now()
  let firstOutMs: number | undefined
  let firstErrMs: number | undefined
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
    const end = stdout ? stdoutScanCursor - stdoutBufStart : text.length - errMarkerMaxLen - 16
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
    const expireAfter = (ms: number) => armDeadlineTimer(Date.now() + ms, () => finalize({
      kind: "timeout", elapsedMs: performance.now() - started, firstOutMs, firstErrMs, stdoutDone, stderrDone,
    }), true)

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
          if (stop?.kind === "abort" || stop?.kind === "timeout") parsedExitCode = null
          entry.busy = false
          entry.lastUsedAt = Date.now()
          entry.lastExitCode = parsedExitCode
          entry.commandCount += 1
          if (!closing && stop?.kind === "timeout") command.termination = stop.kind
          if (command.commandID) {
            if (!closing && stop?.kind !== "abort" && input.onBackgroundSettled) {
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
          entry.activeFrame = undefined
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
          stdoutScanCursor = stdoutBufStart + idx
          const start = idx + outMarkerPrefix.length
          const end = stdoutBuf.indexOf("\0", start)
          if (end !== -1) {
            const meta = stdoutBuf.slice(start, end)
            const colon = meta.indexOf(":")
            const code = meta.slice(0, colon)
            if (colon < 1 || colon === meta.length - 1 || !/^-?\d+$/.test(code) || !Number.isSafeInteger(Number(code))) {
              const error = new Error("Persistent shell protocol failure: malformed completion metadata")
              emitCleanDelta("stderr", "\n" + error.message + "\n")
              stdoutDone = true
              finalize({ kind: "error", error })
              return
            }
            parsedExitCode = Number(code)
            parsedPwd = normalizeObservedPwd(meta.slice(colon + 1), entry.cwd)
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
      if (stdoutDone && stderrDone && !entry.closed) {
        finalize()
      }
    }

    // Capture the first signal before cleanup can trigger another cancellation.
    const onAbort = () => finalize({ kind: "abort", reason: input.abort.reason })

    entry.activeFrame = {
      token,
      onStdoutChunk(chunk) {
        firstOutMs ??= performance.now() - started
        stdoutBuf += chunk
        tryCompleteFromMarkers()
        flushSafeLivePrefix("stdout")
        trimBoundedBuffer("stdout")
      },
      onStderrChunk(chunk) {
        firstErrMs ??= performance.now() - started
        stderrBuf += chunk
        tryCompleteFromMarkers()
        flushSafeLivePrefix("stderr")
        trimBoundedBuffer("stderr")
      },
      onProcessExit(code, failure) {
        if (!stdoutDone && !settled && stdoutBuf.includes(outMarkerPrefix)) {
          failure ??= new Error("Persistent shell protocol failure: truncated completion metadata")
        }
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
        // Termination belongs to the worker. Only a natural exit can supply a command code.
        if (!settled) parsedExitCode ??= code
        if (failure) {
          parsedExitCode = null
          emitCleanDelta("stderr", `\n${String(failure)}\n`)
          finalize({ kind: "error", error: failure })
        } else finalize({ kind: "exit" })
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
