import fs from "node:fs/promises"
import { spawn } from "node:child_process"
import { cachedRuntimeProcessOccurrenceObserver } from "@/runtime/process-occurrence"
import { type OwnershipRelease, type SpawnOptions, type CommandSpawnOptions, type Handle } from "./contracts"
import {
  rethrowWithCleanup,
  ProcessOwnershipConflictError,
  ProcessOwnershipTransferredError,
  summarizeCommandForDiagnostic,
} from "./errors"
import { sameOwner, validateDetachedContext } from "./windows-transfer"
import { initializedChildHandle } from "./child-handle"

export async function spawnPosixCommand(opts: CommandSpawnOptions): Promise<Handle> {
  opts.signal?.throwIfAborted()
  if (opts.detached) {
    await validateDetachedContext(opts.detached)
    const diagnostic = await fs.open(opts.detached.diagnosticPath, "a")
    const admission = (async () => {
      const proc = spawn(opts.executable, opts.args, {
        cwd: opts.cwd,
        env: opts.env,
        shell: false,
        stdio: ["ignore", diagnostic.fd, diagnostic.fd],
        detached: true,
        windowsHide: true,
      })
      return initializedChildHandle(proc, `Detached command process '${opts.executable}'`, {
        terminateChildrenOnRootExit: opts.terminateChildrenOnRootExit,
        gracefulTerminationMs: opts.gracefulTerminationMs,
      })
    })()
    const [started, closed] = await Promise.allSettled([admission, diagnostic.close()])
    if (started.status === "rejected") {
      if (closed.status === "rejected")
        throw new AggregateError([started.reason, closed.reason], "Detached spawn and diagnostic close failed")
      throw started.reason
    }
    const handle = started.value
    if (closed.status === "rejected") {
      return rethrowWithCleanup(closed.reason, "Detached diagnostic close and cleanup failed", [handle.dispose])
    }
    let release: OwnershipRelease | undefined
    const assertOwned = () => {
      if (release) throw new ProcessOwnershipTransferredError(release)
    }
    return {
      ...handle,
      terminate: async (deadlineAt) => {
        assertOwned()
        await handle.terminate(deadlineAt)
      },
      dispose: async (deadlineAt) => {
        assertOwned()
        await handle.dispose(deadlineAt)
      },
      async transferOwnership(successor) {
        if (release) {
          if (!sameOwner(release.kind === "native_transfer" ? release.receipt.successor : release.successor, successor))
            throw new ProcessOwnershipConflictError("Detached successor identity conflicts with committed release")
          return release
        }
        if (successor.pid !== handle.pid || cachedRuntimeProcessOccurrenceObserver()(successor) !== "exact_live")
          throw new ProcessOwnershipConflictError("Detached successor identity does not match the live target")
        return (release = {
          kind: "local_detached_release",
          previousOwner: opts.detached!.owner,
          successor: { ...successor },
        })
      },
    }
  }
  return spawnUnixCommand(opts)
}

export async function spawnUnixShell(opts: SpawnOptions): Promise<Handle> {
  const proc = spawn(opts.command, {
    shell: opts.shell,
    cwd: opts.cwd,
    env: opts.env,
    stdio: [opts.stdin ?? "ignore", "pipe", "pipe"],
    detached: true,
  })
  return await initializedChildHandle(proc, `Shell process '${summarizeCommandForDiagnostic(opts.command)}'`, {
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
    terminateChildrenOnRootExit: opts.terminateChildrenOnRootExit,
    gracefulTerminationMs: opts.gracefulTerminationMs,
  })
}
