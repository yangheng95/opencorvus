import { spawn, spawnSync, type ChildProcess } from "child_process"
import { createHash, randomUUID } from "crypto"
import fs from "fs/promises"
import { readFileSync, openSync, closeSync, readSync, fstatSync } from "node:fs"
import os from "os"
import path from "path"
import { PassThrough } from "node:stream"
import { Filesystem } from "@/util/filesystem"
import { Global } from "@/global"
import { which, whichAsync } from "@/util/which"
import {
  disposeTaskExecutionCapsule,
  wrapTaskCapsuleCommand,
  type TaskExecutionCapsuleRequest,
} from "@/execution-capsule/runtime"
import { resolveTaskProcessExecution } from "@/engine/task-execution-capsule-binding"
import { Lock } from "@/util/lock"
import { awaitWithAbort } from "@/util/abort"
import { PROCESS_SETTLEMENT_TIMEOUT_MS } from "@opencorvus-ai/util/process"
import { cachedRuntimeProcessOccurrenceObserver, currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import type { RuntimeProcessOccurrenceObserver } from "@/runtime/process-occurrence"
import type { RuntimeProcessOccurrenceInfo } from "@/runtime/process-occurrence"
import { NodeProcess } from "@opencorvus-ai/util/process-node"
import z from "zod"

const SIGKILL_TIMEOUT_MS = 200

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === "string" ? code : undefined
}

async function rethrowWithCleanup(
  primaryError: unknown,
  message: string,
  cleanup: Array<() => Promise<unknown>>,
): Promise<never> {
  const results = await Promise.allSettled(cleanup.map((operation) => Promise.resolve().then(operation)))
  const errors = [primaryError, ...results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))]
  if (errors.length > 1) throw new AggregateError(errors, message)
  throw primaryError
}

export namespace ProcessSupervisor {
  export type DetachedCommandContext = Readonly<{
    requestID: string
    root: string
    owner: RuntimeProcessOccurrenceInfo
    diagnosticPath: string
  }>
  const detachedContexts = new WeakSet<DetachedCommandContext>()
  const OwnerSchema = z.object({ occurrenceID: z.string().min(1), pid: z.number().int().positive(), processInstanceID: z.string().min(1) }).strict()
  const TransferReceiptSchema = z.object({
    protocol: z.literal(1), request_id: z.string().min(1), outcome: z.literal("committed"),
    previous_owner: OwnerSchema, successor: OwnerSchema,
    helper: z.object({ pid: z.number().int().positive(), processInstanceID: z.string().min(1) }).strict(),
  }).strict()
  export type NativeTransferReceipt = z.infer<typeof TransferReceiptSchema>
  function sameOwner(left: RuntimeProcessOccurrenceInfo, right: RuntimeProcessOccurrenceInfo) {
    return left.pid === right.pid && left.processInstanceID === right.processInstanceID && left.occurrenceID === right.occurrenceID
  }
  function parseTransferReceipt(value: unknown, request: DurableWindowsRequest, ready: WindowsReadyMarker, helper: WindowsHelperMarker, applicationReady: unknown) {
    const receipt = TransferReceiptSchema.parse(value)
    const application = z.object({ protocol: z.literal(1), request_id: z.string(), successor: OwnerSchema, url: z.string().min(1) }).strict().parse(applicationReady)
    if (request.detached !== true || !ready.detached || receipt.request_id !== request.request_id
      || !sameOwner(receipt.previous_owner, { pid: request.owner_pid, processInstanceID: request.owner_process_instance_id, occurrenceID: request.runtime_occurrence_id })
      || receipt.successor.pid !== ready.target_pid || receipt.successor.processInstanceID !== ready.target_process_instance_id
      || receipt.helper.pid !== helper.helper_pid || receipt.helper.processInstanceID !== helper.helper_process_instance_id
      || application.request_id !== request.request_id || !sameOwner(application.successor, receipt.successor)) {
      throw new Error("Native transfer receipt does not match its exact request/helper/target")
    }
    return receipt
  }
  function diagnosticTail(file: string) {
    let fd: number | undefined
    try {
      fd = openSync(file, "r")
      const size = fstatSync(fd).size
      const bytes = Buffer.alloc(Math.min(8192, size))
      readSync(fd, bytes, 0, bytes.length, Math.max(0, size - bytes.length))
      return bytes.toString("utf8")
    } catch { return "Detached diagnostic log unavailable" }
    finally { if (fd !== undefined) closeSync(fd) }
  }
  export type OwnershipRelease = { kind: "native_transfer"; receipt: NativeTransferReceipt }
    | { kind: "local_detached_release"; previousOwner: RuntimeProcessOccurrenceInfo; successor: RuntimeProcessOccurrenceInfo }
  export class ProcessOwnershipConflictError extends Error {
    override readonly name = "ProcessOwnershipConflictError"
  }
  export class ProcessOwnershipTransferredError extends Error {
    override readonly name = "ProcessOwnershipTransferredError"
    constructor(readonly release: OwnershipRelease) { super("Process ownership has transferred to the successor") }
  }
  export class ProcessOwnershipUncertainError extends Error {
    override readonly name = "ProcessOwnershipUncertainError"
    constructor(readonly context: DetachedCommandContext, options?: ErrorOptions) {
      super(`Detached process ownership is uncertain for request ${context.requestID}`, options)
    }
  }
  export async function createDetachedCommandContext(): Promise<DetachedCommandContext> {
    const requestID = randomUUID()
    await fs.mkdir(Global.Path.log, { recursive: true })
    const context = Object.freeze({ requestID, root: await Global.createTemporaryDirectory("supervisor-"),
      owner: Object.freeze({ ...currentRuntimeProcessOccurrence() }), diagnosticPath: path.join(Global.Path.log, `restart-${requestID}.log`) })
    detachedContexts.add(context)
    return context
  }
  export class DetachedCommandAvailabilityError extends Error {
    override readonly name = "DetachedCommandAvailabilityError"
    constructor(readonly reason: "containing_job" | "ownership_unobservable" | "helper_protocol_unavailable", message: string, options?: ErrorOptions) {
      super(message, options)
    }
  }
  export async function assertDetachedCommandAvailable(): Promise<void> {
    if (process.platform !== "win32") return
    const helper = await resolveWindowsHelper()
    if (!helper) throw new DetachedCommandAvailabilityError("helper_protocol_unavailable", "Windows process supervisor helper is required")
    const result = await NodeProcess.run({ command: { executable: helper, args: ["--detached-capability"] },
      ownership: "detached", timeoutMs: 15_000, maxOutputBytes: 4096, nothrow: true }).catch(cause => {
        throw new DetachedCommandAvailabilityError("ownership_unobservable", "Detached helper capability could not be observed", { cause })
      })
    if (result.receipt.exitCode !== 0) throw new DetachedCommandAvailabilityError("helper_protocol_unavailable", `Windows process supervisor detached capability exited with code ${result.receipt.exitCode}`)
    const capability = (() => {
      try { return z.object({ protocol: z.literal(3), containment: z.enum(["independent", "contained", "unobservable"]) }).strict().parse(JSON.parse(new TextDecoder().decode(result.stdout))) }
      catch (cause) { throw new DetachedCommandAvailabilityError("helper_protocol_unavailable", "Windows process supervisor protocol 3 detached capability is required", { cause }) }
    })()
    if (capability.containment === "contained") throw new DetachedCommandAvailabilityError("containing_job", "Restart this backend through its containing process owner")
    if (capability.containment === "unobservable") throw new DetachedCommandAvailabilityError("ownership_unobservable", "Detached helper inherited containment could not be observed")
  }
  async function validateDetachedContext(context: DetachedCommandContext) {
    if (!detachedContexts.has(context) || context.owner.pid !== process.pid || context.owner.occurrenceID !== currentRuntimeProcessOccurrence().occurrenceID
      || path.dirname(context.root) !== path.resolve(Global.Path.temporary)
      || path.dirname(await fs.realpath(context.root)) !== await fs.realpath(Global.Path.temporary)) {
      throw new Error("Detached command context does not belong to this physical runtime")
    }
    detachedContexts.delete(context)
  }
  export type TaskCancellationRole = "mandatory" | "auxiliary"
  export type WindowsSandboxProfile = "restricted_token" | "low_integrity_read_only"

  export interface SpawnOptions {
    command: string
    shell: string
    cwd?: string
    env?: NodeJS.ProcessEnv
    stdin?: "ignore" | "pipe"
    gracefulTerminationMs?: number
    owner?: string
    taskCancellationRole?: TaskCancellationRole
    signal?: AbortSignal
    deadlineAt?: number
    /** Foreground commands reclaim their owned descendants when the root command exits. */
    terminateChildrenOnRootExit?: boolean
    /** Windows native kernel sandbox token + Job UI restriction profile enforced by opencorvus-process-supervisor. */
    windowsSandboxProfile?: WindowsSandboxProfile
  }

  export interface CommandSpawnOptions {
    executable: string
    args: string[]
    cwd?: string
    env?: NodeJS.ProcessEnv
    stdin?: "ignore" | "pipe"
    gracefulTerminationMs?: number
    owner?: string
    taskCancellationRole?: TaskCancellationRole
    signal?: AbortSignal
    deadlineAt?: number
    /** Launch a replacement process outside the current supervisor's native cleanup job. */
    detached?: DetachedCommandContext
    terminateChildrenOnRootExit?: boolean
    /** Windows native kernel sandbox token + Job UI restriction profile enforced by opencorvus-process-supervisor. */
    windowsSandboxProfile?: WindowsSandboxProfile
  }

  export type TaskProcessIdentity = Readonly<{ taskID: string; cwd: string }>
  export type ShellStartAdmission = (handle: Handle) => Promise<void>

  export interface Handle {
    pid: number
    stdin: NodeJS.WritableStream | null
    stdout: NodeJS.ReadableStream | null
    stderr: NodeJS.ReadableStream | null
    /** Physical process exit. Output collectors must separately await outputSettled. */
    exited: Promise<number>
    /** Original host exit fact when the adapter can distinguish exit code and signal. */
    terminalFact: Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>
    /** Completion of stdout/stderr delivery after physical exit. */
    outputSettled: Promise<void>
    /** One authoritative settlement: physical exit, output closure, and
     * supervisor-owned request cleanup. */
    settled: Promise<void>
    terminate(): Promise<void>
    dispose(): Promise<void>
    unref(): void
    transferOwnership?(successor: RuntimeProcessOccurrenceInfo): Promise<OwnershipRelease>
  }

  export const TERMINATION_CLEANUP_TIMEOUT_MS = PROCESS_SETTLEMENT_TIMEOUT_MS
  export const TERMINATION_EXIT_TIMEOUT_MS = 1_000

  export function combineFailures(message: string, failures: readonly unknown[]): unknown {
    const flattened = failures.flatMap((failure) =>
      failure instanceof AggregateError ? Array.from(failure.errors) : [failure],
    )
    const unique = Array.from(new Set(flattened))
    if (unique.length === 0) return new Error(message)
    if (unique.length === 1) return unique[0]
    return new AggregateError(unique, `${message}: ${unique.map(errorMessage).join("; ")}`)
  }

  async function joinPhysicalAndOutputSettlement(handle: Pick<Handle, "exited" | "outputSettled">): Promise<void> {
    const [physical, output] = await Promise.allSettled([
      handle.exited.then(() => undefined),
      handle.outputSettled,
    ])
    const failures = [
      ...(physical.status === "rejected" ? [physical.reason] : []),
      ...(output.status === "rejected" ? [output.reason] : []),
    ]
    if (failures.length > 0) throw combineFailures("Process physical/output settlement failed", failures)
  }

  async function waitForOwnedPhysicalSettlement(handle: Handle): Promise<void> {
    await handle.exited
    await Promise.allSettled([handle.settled])
  }

  type Factory = (opts: SpawnOptions) => Promise<Handle>
  type CommandFactory = (opts: CommandSpawnOptions) => Promise<Handle>
  type WindowsHelperResolver = () => Promise<string | undefined>
  type WindowsHelperBinding = {
    resolver?: WindowsHelperResolver
    path?: string
    resolution?: Promise<string | undefined>
  }
  type WindowsOutputObserver = (stdout: NodeJS.ReadableStream, stderr: NodeJS.ReadableStream) => void
  type WindowsRequestObserver = (request: Readonly<Record<string, unknown>>) => void
  type PosixProcessSnapshotResult = {
    error?: Error
    status: number | null
    signal: NodeJS.Signals | null
    stdout: string
    stderr: string
  }
  type PosixProcessSnapshot = () => PosixProcessSnapshotResult
  type LiveHandle = {
    id: number
    pid: number
    cwd?: string
    owner: string
    taskID?: string
    taskCancellationRole: TaskCancellationRole
    handle: Handle
  }

