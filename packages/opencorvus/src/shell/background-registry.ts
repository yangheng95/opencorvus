import { Buffer } from "node:buffer"
import { ProjectInstanceContext } from "@/project/instance-context"
import { State } from "@/project/state"
import { Filesystem } from "@/util/filesystem"
import { splitsSurrogatePair } from "@/util/utf8"
import { PROCESS_WAIT_MAX_MS } from "./timeout"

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
  onExited?: (
    snapshot: BackgroundProcessSnapshot,
    context: {
      readonly consumedByReader: boolean
      readonly activeWaiters: number
      readonly outputTail: string
    },
  ) => void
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
  /** Chunked ring buffer of retained UTF-8 output text. */
  chunks: Array<{ text: string; byteLength: number }>
  /** Index of the oldest live chunk inside `chunks`. */
  headIndex: number
  /** Total retained UTF-16 code units across live chunks. */
  retainedChars: number
  /** Total retained UTF-8 bytes across live chunks (maintained incrementally in O(1)). */
  retainedBytes: number
  /** Character cursor of the first retained character in the original output stream. */
  bufferStartCursor: number
  /** UTF-8 bytes discarded from the retained output. */
  droppedBytes: number
  stopFn: (reason: string) => Promise<number | null>
  writeInputFn?: (data: string, options?: { eof?: boolean }) => Promise<void>
  onExitedFn?: RegisterBackgroundProcessInput["onExited"]
  consumedByReader: boolean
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
const MAX_TOTAL_ENTRIES = 128
const MAX_READ_CHARS = 64 * 1024
const STANDALONE_STATE_KEY = "__standalone_background_process_registry__"

function charCodeAtRing(entry: ManagedBackgroundProcess, offset: number): number {
  if (offset < 0 || offset >= entry.retainedChars) return Number.NaN
  let pos = 0
  for (let i = entry.headIndex; i < entry.chunks.length; i++) {
    const text = entry.chunks[i]!.text
    const next = pos + text.length
    if (offset < next) return text.charCodeAt(offset - pos)
    pos = next
  }
  return Number.NaN
}

function splitsSurrogatePairAtRing(entry: ManagedBackgroundProcess, offset: number): boolean {
  if (offset <= 0 || offset >= entry.retainedChars) return false
  const prev = charCodeAtRing(entry, offset - 1)
  const curr = charCodeAtRing(entry, offset)
  return prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff
}

function sliceRingBuffer(entry: ManagedBackgroundProcess, start: number, end: number): string {
  const clampedStart = Math.max(0, Math.min(start, entry.retainedChars))
  const clampedEnd = Math.max(clampedStart, Math.min(end, entry.retainedChars))
  if (clampedStart >= clampedEnd) return ""
  const parts: string[] = []
  let pos = 0
  for (let i = entry.headIndex; i < entry.chunks.length && pos < clampedEnd; i++) {
    const text = entry.chunks[i]!.text
    const next = pos + text.length
    if (next > clampedStart) {
      const localStart = Math.max(0, clampedStart - pos)
      const localEnd = Math.min(text.length, clampedEnd - pos)
      parts.push(localStart === 0 && localEnd === text.length ? text : text.slice(localStart, localEnd))
    }
    pos = next
  }
  return parts.length === 1 ? parts[0]! : parts.join("")
}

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
  const activeWaiters = entry.waiters.size
  // The supervisor can report physical exit before stopFn finishes draining output.
  entry.status = entry.stopping ? "stopped" : "exited"
  entry.exitCode = exitCode
  entry.endedAt = Date.now()
  if (activeWaiters > 0) entry.consumedByReader = true
  notifyWaiters(entry)
  if (entry.status === "exited" && entry.onExitedFn) {
    const tailStart = Math.max(0, entry.retainedChars - 1600)
    const adjustedStart = splitsSurrogatePairAtRing(entry, tailStart) ? Math.max(0, tailStart - 1) : tailStart
    const outputTail = sliceRingBuffer(entry, adjustedStart, entry.retainedChars)
    const snapshot = toSnapshot(entry)
    const consumedByReader = entry.consumedByReader
    queueMicrotask(() => {
      try {
        entry.onExitedFn?.(snapshot, { consumedByReader, activeWaiters, outputTail })
      } catch {
        // Observer callbacks must never disrupt process settlement.
      }
    })
  }
}

