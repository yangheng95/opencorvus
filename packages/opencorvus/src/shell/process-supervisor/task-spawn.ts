import { resolveTaskProcessExecution } from "@/engine/task-process-execution"
import {
  type SpawnOptions,
  type CommandSpawnOptions,
  type TaskProcessIdentity,
  type ShellStartAdmission,
  type Handle,
} from "./contracts"
import { awaitSpawnAdmission } from "./settlement"
import { spawnTaskCapsuleCommand } from "./capsule-spawn"
import { trackLiveHandle } from "./registry"
import { taskProcessReadLease } from "./task-leases"
import {
  spawnNativeShell,
  spawnNativeCommand,
  openShellStartGate,
  defaultSpawnGatedShell,
  defaultSpawnCommand,
} from "./spawn"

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
        : await awaitSpawnAdmission(spawnNativeShell({ ...opts, cwd: identity.cwd }), opts.signal)
    tracked = trackLiveHandle({ ...opts, cwd: identity.cwd }, handle, identity.taskID)
    return tracked
  } finally {
    spawn.finishRegistration(tracked)
  }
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
            spawnNativeCommand({ ...opts, cwd: identity.cwd }),
            opts.signal,
          )
    tracked = trackLiveHandle({ ...opts, cwd: identity.cwd }, handle, identity.taskID)
    return tracked
  } finally {
    spawn.finishRegistration(tracked)
  }
}
