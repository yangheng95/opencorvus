import { ProjectInstanceContext } from "@/project/instance-context"
import { State } from "@/project/state"
import { Filesystem } from "@/util/filesystem"
import { collectProcessReceipt, MAX_RETAINED_SHELL_OUTPUT_CHARS, ProcessOutput, type ProcessReadOptions } from "./process-output"
import { PROCESS_WAIT_MAX_MS } from "./timeout"
import { armDeadlineTimer } from "@/util/deadline-timer"
import { Log } from "@/util/log"

export interface BackgroundProcessSnapshot {
  id: string
  commandID?: string
  sessionID: string
  pid: number | null
  command: string
  description: string
  cwd: string
  tty: boolean
  status: "running" | "exited" | "stopped"
  termination?: "timeout"
  exitCode: number | null
  startedAt: number
  endedAt: number | null
  outputBytes: number
  retainedBytes: number
  droppedBytes: number
  canAcceptInput: boolean
}

export interface BackgroundProcessReadResult {
  snapshot: BackgroundProcessSnapshot
  output: string
  nextCursor: number
  hasMore: boolean
  truncated: boolean
}

export interface BackgroundProcessExit {
  readonly snapshot: BackgroundProcessSnapshot
  readonly outputTail: string
  readonly isCurrent: () => boolean
}

interface RegisterBackgroundProcessInput {
  output?: ProcessOutput
  id: string
  sessionID: string
  pid: number | null
  command: string
  description: string
  cwd: string
  tty?: boolean
  leaseMs?: number | null
  stop: (reason: string) => Promise<number | null>
  writeInput?: (data: string, options?: { eof?: boolean }) => Promise<void>
  onExited?: (event: BackgroundProcessExit) => (() => void) | undefined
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
  readonly output: ProcessOutput
  stopFn: (reason: string) => Promise<number | null>
  writeInputFn?: (data: string, options?: { eof?: boolean }) => Promise<void>
  onExitedFn?: RegisterBackgroundProcessInput["onExited"]
  collect?: () => void
  stdinClosed: boolean
  stopping?: Promise<number | null>
  cancelLease?: () => void
  termination?: "timeout"
}

interface BackgroundRegistryState {
  byID: Map<string, ManagedBackgroundProcess>
  bySession: Map<string, Set<string>>
}

const MAX_ENTRIES_PER_SESSION = 32
const MAX_TOTAL_ENTRIES = 128
const STANDALONE_STATE_KEY = "__standalone_background_process_registry__"

function currentRegistryScopeKey(directory = ProjectInstanceContext.tryUse()?.directory): string {
  return directory === undefined ? STANDALONE_STATE_KEY : Filesystem.resolve(directory)
}

function settleEntry(s: BackgroundRegistryState, entry: ManagedBackgroundProcess, exitCode: number | null) {
  if (entry.status !== "running") return
  entry.cancelLease?.()
  entry.cancelLease = undefined
  // The supervisor can report physical exit before stopFn finishes draining output.
  entry.status = entry.stopping ? "stopped" : "exited"
  entry.exitCode = exitCode
  entry.endedAt = Date.now()
  entry.output.notify()
  if (s.byID.get(entry.id) === entry) pruneOverflow(s, entry.sessionID)
  if ((entry.status === "exited" || entry.termination) && entry.onExitedFn) {
    try {
      entry.collect = entry.onExitedFn({
        snapshot: toSnapshot(entry), outputTail: entry.output.notificationTail(),
        isCurrent: () => s.byID.get(entry.id) === entry,
      })
    } catch {
      // An observer failure cannot change the physical command result.
    }
  }
  entry.onExitedFn = undefined
}

function stopEntry(s: BackgroundRegistryState, entry: ManagedBackgroundProcess, reason: string): Promise<number | null> {
  if (entry.stopping) return entry.stopping
  if (entry.status !== "running") return Promise.resolve(entry.exitCode)
  entry.stopping = Promise.resolve()
    .then(() => entry.stopFn(reason))
    .then((exitCode) => {
      settleEntry(s, entry, exitCode)
      return entry.exitCode
    })
    .finally(() => {
      entry.stopping = undefined
    })
  return entry.stopping
}

