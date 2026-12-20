import { resolveTaskProcessExecution } from "@/engine/task-execution-capsule-binding"
import {
  type SpawnOptions,
  type CommandSpawnOptions,
  type TaskProcessIdentity,
  type ShellStartAdmission,
  type Handle,
  type Factory,
  type CommandFactory,
} from "./contracts"
import { combineFailures } from "./errors"
import { awaitSpawnAdmission, disposeAndWaitForExit } from "./settlement"
import { spawnWindowsShell, spawnWindowsCommand } from "./windows-spawn"
import { spawnPosixCommand, spawnUnixShell } from "./posix-spawn"
import { spawnTaskCapsuleCommand } from "./capsule-spawn"
import { disposeLiveProcessesForTask, trackLiveHandle, mandatoryTaskIDs } from "./registry"
import { taskProcessReadLease, taskLeaseOperations } from "./task-leases"

let factory: Factory | undefined
let commandFactory: CommandFactory | undefined
export async function spawnTaskShell(identity: TaskProcessIdentity, opts: Omit<SpawnOptions, "cwd">): Promise<Handle> {
  const spawn = await taskProcessReadLease(identity.taskID, opts.taskCancellationRole ?? "mandatory", opts.signal)
  let tracked: Handle | undefined
  try {
    const execution = await resolveTaskProcessExecution(identity)
    opts.signal?.throwIfAborted()
    const handle =
      execution.kind === "task_capsule"
        ? await awaitSpawnAdmission(
            spawnTaskCapsuleCommand(defaultSpawnCommand, {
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
    tracked = trackLiveHandle({ ...opts, cwd: identity.cwd }, handle, identity.taskID)
    return tracked
  } finally {
    spawn.finishRegistration(tracked)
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
  let tracked: Handle | undefined
  try {
    const execution = await resolveTaskProcessExecution(identity)
    opts.signal?.throwIfAborted()
    const handle =
      execution.kind === "task_capsule"
        ? await awaitSpawnAdmission(
            spawnTaskCapsuleCommand(defaultSpawnCommand, {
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
        : await awaitSpawnAdmission(defaultSpawnGatedShell({ ...opts, cwd: identity.cwd }), opts.signal)
    tracked = trackLiveHandle({ ...opts, cwd: identity.cwd }, handle, identity.taskID)
    return await openShellStartGate(tracked, admit)
  } finally {
    spawn.finishRegistration(tracked)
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
  let tracked: Handle | undefined
  try {
    const execution = await resolveTaskProcessExecution(identity)
    opts.signal?.throwIfAborted()
    const handle =
      execution.kind === "task_capsule"
        ? await awaitSpawnAdmission(
            spawnTaskCapsuleCommand(defaultSpawnCommand, {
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
    tracked = trackLiveHandle({ ...opts, cwd: identity.cwd }, handle, identity.taskID)
    return tracked
  } finally {
    spawn.finishRegistration(tracked)
  }
}

export async function spawnHostCommand(opts: CommandSpawnOptions): Promise<Handle> {
  return trackLiveHandle(opts, await (commandFactory ?? defaultSpawnCommand)(opts))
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
    return spawnWindowsShell(
      { ...opts, stdin: "pipe" },
      {
        executable: process.execPath,
        script: GATED_RUNTIME_SHELL_SCRIPT,
      },
    )
  }
  return (commandFactory ?? defaultSpawnCommand)(gatedRuntimeShellCommand(opts))
}

async function defaultSpawnCommand(opts: CommandSpawnOptions) {
  opts.signal?.throwIfAborted()
  return process.platform === "win32" ? spawnWindowsCommand(opts) : spawnPosixCommand(opts)
}
export const { withTaskCancellationBarrier, acquireRuntimeMandatorySettlementGate, withTaskCheckpointLease } =
  taskLeaseOperations({ disposeLiveProcessesForTask, mandatoryTaskIDs })
export {
  type DetachedCommandContext,
  type NativeTransferReceipt,
  type OwnershipRelease,
  type TaskCancellationRole,
  type WindowsSandboxProfile,
  type SpawnOptions,
  type CommandSpawnOptions,
  type TaskProcessIdentity,
  type ShellStartAdmission,
  type Handle,
  TERMINATION_CLEANUP_TIMEOUT_MS,
  TERMINATION_EXIT_TIMEOUT_MS,
} from "./contracts"
export {
  ProcessOwnershipConflictError,
  ProcessOwnershipTransferredError,
  ProcessOwnershipUncertainError,
  DetachedCommandAvailabilityError,
  combineFailures,
  WindowsOrphanRequestArtifactUnknownError,
  summarizeCommandForDiagnostic,
} from "./errors"
export {
  awaitWithTimeout,
  terminateAndWaitForExit,
  disposeAndWaitForExit,
  requestDisposeAndWaitForPhysicalExit,
} from "./settlement"
export { createDetachedCommandContext, assertDetachedCommandAvailable } from "./windows-transfer"
export { type WindowsOrphanRequestRecoveryResult, recoverOrphanedWindowsRequests } from "./windows-recovery"
export { setWindowsOutputObserverForTest, setWindowsRequestObserverForTest } from "./windows-spawn"
export { disposeLiveProcessesUnder, metricsSnapshot, taskMetricsSnapshot } from "./registry"
export { terminateProcessTree, terminateOwnedChildProcessTree } from "./posix-tree"