function stopEntry(entry: ManagedBackgroundProcess, reason: string): Promise<number | null> {
  entry.consumedByReader = true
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
  const retainedBytes = entry.retainedBytes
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

function pruneGlobalOverflow(s: BackgroundRegistryState) {
  if (s.byID.size <= MAX_TOTAL_ENTRIES) return
  const settled = [...s.byID.values()]
    .filter((item) => item.status !== "running")
    .sort((left, right) => (left.endedAt ?? left.startedAt) - (right.endedAt ?? right.startedAt))
  for (const victim of settled) {
    if (s.byID.size <= MAX_TOTAL_ENTRIES) break
    s.byID.delete(victim.id)
    const ids = s.bySession.get(victim.sessionID)
    ids?.delete(victim.id)
    if (ids?.size === 0) s.bySession.delete(victim.sessionID)
  }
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
  if (ids.size === 0) s.bySession.delete(sessionID)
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
    chunks: [],
    headIndex: 0,
    retainedChars: 0,
    retainedBytes: 0,
    bufferStartCursor: 0,
    droppedBytes: 0,
    stopFn: input.stop,
    writeInputFn: input.writeInput,
    onExitedFn: input.onExited,
    consumedByReader: false,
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
  pruneGlobalOverflow(s)

  return {
    append(text: string) {
      if (!text) return
      const addedBytes = Buffer.byteLength(text, "utf8")
      entry.chunks.push({ text, byteLength: addedBytes })
      entry.retainedChars += text.length
      entry.retainedBytes += addedBytes
      if (entry.retainedChars > MAX_RETAINED_CHARS) {
        let overflow = entry.retainedChars - MAX_RETAINED_CHARS
        while (overflow > 0 && entry.headIndex < entry.chunks.length) {
          const head = entry.chunks[entry.headIndex]!
          if (head.text.length <= overflow) {
            overflow -= head.text.length
            entry.retainedChars -= head.text.length
            entry.retainedBytes = Math.max(0, entry.retainedBytes - head.byteLength)
            entry.droppedBytes += head.byteLength
            entry.bufferStartCursor += head.text.length
            entry.headIndex += 1
            continue
          }
          let cut = overflow
          if (splitsSurrogatePair(head.text, cut)) cut += 1
          if (cut >= head.text.length) {
            entry.retainedChars -= head.text.length
            entry.retainedBytes = Math.max(0, entry.retainedBytes - head.byteLength)
            entry.droppedBytes += head.byteLength
            entry.bufferStartCursor += head.text.length
            entry.headIndex += 1
            break
          }
          const droppedBytesDelta = Buffer.byteLength(head.text.slice(0, cut), "utf8")
          head.text = head.text.slice(cut)
          head.byteLength = Math.max(0, head.byteLength - droppedBytesDelta)
          entry.retainedChars -= cut
          entry.retainedBytes = Math.max(0, entry.retainedBytes - droppedBytesDelta)
          entry.droppedBytes += droppedBytesDelta
          entry.bufferStartCursor += cut
          break
        }
        if (entry.headIndex < entry.chunks.length) {
          const nextHead = entry.chunks[entry.headIndex]!
          if (nextHead.text.length > 0) {
            const firstCode = nextHead.text.charCodeAt(0)
            if (firstCode >= 0xdc00 && firstCode <= 0xdfff) {
              const orphanBytes = Buffer.byteLength(nextHead.text[0]!, "utf8")
              if (nextHead.text.length === 1) {
                entry.headIndex += 1
              } else {
                nextHead.text = nextHead.text.slice(1)
                nextHead.byteLength = Math.max(0, nextHead.byteLength - orphanBytes)
              }
              entry.retainedChars -= 1
              entry.retainedBytes = Math.max(0, entry.retainedBytes - orphanBytes)
              entry.droppedBytes += orphanBytes
              entry.bufferStartCursor += 1
            }
          }
        }
        if (entry.headIndex >= 64 && entry.headIndex * 2 >= entry.chunks.length) {
          entry.chunks = entry.chunks.slice(entry.headIndex)
          entry.headIndex = 0
        }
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

/** Inspect the retained stream without acknowledging an exited process on behalf of a reader. */
function peekOutput(sessionID: string, processID: string) {
  const entry = find(sessionID, processID)
  if (!entry || entry.id !== processID) return
  return { status: entry.status, output: sliceRingBuffer(entry, 0, entry.retainedChars) }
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
  const end = entry.bufferStartCursor + entry.retainedChars
  if (requestedCursor > end) {
    throw new RangeError(
      `Background process '${entry.id}' cursor ${requestedCursor} exceeds current output end ${end} (retained range ${entry.bufferStartCursor}–${end}).`,
    )
  }
  const waitMs = Math.max(0, Math.min(input.waitMs ?? 0, PROCESS_WAIT_MAX_MS))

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
  if (splitsSurrogatePairAtRing(entry, sliceStart)) sliceStart--
  const maxChars = Math.max(256, Math.min(input.maxChars ?? MAX_READ_CHARS, MAX_READ_CHARS))
  let sliceEnd = Math.min(entry.retainedChars, sliceStart + maxChars)
  if (splitsSurrogatePairAtRing(entry, sliceEnd)) sliceEnd--
  const output = sliceRingBuffer(entry, sliceStart, sliceEnd)
  const nextCursor = entry.bufferStartCursor + sliceStart + output.length
  if (entry.status !== "running") {
    entry.consumedByReader = true
  }
  return {
    snapshot: toSnapshot(entry),
    output,
    nextCursor,
    hasMore: nextCursor < entry.bufferStartCursor + entry.retainedChars,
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
  const beforeCursor = entry.bufferStartCursor + entry.retainedChars
  await entry.writeInputFn(input.data, { eof: input.eof })
  if (input.eof) entry.stdinClosed = true
  const totalWaitMs = Math.max(0, Math.min(input.waitMs ?? 0, PROCESS_WAIT_MAX_MS))
  if (entry.tty && totalWaitMs > 0) {
    // Pseudo-terminals echo written keystrokes immediately in small chunks before
    // the child process executes the line and writes its actual response. Coalesce
    // rapid PTY output bursts across a short quiet window bounded by `totalWaitMs`.
    const deadlineAt = Date.now() + totalWaitMs
    const PTY_BURST_QUIET_MS = 80
    let observedEnd = entry.bufferStartCursor + entry.retainedChars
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
      observedEnd = entry.bufferStartCursor + entry.retainedChars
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
  let sliceStart = Math.max(0, entry.retainedChars - 8_192)
  if (splitsSurrogatePairAtRing(entry, sliceStart)) sliceStart++
  return {
    snapshot: toSnapshot(entry),
    output: sliceRingBuffer(entry, sliceStart, entry.retainedChars),
    nextCursor: entry.bufferStartCursor + entry.retainedChars,
    hasMore: false,
    truncated: sliceStart > 0 || entry.bufferStartCursor > 0,
  }
}

async function disposeSession(sessionID: string): Promise<void> {
  const s = registryState.peek(currentRegistryScopeKey())
  if (!s) return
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

function hasRunningInSessions(sessionIDs: ReadonlySet<string>): boolean {
  if (sessionIDs.size === 0) return false
  for (const { state } of registryState.inspectAll()) {
    for (const sessionID of sessionIDs) {
      const ids = state.bySession.get(sessionID)
      if (!ids) continue
      for (const id of ids) {
        if (state.byID.get(id)?.status === "running") return true
      }
    }
  }
  return false
}

function bindDisposeAll(reason = "explicit disposeAll") {
  const scope = currentRegistryScopeKey()
  return async () => {
    const s = registryState.peek(scope)
    if (s) await disposeRegistryState(s, reason)
  }
}

export const BackgroundProcessRegistry = {
  MAX_RETAINED_CHARS,
  MAX_ENTRIES_PER_SESSION,
  MAX_TOTAL_ENTRIES,
  register,
  list,
  find,
  hasRunningInSessions,
  peekOutput,
  readOutput,
  writeInput,
  stop,
  disposeSession,
  bindDisposeAll,
  disposeAll: (reason?: string) => bindDisposeAll(reason)(),
}
