import {
  log,
  type BackgroundSettlementHandler,
  type PersistentShellExecuteResult,
  type PersistentShellSpawnInput,
  type ManagedPersistentShell,
  type PersistentShellRegistryState,
  detectPersistentShellFlavor,
  isPersistentShellSupported,
  destroyShellEntry,
  armIdleLease,
  type FrameInput,
  startFrameOnEntry,
} from "./persistent-frame"
import { buildPersistentPosixWorkerScript, buildPersistentPowerShellWorkerScript } from "./persistent-worker"
export {
  buildPersistentPosixWorkerScript,
  buildPersistentPowerShellWorkerScript,
  POWERSHELL_UTF8,
  WINDOWS_POSIX_UTF8,
} from "./persistent-worker"
import { joinPhysicalAndOutputSettlement } from "./process-supervisor/settlement"
import { Buffer } from "node:buffer"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { StringDecoder } from "node:string_decoder"
import { nodeProcessByteSink } from "@opencorvus-ai/util/process-node"
import { ProjectInstanceContext } from "@/project/instance-context"
import { State } from "@/project/state"
import { DEFAULT_BASH_BACKGROUND_LEASE_MS, PROCESS_WAIT_MAX_MS } from "./timeout"
import type { BackgroundProcessReadResult, BackgroundProcessSnapshot } from "./background-registry"
import { collectProcessReceipt, ProcessOutput, type ProcessReadOptions } from "./process-output"
import { Filesystem } from "@/util/filesystem"
import { FifoPermitPool } from "@/util/queue"

const MAX_SHELLS_PER_SESSION = 8
const MAX_TOTAL_SHELLS = 32
const STANDALONE_STATE_KEY = "__standalone_persistent_shell_registry__"

export interface PersistentShellSnapshot {
  readonly occurrence?: string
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

export {
  type PersistentShellBackgroundSettledEvent,
  type PersistentShellExecuteResult,
  type PersistentShellSpawnInput,
  type PersistentShellFlavor,
  detectPersistentShellFlavor,
  isPersistentShellSupported,
} from "./persistent-frame"

function currentScopeKey(directory = ProjectInstanceContext.tryUse()?.directory): string {
  return directory === undefined ? STANDALONE_STATE_KEY : Filesystem.resolve(directory)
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
      .filter((entry) => !entry.evicting && (entry.closed || (!entry.busy && !s.keyQueues.has(entry.key))))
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
  if (evict) evict.evicting = true
  try {
    if (evict) await destroyShellEntry(s, evict, sessionFull ? "session shell cap eviction" : "global shell cap eviction")
    signal.throwIfAborted()
    const closeResources = spawnInput.acquireResources ? await spawnInput.acquireResources() : spawnInput.closeResources
    try {
      signal.throwIfAborted()
      return await startPersistentShell(s, sessionID, shellID, { ...spawnInput, closeResources }, signal)
    } catch (error) {
      try {
        await closeResources?.()
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], "Persistent worker startup and resource cleanup failed")
      }
      throw error
    }
  } finally {
    if (evict) evict.evicting = false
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
    signal,
    deadlineAt: spawnInput.deadlineAt,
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
    occurrence: randomUUID(),
    sessionID,
    shellID,
    shell: spawnInput.shell,
    sandboxFingerprint: spawnInput.sandboxFingerprint,
    sandboxBackend: spawnInput.sandboxBackend,
    supervisor,
    inputSink: nodeProcessByteSink(supervisor.stdin),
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
  // Exit closes admission immediately, but decoders own the pipes until EOF.
  const closeAdmission = () => { entry.closed = true }
  void supervisor.exited.then(closeAdmission, closeAdmission)
  const finish = (code: number | null, failure?: unknown) => {
    const remOut = stdoutDecoder.end()
    if (remOut) entry.activeFrame?.onStdoutChunk(remOut)
    const remErr = stderrDecoder.end()
    if (remErr) entry.activeFrame?.onStderrChunk(remErr)
    entry.activeFrame?.onProcessExit(code, failure)
    if (!entry.disposing) void destroyShellEntry(s, entry, "worker exited").catch((error) => log.error("Persistent shell cleanup failed", { error }))
  }
  entry.drained = joinPhysicalAndOutputSettlement(supervisor).then(
    async () => finish(await supervisor.exited),
    (error) => finish(null, error),
  )

  if (signal.aborted) {
    await destroyShellEntry(s, entry, "cancelled during shell startup")
    signal.throwIfAborted()
  }
  entry.closeResources = spawnInput.closeResources
  s.byKey.set(key, entry)
  armIdleLease(s, entry)
  return entry
}

async function execute(input: FrameInput & {
  sessionID: string
  shellID: string
  reset?: boolean
  validateAuthorization?: (occurrence: string | null, cwd: string, workerCwd?: string) => void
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
  if (running?.busy && !running.closed) input.validateAuthorization?.(running.occurrence, input.explicitWorkdir ?? running.cwd, running.cwd)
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
      const authorizedEntry = interrupt && (!existing || existing === running) ? running : existing?.closed ? undefined : existing
      input.validateAuthorization?.(
        authorizedEntry?.occurrence ?? null,
        input.explicitWorkdir ?? authorizedEntry?.cwd ?? input.spawnInput.cwd,
        authorizedEntry?.cwd,
      )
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
      frame.immediate.then(result => resolve({
        ...result, reused: activeEntry === existing, policyDrifted, sandboxBackend: activeEntry.sandboxBackend,
      }), reject)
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
    occurrence: entry.occurrence,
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
