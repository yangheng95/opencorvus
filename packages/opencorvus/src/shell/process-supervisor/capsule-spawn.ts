import fs from "node:fs/promises"
import { spawn } from "node:child_process"
import { wrapTaskCapsuleCommand, type TaskExecutionCapsuleRequest } from "@/execution-capsule/runtime"
import { type Handle, type CommandFactory } from "./contracts"
import { rethrowWithCleanup, combineFailures } from "./errors"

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

export async function spawnTaskCapsuleCommand(
  defaultSpawnCommand: CommandFactory,
  input: {
    command: { executable: string; args: string[]; env?: NodeJS.ProcessEnv }
    capsule: TaskExecutionCapsuleRequest
    stdin?: "ignore" | "pipe"
    gracefulTerminationMs?: number
    signal?: AbortSignal
    deadlineAt?: number
  },
): Promise<Handle> {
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
      void stop.catch(() => {
        stop = undefined
      })
    }
    return stop
  }
  return {
    ...base,
    settled: settlement,
    terminate: async (deadlineAt) => {
      if (!settled) {
        try {
          await stopUnit()
        } catch (error) {
          if (!settled) throw error
        }
      }
      await base.terminate(deadlineAt)
    },
    dispose: async (deadlineAt) => {
      if (!settled) await stopUnit()
      await base.dispose(deadlineAt)
    },
  }
}
