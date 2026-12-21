import { posixProcessTree } from "@opencorvus-ai/util/posix-process-tree"
import { type ChildProcess } from "node:child_process"
import { type Handle } from "./contracts"
import { joinPhysicalAndOutputSettlement } from "./settlement"
import { SIGKILL_TIMEOUT_MS } from "./posix-tree"

export function childSpawnFailure(proc: ChildProcess, label: string): Promise<unknown> {
  return new Promise((resolve) => {
    proc.once("error", resolve)
    proc.once("close", (code, signal) => {
      resolve(new Error(`${label} closed without a process id (exit=${code}, signal=${signal})`))
    })
  })
}

export async function initializedChildHandle(
  proc: ChildProcess,
  label: string,
  opts: { gracefulTerminationMs?: number; terminateChildrenOnRootExit?: boolean },
): Promise<Handle> {
  if (!proc.pid) throw await childSpawnFailure(proc, label)
  const tree = posixProcessTree(proc.pid, label)
  const handle = childHandle(proc, { ...opts, tree })
  try {
    tree.observeLaunch()
    return handle
  } catch (error) {
    try {
      await handle.dispose()
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], label + " launch observation and cleanup failed")
    }
    throw error
  }
}

const TREE_OBSERVATION_ATTEMPTS = 3

export class TreeSettlementUnresolvedError extends Error {
  override readonly name = "TreeSettlementUnresolvedError"
  constructor(
    readonly pid: number,
    cause: unknown,
  ) {
    super(`Process ${pid} tree membership remains unresolved after ${TREE_OBSERVATION_ATTEMPTS} attempts`, { cause })
  }
}

export function childHandle(
  proc: ChildProcess,
  opts: {
    tree?: Pick<ReturnType<typeof posixProcessTree>, "terminate" | "waitForEmpty">
    gracefulTerminationMs?: number
    terminateChildrenOnRootExit?: boolean
  },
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
  const tree = opts.tree
  const cleanupFailures: unknown[] = []
  let treeDone = false
  let confirm!: () => void
  const treeSettled = new Promise<void>((resolve) => {
    confirm = () => {
      treeDone = true
      resolve()
    }
  })
  const unresolved = Promise.withResolvers<never>()
  const exited = terminalFact.then(async ({ exitCode, signal }) => {
    if (!tree) confirm()
    else {
      for (let attempt = 1; !treeDone; attempt++) {
        try {
          if (opts.terminateChildrenOnRootExit) await terminate()
          else {
            await tree.waitForEmpty(() => treeDone)
            confirm()
          }
        } catch (cause) {
          if (!opts.terminateChildrenOnRootExit) cleanupFailures.push(cause)
          if (treeDone) break
          if (attempt === TREE_OBSERVATION_ATTEMPTS) {
            // Report to settlement callers. The physical exit promise remains
            // owned by the registry and can still converge on explicit disposal.
            const error = new TreeSettlementUnresolvedError(proc.pid!, cause)
            cleanupFailures.push(error)
            unresolved.reject(error)
            break
          }
          await Bun.sleep(50 * attempt)
        }
      }
    }
    await treeSettled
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
  const settled = Promise.race([joinPhysicalAndOutputSettlement({ exited, outputSettled }), unresolved.promise])
  void settled.catch(() => undefined)

  const terminate = (deadlineAt?: number) => {
    if (termination) return termination
    const attempt = (async () => {
      if (tree) {
        if (!treeDone) await tree.terminate(opts.gracefulTerminationMs ?? SIGKILL_TIMEOUT_MS, proc, deadlineAt)
        confirm()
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
    void attempt.catch((error) => {
      cleanupFailures.push(error)
      if (termination === attempt) termination = undefined
    })
    return attempt
  }

  const dispose = (deadlineAt?: number) => {
    if (disposal) return disposal
    const attempt = (async () => {
      await terminate(deadlineAt)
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
    cleanupFailures,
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