  let factory: Factory | undefined
  let commandFactory: CommandFactory | undefined
  let windowsHelperBinding: WindowsHelperBinding = {}
  let windowsOutputObserver: WindowsOutputObserver | undefined
  let windowsRequestObserver: WindowsRequestObserver | undefined
  let posixProcessSnapshot: PosixProcessSnapshot = defaultPosixProcessSnapshot
  let nextLiveHandleID = 1
  const liveHandles = new Map<number, LiveHandle>()
  const taskSpawnRegistrations = new Map<string, Set<Promise<void>>>()
  const taskLeaseKey = (taskID: string, role: TaskCancellationRole) => `task-process:${taskID}:${role}`
  const RUNTIME_MANDATORY_SPAWN_LEASE_KEY = "runtime-task-process:mandatory"

  async function awaitSpawnAdmission(operation: Promise<Handle>, signal?: AbortSignal): Promise<Handle> {
    try {
      return await awaitWithAbort(operation, signal)
    } catch (primaryError) {
      try {
        const handle = await operation
        await disposeAndWaitForExit(handle, "late process admission")
      } catch (cleanupError) {
        if (cleanupError !== primaryError && cleanupError !== signal?.reason) {
          throw combineFailures("Process admission and late-handle cleanup failed", [primaryError, cleanupError])
        }
      }
      throw primaryError
    }
  }

  function registerTaskSpawn(leaseKey: string): () => void {
    let settle!: () => void
    const registration = new Promise<void>((resolve) => (settle = resolve))
    const registrations = taskSpawnRegistrations.get(leaseKey) ?? new Set<Promise<void>>()
    registrations.add(registration)
    taskSpawnRegistrations.set(leaseKey, registrations)
    return () => {
      registrations.delete(registration)
      if (registrations.size === 0) taskSpawnRegistrations.delete(leaseKey)
      settle()
    }
  }

  async function taskProcessReadLease(taskID: string, role: TaskCancellationRole, signal?: AbortSignal) {
    const runtimeReservation = role === "mandatory" ? Lock.reserveRead(RUNTIME_MANDATORY_SPAWN_LEASE_KEY) : undefined
    let runtimeAdmission: Disposable | undefined
    let finishRegistration: (() => void) | undefined
    const leaseKey = taskLeaseKey(taskID, role)
    let reservation: ReturnType<typeof Lock.reserveRead> | undefined
    try {
      runtimeAdmission = runtimeReservation ? await awaitWithAbort(runtimeReservation.acquired, signal) : undefined
      reservation = Lock.reserveRead(leaseKey, () => {
        finishRegistration = registerTaskSpawn(leaseKey)
      })
      const lease = await awaitWithAbort(reservation.acquired, signal)
      return {
        lease,
        finishRegistration: () => {
          finishRegistration?.()
          runtimeAdmission?.[Symbol.dispose]()
        },
      }
    } catch (error) {
      finishRegistration?.()
      reservation?.cancel()
      runtimeReservation?.cancel()
      runtimeAdmission?.[Symbol.dispose]()
      throw error
    }
  }

  export async function spawnTaskShell(
    identity: TaskProcessIdentity,
    opts: Omit<SpawnOptions, "cwd">,
  ): Promise<Handle> {
    const spawn = await taskProcessReadLease(identity.taskID, opts.taskCancellationRole ?? "mandatory", opts.signal)
    try {
      const execution = await resolveTaskProcessExecution(identity)
      opts.signal?.throwIfAborted()
      const handle =
        execution.kind === "task_capsule"
          ? await awaitSpawnAdmission(
              spawnTaskCapsuleCommand({
                command: { executable: opts.shell, args: ["-c", opts.command], env: opts.env },
                capsule: execution.capsule,
                stdin: opts.stdin,
                gracefulTerminationMs: opts.gracefulTerminationMs,
                signal: opts.signal,
                deadlineAt: opts.deadlineAt,
              }),
              opts.signal,
            )
          : await awaitSpawnAdmission((factory ?? defaultSpawnShell)({ ...opts, cwd: identity.cwd }), opts.signal)
      const tracked = trackLiveHandle({ ...opts, cwd: identity.cwd }, handle, identity.taskID)
      spawn.finishRegistration()
      void waitForOwnedPhysicalSettlement(tracked)
        .then(() => spawn.lease[Symbol.dispose]())
        .catch(() => undefined)
      return tracked
    } catch (error) {
      spawn.finishRegistration()
      spawn.lease[Symbol.dispose]()
      throw error
    }
  }

  export async function spawnHostShell(opts: SpawnOptions): Promise<Handle> {
    return trackLiveHandle(opts, await (factory ?? defaultSpawnShell)(opts))
  }

  export async function spawnTaskShellGated(
    identity: TaskProcessIdentity,
    opts: Omit<SpawnOptions, "cwd" | "stdin">,
    admit: ShellStartAdmission,
  ): Promise<Handle> {
    const spawn = await taskProcessReadLease(identity.taskID, opts.taskCancellationRole ?? "mandatory", opts.signal)
    try {
      const execution = await resolveTaskProcessExecution(identity)
      opts.signal?.throwIfAborted()
      const handle =
        execution.kind === "task_capsule"
          ? await awaitSpawnAdmission(
              spawnTaskCapsuleCommand({
                command: {
                  executable: "/bin/sh",
                  args: [
                    "-c",
                    'IFS= read -r __opencorvus_gate || exit 125; [ "$__opencorvus_gate" = start ] || exit 125; exec "$1" -c "$2"',
                    "opencorvus-shell-gate",
                    opts.shell,
                    opts.command,
                  ],
                  env: opts.env,
                },
                capsule: execution.capsule,
                stdin: "pipe",
                gracefulTerminationMs: opts.gracefulTerminationMs,
                signal: opts.signal,
                deadlineAt: opts.deadlineAt,
              }),
              opts.signal,
            )
          : await awaitSpawnAdmission(
              defaultSpawnGatedShell({ ...opts, cwd: identity.cwd }),
              opts.signal,
            )
      const tracked = trackLiveHandle({ ...opts, cwd: identity.cwd }, handle, identity.taskID)
      await openShellStartGate(tracked, admit)
      spawn.finishRegistration()
      void waitForOwnedPhysicalSettlement(tracked)
        .then(() => spawn.lease[Symbol.dispose]())
        .catch(() => undefined)
      return tracked
    } catch (error) {
      spawn.finishRegistration()
      spawn.lease[Symbol.dispose]()
      throw error
    }
  }

  export async function spawnHostShellGated(
    opts: Omit<SpawnOptions, "stdin">,
    admit: ShellStartAdmission,
  ): Promise<Handle> {
    const tracked = trackLiveHandle(opts, await defaultSpawnGatedShell(opts))
    return openShellStartGate(tracked, admit)
  }

  export async function spawnTaskCommand(
    identity: TaskProcessIdentity,
    opts: Omit<CommandSpawnOptions, "cwd">,
  ): Promise<Handle> {
    if (opts.detached) {
      throw new Error("Task Execution Capsule commands cannot detach from their systemd lifecycle owner")
    }
    const spawn = await taskProcessReadLease(identity.taskID, opts.taskCancellationRole ?? "mandatory", opts.signal)
    try {
      const execution = await resolveTaskProcessExecution(identity)
      opts.signal?.throwIfAborted()
      const handle =
        execution.kind === "task_capsule"
          ? await awaitSpawnAdmission(
              spawnTaskCapsuleCommand({
                command: { executable: opts.executable, args: opts.args, env: opts.env },
                capsule: execution.capsule,
                stdin: opts.stdin,
                gracefulTerminationMs: opts.gracefulTerminationMs,
                signal: opts.signal,
                deadlineAt: opts.deadlineAt,
              }),
              opts.signal,
            )
          : await awaitSpawnAdmission(
              (commandFactory ?? defaultSpawnCommand)({ ...opts, cwd: identity.cwd }),
              opts.signal,
            )
      const tracked = trackLiveHandle({ ...opts, cwd: identity.cwd }, handle, identity.taskID)
      spawn.finishRegistration()
      void waitForOwnedPhysicalSettlement(tracked)
        .then(() => spawn.lease[Symbol.dispose]())
        .catch(() => undefined)
      return tracked
    } catch (error) {
      spawn.finishRegistration()
      spawn.lease[Symbol.dispose]()
      throw error
    }
  }

  export async function spawnHostCommand(opts: CommandSpawnOptions): Promise<Handle> {
    return trackLiveHandle(opts, await (commandFactory ?? defaultSpawnCommand)(opts))
  }

  async function runSystemctlStop(input: {
    executable: string
    unitName: string
    env: NodeJS.ProcessEnv
  }): Promise<void> {
    const proc = spawn(input.executable, ["--user", "--quiet", "stop", input.unitName], {
      cwd: "/srv",
      env: input.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
    let stderr = ""
    proc.stderr?.setEncoding("utf8")
    proc.stderr?.on("data", (chunk) => {
      stderr += String(chunk)
    })
    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      proc.once("error", reject)
      proc.once("exit", (code, signal) => resolve({ code, signal }))
    })
    if (result.code !== 0) {
      throw new Error(
        `Task Capsule unit ${input.unitName} stop failed with code ${result.code ?? "null"}, signal ${result.signal ?? "none"}: ${stderr.trim()}`,
      )
    }
  }

  async function spawnTaskCapsuleCommand(input: {
    command: { executable: string; args: string[]; env?: NodeJS.ProcessEnv }
    capsule: TaskExecutionCapsuleRequest
    stdin?: "ignore" | "pipe"
    gracefulTerminationMs?: number
    signal?: AbortSignal
    deadlineAt?: number
  }): Promise<Handle> {
    // awaitSpawnAdmission owns the abort race. Keep this physical operation
    // registered until preparation and any late process-file cleanup settle.
    const wrapped = await wrapTaskCapsuleCommand({
      capsule: input.capsule,
      command: input.command,
      signal: input.signal,
    })
    const cleanup = () => fs.rm(wrapped.processFile, { force: true })
    let base: Handle
    try {
      input.signal?.throwIfAborted()
      base = await defaultSpawnCommand({
        executable: wrapped.executable,
        args: [...wrapped.args],
        cwd: wrapped.cwd,
        env: wrapped.env,
        stdin: input.stdin,
        gracefulTerminationMs: input.gracefulTerminationMs,
        signal: input.signal,
        deadlineAt: input.deadlineAt,
      })
    } catch (error) {
      return rethrowWithCleanup(error, "Capsule launch and process file cleanup failed", [cleanup])
    }
    let settled = false
    const cleaned = base.exited.finally(async () => {
      settled = true
      await cleanup()
    })
    const settlement = Promise.allSettled([base.settled, cleaned]).then((results) => {
      const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
      if (failures.length) throw combineFailures("Capsule command cleanup failed", failures)
    })
    void settlement.catch(() => undefined)
    let stop: Promise<void> | undefined
    const stopUnit = () => {
      if (!wrapped.unitName || !wrapped.systemctl) return Promise.resolve()
      if (!stop) {
        stop = runSystemctlStop({ executable: wrapped.systemctl, unitName: wrapped.unitName, env: wrapped.env })
      }
      return stop
    }
    return {
      ...base,
      settled: settlement,
      terminate: async () => {
        if (!settled) {
          try {
            await stopUnit()
          } catch (error) {
            if (!settled) throw error
          }
        }
        await base.terminate()
      },
      dispose: async () => {
        if (!settled) await stopUnit()
        await base.dispose()
      },
    }
  }

  export async function disposeLiveProcessesUnder(directory: string): Promise<{ disposed: number; pids: number[] }> {
    const target = normalizeCwd(directory)
    const matches = Array.from(liveHandles.values()).filter(
      (entry) => entry.cwd !== undefined && Filesystem.contains(target, entry.cwd),
    )
    const results = await Promise.allSettled(
      matches.map((entry) => disposeAndWaitForExit(entry.handle, `supervised process ${entry.pid}`)),
    )
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected")
    if (failures.length > 0) {
      throw combineFailures(
        `Failed to dispose ${failures.length}/${matches.length} live supervised process(es) under ${directory}`,
        failures.map((failure) => failure.reason),
      )
    }
    return { disposed: matches.length, pids: matches.map((entry) => entry.pid) }
  }

  async function disposeLiveProcessesForTask(
    taskID: string,
    role?: TaskCancellationRole,
    physicalExitOnly = false,
  ): Promise<void> {
    const matches = Array.from(liveHandles.values()).filter(
      (entry) => entry.taskID === taskID && (role === undefined || entry.taskCancellationRole === role),
    )
    const results = await Promise.allSettled(
      matches.map((entry) =>
        physicalExitOnly
          ? requestDisposeAndWaitForPhysicalExit(entry.handle, `Task ${taskID} supervised process ${entry.pid}`)
          : disposeAndWaitForExit(entry.handle, `Task ${taskID} supervised process ${entry.pid}`),
      ),
    )
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected")
    if (failures.length > 0) {
      throw combineFailures(
        `Failed to dispose ${failures.length}/${matches.length} Task ${taskID} process(es)`,
        failures.map((failure) => failure.reason),
      )
    }
  }