async function retireEntries(s: BackgroundRegistryState, entries: ManagedBackgroundProcess[], reason: string) {
  const results = await Promise.allSettled(entries.map(async (entry) => {
    try {
      await stopEntry(s, entry, reason)
      if (s.byID.get(entry.id) !== entry) return
      s.byID.delete(entry.id)
      const ids = s.bySession.get(entry.sessionID)
      ids?.delete(entry.id)
      if (ids?.size === 0) s.bySession.delete(entry.sessionID)
    } catch (cause) {
      throw new BackgroundStopError(entry.sessionID, entry.id, entry.pid, { cause })
    } finally {
      entry.output.notify()
    }
  }))
  const failures = results.flatMap(result => result.status === "rejected" ? [result.reason] : [])
  if (failures.length) throw new AggregateError(failures, "Background process retirement failed")
}

export class BackgroundStopError extends Error {
  override readonly name = "BackgroundStopError"
  constructor(readonly sessionID: string, readonly processID: string, readonly pid: number | null, options: ErrorOptions) {
    super("Failed to stop background process " + processID + " for Session " + sessionID, options)
  }
}

function disposeRegistryState(s: BackgroundRegistryState, reason: string): Promise<void> {
  return retireEntries(s, [...s.byID.values()], reason)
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
  return {
    id: entry.id,
    sessionID: entry.sessionID,
    pid: entry.pid,
    command: entry.command,
    description: entry.description,
    cwd: entry.cwd,
    tty: entry.tty,
    status: entry.status,
    ...(entry.status === "stopped" && entry.termination && { termination: entry.termination }),
    exitCode: entry.exitCode,
    startedAt: entry.startedAt,
    endedAt: entry.endedAt,
    outputBytes: entry.output.outputBytes,
    retainedBytes: entry.output.retainedBytes,
    droppedBytes: entry.output.droppedBytes,
    canAcceptInput: entry.status === "running" && Boolean(entry.writeInputFn) && !entry.stdinClosed,
  }
}

// A registration adds one entry. A terminal transition makes one more
// entry evictable. Only live handles may exceed either retention limit.
function pruneOverflow(s: BackgroundRegistryState, sessionID: string) {
  const local = (s.bySession.get(sessionID)?.size ?? 0) > MAX_ENTRIES_PER_SESSION
  const global = s.byID.size > MAX_TOTAL_ENTRIES
  if (!local && !global) return

  let oldestStarted: ManagedBackgroundProcess | undefined
  let oldestEnded: ManagedBackgroundProcess | undefined
  for (const entry of s.byID.values()) {
    if (entry.endedAt === null) continue
    if (local && entry.sessionID === sessionID && (!oldestStarted || entry.startedAt < oldestStarted.startedAt))
      oldestStarted = entry
    if (global && (!oldestEnded || entry.endedAt < oldestEnded.endedAt!)) oldestEnded = entry
  }
  // Evicting from the overflowing session also restores the project limit.
  const victim = oldestStarted ?? oldestEnded
  if (!victim) return
  s.byID.delete(victim.id)
  const ids = s.bySession.get(victim.sessionID)!
  ids.delete(victim.id)
  if (!ids.size) s.bySession.delete(victim.sessionID)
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
    output: input.output ?? new ProcessOutput(),
    stopFn: input.stop,
    writeInputFn: input.writeInput,
    onExitedFn: input.onExited,
    stdinClosed: !input.writeInput,
  }
  s.byID.set(entry.id, entry)
  let ids = s.bySession.get(entry.sessionID)
  if (!ids) {
    ids = new Set()
    s.bySession.set(entry.sessionID, ids)
  }
  ids.add(entry.id)
  pruneOverflow(s, entry.sessionID)
  if (input.leaseMs != null) {
    entry.cancelLease = armDeadlineTimer(entry.startedAt + input.leaseMs, () => {
      if (entry.stopping || entry.status !== "running") return
      entry.termination = "timeout"
      void stopEntry(s, entry, "lease timeout").catch(error => {
        Log.Default.error("background lease cleanup failed", { processID: entry.id, error: String(error) })
      })
    }, true)
  }

  return {
    get termination() { return entry.termination },
    append(text: string) {
      entry.output.append(text)
    },
    markExited(exitCode: number | null) {
      settleEntry(s, entry, exitCode)
    },
    stop(reason: string) {
      return stopEntry(s, entry, reason)
    },
  }
}

function* sessionProcesses(sessionID: string) {
  const s = registryState()
  for (const id of s.bySession.get(sessionID) ?? []) {
    const entry = s.byID.get(id)
    if (entry?.sessionID === sessionID) yield entry
  }
}

function runningCount(sessionID: string) {
  let count = 0
  for (const entry of sessionProcesses(sessionID)) if (entry.status === "running") count++
  return count
}

