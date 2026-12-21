import { EngineConfig } from "@/engine/config"

export class SchedulerExecutionInactivityError extends Error {
  override readonly name = "SchedulerExecutionInactivityError"

  constructor(
    readonly occurrence: string,
    readonly phase: string,
    readonly inactivityTimeoutMilliseconds: number,
  ) {
    super(
      `${occurrence} made no durable execution progress in phase ${phase} for ` + `${inactivityTimeoutMilliseconds}ms`,
    )
  }
}

export interface SchedulerExecutionInactivityFence {
  signal: AbortSignal
  touch(nextPhase: string): void
  child(occurrence: string, initialPhase: string): SchedulerExecutionInactivityFence
  runDelegated<T>(nextPhase: string, run: () => Promise<T>): Promise<T>
  [Symbol.dispose](): void
}

export async function createSchedulerExecutionInactivityFence(input: {
  occurrence: string
  signals: readonly AbortSignal[]
  initialPhase: string
  configurationOwner: "global" | "project"
}): Promise<SchedulerExecutionInactivityFence> {
  const configured = (await (input.configurationOwner === "global" ? EngineConfig.getGlobal() : EngineConfig.get()))
    .activity.execution_progress_idle_ms
  if (!Number.isInteger(configured) || configured <= 0) {
    throw new Error(`Invalid scheduler execution inactivity timeout ${configured}`)
  }
  return executionFence(input, configured)
}

function executionFence(
  input: { occurrence: string; signals: readonly AbortSignal[]; initialPhase: string },
  configured: number,
): SchedulerExecutionInactivityFence {
  const controller = new AbortController()
  const signal = AbortSignal.any([...input.signals, controller.signal])
  let phase = input.initialPhase
  let timer: ReturnType<typeof setTimeout> | undefined
  let delegatedOwners = 0
  let disposed = false
  const clearTimer = () => {
    if (timer) clearTimeout(timer)
    timer = undefined
  }
  const arm = () => {
    clearTimer()
    if (disposed || delegatedOwners > 0 || signal.aborted) return
    timer = setTimeout(() => {
      controller.abort(new SchedulerExecutionInactivityError(input.occurrence, phase, configured))
    }, configured)
    timer.unref?.()
  }
  signal.addEventListener("abort", clearTimer, { once: true })
  arm()
  return {
    signal,
    child(occurrence, initialPhase) {
      // All targets inherit the Fire's admitted policy and cancellation,
      // while the timer and the transfer to a Session belong to one target.
      return executionFence({ occurrence, initialPhase, signals: [signal] }, configured)
    },
    touch(nextPhase: string) {
      if (disposed || signal.aborted) return
      phase = nextPhase
      arm()
    },
    async runDelegated<T>(nextPhase: string, run: () => Promise<T>): Promise<T> {
      if (signal.aborted) signal.throwIfAborted()
      phase = nextPhase
      delegatedOwners += 1
      arm()
      try {
        return await run()
      } finally {
        delegatedOwners -= 1
        arm()
      }
    },
    [Symbol.dispose]() {
      if (disposed) return
      disposed = true
      signal.removeEventListener("abort", clearTimer)
      clearTimer()
    },
  }
}