  /** Holds the Task process write lease across the physical stop proof and the
   * terminal commit so no new mutating Task process can enter the gap. */
  export async function withTaskCancellationBarrier<T>(
    taskID: string,
    terminalCommit: () => Promise<T>,
    options?: { signal?: AbortSignal },
  ): Promise<T> {
    options?.signal?.throwIfAborted()
    const leaseKey = taskLeaseKey(taskID, "mandatory")
    const reservation = Lock.reserveWrite(leaseKey)
    try {
      const registrations = taskSpawnRegistrations.get(leaseKey)
      if (registrations) await awaitWithAbort(Promise.all([...registrations]), options?.signal)
      options?.signal?.throwIfAborted()
      await disposeLiveProcessesForTask(taskID, "mandatory", true)
      options?.signal?.throwIfAborted()
      await disposeTaskExecutionCapsule(taskID)
      options?.signal?.throwIfAborted()
      using lease = await awaitWithAbort(reservation.acquired, options?.signal)
      const remaining = Array.from(liveHandles.values()).filter(
        (entry) => entry.taskID === taskID && entry.taskCancellationRole === "mandatory",
      )
      if (remaining.length > 0) {
        throw new Error(`Task ${taskID} still owns ${remaining.length} mandatory process(es) after cancellation stop`)
      }
      options?.signal?.throwIfAborted()
      return await terminalCommit()
    } catch (error) {
      reservation.cancel()
      throw error
    }
  }

  export async function settleTaskAuxiliaryProcesses(
    taskID: string,
    options?: { signal?: AbortSignal },
  ): Promise<void> {
    options?.signal?.throwIfAborted()
    await disposeLiveProcessesForTask(taskID, "auxiliary")
    options?.signal?.throwIfAborted()
  }

  /** Stops every Task-owned mutating process before this backend relinquishes
   * its exact physical process occurrence. Prompt/tool settlement runs
   * first, so no new mandatory spawn may be admitted while this proof runs. */
  export async function acquireRuntimeMandatorySettlementGate(): Promise<Disposable> {
    const reservation = Lock.reserveWrite(RUNTIME_MANDATORY_SPAWN_LEASE_KEY)
    let gate: Disposable | undefined
    try {
      gate = await reservation.acquired
      const taskIDs = [
        ...new Set(
          [...liveHandles.values()]
            .filter((entry) => entry.taskID && entry.taskCancellationRole === "mandatory")
            .map((entry) => entry.taskID!),
        ),
      ]
      for (const taskID of taskIDs) await withTaskCancellationBarrier(taskID, async () => undefined)
      const remaining = [...liveHandles.values()].filter(
        (entry) => entry.taskID && entry.taskCancellationRole === "mandatory",
      )
      if (remaining.length > 0) {
        throw new Error(`Runtime still owns ${remaining.length} mandatory Task process(es) after settlement`)
      }
      return gate
    } catch (error) {
      reservation.cancel()
      gate?.[Symbol.dispose]()
      throw error
    }
  }

  export async function withTaskCheckpointLease<T>(taskID: string, run: () => Promise<T>): Promise<T> {
    const mandatoryLeaseKey = taskLeaseKey(taskID, "mandatory")
    const auxiliaryLeaseKey = taskLeaseKey(taskID, "auxiliary")
    const mandatoryReservation = Lock.reserveWrite(mandatoryLeaseKey)
    const auxiliaryReservation = Lock.reserveWrite(auxiliaryLeaseKey)
    try {
      const registrations = [
        ...(taskSpawnRegistrations.get(mandatoryLeaseKey) ?? []),
        ...(taskSpawnRegistrations.get(auxiliaryLeaseKey) ?? []),
      ]
      if (registrations.length > 0) await Promise.all(registrations)
      await disposeLiveProcessesForTask(taskID)
      await disposeTaskExecutionCapsule(taskID)
      using mandatoryLease = await mandatoryReservation.acquired
      using auxiliaryLease = await auxiliaryReservation.acquired
      return await run()
    } catch (error) {
      mandatoryReservation.cancel()
      auxiliaryReservation.cancel()
      throw error
    }
  }

  export function metricsSnapshot() {
    const owners: Record<string, { count: number; pids: number[] }> = {}
    for (const entry of liveHandles.values()) {
      const current = owners[entry.owner] ?? { count: 0, pids: [] }
      current.count++
      current.pids.push(entry.pid)
      owners[entry.owner] = current
    }
    for (const value of Object.values(owners)) value.pids.sort((a, b) => a - b)
    return { live: liveHandles.size, owners }
  }

  export function taskMetricsSnapshot(taskID: string) {
    const owners: Record<string, { count: number; pids: number[] }> = {}
    for (const entry of liveHandles.values()) {
      if (entry.taskID !== taskID) continue
      const current = owners[entry.owner] ?? { count: 0, pids: [] }
      current.count++
      current.pids.push(entry.pid)
      owners[entry.owner] = current
    }
    for (const value of Object.values(owners)) value.pids.sort((a, b) => a - b)
    return {
      live: Object.values(owners).reduce((total, owner) => total + owner.count, 0),
      owners,
    }
  }

  export type WindowsOrphanRequestRecoveryResult = {
    inspected: number
    removed: number
    retainedCurrent: number
    retainedLive: number
    /** Unreconcilable artifacts that also could not be quarantined; left in place. */
    retainedUnknown: number
    /** Unreconcilable artifacts moved aside so they can never gate a startup again. */
    quarantined: number
    unreconciled: WindowsOrphanRequestArtifactUnknownError[]
  }

  export class WindowsOrphanRequestArtifactUnknownError extends Error {
    override readonly name = "WindowsOrphanRequestArtifactUnknownError"
    quarantineFailure: unknown

    constructor(
      readonly requestDirectory: string,
      cause: unknown,
    ) {
      super(`Windows supervisor request artifact cannot be reconciled: ${requestDirectory}: ${errorMessage(cause)}`, {
        cause,
      })
    }
  }

  type DurableWindowsRequest = {
    kind: "shell" | "gated_shell" | "command"
    detached?: boolean
    terminate_children_on_root_exit?: boolean
    sandbox_profile?: WindowsSandboxProfile
    request_id: string
    ready_file: string
    launch_failed_file: string
    cancel_file: string
    settled_file: string
    owner_pid: number
    owner_process_instance_id: string
    runtime_occurrence_id: string
  }

  function isWindowsSandboxProfile(value: unknown): value is WindowsSandboxProfile {
    return value === "restricted_token" || value === "low_integrity_read_only"
  }