function list(sessionID: string): BackgroundProcessSnapshot[] {
  return [...sessionProcesses(sessionID)]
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
  return { status: entry.status, output: entry.output.text() }
}

async function readOutput(input: ProcessReadOptions & {
  sessionID: string
  processID: string | number
}): Promise<BackgroundProcessReadResult | undefined> {
  const entry = find(input.sessionID, input.processID)
  if (entry) return readEntry(entry, input)
}

async function readEntry(entry: ManagedBackgroundProcess, input: ProcessReadOptions): Promise<BackgroundProcessReadResult> {
  const wait = entry.output.waitAtEnd(`Background process '${entry.id}'`, entry.status === "running", input)
  if (wait) await wait
  const page = { snapshot: toSnapshot(entry), ...entry.output.page(input.cursor ?? 0, input.maxChars) }
  collectProcessReceipt(entry.collect, input.delivery)
  return page
}

async function writeInput(input: Omit<ProcessReadOptions, "cursor"> & {
  sessionID: string
  processID: string | number
  data: string
  eof?: boolean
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
  const beforeCursor = entry.output.end
  await entry.writeInputFn(input.data, { eof: input.eof })
  if (input.eof) entry.stdinClosed = true
  const totalWaitMs = Math.max(0, Math.min(input.waitMs ?? 0, PROCESS_WAIT_MAX_MS))
  if (entry.tty && totalWaitMs > 0) {
    // Pseudo-terminals echo written keystrokes immediately in small chunks before
    // the child process executes the line and writes its actual response. Coalesce
    // rapid PTY output bursts across a short quiet window bounded by `totalWaitMs`.
    const deadlineAt = Date.now() + totalWaitMs
    const PTY_BURST_QUIET_MS = 80
    let observedEnd = entry.output.end
    while (entry.status === "running" && !input.abort?.aborted) {
      const remaining = deadlineAt - Date.now()
      if (remaining <= 0) break
      const stepWait = observedEnd > beforeCursor ? Math.min(PTY_BURST_QUIET_MS, remaining) : remaining
      const prevEnd = observedEnd
      await entry.output.wait(stepWait, input.abort)
      observedEnd = entry.output.end
      if (prevEnd > beforeCursor && observedEnd === prevEnd) {
        // Quiet window elapsed with no additional PTY burst chunks after initial output.
        break
      }
    }
  }
  return readEntry(entry, {
    cursor: beforeCursor,
    maxChars: input.maxChars,
    waitMs: entry.tty ? 0 : totalWaitMs,
    abort: input.abort,
    delivery: input.delivery,
  })
}

async function stop(input: Pick<ProcessReadOptions, "delivery"> & {
  sessionID: string
  processID: string | number
  reason?: string
}): Promise<BackgroundProcessReadResult | undefined> {
  const entry = find(input.sessionID, input.processID)
  if (!entry) return undefined
  await stopEntry(registryState(), entry, input.reason ?? "process tool stop")
  collectProcessReceipt(entry.collect, input.delivery)
  return { snapshot: toSnapshot(entry), ...entry.output.stopPage() }
}

async function disposeSession(sessionID: string, directory?: string): Promise<void> {
  const s = registryState.peek(currentRegistryScopeKey(directory))
  if (!s) return
  const ids = s.bySession.get(sessionID)
  if (!ids) return
  const entries = [...ids]
    .map((id) => s.byID.get(id))
    .filter((item): item is ManagedBackgroundProcess => Boolean(item))
  await retireEntries(s, entries, "session disposed")
}

function* runningSessionIDs() {
  for (const { state } of registryState.inspectAll()) {
    for (const entry of state.byID.values()) if (entry.status === "running") yield entry.sessionID
  }
}

function bindDisposeAll(reason = "explicit disposeAll") {
  const scope = currentRegistryScopeKey()
  return async () => {
    const s = registryState.peek(scope)
    if (s) await disposeRegistryState(s, reason)
  }
}

export const BackgroundProcessRegistry = {
  MAX_RETAINED_CHARS: MAX_RETAINED_SHELL_OUTPUT_CHARS,
  MAX_ENTRIES_PER_SESSION,
  MAX_TOTAL_ENTRIES,
  register,
  runningCount,
  list,
  find,
  runningSessionIDs,
  peekOutput,
  readOutput,
  writeInput,
  stop,
  disposeSession,
  bindDisposeAll,
  disposeAll: (reason?: string) => bindDisposeAll(reason)(),
}
