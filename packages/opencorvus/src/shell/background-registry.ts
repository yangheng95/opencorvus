import { ProjectInstanceContext } from "@/project/instance-context"
import { State } from "@/project/state"
import { Filesystem } from "@/util/filesystem"
import { MAX_RETAINED_SHELL_OUTPUT_CHARS, ProcessOutput, type ProcessReadOptions } from "./process-output"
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

export interface BackgroundProcessReadResult {
  snapshot: BackgroundProcessSnapshot
  output: string
  nextCursor: number
  hasMore: boolean
  truncated: boolean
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
  readonly output: ProcessOutput
  stopFn: (reason: string) => Promise<number | null>
  writeInputFn?: (data: string, options?: { eof?: boolean }) => Promise<void>
  onExitedFn?: RegisterBackgroundProcessInput["onExited"]
  consumedByReader: boolean
  stdinClosed: boolean
  stopping?: Promise<number | null>
}

interface BackgroundRegistryState {
  byID: Map<string, ManagedBackgroundProcess>
  bySession: Map<string, Set<string>>
}

const MAX_ENTRIES_PER_SESSION = 32
const MAX_TOTAL_ENTRIES = 128
const STANDALONE_STATE_KEY = "__standalone_background_process_registry__"

function currentRegistryScopeKey(): string {
  const active = ProjectInstanceContext.tryUse()
  return active ? Filesystem.resolve(active.directory) : STANDALONE_STATE_KEY
}

function settleEntry(entry: ManagedBackgroundProcess, exitCode: number | null) {
  if (entry.status !== "running") return
  const activeWaiters = entry.output.activeWaiters
  // The supervisor can report physical exit before stopFn finishes draining output.
  entry.status = entry.stopping ? "stopped" : "exited"
  entry.exitCode = exitCode
  entry.endedAt = Date.now()
  if (activeWaiters > 0) entry.consumedByReader = true
  entry.output.notify()
  if (entry.status === "exited" && entry.onExitedFn) {
    const outputTail = entry.output.notificationTail()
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
    entries.map((entry) => stopEntry(entry, reason).finally(() => entry.output.notify())),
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
    outputBytes: entry.output.outputBytes,
    retainedBytes: entry.output.retainedBytes,
    droppedBytes: entry.output.droppedBytes,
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
    output: input.output ?? new ProcessOutput(),
    stopFn: input.stop,
    writeInputFn: input.writeInput,
    onExitedFn: input.onExited,
    consumedByReader: false,
    stdinClosed: !input.writeInput,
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
      entry.output.append(text)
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
  if (entry.status !== "running") entry.consumedByReader = true
  return { snapshot: toSnapshot(entry), ...entry.output.page(input.cursor ?? 0, input.maxChars) }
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
  return { snapshot: toSnapshot(entry), ...entry.output.stopPage() }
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
    entries.map((entry) => stopEntry(entry, "session disposed").finally(() => entry.output.notify())),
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
  MAX_RETAINED_CHARS: MAX_RETAINED_SHELL_OUTPUT_CHARS,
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