  function parseDurableWindowsRequest(value: unknown, requestDir: string): DurableWindowsRequest {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`Windows supervisor request is not an object: ${requestDir}`)
    }
    const request = value as Record<string, unknown>
    const kind = request.kind
    const required = [
      "cancel_file",
      "cwd",
      "kind",
      "launch_failed_file",
      "owner_pid",
      "owner_process_instance_id",
      "ready_file",
      "request_id",
      "runtime_occurrence_id",
      ...(Object.hasOwn(request, "sandbox_profile") ? ["sandbox_profile"] : []),
      "settled_file",
      ...(Object.hasOwn(request, "terminate_children_on_root_exit") ? ["terminate_children_on_root_exit"] : []),
      ...(kind === "shell" || kind === "gated_shell" ? ["command", "shell"] : kind === "command" ? ["args", "detached", "executable"] : []),
      ...(kind === "gated_shell" ? ["start_gate_runtime"] : []),
    ].filter((key) => key !== "cwd" || Object.hasOwn(request, "cwd"))
    const keys = Object.keys(request).sort()
    required.sort()
    if (kind !== "shell" && kind !== "gated_shell" && kind !== "command") {
      throw new Error(`Windows supervisor request has unsupported kind: ${requestDir}`)
    }
    if (Object.hasOwn(request, "terminate_children_on_root_exit") && typeof request.terminate_children_on_root_exit !== "boolean") {
      throw new Error(`Windows supervisor request has invalid foreground lifetime: ${requestDir}`)
    }
    if (Object.hasOwn(request, "sandbox_profile") && !isWindowsSandboxProfile(request.sandbox_profile)) {
      throw new Error(`Windows supervisor request has invalid sandbox profile: ${requestDir}`)
    }
    if (keys.length !== required.length || keys.some((key, index) => key !== required[index])) {
      throw new Error(`Windows supervisor request has unexpected fields: ${requestDir}`)
    }
    if (kind === "gated_shell") {
      const runtime = request.start_gate_runtime
      if (!runtime || typeof runtime !== "object" || Array.isArray(runtime)) {
        throw new Error(`Windows supervisor request has invalid gated runtime: ${requestDir}`)
      }
      const plan = runtime as Record<string, unknown>
      if (Object.keys(plan).length !== 2 || typeof plan.executable !== "string" || plan.executable.length === 0
        || typeof plan.script !== "string" || plan.script.length === 0) {
        throw new Error(`Windows supervisor request has invalid gated runtime: ${requestDir}`)
      }
    }
    if (
      typeof request.request_id !== "string" ||
      request.request_id.length === 0 ||
      typeof request.owner_process_instance_id !== "string" ||
      request.owner_process_instance_id.length === 0 ||
      typeof request.runtime_occurrence_id !== "string" ||
      request.runtime_occurrence_id.length === 0 ||
      !Number.isInteger(request.owner_pid) ||
      Number(request.owner_pid) <= 0
    ) {
      throw new Error(`Windows supervisor request has invalid owner identity: ${requestDir}`)
    }
    const expectedPaths = {
      ready_file: path.join(requestDir, "ready.json"),
      launch_failed_file: path.join(requestDir, "launch-failed.json"),
      cancel_file: path.join(requestDir, "cancel"),
      settled_file: path.join(requestDir, "settled.json"),
    }
    for (const [field, expected] of Object.entries(expectedPaths)) {
      const actual = request[field]
      if (typeof actual !== "string" || normalizeCwd(actual) !== normalizeCwd(expected)) {
        throw new Error(`Windows supervisor request ${field} is outside its exact request root: ${requestDir}`)
      }
    }
    return request as DurableWindowsRequest
  }

  async function readJsonFile(file: string): Promise<unknown | undefined> {
    try {
      return JSON.parse(await fs.readFile(file, "utf8"))
    } catch (error) {
      if (errorCode(error) === "ENOENT") return undefined
      throw error
    }
  }

  const ORPHAN_RECOVERY_TOTAL_BUDGET_MS = 10_000
  const RECOVERY_QUARANTINE_DIRECTORY = "quarantine"

  async function readWindowsHelperMarker(
    requestDir: string,
    request: DurableWindowsRequest,
  ): Promise<WindowsHelperMarker | undefined> {
    const raw = await readJsonFile(path.join(requestDir, "helper.json"))
    if (raw === undefined) return undefined
    return parseWindowsHelperMarker({
      text: JSON.stringify(raw),
      requestID: request.request_id,
      runtimeOccurrenceID: request.runtime_occurrence_id,
    })
  }

  async function quarantineRequestArtifact(requestDir: string): Promise<void> {
    const root = path.join(Global.Path.temporary, RECOVERY_QUARANTINE_DIRECTORY)
    await fs.mkdir(root, { recursive: true })
    await fs.rename(requestDir, path.join(root, `${path.basename(requestDir)}-${Date.now()}`))
  }

  /** Reconcile only exact prior/dead Windows request occurrences. Recovery
   * never targets a numeric PID: an artifact is removed only when the helper's
   * durable process-instance identity proves the helper occurrence dead (its
   * kill-on-close job makes non-detached target death structural), or when the
   * helper answers the request's own cancel authority with an exact
   * active-zero marker. Artifacts that prove neither are quarantined and
   * reported — an unreconcilable artifact must never gate startup again. */
  export async function recoverOrphanedWindowsRequests(input: {
    currentOccurrenceID: string
    timeoutMilliseconds?: number
    totalBudgetMilliseconds?: number
    observeProcessOccurrence?: RuntimeProcessOccurrenceObserver
  }): Promise<WindowsOrphanRequestRecoveryResult> {
    const result: WindowsOrphanRequestRecoveryResult = {
      inspected: 0,
      removed: 0,
      retainedCurrent: 0,
      retainedLive: 0,
      retainedUnknown: 0,
      quarantined: 0,
      unreconciled: [],
    }
    if (process.platform !== "win32") return result
    const observeProcessOccurrence = input.observeProcessOccurrence ?? cachedRuntimeProcessOccurrenceObserver()
    const budgetDeadline = Date.now() + (input.totalBudgetMilliseconds ?? ORPHAN_RECOVERY_TOTAL_BUDGET_MS)
    const entries = await fs.readdir(Global.Path.temporary, { withFileTypes: true }).catch((error) => {
      if (errorCode(error) === "ENOENT") return []
      throw error
    })
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith("supervisor-")) continue
      const requestDir = path.join(Global.Path.temporary, entry.name)
      result.inspected += 1
      try {
        const raw = await readJsonFile(path.join(requestDir, "request.json"))
        if (raw === undefined) throw new Error("request.json is missing")
        const request = parseDurableWindowsRequest(raw, requestDir)
        const transferValue = await readJsonFile(path.join(requestDir, "transfer-receipt.json"))
        const helper = await readWindowsHelperMarker(requestDir, request)
        const transfer = transferValue === undefined ? undefined : parseTransferReceipt(transferValue, request,
          parseWindowsReadyMarker({ text: await fs.readFile(request.ready_file, "utf8"), requestID: request.request_id,
            runtimeOccurrenceID: request.runtime_occurrence_id, helperPID: helper?.helper_pid }),
          helper ?? (() => { throw new Error("Transferred request is missing its helper identity") })(),
          await readJsonFile(path.join(requestDir, "restart-ready.json")))
        const effectiveOwner = transfer?.successor ?? {
          pid: request.owner_pid, processInstanceID: request.owner_process_instance_id, occurrenceID: request.runtime_occurrence_id,
        }
        if (effectiveOwner.occurrenceID === input.currentOccurrenceID) {
          result.retainedCurrent += 1
          continue
        }
        const observation = observeProcessOccurrence(effectiveOwner)
        if (observation !== "dead_or_reused") {
          if (observation === "unknown_live") result.retainedUnknown += 1
          else result.retainedLive += 1
          continue
        }
        if (
          helper &&
          observeProcessOccurrence({
            pid: helper.helper_pid,
            processInstanceID: helper.helper_process_instance_id,
            occurrenceID: request.runtime_occurrence_id,
          }) === "dead_or_reused"
        ) {
          // The helper occurrence is proven dead. Non-detached targets share
          // its kill-on-close job, so their death is structural; a detached
          // target intentionally outlives it and is verified by its own
          // durable instance identity from the ready marker.
          if (request.kind === "command" && request.detached === true) {
            const rawReady = await readJsonFile(request.ready_file)
            if (rawReady !== undefined) {
              const ready = parseWindowsReadyMarker({
                text: JSON.stringify(rawReady),
                requestID: request.request_id,
                runtimeOccurrenceID: request.runtime_occurrence_id,
                helperPID: helper.helper_pid,
              })
              const targetObservation = observeProcessOccurrence({
                pid: ready.target_pid,
                processInstanceID: ready.target_process_instance_id,
                occurrenceID: request.runtime_occurrence_id,
              })
              if (targetObservation !== "dead_or_reused") {
                result.retainedLive += 1
                continue
              }
            }
          }
          await fs.rm(requestDir, { recursive: true, force: true })
          result.removed += 1
          continue
        }
        // The helper may still be alive, or predates durable helper identity:
        // hand it the request's own cancel authority and wait for its proof.
        if (!transfer) await fs.writeFile(request.cancel_file, request.request_id, "utf8")
        const deadline = Math.min(
          Date.now() + (input.timeoutMilliseconds ?? TERMINATION_CLEANUP_TIMEOUT_MS),
          budgetDeadline,
        )
        let ready: WindowsReadyMarker | undefined
        let settlement: WindowsSettlementMarker | undefined
        let preTargetSettlement: WindowsPreTargetSettlementMarker | undefined
        for (;;) {
          const rawPreTargetSettlement = await readJsonFile(request.launch_failed_file)
          if (rawPreTargetSettlement) {
            const rawReady = await readJsonFile(request.ready_file)
            const rawSettlement = await readJsonFile(request.settled_file)
            if (rawReady || rawSettlement) {
              throw new Error("pre-target settlement marker conflicts with target process markers")
            }
            preTargetSettlement = parseWindowsPreTargetSettlementMarker({
              text: JSON.stringify(rawPreTargetSettlement),
              requestID: request.request_id,
              runtimeOccurrenceID: request.runtime_occurrence_id,
            })
            break
          }
          const rawReady = await readJsonFile(request.ready_file)
          if (rawReady) {
            ready = parseWindowsReadyMarker({
              text: JSON.stringify(rawReady),
              requestID: request.request_id,
              runtimeOccurrenceID: request.runtime_occurrence_id,
            })
            const rawSettlement = await readJsonFile(request.settled_file)
            if (rawSettlement) {
              settlement = parseWindowsSettlementMarker({
                text: JSON.stringify(rawSettlement),
                requestID: request.request_id,
                runtimeOccurrenceID: request.runtime_occurrence_id,
                helperPID: ready.helper_pid,
                targetPID: ready.target_pid,
              })
              break
            }
          }
          if (Date.now() >= deadline) break
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        if (!preTargetSettlement && (!ready || !settlement)) {
          throw new Error(`prior request did not prove active-process-zero within its recovery deadline`)
        }
        await fs.rm(requestDir, { recursive: true, force: true })
        result.removed += 1
      } catch (error) {
        const unknown = new WindowsOrphanRequestArtifactUnknownError(requestDir, error)
        result.unreconciled.push(unknown)
        try {
          await quarantineRequestArtifact(requestDir)
          result.quarantined += 1
        } catch (quarantineError) {
          unknown.quarantineFailure = quarantineError
          result.retainedUnknown += 1
        }
      }
    }
    return result
  }

  export function setFactoryForTest(next: Factory | undefined) {
    const previous = factory
    factory = next
    return () => {
      factory = previous
    }
  }

  export function setCommandFactoryForTest(next: CommandFactory | undefined) {
    const previous = commandFactory
    commandFactory = next
    return () => {
      commandFactory = previous
    }
  }

  export function setWindowsHelperResolverForTest(next: WindowsHelperResolver | undefined) {
    const previous = windowsHelperBinding
    windowsHelperBinding = { resolver: next }
    return () => {
      windowsHelperBinding = previous
    }
  }

  export function setWindowsOutputObserverForTest(next: WindowsOutputObserver | undefined) {
    const previous = windowsOutputObserver
    windowsOutputObserver = next
    return () => {
      windowsOutputObserver = previous
    }
  }

  export function setWindowsRequestObserverForTest(next: WindowsRequestObserver | undefined) {
    const previous = windowsRequestObserver
    windowsRequestObserver = next
    return () => {
      windowsRequestObserver = previous
    }
  }

  export function setPosixProcessSnapshotForTest(next: PosixProcessSnapshot | undefined) {
    const previous = posixProcessSnapshot
    posixProcessSnapshot = next ?? defaultPosixProcessSnapshot
    return () => {
      posixProcessSnapshot = previous
    }
  }

  const GATED_RUNTIME_SHELL_SCRIPT = String.raw`
const { spawn } = require("node:child_process")
const plan = process.platform === "win32"
  ? JSON.parse(process.argv[1])
  : { executable: process.argv[1], args: ["-c", process.argv[2]] }
let admitted = false
process.stdin.once("data", (chunk) => {
  if (admitted) return
  admitted = true
  if (chunk.toString("utf8").trim() !== "start") process.exit(125)
  const child = spawn(plan.executable, plan.args, {
    argv0: plan.argv0,
    windowsVerbatimArguments: plan.windowsVerbatimArguments === true,
    cwd: process.cwd(),
    env: process.env,
    stdio: ["ignore", "inherit", "inherit"],
  })
  child.once("error", (error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(126)
  })
  child.once("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
})
process.stdin.once("end", () => {
  if (!admitted) process.exit(125)
})
process.stdin.resume()
`

  function gatedRuntimeShellCommand(opts: Omit<SpawnOptions, "stdin"> & { cwd?: string }): CommandSpawnOptions {
    return {
      executable: process.execPath,
      args: ["-e", GATED_RUNTIME_SHELL_SCRIPT, opts.shell, opts.command],
      cwd: opts.cwd,
      env: opts.env,
      stdin: "pipe",
      gracefulTerminationMs: opts.gracefulTerminationMs,
      owner: opts.owner,
      taskCancellationRole: opts.taskCancellationRole,
      signal: opts.signal,
      deadlineAt: opts.deadlineAt,
      terminateChildrenOnRootExit: opts.terminateChildrenOnRootExit,
    }
  }

  async function openShellStartGate(handle: Handle, admit: ShellStartAdmission): Promise<Handle> {
    try {
      if (!handle.stdin) throw new Error(`Gated shell process ${handle.pid} has no start-gate input`)
      await admit(handle)
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error)
        handle.stdin!.once("error", onError)
        handle.stdin!.end("start\n", () => {
          handle.stdin!.removeListener("error", onError)
          resolve()
        })
      })
      return handle
    } catch (error) {
      try {
        await disposeAndWaitForExit(handle, "gated shell admission")
      } catch (cleanupError) {
        throw combineFailures("Gated shell admission and cleanup failed", [error, cleanupError])
      }
      throw error
    }
  }

  async function defaultSpawnShell(opts: SpawnOptions): Promise<Handle> {
    if (process.platform === "win32") return await spawnWindowsShell(opts)
    return spawnUnixShell(opts)
  }

  async function defaultSpawnGatedShell(opts: Omit<SpawnOptions, "stdin">): Promise<Handle> {
    if (process.platform === "win32") {
      return spawnWindowsShell({ ...opts, stdin: "pipe" }, {
        executable: process.execPath,
        script: GATED_RUNTIME_SHELL_SCRIPT,
      })
    }
    return (commandFactory ?? defaultSpawnCommand)(gatedRuntimeShellCommand(opts))
  }

  async function defaultSpawnCommand(opts: CommandSpawnOptions): Promise<Handle> {
    opts.signal?.throwIfAborted()
    if (process.platform === "win32") return await spawnWindowsCommand(opts)
    if (opts.detached) {
      await validateDetachedContext(opts.detached)
      const diagnostic = await fs.open(opts.detached.diagnosticPath, "a")
      let proc: ChildProcess
      try { proc = spawn(opts.executable, opts.args, {
        cwd: opts.cwd,
        env: opts.env,
        shell: false,
        stdio: ["ignore", diagnostic.fd, diagnostic.fd],
        detached: true,
        windowsHide: true,
      }) } finally { await diagnostic.close() }
      const handle = await initializedChildHandle(proc, `Detached command process '${opts.executable}'`, {
        cleanupProcessGroup: false,
        terminateChildrenOnRootExit: opts.terminateChildrenOnRootExit,
        gracefulTerminationMs: opts.gracefulTerminationMs,
      })
      let release: OwnershipRelease | undefined
      const assertOwned = () => { if (release) throw new ProcessOwnershipTransferredError(release) }
      return { ...handle,
        terminate: async () => { assertOwned(); await handle.terminate() },
        dispose: async () => { assertOwned(); await handle.dispose() },
        async transferOwnership(successor) {
          if (release) {
            if (!sameOwner(release.kind === "native_transfer" ? release.receipt.successor : release.successor, successor)) throw new ProcessOwnershipConflictError("Detached successor identity conflicts with committed release")
            return release
          }
          if (successor.pid !== handle.pid || cachedRuntimeProcessOccurrenceObserver()(successor) !== "exact_live") throw new ProcessOwnershipConflictError("Detached successor identity does not match the live target")
          return release = { kind: "local_detached_release", previousOwner: opts.detached!.owner, successor: { ...successor } }
        },
      }
    }
    return spawnUnixCommand(opts)
  }

  function normalizeCwd(cwd: string) {
    return path.resolve(Filesystem.windowsPath(cwd))
  }

  function trackLiveHandle(
    opts: { cwd?: string; owner?: string; detached?: DetachedCommandContext; taskCancellationRole?: TaskCancellationRole },
    handle: Handle,
    taskID?: string,
  ): Handle {
    const id = nextLiveHandleID++
    const cwd = opts.cwd ? normalizeCwd(opts.cwd) : undefined
    const owner = opts.owner?.trim() || "unclassified"
    let unregistered = false
    let ownershipReleased = false
    const unregister = () => {
      if (unregistered) return
      unregistered = true
      liveHandles.delete(id)
    }
    const settled = handle.settled
    void settled.catch(() => undefined)
    const tracked: Handle = {
      pid: handle.pid,
      stdin: handle.stdin,
      stdout: handle.stdout,
      stderr: handle.stderr,
      exited: handle.exited,
      terminalFact: handle.terminalFact,
      outputSettled: handle.outputSettled,
      settled,
      terminate: () => handle.terminate(),
      dispose: async () => {
        await handle.dispose()
      },
      unref: () => {
        if (opts.detached && !ownershipReleased) throw new Error("Detached ownership must be explicitly transferred before unref")
        handle.unref()
      },
      ...(handle.transferOwnership ? { transferOwnership: async (successor: RuntimeProcessOccurrenceInfo) => {
        const release = await handle.transferOwnership!(successor)
        ownershipReleased = true
        unregister()
        return release
      } } : {}),
    }
    liveHandles.set(id, {
      id,
      pid: handle.pid,
      cwd,
      owner,
      taskID,
      taskCancellationRole: opts.taskCancellationRole ?? "mandatory",
      handle: tracked,
    })
    void waitForOwnedPhysicalSettlement(tracked)
      .then(unregister)
      .catch(() => undefined)
    return tracked
  }

  export async function awaitWithTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(message)), timeoutMs)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  export async function terminateAndWaitForExit(
    handle: Handle,
    label: string,
    opts: { cleanupTimeoutMs?: number; exitTimeoutMs?: number; deadlineAt?: number } = {},
  ): Promise<number> {
    const remaining = (fallback: number) =>
      opts.deadlineAt === undefined ? fallback : Math.max(1, opts.deadlineAt - Date.now())
    const cleanupTimeoutMs = remaining(opts.cleanupTimeoutMs ?? TERMINATION_CLEANUP_TIMEOUT_MS)
    void handle.exited.catch(() => undefined)
    const cleanup = await Promise.allSettled([
      awaitWithTimeout(
        handle.terminate(),
        cleanupTimeoutMs,
        `${label} terminate cleanup did not finish within ${cleanupTimeoutMs}ms`,
      ),
    ]).then(([result]) => result!)
    const exitTimeoutMs = remaining(opts.exitTimeoutMs ?? TERMINATION_EXIT_TIMEOUT_MS)
    const exit = await Promise.allSettled([
      awaitWithTimeout(
        handle.exited,
        exitTimeoutMs,
        `${label} terminate cleanup completed but process did not exit within ${exitTimeoutMs}ms`,
      ),
    ]).then(([result]) => result!)
    if (cleanup.status === "rejected" || exit.status === "rejected") {
      const failures = [
        ...(cleanup.status === "rejected" ? [cleanup.reason] : []),
        ...(exit.status === "rejected" ? [exit.reason] : []),
      ]
      throw combineFailures(`${label} termination failed`, failures)
    }
    return exit.value
  }

  export async function disposeAndWaitForExit(
    handle: Handle,
    label: string,
    opts: { cleanupTimeoutMs?: number; deadlineAt?: number } = {},
  ): Promise<number> {
    // Exit includes the native physical-settlement receipt; output and request
    // cleanup are parts of that same disposal, not earlier independent deadlines.
    const deadlineAt = opts.deadlineAt ?? Date.now() + (opts.cleanupTimeoutMs ?? TERMINATION_CLEANUP_TIMEOUT_MS)
    const cleanupTimeoutMs = Math.max(1, deadlineAt - Date.now())
    const [cleanup, exit, output, settlement] = await Promise.allSettled([
      awaitWithTimeout(
        handle.dispose(),
        cleanupTimeoutMs,
        `${label} dispose cleanup did not finish within ${cleanupTimeoutMs}ms`,
      ),
      awaitWithTimeout(
        handle.exited,
        cleanupTimeoutMs,
        `${label} process did not exit within ${cleanupTimeoutMs}ms after disposal was requested`,
      ),
      awaitWithTimeout(
        handle.outputSettled,
        cleanupTimeoutMs,
        `${label} output did not settle within ${cleanupTimeoutMs}ms after disposal was requested`,
      ),
      awaitWithTimeout(
        handle.settled,
        cleanupTimeoutMs,
        `${label} supervisor settlement did not finish within ${cleanupTimeoutMs}ms after disposal was requested`,
      ),
    ])
    if (
      cleanup.status === "rejected" ||
      exit.status === "rejected" ||
      output.status === "rejected" ||
      settlement.status === "rejected"
    ) {
      throw combineFailures(`${label} disposal failed`, [
        ...(cleanup.status === "rejected" ? [cleanup.reason] : []),
        ...(exit.status === "rejected" ? [exit.reason] : []),
        ...(output.status === "rejected" ? [output.reason] : []),
        ...(settlement.status === "rejected" ? [settlement.reason] : []),
      ])
    }
    return exit.value
  }

  export async function requestDisposeAndWaitForPhysicalExit(
    handle: Handle,
    label: string,
    opts: { exitTimeoutMs?: number } = {},
  ): Promise<number> {
    const cleanup = handle.dispose()
    void cleanup.catch((error) => {
      process.emitWarning(`${label} deferred cleanup failed after physical exit: ${errorMessage(error)}`)
    })
    return await awaitWithTimeout(
      handle.exited,
      opts.exitTimeoutMs ?? TERMINATION_EXIT_TIMEOUT_MS,
      `${label} process did not exit after disposal was requested`,
    )
  }

  export async function terminateProcessTree(pid: number, label = `process ${pid}`): Promise<void> {
    if (!Number.isInteger(pid) || pid <= 0) throw new Error(`${label} has invalid process id ${pid}`)
    if (process.platform === "win32") {
      await terminateWindowsProcessTree(pid, label)
      return
    }
    await terminatePosixProcessGroup(pid, label)
  }

  export async function terminateProcessGroup(pid: number, label = `process group ${pid}`): Promise<void> {
    if (!Number.isInteger(pid) || pid <= 0) throw new Error(`${label} has invalid process group id ${pid}`)
    if (process.platform === "win32") {
      await terminateWindowsProcessTree(pid, label)
      return
    }
    await terminatePosixProcessGroup(pid, label)
  }

  /**
   * Terminate a directly owned POSIX child gracefully before escalating to its
   * snapshotted descendants. macOS may reject an app's group-wide signal even
   * though it can signal each owned process; PID and PPID plus the root's PGID
   * preserve ownership after the root exits and its descendants are reparented.
   */
  export async function terminateOwnedChildProcessTree(
    proc: ChildProcess,
    label: string,
    opts: { gracefulTimeoutMs?: number } = {},
  ): Promise<void> {
    const pid = proc.pid
    if (!pid) return
    if (process.platform === "win32") {
      await terminateWindowsProcessTree(pid, label)
      return
    }

    const gracefulTimeoutMs = opts.gracefulTimeoutMs ?? TERMINATION_EXIT_TIMEOUT_MS
    const ownedPids = ownedPosixProcessIDs(pid)
    if (proc.exitCode === null && proc.signalCode === null) {
      try {
        proc.kill("SIGTERM")
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error
      }
      await waitForOwnedChildExit(proc, gracefulTimeoutMs)
    }
    for (const ownedPid of ownedPosixProcessIDs(pid)) ownedPids.add(ownedPid)
    await terminateOwnedPosixProcessIDs(ownedPids, label)
  }

  type PosixProcessIdentity = {
    pid: number
    ppid: number
    pgid: number
  }

  function defaultPosixProcessSnapshot(): PosixProcessSnapshotResult {
    const result = spawnSync("ps", ["-axo", "pid=,ppid=,pgid="], {
      encoding: "utf8",
    })
    return {
      error: result.error,
      status: result.status,
      signal: result.signal,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    }
  }

  function posixProcessIdentities(): PosixProcessIdentity[] {
    const failures: string[] = []
    let stdout: string | undefined
    for (let attempt = 1; attempt <= 2; attempt++) {
      const result = posixProcessSnapshot()
      if (!result.error && result.status === 0) {
        stdout = result.stdout
        break
      }
      failures.push(
        `attempt ${attempt}: ${result.error?.message ?? `exit=${result.status}, signal=${result.signal ?? "none"}`}` +
          `${result.stderr.trim() ? `, stderr=${result.stderr.trim()}` : ""}`,
      )
    }
    if (stdout === undefined) {
      throw new Error(`Failed to inspect owned POSIX process descendants after 2 attempts: ${failures.join("; ")}`)
    }
    const identities: PosixProcessIdentity[] = []
    for (const line of stdout.split(/\r?\n/)) {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/)
      if (!match) continue
      identities.push({
        pid: Number(match[1]),
        ppid: Number(match[2]),
        pgid: Number(match[3]),
      })
    }
    return identities
  }

  function ownedPosixProcessIDs(rootPid: number): Set<number> {
    const rows = posixProcessIdentities()
    const owned = new Set<number>([rootPid])
    let changed = true
    while (changed) {
      changed = false
      for (const row of rows) {
        if (owned.has(row.pid) || !owned.has(row.ppid)) continue
        owned.add(row.pid)
        changed = true
      }
    }
    for (const row of rows) {
      if (row.pgid === rootPid) owned.add(row.pid)
    }
    return owned
  }

  function posixProcessIsRunning(pid: number): boolean {
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === "ESRCH") return false
      return code === "EPERM"
    }
  }

  function signalOwnedPosixProcess(pid: number, signal: NodeJS.Signals, label: string) {
    try {
      process.kill(pid, signal)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return
      throw new Error(`${label} could not send ${signal} to owned process ${pid}: ${errorMessage(error)}`, {
        cause: error,
      })
    }
  }

  async function waitForOwnedPosixProcessIDs(pids: readonly number[], timeoutMs: number): Promise<number[]> {
    const deadline = Date.now() + timeoutMs
    let running = pids.filter(posixProcessIsRunning)
    while (running.length > 0 && Date.now() < deadline) {
      await Bun.sleep(Math.min(25, Math.max(1, deadline - Date.now())))
      running = running.filter(posixProcessIsRunning)
    }
    return running
  }

  async function terminateOwnedPosixProcessIDs(ownedPids: ReadonlySet<number>, label: string) {
    const candidates = [...ownedPids].filter((pid) => pid !== process.pid && posixProcessIsRunning(pid))
    for (const pid of candidates) signalOwnedPosixProcess(pid, "SIGTERM", label)
    const afterTerm = await waitForOwnedPosixProcessIDs(candidates, SIGKILL_TIMEOUT_MS)
    for (const pid of afterTerm) signalOwnedPosixProcess(pid, "SIGKILL", label)
    const afterKill = await waitForOwnedPosixProcessIDs(afterTerm, SIGKILL_TIMEOUT_MS)
    if (afterKill.length > 0) {
      throw new Error(`${label} left owned process IDs alive after SIGKILL: ${afterKill.join(", ")}`)
    }
  }

  function childSpawnFailure(proc: ChildProcess, label: string): Promise<unknown> {
    return new Promise((resolve) => {
      proc.once("error", resolve)
      proc.once("close", (code, signal) => {
        resolve(new Error(`${label} closed without a process id (exit=${code}, signal=${signal})`))
      })
    })
  }

  async function initializedChildHandle(
    proc: ChildProcess,
    label: string,
    opts: { cleanupProcessGroup: boolean; gracefulTerminationMs?: number; terminateChildrenOnRootExit?: boolean },
  ): Promise<Handle> {
    if (!proc.pid) throw await childSpawnFailure(proc, label)
    return childHandle(proc, opts)
  }

  const DIAGNOSTIC_COMMAND_PREVIEW_CHARS = 200

  export function summarizeCommandForDiagnostic(command: string): string {
    const normalized = command.replace(/\s+/g, " ").trim()
    if (normalized.length <= DIAGNOSTIC_COMMAND_PREVIEW_CHARS && !/[\r\n]/.test(command)) {
      return command
    }
    let end = Math.min(normalized.length, DIAGNOSTIC_COMMAND_PREVIEW_CHARS)
    if (end > 0 && end < normalized.length) {
      const code = normalized.charCodeAt(end - 1)
      if (code >= 0xd800 && code <= 0xdbff) end--
    }
    const preview = normalized.slice(0, end)
    return end < normalized.length ? `${preview}... (${command.length} chars)` : `${preview} (${command.length} chars)`
  }

  async function spawnUnixShell(opts: SpawnOptions): Promise<Handle> {
    const proc = spawn(opts.command, {
      shell: opts.shell,
      cwd: opts.cwd,
      env: opts.env,
      stdio: [opts.stdin ?? "ignore", "pipe", "pipe"],
      detached: true,
    })
    return await initializedChildHandle(proc, `Shell process '${summarizeCommandForDiagnostic(opts.command)}'`, {
      cleanupProcessGroup: true,
      terminateChildrenOnRootExit: opts.terminateChildrenOnRootExit,
      gracefulTerminationMs: opts.gracefulTerminationMs,
    })
  }

  async function spawnUnixCommand(opts: CommandSpawnOptions): Promise<Handle> {
    const proc = spawn(opts.executable, opts.args, {
      cwd: opts.cwd,
      env: opts.env,
      shell: false,
      stdio: [opts.stdin ?? "ignore", "pipe", "pipe"],
      detached: true,
    })
    return await initializedChildHandle(proc, `Command process '${opts.executable}'`, {
      cleanupProcessGroup: true,
      terminateChildrenOnRootExit: opts.terminateChildrenOnRootExit,
      gracefulTerminationMs: opts.gracefulTerminationMs,
    })
  }

  async function spawnWindowsShell(
    opts: SpawnOptions,
    startGateRuntime?: { executable: string; script: string },
  ): Promise<Handle> {
    const env = opts.env ?? process.env
    const shell = await resolveWindowsCommandExecutable(opts.shell, env)
    return await spawnWindowsRequest({
      label: opts.command,
      stdin: opts.stdin,
      env,
      signal: opts.signal,
      request: (readyPath, requestID) => ({
        kind: startGateRuntime ? "gated_shell" : "shell",
        ...(opts.terminateChildrenOnRootExit ? { terminate_children_on_root_exit: true } : {}),
        ...(opts.windowsSandboxProfile ? { sandbox_profile: opts.windowsSandboxProfile } : {}),
        command: opts.command,
        shell,
        ...(startGateRuntime ? { start_gate_runtime: startGateRuntime } : {}),
        cwd: opts.cwd,
        ready_file: readyPath,
        request_id: requestID,
      }),
    })
  }

  async function spawnWindowsCommand(opts: CommandSpawnOptions): Promise<Handle> {
    const env = opts.env ?? process.env
    const executable = await resolveWindowsCommandExecutable(opts.executable, env)
    return await spawnWindowsRequest({
      label: executable,
      stdin: opts.stdin,
      env,
      signal: opts.signal,
      detached: opts.detached,
      request: (readyPath, requestID) => ({
        kind: "command",
        ...(opts.terminateChildrenOnRootExit ? { terminate_children_on_root_exit: true } : {}),
        ...(opts.windowsSandboxProfile ? { sandbox_profile: opts.windowsSandboxProfile } : {}),
        executable,
        args: opts.args,
        detached: Boolean(opts.detached),
        cwd: opts.cwd,
        ready_file: readyPath,
        request_id: requestID,
      }),
    })
  }

  async function resolveWindowsCommandExecutable(executable: string, env: NodeJS.ProcessEnv): Promise<string> {
    if (path.isAbsolute(executable) || executable.includes("/") || executable.includes("\\")) return executable
    const resolved = await whichAsync(executable, env)
    if (!resolved) throw new Error(`Windows command executable "${executable}" was not found in PATH`)
    return resolved
  }

  async function spawnWindowsRequest(opts: {
    label: string
    stdin?: "ignore" | "pipe"
    env: NodeJS.ProcessEnv
    signal?: AbortSignal
    detached?: DetachedCommandContext
    request: (readyPath: string, requestID: string) => Record<string, unknown>
  }): Promise<Handle> {
    opts.signal?.throwIfAborted()
    const helper = await resolveWindowsHelper()
    opts.signal?.throwIfAborted()
    if (!helper) {
      throw new Error("Windows process supervisor helper is required for process-tree cleanup")
    }
    if (opts.detached) await validateDetachedContext(opts.detached)
    opts.signal?.throwIfAborted()
    const requestDir = opts.detached?.root ?? await Global.createTemporaryDirectory("supervisor-")
    const requestPath = path.join(requestDir, "request.json")
    const readyPath = path.join(requestDir, "ready.json")
    const launchFailedPath = path.join(requestDir, "launch-failed.json")
    const cancelPath = path.join(requestDir, "cancel")
    const settledPath = path.join(requestDir, "settled.json")
    const requestID = opts.detached?.requestID ?? randomUUID()
    const runtimeOwner = opts.detached?.owner ?? currentRuntimeProcessOccurrence()
    let terminateChildrenOnRootExit = false
    let sandboxProfile: WindowsSandboxProfile | undefined
    try {
      const request = {
        ...opts.request(readyPath, requestID),
        launch_failed_file: launchFailedPath,
        cancel_file: cancelPath,
        settled_file: settledPath,
        owner_pid: runtimeOwner.pid,
        owner_process_instance_id: runtimeOwner.processInstanceID,
        runtime_occurrence_id: runtimeOwner.occurrenceID,
      }
      terminateChildrenOnRootExit = (request as Record<string, unknown>).terminate_children_on_root_exit === true
      const rawSandboxProfile = (request as Record<string, unknown>).sandbox_profile
      if (isWindowsSandboxProfile(rawSandboxProfile)) sandboxProfile = rawSandboxProfile
      windowsRequestObserver?.(request)
      await Filesystem.writeDurableAtomicIfAbsent(requestPath, JSON.stringify(request))
      opts.signal?.throwIfAborted()
    } catch (error) {
      await rethrowWithCleanup(error, "Windows process supervisor request creation and cleanup failed", [
        () => fs.rm(requestDir, { recursive: true, force: true }),
      ])
    }
    let proc: ChildProcess
    const diagnostic = opts.detached ? await fs.open(opts.detached.diagnosticPath, "a") : undefined
    try {
      opts.signal?.throwIfAborted()
      proc = spawn(helper, ["--request", requestPath], {
        stdio: diagnostic ? ["ignore", diagnostic.fd, diagnostic.fd] : [opts.stdin ?? "ignore", "pipe", "pipe"],
        env: opts.env,
        detached: true,
        windowsHide: true,
      })
    } catch (error) {
      return await rethrowWithCleanup(error, "Windows process supervisor spawn and request cleanup failed", [
        () => fs.rm(requestDir, { recursive: true, force: true }),
      ])
    } finally {
      await diagnostic?.close()
    }
    if (!proc.pid) {
      const spawnFailure = await childSpawnFailure(proc, "Windows process supervisor helper")
      return await rethrowWithCleanup(spawnFailure, "Windows process supervisor spawn and request cleanup failed", [
        () => fs.rm(requestDir, { recursive: true, force: true }),
      ])
    }
    const helperHandle = childHandle(proc, { cleanupProcessGroup: false })
    let readyTargetPID: number | undefined
    const validateDurablePhysicalSettlement = async (): Promise<number | undefined> => {
      const rawPreTargetSettlement = await readJsonFile(launchFailedPath)
      if (rawPreTargetSettlement) {
        const [rawReady, rawSettlement] = await Promise.all([readJsonFile(readyPath), readJsonFile(settledPath)])
        if (rawReady || rawSettlement) {
          throw new Error("Windows process supervisor pre-target settlement conflicts with target process markers")
        }
        parseWindowsPreTargetSettlementMarker({
          text: JSON.stringify(rawPreTargetSettlement),
          requestID,
          runtimeOccurrenceID: runtimeOwner.occurrenceID,
          helperPID: helperHandle.pid,
        })
        return undefined
      }
      const ready = parseWindowsReadyMarker({
        text: await fs.readFile(readyPath, "utf8"),
        requestID,
        runtimeOccurrenceID: runtimeOwner.occurrenceID,
        helperPID: helperHandle.pid,
      })
      if (readyTargetPID !== undefined && ready.target_pid !== readyTargetPID) {
        throw new Error(`Windows process supervisor ready marker target process identity does not match`)
      }
      parseWindowsSettlementMarker({
        text: await fs.readFile(settledPath, "utf8"),
        requestID,
        runtimeOccurrenceID: runtimeOwner.occurrenceID,
        helperPID: helperHandle.pid,
        targetPID: ready.target_pid,
      })
      return ready.target_pid
    }
    const waitForDurablePhysicalSettlement = async (): Promise<number | undefined> => {
      const deadline = Date.now() + TERMINATION_CLEANUP_TIMEOUT_MS
      for (;;) {
        try {
          return await validateDurablePhysicalSettlement()
        } catch (error) {
          // A Windows child exit notification can become observable before
          // the helper's atomically renamed settlement marker is visible to
          // this process under filesystem pressure. Only absence is
          // retryable: malformed or conflicting proof still fails at once.
          if (errorCode(error) !== "ENOENT" || Date.now() >= deadline) throw error
          await Bun.sleep(20)
        }
      }
    }
    let cancellationRequest: Promise<void> | undefined
    const requestCancellation = () => {
      if (cancellationRequest) return cancellationRequest
      cancellationRequest = fs.writeFile(cancelPath, requestID, "utf8")
      void cancellationRequest.catch(() => {
        cancellationRequest = undefined
      })
      return cancellationRequest
    }
    const cancelAndSettleHelper = async () => {
      await requestCancellation()
      await awaitWithTimeout(
        helperHandle.exited,
        TERMINATION_CLEANUP_TIMEOUT_MS,
        "Windows process supervisor did not publish physical settlement after cancellation",
      )
      await helperHandle.dispose()
    }
    const helperStdout = proc.stdout
    const helperStderr = proc.stderr
    if (!opts.detached && (!helperStdout || !helperStderr)) {
      return await rethrowWithCleanup(
        new Error("Windows process supervisor did not expose stdout/stderr pipes"),
        "Windows process supervisor pipe validation and cleanup failed",
        [
          async () => {
            await cancelAndSettleHelper()
            await validateDurablePhysicalSettlement()
            await fs.rm(requestDir, { recursive: true, force: true })
          },
        ],
      )
    }
    const stdout = helperStdout ? new PassThrough() : null
    const stderr = helperStderr ? new PassThrough() : null
    const outputFailures: Error[] = []
    const observedOutputErrors = new Set<unknown>()
    const recordOutputFailure = (channel: string, error: unknown) => {
      if (observedOutputErrors.has(error)) return
      observedOutputErrors.add(error)
      outputFailures.push(
        new Error(`Windows process supervisor ${channel} stream failed: ${errorMessage(error)}`, { cause: error }),
      )
    }
    const forwardSourceFailure = (channel: string, destination: PassThrough) => (error: unknown) => {
      const failure =
        error instanceof Error
          ? error
          : new Error(`Windows process supervisor ${channel} stream failed: ${errorMessage(error)}`)
      recordOutputFailure(channel, failure)
      destination.destroy(failure)
    }
    stdout?.on("error", (error) => recordOutputFailure("stdout", error))
    stderr?.on("error", (error) => recordOutputFailure("stderr", error))
    if (stdout) helperStdout!.on("error", forwardSourceFailure("stdout", stdout))
    if (stderr) helperStderr!.on("error", forwardSourceFailure("stderr", stderr))
    const startupStdout: Buffer[] = []
    const startupStderr: Buffer[] = []
    const captureStdout = (chunk: Buffer | string) => {
      startupStdout.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    const captureStderr = (chunk: Buffer | string) => {
      startupStderr.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    const detachStartupCapture = () => {
      helperStdout?.removeListener("data", captureStdout)
      helperStderr?.removeListener("data", captureStderr)
    }
    const startupDetails = () => opts.detached ? diagnosticTail(opts.detached.diagnosticPath) :
      [Buffer.concat(startupStderr).toString().trim(), Buffer.concat(startupStdout).toString().trim()]
        .filter(Boolean)
        .join("\n")
    helperStdout?.on("data", captureStdout)
    helperStderr?.on("data", captureStderr)
    if (stdout) helperStdout!.pipe(stdout)
    if (stderr) helperStderr!.pipe(stderr)
    let pid: number
    try {
      if (helperStdout && helperStderr) windowsOutputObserver?.(helperStdout, helperStderr)
      pid = await waitForReadyMarker({
        readyPath,
        requestID,
        runtimeOccurrenceID: runtimeOwner.occurrenceID,
        helperPID: helperHandle.pid,
        helperPath: helper,
        exited: helperHandle.exited,
        command: opts.label,
        startupDetails,
        outputFailures: () => outputFailures,
        signal: opts.signal,
        terminateChildrenOnRootExit,
        sandboxProfile,
        detached: Boolean(opts.detached),
      })
      readyTargetPID = pid
    } catch (error) {
      try {
        await rethrowWithCleanup(error, "Windows process supervisor startup and cleanup failed", [
          async () => {
            await cancelAndSettleHelper()
            await validateDurablePhysicalSettlement()
            await fs.rm(requestDir, { recursive: true, force: true })
          },
        ])
      } finally {
        detachStartupCapture()
      }
      throw error
    }
    detachStartupCapture()

    let helperExited = false
    let ownershipRelease: OwnershipRelease | undefined
    const detachedRequest = opts.detached ? parseDurableWindowsRequest(await readJsonFile(requestPath), requestDir) : undefined
    const detachedReady = opts.detached ? parseWindowsReadyMarker({ text: await fs.readFile(readyPath, "utf8"), requestID,
      runtimeOccurrenceID: runtimeOwner.occurrenceID, helperPID: helperHandle.pid }) : undefined
    const detachedHelper = opts.detached ? await readWindowsHelperMarker(requestDir, detachedRequest!) : undefined
    const observeTransfer = async () => {
      if (ownershipRelease || !opts.detached) return ownershipRelease
      const value = await readJsonFile(path.join(requestDir, "transfer-receipt.json"))
      if (value === undefined) return
      if (!detachedHelper) throw new Error("Detached request helper identity is unavailable")
      ownershipRelease = { kind: "native_transfer", receipt: parseTransferReceipt(value, detachedRequest!, detachedReady!, detachedHelper,
        await readJsonFile(path.join(requestDir, "restart-ready.json"))) }
      return ownershipRelease
    }
    const assertOwned = async () => {
      const release = await observeTransfer()
      if (release) throw new ProcessOwnershipTransferredError(release)
    }
    const helperExitOutcome = helperHandle.exited.then(
      (code) => {
        helperExited = true
        return { code } as const
      },
      (error) => {
        helperExited = true
        return { error } as const
      },
    )
    const exited = helperExitOutcome.then(async (outcome) => {
      if ("error" in outcome) throw outcome.error
      try {
        await waitForDurablePhysicalSettlement()
      } catch (error) {
        throw new Error(
          `Windows process supervisor exited without a physical settlement marker for request ${requestID}: ${errorMessage(error)}`,
          { cause: error },
        )
      }
      return outcome.code
    })
    const outputSettled = helperHandle.outputSettled.then(() => {
      if (outputFailures.length === 1) throw outputFailures[0]
      if (outputFailures.length > 1) {
        throw new AggregateError(outputFailures, "Windows process supervisor output streams failed")
      }
    })
    // Consumers still observe the original rejected promise; this attachment
    // prevents an early process or stream rejection from becoming unhandled.
    void exited.catch(() => undefined)
    void outputSettled.catch(() => undefined)

    let requestCleanupComplete = false
    let requestCleanupAttempt: Promise<void> | undefined
    const cleanupRequestDirectory = () => {
      if (requestCleanupComplete) return Promise.resolve()
      if (requestCleanupAttempt) return requestCleanupAttempt
      // The original exit promise already validated this exact native
      // occurrence's physical settlement. Cleanup shares that fulfilled proof;
      // its own failed filesystem operation remains independently retryable.
      const attempt = exited
        .then(() => fs.rm(requestDir, { recursive: true, force: true }))
        .then(() => {
          requestCleanupComplete = true
        })
      requestCleanupAttempt = attempt
      void attempt.catch(() => {
        if (requestCleanupAttempt === attempt) requestCleanupAttempt = undefined
      })
      return attempt
    }

    let termination: Promise<void> | undefined
    const terminate = () => {
      if (termination) return termination
      const attempt = (async () => {
        await assertOwned()
        if (helperExited) return
        await requestCancellation()
      })()
      termination = attempt
      void attempt.catch(() => {
        if (termination === attempt) termination = undefined
      })
      return attempt
    }

    let disposal: Promise<void> | undefined
    const dispose = () => {
      if (disposal) return disposal
      const attempt = (async () => {
        await assertOwned()
        if (opts.detached) {
          await requestCancellation()
          const deadline = Date.now() + TERMINATION_CLEANUP_TIMEOUT_MS
          while (!helperExited) {
            await assertOwned()
            if (Date.now() >= deadline) throw new ProcessOwnershipUncertainError(opts.detached)
            await Bun.sleep(20)
          }
          await assertOwned()
        }
        const helperResult = await Promise.allSettled([
          helperExited ? helperHandle.dispose() : cancelAndSettleHelper(),
        ]).then(([result]) => result!)
        const physicalResult = await Promise.allSettled([exited]).then(([result]) => result!)
        const cleanupResult =
          physicalResult.status === "fulfilled"
            ? await Promise.allSettled([cleanupRequestDirectory()]).then(([result]) => result!)
            : undefined
        const failures = [
          ...(helperResult.status === "rejected" ? [helperResult.reason] : []),
          ...(physicalResult.status === "rejected" ? [physicalResult.reason] : []),
          ...(cleanupResult?.status === "rejected" ? [cleanupResult.reason] : []),
        ]
        if (failures.length === 1) throw failures[0]
        if (failures.length > 1) {
          throw new AggregateError(failures, "Windows process supervisor disposal and request cleanup failed")
        }
      })()
      disposal = attempt
      void attempt.catch(() => {
        if (disposal === attempt) disposal = undefined
      })
      return attempt
    }

    const settled = (async () => {
      const [physical, output] = await Promise.allSettled([exited, outputSettled])
      const cleanup =
        physical.status === "fulfilled" && !opts.detached
          ? await Promise.allSettled([cleanupRequestDirectory()]).then(([result]) => result!)
          : undefined
      const failures = [
        ...(physical.status === "rejected" ? [physical.reason] : []),
        ...(output.status === "rejected" ? [output.reason] : []),
        ...(cleanup?.status === "rejected" ? [cleanup.reason] : []),
      ]
      if (failures.length > 0) throw combineFailures("Windows process supervisor settlement failed", failures)
    })()
    void settled.catch(() => undefined)
    const terminalFact = exited.then((exitCode) => ({ exitCode, signal: null }))
    void terminalFact.catch(() => undefined)

    return {
      ...helperHandle,
      pid,
      stdout,
      stderr,
      exited,
      terminalFact,
      outputSettled,
      settled,
      terminate,
      dispose,
      ...(opts.detached ? { transferOwnership: async (successor: RuntimeProcessOccurrenceInfo): Promise<OwnershipRelease> => {
        if (successor.pid !== pid || successor.processInstanceID !== detachedReady!.target_process_instance_id || !successor.occurrenceID) {
          throw new ProcessOwnershipConflictError("Detached successor identity does not match its native target")
        }
        const existing = await observeTransfer()
        if (existing) {
          if (existing.kind !== "native_transfer" || !sameOwner(existing.receipt.successor, successor)) throw new ProcessOwnershipConflictError("Detached successor conflicts with committed transfer")
          return existing
        }
        const intent = { protocol: 1, request_id: requestID, expected_owner: runtimeOwner, successor }
        const intentPath = path.join(requestDir, "transfer-request.json")
        await Filesystem.writeDurableAtomicIfAbsent(intentPath, JSON.stringify(intent))
        if (JSON.stringify(await readJsonFile(intentPath)) !== JSON.stringify(intent)) throw new ProcessOwnershipConflictError("Detached transfer request conflicts with existing intent")
        const deadline = Date.now() + TERMINATION_CLEANUP_TIMEOUT_MS
        while (Date.now() < deadline) {
          const release = await observeTransfer()
          if (release) return release
          if (helperExited) { await exited; throw new Error("Detached target settled before ownership transfer") }
          await Bun.sleep(20)
        }
        try { await dispose() } catch (error) {
          if (error instanceof ProcessOwnershipTransferredError) return error.release
          throw new ProcessOwnershipUncertainError(opts.detached!, { cause: error })
        }
        throw new Error("Detached target settled after transfer timeout")
      } } : {}),
    }
  }

  function childHandle(
    proc: ChildProcess,
    opts: { cleanupProcessGroup: boolean; gracefulTerminationMs?: number; terminateChildrenOnRootExit?: boolean },
  ): Handle {
    if (!proc.pid) throw new Error("Process supervisor child has no pid")
    let disposal: Promise<void> | undefined
    let termination: Promise<void> | undefined
    let physicallyExited = false
    const controlFailures: unknown[] = []
    const terminalFact = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      proc.once("exit", (code, signal) => {
        physicallyExited = true
        resolve({ exitCode: code, signal })
      })
      proc.once("error", (error) => {
        controlFailures.push(error)
      })
    })
    const exited = terminalFact.then(async ({ exitCode, signal }) => {
      if (opts.terminateChildrenOnRootExit) await terminate()
      return exitCode ?? (signal ? 1 : 0)
    })
    const outputSettled = new Promise<void>((resolve, reject) => {
      proc.once("close", () => {
        if (controlFailures.length === 1) reject(controlFailures[0])
        else if (controlFailures.length > 1) reject(new AggregateError(controlFailures, "Child process control failed"))
        else resolve()
      })
    })
    void outputSettled.catch(() => undefined)
    const settled = joinPhysicalAndOutputSettlement({ exited, outputSettled })
    void settled.catch(() => undefined)

    const terminate = () => {
      if (termination) return termination
      const attempt = (async () => {
        if (opts.cleanupProcessGroup) {
          await terminateOwnedChildProcessTree(proc, `process group ${proc.pid}`, {
            gracefulTimeoutMs: opts.gracefulTerminationMs,
          })
          return
        }
        if (!physicallyExited && proc.exitCode === null && proc.signalCode === null) {
          proc.kill("SIGTERM")
          await Bun.sleep(SIGKILL_TIMEOUT_MS)
          if (!physicallyExited && proc.exitCode === null && proc.signalCode === null) {
            proc.kill("SIGKILL")
          }
        }
      })()
      termination = attempt
      void attempt.catch(() => {
        if (termination === attempt) termination = undefined
      })
      return attempt
    }

    const dispose = () => {
      if (disposal) return disposal
      const attempt = (async () => {
        await terminate()
        await exited
      })()
      disposal = attempt
      void attempt.catch(() => {
        if (disposal === attempt) disposal = undefined
      })
      return attempt
    }

    return {
      pid: proc.pid,
      stdin: proc.stdin,
      stdout: proc.stdout,
      stderr: proc.stderr,
      exited,
      terminalFact,
      outputSettled,
      settled,
      terminate,
      dispose,
      unref() {
        proc.unref?.()
        ;(proc.stdout as unknown as { unref?: () => void } | null)?.unref?.()
        ;(proc.stderr as unknown as { unref?: () => void } | null)?.unref?.()
      },
    }
  }

  function processGroupIsRunning(pid: number) {
    try {
      process.kill(-pid, 0)
      return true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === "ESRCH") return false
      return code === "EPERM"
    }
  }

  async function waitForOwnedChildExit(proc: ChildProcess, timeoutMs: number): Promise<boolean> {
    if (proc.exitCode !== null || proc.signalCode !== null) return true
    return await new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (value: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        proc.off("exit", onExit)
        proc.off("close", onExit)
        resolve(value)
      }
      const onExit = () => finish(true)
      const timer = setTimeout(() => finish(false), timeoutMs)
      timer.unref()
      proc.once("exit", onExit)
      proc.once("close", onExit)
    })
  }

  function signalProcessGroupIfRunning(pid: number, signal: NodeJS.Signals) {
    try {
      process.kill(-pid, signal)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return
      throw error
    }
  }

  async function terminatePosixProcessGroup(pid: number, label: string) {
    if (!processGroupIsRunning(pid)) return
    signalProcessGroupIfRunning(pid, "SIGTERM")
    await Bun.sleep(SIGKILL_TIMEOUT_MS)
    if (processGroupIsRunning(pid)) signalProcessGroupIfRunning(pid, "SIGKILL")
    await Bun.sleep(SIGKILL_TIMEOUT_MS)
    if (processGroupIsRunning(pid)) throw new Error(`${label} did not exit after SIGKILL`)
  }

  async function terminateWindowsProcessTree(pid: number, label: string) {
    const helper = await resolveWindowsHelper()
    if (!helper) {
      throw new Error("Windows process supervisor helper is required for process-tree cleanup")
    }
    await runWindowsProcessTreeCleanup(helper, pid, label)
  }

  async function runWindowsProcessTreeCleanup(helper: string, pid: number, label: string) {
    const proc = spawn(helper, ["--kill-tree", String(pid)], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
    let stdout = ""
    let stderr = ""
    proc.stdout?.setEncoding("utf8")
    proc.stderr?.setEncoding("utf8")
    proc.stdout?.on("data", (chunk) => {
      stdout += chunk
    })
    proc.stderr?.on("data", (chunk) => {
      stderr += chunk
    })

    let exitCode: number | null = null
    let exitSignal: NodeJS.Signals | null = null
    const exited = new Promise<number>((resolve, reject) => {
      proc.once("exit", (code, signal) => {
        exitCode = code
        exitSignal = signal
      })
      proc.once("close", (code, signal) => resolve(code ?? exitCode ?? (signal || exitSignal ? 1 : 0)))
      proc.once("error", reject)
    })
    try {
      const code = await awaitWithTimeout(
        exited,
        TERMINATION_CLEANUP_TIMEOUT_MS,
        `${label} Windows process tree cleanup timed out after ${TERMINATION_CLEANUP_TIMEOUT_MS}ms`,
      )
      if (code !== 0) {
        const detail = [stderr, stdout].filter(Boolean).join("\n").trim()
        throw new Error(detail || `${label} Windows process tree cleanup failed with exit code ${code}`)
      }
    } catch (error) {
      void exited.catch(() => undefined)
      proc.kill("SIGKILL")
      proc.stdout?.destroy()
      proc.stderr?.destroy()
      proc.unref()
      throw error
    }
  }

  type WindowsHelperMarker = {
    protocol: 1
    request_id: string
    helper_pid: number
    helper_process_instance_id: string
    runtime_occurrence_id: string
  }

  type WindowsReadyMarker = {
    protocol: 3
    detached: boolean
    request_id: string
    helper_pid: number
    target_pid: number
    target_process_instance_id: string
    terminate_children_on_root_exit?: boolean
    sandbox_profile?: WindowsSandboxProfile
    runtime_occurrence_id: string
  }

  type WindowsSettlementMarker = {
    protocol: 1
    request_id: string
    helper_pid: number
    target_pid: number
    active_processes: 0
    runtime_occurrence_id: string
  }

  type WindowsPreTargetSettlementMarker = {
    protocol: 1
    request_id: string
    helper_pid: number
    stage: "target_not_created"
    active_processes: 0
    runtime_occurrence_id: string
  }

  function parseWindowsPreTargetSettlementMarker(input: {
    text: string
    requestID: string
    runtimeOccurrenceID: string
    helperPID?: number
  }): WindowsPreTargetSettlementMarker {
    let value: unknown
    try {
      value = JSON.parse(input.text)
    } catch (error) {
      throw new Error(
        `Windows process supervisor pre-target settlement marker is not valid JSON: ${errorMessage(error)}`,
      )
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Windows process supervisor pre-target settlement marker must be an object")
    }
    const marker = value as Record<string, unknown>
    const keys = Object.keys(marker).sort()
    const expectedKeys = ["active_processes", "helper_pid", "protocol", "request_id", "runtime_occurrence_id", "stage"]
    if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) {
      throw new Error("Windows process supervisor pre-target settlement marker has unexpected fields")
    }
    if (
      marker.protocol !== 1 ||
      marker.request_id !== input.requestID ||
      marker.runtime_occurrence_id !== input.runtimeOccurrenceID ||
      marker.stage !== "target_not_created" ||
      marker.active_processes !== 0
    ) {
      throw new Error("Windows process supervisor pre-target settlement marker identity does not match")
    }
    if (!Number.isInteger(marker.helper_pid) || (marker.helper_pid as number) <= 0) {
      throw new Error("Windows process supervisor pre-target settlement marker has invalid helper process id")
    }
    if (input.helperPID !== undefined && marker.helper_pid !== input.helperPID) {
      throw new Error("Windows process supervisor pre-target settlement marker helper process identity does not match")
    }
    return marker as WindowsPreTargetSettlementMarker
  }

  function parseWindowsHelperMarker(input: {
    text: string
    requestID: string
    runtimeOccurrenceID: string
  }): WindowsHelperMarker {
    let value: unknown
    try {
      value = JSON.parse(input.text)
    } catch (error) {
      throw new Error(`Windows process supervisor helper marker is not valid JSON: ${errorMessage(error)}`)
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Windows process supervisor helper marker must be an object")
    }
    const marker = value as Record<string, unknown>
    const keys = Object.keys(marker).sort()
    const expectedKeys = ["helper_pid", "helper_process_instance_id", "protocol", "request_id", "runtime_occurrence_id"]
    if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) {
      throw new Error("Windows process supervisor helper marker has unexpected fields")
    }
    if (marker.protocol !== 1) throw new Error("Windows process supervisor helper marker has invalid protocol")
    if (marker.request_id !== input.requestID) {
      throw new Error("Windows process supervisor helper marker request identity does not match")
    }
    if (marker.runtime_occurrence_id !== input.runtimeOccurrenceID) {
      throw new Error("Windows process supervisor helper marker runtime occurrence does not match")
    }
    if (!Number.isInteger(marker.helper_pid) || (marker.helper_pid as number) <= 0) {
      throw new Error("Windows process supervisor helper marker has invalid helper process id")
    }
    if (typeof marker.helper_process_instance_id !== "string" || marker.helper_process_instance_id.length === 0) {
      throw new Error("Windows process supervisor helper marker has invalid helper process instance identity")
    }
    return marker as WindowsHelperMarker
  }

  function parseWindowsReadyMarker(input: {
    text: string
    requestID: string
    runtimeOccurrenceID: string
    helperPID?: number
  }): WindowsReadyMarker {
    let value: unknown
    try {
      value = JSON.parse(input.text)
    } catch (error) {
      throw new Error(`Windows process supervisor ready marker is not valid JSON: ${errorMessage(error)}`)
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Windows process supervisor ready marker must be an object")
    }
    const marker = value as Record<string, unknown>
    const keys = Object.keys(marker).sort()
    const expectedKeys = [
      "detached",
      "helper_pid",
      "protocol",
      "request_id",
      "runtime_occurrence_id",
      ...(Object.hasOwn(marker, "sandbox_profile") ? ["sandbox_profile"] : []),
      "target_pid",
      "target_process_instance_id",
      ...(Object.hasOwn(marker, "terminate_children_on_root_exit") ? ["terminate_children_on_root_exit"] : []),
    ].sort()
    if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) {
      throw new Error("Windows process supervisor ready marker has unexpected fields")
    }
    if (marker.protocol !== 3 || typeof marker.detached !== "boolean") throw new Error("Windows process supervisor ready marker requires protocol 3 and detached acknowledgement")
    if (Object.hasOwn(marker, "terminate_children_on_root_exit") && typeof marker.terminate_children_on_root_exit !== "boolean") {
      throw new Error("Windows process supervisor ready marker has invalid foreground capability")
    }
    if (Object.hasOwn(marker, "sandbox_profile") && !isWindowsSandboxProfile(marker.sandbox_profile)) {
      throw new Error("Windows process supervisor ready marker has invalid sandbox profile")
    }
    if (marker.request_id !== input.requestID) {
      throw new Error("Windows process supervisor ready marker request identity does not match")
    }
    if (marker.runtime_occurrence_id !== input.runtimeOccurrenceID) {
      throw new Error("Windows process supervisor ready marker runtime occurrence does not match")
    }
    if (!Number.isInteger(marker.helper_pid) || (marker.helper_pid as number) <= 0) {
      throw new Error("Windows process supervisor ready marker has invalid helper process id")
    }
    if (input.helperPID !== undefined && marker.helper_pid !== input.helperPID) {
      throw new Error("Windows process supervisor ready marker helper process identity does not match")
    }
    if (!Number.isInteger(marker.target_pid) || (marker.target_pid as number) <= 0) {
      throw new Error("Windows process supervisor ready marker has invalid target process id")
    }
    if (typeof marker.target_process_instance_id !== "string" || marker.target_process_instance_id.length === 0) {
      throw new Error("Windows process supervisor ready marker has invalid target process instance identity")
    }
    return marker as WindowsReadyMarker
  }

  function parseWindowsSettlementMarker(input: {
    text: string
    requestID: string
    runtimeOccurrenceID: string
    helperPID: number
    targetPID: number
  }): WindowsSettlementMarker {
    let value: unknown
    try {
      value = JSON.parse(input.text)
    } catch (error) {
      throw new Error(`Windows process supervisor settlement marker is not valid JSON: ${errorMessage(error)}`)
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Windows process supervisor settlement marker must be an object")
    }
    const marker = value as Record<string, unknown>
    const keys = Object.keys(marker).sort()
    const expectedKeys = [
      "active_processes",
      "helper_pid",
      "protocol",
      "request_id",
      "runtime_occurrence_id",
      "target_pid",
    ]
    if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) {
      throw new Error("Windows process supervisor settlement marker has unexpected fields")
    }
    if (marker.protocol !== 1) throw new Error("Windows process supervisor settlement marker has invalid protocol")
    if (
      marker.request_id !== input.requestID ||
      marker.runtime_occurrence_id !== input.runtimeOccurrenceID ||
      marker.helper_pid !== input.helperPID ||
      marker.target_pid !== input.targetPID
    ) {
      throw new Error("Windows process supervisor settlement marker identity does not match")
    }
    if (marker.active_processes !== 0) {
      throw new Error("Windows process supervisor settlement marker does not prove active-process-zero")
    }
    return marker as WindowsSettlementMarker
  }

  async function waitForReadyMarker(input: {
    readyPath: string
    requestID: string
    runtimeOccurrenceID: string
    helperPID: number
    helperPath: string
    exited: Promise<number>
    command: string
    startupDetails: () => string
    outputFailures: () => readonly Error[]
    signal?: AbortSignal
    terminateChildrenOnRootExit: boolean
    sandboxProfile?: WindowsSandboxProfile
    detached: boolean
  }): Promise<number> {
    const startupIdentity = `request_id=${input.requestID} helper_pid=${input.helperPID} helper_path=${input.helperPath} ready_path=${input.readyPath}`
    let exitCode: number | undefined
    let exitError: unknown
    let exitObserved = false
    input.exited
      .then((code) => {
        exitCode = code
        exitObserved = true
      })
      .catch((error) => {
        exitError = error
        exitObserved = true
      })
    const readReadyMarker = async () => {
      try {
        const text = await fs.readFile(input.readyPath, "utf8")
        const marker = parseWindowsReadyMarker({
          text,
          requestID: input.requestID,
          runtimeOccurrenceID: input.runtimeOccurrenceID,
          helperPID: input.helperPID,
        })
        if ((marker.terminate_children_on_root_exit === true) !== input.terminateChildrenOnRootExit) {
          throw new Error("Windows process supervisor did not acknowledge the requested foreground capability")
        }
        if (marker.sandbox_profile !== input.sandboxProfile) {
          throw new Error("Windows process supervisor did not acknowledge the requested sandbox profile")
        }
        if (marker.detached !== input.detached) throw new Error("Windows process supervisor did not acknowledge detached ownership")
        return marker
      } catch (error) {
        if (errorCode(error) === "ENOENT") return undefined
        throw error
      }
    }
    const throwStreamFailures = () => {
      const streamFailures = input.outputFailures()
      if (streamFailures.length === 1) throw streamFailures[0]
      if (streamFailures.length > 1) {
        throw new AggregateError(streamFailures, "Windows process supervisor output streams failed during startup")
      }
    }
    while (!exitObserved) {
      input.signal?.throwIfAborted()
      throwStreamFailures()
      const marker = await readReadyMarker()
      if (marker) return marker.target_pid
      if (exitObserved) break
      await Bun.sleep(20)
    }
    input.signal?.throwIfAborted()
    throwStreamFailures()
    const finalMarker = await readReadyMarker()
    if (finalMarker) return finalMarker.target_pid
    const detail = input.startupDetails()
    const suffix = detail ? `\n${detail}` : ""
    const commandLabel = summarizeCommandForDiagnostic(input.command)
    if (exitObserved) {
      if (exitError) {
        throw new Error(
          `Windows process supervisor failed before publishing readiness for command '${commandLabel}' (${startupIdentity}): ${errorMessage(exitError)}${suffix}`,
        )
      }
      throw new Error(
        `Windows process supervisor exited before publishing readiness for command '${commandLabel}' (exit=${exitCode}; ${startupIdentity})${suffix}`,
      )
    }
    throw new Error(`Windows process supervisor readiness ended without a terminal fact (${startupIdentity})${suffix}`)
  }

  async function resolveWindowsHelper(): Promise<string | undefined> {
    const binding = windowsHelperBinding
    if (binding.path) return binding.path
    const resolution = binding.resolution ?? resolveWindowsHelperUnbound(binding.resolver)
    binding.resolution = resolution
    try {
      const helper = await resolution
      if (helper) binding.path = helper
      return helper
    } finally {
      if (binding.resolution === resolution) binding.resolution = undefined
    }
  }

  async function resolveWindowsHelperUnbound(resolver: WindowsHelperResolver | undefined): Promise<string | undefined> {
    if (resolver) return await resolver()

    const envPath = process.env.OPENCORVUS_PROCESS_SUPERVISOR
    if (envPath && Filesystem.stat(envPath)?.size) return envPath

    const execDir = path.dirname(process.execPath)
    const packagedCandidates = [
      path.join(execDir, exe),
      path.join(execDir, "bin", exe),
      path.join(path.dirname(execDir), exe),
      path.join(path.dirname(execDir), "bin", exe),
    ]
    for (const candidate of packagedCandidates) {
      if (Filesystem.stat(candidate)?.size) return candidate
    }

    const manifest = path.resolve(import.meta.dir, "../../native/process-supervisor/Cargo.toml")
    const lockfile = path.resolve(import.meta.dir, "../../native/process-supervisor/Cargo.lock")
    const nativeSource = path.resolve(import.meta.dir, "../../native/process-supervisor/src/main.rs")
    const sourceIdentity = createHash("sha256")
      .update(readFileSync(manifest))
      .update(readFileSync(lockfile))
      .update(readFileSync(nativeSource))
      .digest("hex")
      .slice(0, 16)
    const targetDir = path.resolve(
      import.meta.dir,
      "../../native/process-supervisor/target",
      `runtime-${sourceIdentity}`,
    )
    const candidate = path.join(targetDir, "debug", exe)
    if (Filesystem.stat(candidate)?.size) return candidate
    return buildLocalWindowsHelper(manifest, targetDir)
  }

  const exe = "opencorvus-process-supervisor.exe"

  function buildLocalWindowsHelper(manifest: string, targetDir: string): string {
    if (!Filesystem.stat(manifest)?.size) {
      throw new Error(`Windows process supervisor source manifest is missing: ${manifest}`)
    }
    const cargo = which("cargo")
    if (!cargo) throw new Error("Cargo is required to build the Windows process supervisor helper")
    const result = spawnSync(cargo, ["build", "--manifest-path", manifest, "--target-dir", targetDir], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
    if (result.error) {
      throw new Error(`Failed to start Cargo for the Windows process supervisor helper: ${result.error.message}`, {
        cause: result.error,
      })
    }
    if (result.status !== 0) {
      const details = [result.stderr, result.stdout]
        .map((value) => value?.trim())
        .filter(Boolean)
        .join("\n")
      throw new Error(
        `Cargo failed to build the Windows process supervisor helper (exit=${result.status}, signal=${result.signal})${
          details ? `\n${details}` : ""
        }`,
      )
    }
    const debug = path.join(targetDir, "debug", exe)
    if (!Filesystem.stat(debug)?.size) {
      throw new Error(`Cargo completed without producing the Windows process supervisor helper: ${debug}`)
    }
    return debug
  }
}
