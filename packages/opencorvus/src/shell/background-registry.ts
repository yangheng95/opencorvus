import { Buffer } from "node:buffer"
import { ProjectInstanceContext } from "@/project/instance-context"
import { State } from "@/project/state"
import { Filesystem } from "@/util/filesystem"

export interface BackgroundProcessSnapshot {
  id: string
  sessionID: string
  pid: number | null
  command: string
  description: string
  cwd: string
  tty: boolean
  status: "running" | "exited" | "stopped"
  exitCode: number | null
  startedAt: number
  endedAt: number | null
  outputBytes: number
  retainedBytes: number
  droppedBytes: number
  canAcceptInput: boolean
}

interface BackgroundProcessReadResult {
  snapshot: BackgroundProcessSnapshot
  output: string
  nextCursor: number
  hasMore: boolean
  truncated: boolean
}

interface RegisterBackgroundProcessInput {
  id: string
  sessionID: string
  pid: number | null
  command: string
  description: string
  cwd: string
  tty?: boolean
  stop: (reason: string) => Promise<number | null>
  writeInput?: (data: string, options?: { eof?: boolean }) => Promise<void>
}

interface ManagedBackgroundProcess {
  id: string
  sessionID: string
  pid: number | null
  command: string
  description: string
  cwd: string
  tty: boolean
  status: "running" | "exited" | "stopped"
  exitCode: number | null
  startedAt: number
  endedAt: number | null
  /** Ring buffer of retained UTF-8 output text. */
  buffer: string
  /** Character cursor of buffer[0] in the original output stream. */
  bufferStartCursor: number
  /** UTF-8 bytes discarded from the retained output. */
  droppedBytes: number
  stopFn: (reason: string) => Promise<number | null>
  writeInputFn?: (data: string, options?: { eof?: boolean }) => Promise<void>
  stdinClosed: boolean
  stopping?: Promise<number | null>
  waiters: Set<() => void>
}

interface BackgroundRegistryState {
  byID: Map<string, ManagedBackgroundProcess>
  bySession: Map<string, Set<string>>
}

const MAX_RETAINED_CHARS = 512 * 1024
const MAX_ENTRIES_PER_SESSION = 32
const MAX_READ_CHARS = 64 * 1024
const STANDALONE_STATE_KEY = "__standalone_background_process_registry__"

function currentRegistryScopeKey(): string {
  const active = ProjectInstanceContext.tryUse()
  return active ? Filesystem.resolve(active.directory) : STANDALONE_STATE_KEY
}

function notifyWaiters(entry: ManagedBackgroundProcess) {
  const pending = [...entry.waiters]
  entry.waiters.clear()
  for (const resolve of pending) resolve()
}

function settleEntry(entry: ManagedBackgroundProcess, exitCode: number | null) {
  if (entry.status !== "running") return
  // The supervisor can report physical exit before stopFn finishes draining output.
  entry.status = entry.stopping ? "stopped" : "exited"
  entry.exitCode = exitCode
  entry.endedAt = Date.now()
  notifyWaiters(entry)
}

function stopEntry(entry: ManagedBackgroundProcess, reason: string): Promise<number | null> {
  if (entry.stopping) return entry.stopping
  if (entry.status !== "running") return Promise.resolve(entry.exitCode)
  entry.stopping = Promise.resolve()
    .then(() => entry.stopFn(reason))
    .then((exitCode) => {
      settleEntry(entry, exitCode)
      return entry.exitCode
    })
    .finally(() => {
      entry.stopping = undefined
    })
  return entry.stopping
}

async function disposeRegistryState(s: BackgroundRegistryState, reason = "instance disposed"): Promise<void> {
  const entries = [...s.byID.values()]
  s.byID.clear()
  s.bySession.clear()
  await Promise.allSettled(
    entries.map((entry) => stopEntry(entry, reason).finally(() => notifyWaiters(entry))),
  )
}

const registryState = State.create<BackgroundRegistryState>(
  currentRegistryScopeKey,
  () => ({
    byID: new Map(),
    bySession: new Map(),
  }),
  async (s) => {
    await disposeRegistryState(s, "instance disposed")
  },
  "background-process-registry",
)

function toSnapshot(entry: ManagedBackgroundProcess): BackgroundProcessSnapshot {
  const retainedBytes = Buffer.byteLength(entry.buffer, "utf8")
  return {
    id: entry.id,
    sessionID: entry.sessionID,
    pid: entry.pid,
    command: entry.command,
    description: entry.description,
    cwd: entry.cwd,
    tty: entry.tty,
    status: entry.status,
    exitCode: entry.exitCode,
    startedAt: entry.startedAt,
    endedAt: entry.endedAt,
    outputBytes: entry.droppedBytes + retainedBytes,
    retainedBytes,
    droppedBytes: entry.droppedBytes,
    canAcceptInput: entry.status === "running" && Boolean(entry.writeInputFn) && !entry.stdinClosed,
  }
}

function splitsSurrogatePair(text: string, offset: number): boolean {
  const before = text.charCodeAt(offset - 1)
  const after = text.charCodeAt(offset)
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
}

