import {
  createProcessFacade,
  PROCESS_SETTLEMENT_TIMEOUT_MS,
  type ProcessFacade,
  type ProcessSpawnedHandle,
  type ProcessSpawner,
  type ProcessByteSource,
  type ProcessTerminalReceipt,
} from "@opencorvus-ai/util/process"
import { nodeProcessByteSink, nodeProcessByteSource, spawnNodeProcess } from "@opencorvus-ai/util/process-node"
import type { Handle, CommandSpawnOptions } from "@/shell/process-supervisor/contracts"
import { combineFailures } from "@/shell/process-supervisor/errors"
import { disposeAndWaitForExit } from "@/shell/process-supervisor/settlement"
import { spawnHostCommand } from "@/shell/process-supervisor/spawn"
import { PhysicalOperationScope } from "./physical-operation-scope"

function terminalReceipt(
  occurrenceID: string,
  pid: number,
  handle: Pick<Handle, "terminalFact" | "exited">,
): Promise<ProcessTerminalReceipt> {
  // ProcessFacade starts a bounded output-drain grace period at terminal.
  // Keep descendants under the command deadline until their own settlement.
  const fact = Promise.all([handle.terminalFact, handle.exited]).then(([root]) => root)
  return fact.then(({ exitCode, signal }) => ({
    occurrenceID,
    pid,
    reason: "exited",
    exitCode,
    signal,
  }))
}

type SupervisedTaskIdentity = Readonly<{ taskID: string; cwd: string }>

function supervisedProcessFacade(input: {
  owner: string
  task?: (command: Omit<CommandSpawnOptions, "cwd">) => Promise<Handle>
  terminateChildrenOnRootExit: boolean
}): ProcessFacade {
  const spawner: ProcessSpawner = async (request): Promise<ProcessSpawnedHandle> => {
    const physical = PhysicalOperationScope.current()
    physical?.signal.throwIfAborted()
    if (request.windowsVerbatimArguments) {
      throw new Error("The supervised process facade does not accept verbatim Windows command-line strings")
    }
    if (request.windowsHide === false) {
      throw new Error("The supervised process facade cannot create a visible unmanaged window")
    }
    if (request.ownership === "owned_process") {
      throw new Error("Root-only process ownership belongs to the Node process adapter")
    }
    if (input.task && request.ownership === "detached") {
      throw new Error("Task process execution cannot detach from Task settlement")
    }
    if (request.ownership === "detached") {
      if (physical) throw new Error("Invocation-owned Host work cannot detach from physical settlement")
      return spawnNodeProcess(request)
    }
    request.controlSignal.throwIfAborted()
    const command = {
      executable: request.command.executable,
      args: [...request.command.args],
      env: request.env,
      stdin: request.stdin,
      owner: input.owner,
      gracefulTerminationMs: request.gracefulTerminationMs,
      signal: physical?.combine(request.controlSignal) ?? request.controlSignal,
      terminateChildrenOnRootExit: request.terminateChildrenOnRootExit ?? input.terminateChildrenOnRootExit,
    }
    const handle = input.task
      ? await input.task(command)
      : await spawnHostCommand({ ...command, cwd: request.cwd })
    physical?.own(handle.settled, () => disposeAndWaitForExit(handle, "Host RPC process", { deadlineAt: request.settlementDeadline() }))
    const terminal = terminalReceipt(request.occurrenceID, handle.pid, handle)
    const outputSettled = handle.outputSettled
    const settled = Promise.allSettled([terminal, outputSettled, handle.settled]).then((outcomes) => {
      const failures = outcomes.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason] : []))
      if (failures.length) throw combineFailures("Process facade settlement failed", failures)
      const receipt = outcomes[0]
      if (receipt.status !== "fulfilled") throw receipt.reason
      return receipt.value
    })
    void settled.catch(() => undefined)
    const projectOutput = (
      stream: NodeJS.ReadableStream | null,
      mode: "ignore" | "pipe" | "inherit" | undefined,
      inherited: NodeJS.WritableStream,
    ): ProcessByteSource | null => {
      if (!stream) return null
      if (mode === "inherit") {
        if (physical) stream.on("data", physical.activity)
        stream.pipe(inherited)
        return null
      }
      if (mode === "ignore") {
        if (physical) stream.on("data", physical.activity)
        stream.resume()
        return null
      }
      const source = nodeProcessByteSource(stream)
      if (!physical || !source) return source
      return (async function* () {
        for await (const chunk of source) {
          if (chunk.byteLength) physical.activity()
          yield chunk
        }
      })()
    }
    return {
      occurrenceID: request.occurrenceID,
      pid: handle.pid,
      stdin: nodeProcessByteSink(handle.stdin),
      stdout: projectOutput(handle.stdout, request.stdout, process.stdout),
      stderr: projectOutput(handle.stderr, request.stderr, process.stderr),
      terminal,
      outputSettled,
      settled,
      async terminate(reason = "terminated") {
        await disposeAndWaitForExit(handle, "Process facade termination", { deadlineAt: request.settlementDeadline() })
        return { ...(await settled), reason }
      },
      async dispose() {
        await disposeAndWaitForExit(handle, "Process facade disposal", { deadlineAt: request.settlementDeadline() })
        return await settled
      },
      unref: () => handle.unref(),
    }
  }
  return createProcessFacade(spawner, { settlementTimeoutMs: PROCESS_SETTLEMENT_TIMEOUT_MS })
}

export function supervisedHostProcessFacade(owner: string, terminateChildrenOnRootExit: boolean): ProcessFacade {
  return supervisedProcessFacade({ owner, terminateChildrenOnRootExit })
}

export function supervisedTaskProcessFacade(identity: SupervisedTaskIdentity, owner: string): ProcessFacade {
  return supervisedProcessFacade({
    owner,
    terminateChildrenOnRootExit: false,
    async task(command) {
      const { spawnTaskCommand } = await import("@/shell/process-supervisor/task-spawn")
      command.signal?.throwIfAborted()
      return spawnTaskCommand(identity, command)
    },
  })
}