function pruneSessionOverflow(s: BackgroundRegistryState, sessionID: string) {
  const ids = s.bySession.get(sessionID)
  if (!ids || ids.size <= MAX_ENTRIES_PER_SESSION) return
  const entries = [...ids]
    .map((id) => s.byID.get(id))
    .filter((item): item is ManagedBackgroundProcess => Boolean(item))
    .sort((left, right) => {
      // Evict settled entries before running ones, oldest first.
      const leftRunning = left.status === "running" ? 1 : 0
      const rightRunning = right.status === "running" ? 1 : 0
      return leftRunning - rightRunning || left.startedAt - right.startedAt
    })
  while (ids.size > MAX_ENTRIES_PER_SESSION && entries.length > 0) {
    const victim = entries.shift()!
    if (victim.status === "running") break
    ids.delete(victim.id)
    s.byID.delete(victim.id)
  }
}

function register(input: RegisterBackgroundProcessInput) {
  const s = registryState()
  const entry: ManagedBackgroundProcess = {
    id: input.id,
    sessionID: input.sessionID,
    pid: input.pid,
    command: input.command,
    description: input.description,
    cwd: input.cwd,
    tty: input.tty === true,
    status: "running",
    exitCode: null,
    startedAt: Date.now(),
    endedAt: null,
    buffer: "",
    bufferStartCursor: 0,
    droppedBytes: 0,
    stopFn: input.stop,
    writeInputFn: input.writeInput,
    stdinClosed: !input.writeInput,
    waiters: new Set(),
  }
  s.byID.set(entry.id, entry)
  let ids = s.bySession.get(entry.sessionID)
  if (!ids) {
    ids = new Set()
    s.bySession.set(entry.sessionID, ids)
  }
  ids.add(entry.id)
  pruneSessionOverflow(s, entry.sessionID)

  return {
    append(text: string) {
      if (!text) return
      entry.buffer += text
      if (entry.buffer.length > MAX_RETAINED_CHARS) {
        let overflow = entry.buffer.length - MAX_RETAINED_CHARS
        if (splitsSurrogatePair(entry.buffer, overflow)) overflow++
        entry.droppedBytes += Buffer.byteLength(entry.buffer.slice(0, overflow), "utf8")
        entry.buffer = entry.buffer.slice(overflow)
        entry.bufferStartCursor += overflow
      }
      notifyWaiters(entry)
    },
    markExited(exitCode: number | null) {
      settleEntry(entry, exitCode)
    },
    stop(reason: string) {
      return stopEntry(entry, reason)
    },
  }
}

function list(sessionID: string): BackgroundProcessSnapshot[] {
  const s = registryState()
  const ids = s.bySession.get(sessionID)
  if (!ids) return []
  return [...ids]
    .map((id) => s.byID.get(id))
    .filter((item): item is ManagedBackgroundProcess => Boolean(item))
    .sort((left, right) => right.startedAt - left.startedAt)
    .map(toSnapshot)
}

function find(sessionID: string, identifier: string | number): ManagedBackgroundProcess | undefined {
  const s = registryState()
  const ids = s.bySession.get(sessionID)
  if (!ids) return undefined
  if (typeof identifier === "string") {
    const trimmed = identifier.trim()
    if (!trimmed) return undefined
    const exact = s.byID.get(trimmed)
    if (exact && exact.sessionID === sessionID) return exact
    if (!/^\d+$/.test(trimmed)) return undefined
    identifier = Number(trimmed)
  }
  if (!Number.isInteger(identifier) || identifier <= 0) return undefined
  // PIDs can be reused while older snapshots are still in the session history.
  for (const id of [...ids].reverse()) {
    const candidate = s.byID.get(id)
    if (candidate?.sessionID === sessionID && candidate.pid === identifier) return candidate
  }
  return undefined
}

async function readOutput(input: {
  sessionID: string
  processID: string | number
  cursor?: number
  maxChars?: number
  waitMs?: number
  abort?: AbortSignal
}): Promise<BackgroundProcessReadResult | undefined> {
  const entry = find(input.sessionID, input.processID)
  if (!entry) return undefined
  const requestedCursor = Math.max(0, input.cursor ?? 0)
  const end = entry.bufferStartCursor + entry.buffer.length
  if (requestedCursor > end) {
    throw new RangeError(
      `Background process '${entry.id}' cursor ${requestedCursor} exceeds current output end ${end} (retained range ${entry.bufferStartCursor}–${end}).`,
    )
  }
  const waitMs = Math.max(0, Math.min(input.waitMs ?? 0, 30_000))

  if (
    waitMs > 0 &&
    entry.status === "running" &&
    requestedCursor === end &&
    !input.abort?.aborted
  ) {
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        entry.waiters.delete(done)
        input.abort?.removeEventListener("abort", done)
        resolve()
      }
      const timer = setTimeout(done, waitMs)
      timer.unref?.()
      entry.waiters.add(done)
      input.abort?.addEventListener("abort", done, { once: true })
    })
  }

  const effectiveStart = Math.max(requestedCursor, entry.bufferStartCursor)
  const truncated = requestedCursor < entry.bufferStartCursor
  let sliceStart = Math.max(0, effectiveStart - entry.bufferStartCursor)
  if (splitsSurrogatePair(entry.buffer, sliceStart)) sliceStart--
  const maxChars = Math.max(256, Math.min(input.maxChars ?? MAX_READ_CHARS, MAX_READ_CHARS))
  let sliceEnd = sliceStart + maxChars
  if (splitsSurrogatePair(entry.buffer, sliceEnd)) sliceEnd--
  const output = entry.buffer.slice(sliceStart, sliceEnd)
  const nextCursor = entry.bufferStartCursor + sliceStart + output.length
  return {
    snapshot: toSnapshot(entry),
    output,
    nextCursor,
    hasMore: nextCursor < entry.bufferStartCursor + entry.buffer.length,
    truncated,
  }
}

async function writeInput(input: {
  sessionID: string
  processID: string | number
  data: string
  eof?: boolean
  waitMs?: number
  maxChars?: number
  abort?: AbortSignal
}): Promise<BackgroundProcessReadResult | undefined> {
  const entry = find(input.sessionID, input.processID)
  if (!entry) return undefined
  if (entry.status !== "running") {
    throw new Error(
      `Background process '${entry.id}' is not running (status=${entry.status}, exit=${entry.exitCode ?? "n/a"}) and cannot accept stdin input.`,
    )
  }
  if (!entry.writeInputFn || entry.stdinClosed) {
    throw new Error(`Background process '${entry.id}' stdin is closed or unavailable.`)
  }
  const beforeCursor = entry.bufferStartCursor + entry.buffer.length
  await entry.writeInputFn(input.data, { eof: input.eof })
  if (input.eof) entry.stdinClosed = true
  const totalWaitMs = Math.max(0, Math.min(input.waitMs ?? 0, 30_000))
  if (entry.tty && totalWaitMs > 0) {
    // Pseudo-terminals echo written keystrokes immediately in small chunks before
    // the child process executes the line and writes its actual response. Coalesce
    // rapid PTY output bursts across a short quiet window bounded by `totalWaitMs`.
    const deadlineAt = Date.now() + totalWaitMs
    const PTY_BURST_QUIET_MS = 80
    let observedEnd = entry.bufferStartCursor + entry.buffer.length
    while (entry.status === "running" && !input.abort?.aborted) {
      const remaining = deadlineAt - Date.now()
      if (remaining <= 0) break
      const stepWait = observedEnd > beforeCursor ? Math.min(PTY_BURST_QUIET_MS, remaining) : remaining
      const prevEnd = observedEnd
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer)
          entry.waiters.delete(done)
          input.abort?.removeEventListener("abort", done)
          resolve()
        }
        const timer = setTimeout(done, stepWait)
        timer.unref?.()
        entry.waiters.add(done)
        input.abort?.addEventListener("abort", done, { once: true })
      })
      observedEnd = entry.bufferStartCursor + entry.buffer.length
      if (prevEnd > beforeCursor && observedEnd === prevEnd) {
        // Quiet window elapsed with no additional PTY burst chunks after initial output.
        break
      }
    }
    return readOutput({
      sessionID: input.sessionID,
      processID: entry.id,
      cursor: beforeCursor,
      maxChars: input.maxChars,
      waitMs: 0,
      abort: input.abort,
    })
  }
  return readOutput({
    sessionID: input.sessionID,
    processID: entry.id,
    cursor: beforeCursor,
    maxChars: input.maxChars,
    waitMs: input.waitMs,
    abort: input.abort,
  })
}

async function stop(input: {
  sessionID: string
  processID: string | number
  reason?: string
}): Promise<BackgroundProcessReadResult | undefined> {
  const entry = find(input.sessionID, input.processID)
  if (!entry) return undefined
  await stopEntry(entry, input.reason ?? "process tool stop")
  let sliceStart = Math.max(0, entry.buffer.length - 8_192)
  if (splitsSurrogatePair(entry.buffer, sliceStart)) sliceStart++
  return {
    snapshot: toSnapshot(entry),
    output: entry.buffer.slice(sliceStart),
    nextCursor: entry.bufferStartCursor + entry.buffer.length,
    hasMore: false,
    truncated: sliceStart > 0 || entry.bufferStartCursor > 0,
  }
}

async function disposeSession(sessionID: string): Promise<void> {
  const s = registryState()
  const ids = s.bySession.get(sessionID)
  if (!ids) return
  const entries = [...ids]
    .map((id) => s.byID.get(id))
    .filter((item): item is ManagedBackgroundProcess => Boolean(item))
  s.bySession.delete(sessionID)
  for (const entry of entries) {
    s.byID.delete(entry.id)
  }
  await Promise.allSettled(
    entries.map((entry) => stopEntry(entry, "session disposed").finally(() => notifyWaiters(entry))),
  )
}

async function disposeAll(reason = "explicit disposeAll"): Promise<void> {
  await disposeRegistryState(registryState(), reason)
}

export const BackgroundProcessRegistry = {
  register,
  list,
  find,
  readOutput,
  writeInput,
  stop,
  disposeSession,
  disposeAll,
}
