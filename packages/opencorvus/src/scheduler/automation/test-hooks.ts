import { runNowWithExecutor } from "./manual"
import { acquireExecutionPermit, runtimeState, executionPermits, type LeaseRenewTimerFactory } from "./runtime-state"
import { claim } from "./claim"
import { poll } from "./poll"
import { type AutomationRow } from "../automation-projection"
import { execute } from "./execute"
import { createAutomationLeaseFence } from "./lease"
import { SessionWake } from "@/session/wake"
import { executeWithRuntimeSettlement } from "./settlement"

export const TestHooks = {
  runNowWithExecutor,
  acquireExecutionPermit,
  claim(id: string, owner: string, now: number, force = false, requestedFireID?: string) {
    return claim(id, owner, force, requestedFireID, () => now)
  },
  runDueWithSignal(signal: AbortSignal): Promise<void> {
    return poll(signal)
  },
  installAfterExecutionPermit(hook: () => void | Promise<void>): Disposable {
    if (runtimeState.afterExecutionPermitForTest)
      throw new Error("Automation post-permit test hook is already installed")
    runtimeState.afterExecutionPermitForTest = hook
    return {
      [Symbol.dispose]() {
        if (runtimeState.afterExecutionPermitForTest === hook) runtimeState.afterExecutionPermitForTest = undefined
      },
    }
  },
  installExecutionCapacity(limit: number): Disposable {
    if (runtimeState.executionCapacityForTest !== undefined) {
      throw new Error("Automation execution capacity test override is installed")
    }
    runtimeState.executionCapacityForTest = limit
    executionPermits.resize(limit)
    return {
      [Symbol.dispose]() {
        runtimeState.executionCapacityForTest = undefined
      },
    }
  },
  isolateGlobalConversationCreator(): Disposable {
    const prior = runtimeState.globalConversationCreator
    runtimeState.globalConversationCreator = undefined
    return {
      [Symbol.dispose]() {
        runtimeState.globalConversationCreator = prior
      },
    }
  },
  executeClaimedOccurrence(input: { job: AutomationRow; owner: string; now: number; runtimeSignal?: AbortSignal }) {
    return execute(input.job, input.owner, input.now, input.runtimeSignal ?? new AbortController().signal)
  },
  createLeaseFence: createAutomationLeaseFence,
  installLeaseRenewTimerFactory(factory: LeaseRenewTimerFactory): Disposable {
    if (runtimeState.leaseRenewTimerFactoryForTest)
      throw new Error("Automation lease renew timer factory is already installed")
    runtimeState.leaseRenewTimerFactoryForTest = factory
    return {
      [Symbol.dispose]() {
        if (runtimeState.leaseRenewTimerFactoryForTest === factory)
          runtimeState.leaseRenewTimerFactoryForTest = undefined
      },
    }
  },
  installWakeExecutor(executor: typeof SessionWake.wakeWithReceipt): Disposable {
    if (runtimeState.wakeSessionForTest) throw new Error("Automation wake executor is already installed")
    runtimeState.wakeSessionForTest = executor
    return {
      [Symbol.dispose]() {
        if (runtimeState.wakeSessionForTest === executor) runtimeState.wakeSessionForTest = undefined
      },
    }
  },
  installBeforeMissionSessionAdmission(hook: () => void | Promise<void>): Disposable {
    if (runtimeState.beforeMissionSessionAdmissionForTest)
      throw new Error("Automation Mission-admission test hook is already installed")
    runtimeState.beforeMissionSessionAdmissionForTest = hook
    return {
      [Symbol.dispose]() {
        if (runtimeState.beforeMissionSessionAdmissionForTest === hook)
          runtimeState.beforeMissionSessionAdmissionForTest = undefined
      },
    }
  },
  installAfterRunReservation(hook: (input: { runIDs: string[] }) => void | Promise<void>): Disposable {
    if (runtimeState.afterRunReservationForTest)
      throw new Error("Automation run-reservation test hook is already installed")
    runtimeState.afterRunReservationForTest = hook
    return {
      [Symbol.dispose]() {
        if (runtimeState.afterRunReservationForTest === hook) runtimeState.afterRunReservationForTest = undefined
      },
    }
  },
  installBeforeRunReservation(hook: () => void | Promise<void>): Disposable {
    if (runtimeState.beforeRunReservationForTest)
      throw new Error("Automation pre-reservation test hook is already installed")
    runtimeState.beforeRunReservationForTest = hook
    return {
      [Symbol.dispose]() {
        if (runtimeState.beforeRunReservationForTest === hook) runtimeState.beforeRunReservationForTest = undefined
      },
    }
  },
  installFailurePersistenceHook(hook: (phase: "before" | "after") => void | Promise<void>): Disposable {
    if (runtimeState.failurePersistenceHookForTest)
      throw new Error("Automation failure persistence test hook is already installed")
    runtimeState.failurePersistenceHookForTest = hook
    return {
      [Symbol.dispose]() {
        if (runtimeState.failurePersistenceHookForTest === hook) runtimeState.failurePersistenceHookForTest = undefined
      },
    }
  },
  installClaimClock(clock: () => number): Disposable {
    if (runtimeState.claimClockForTest) throw new Error("Automation claim clock is already installed")
    runtimeState.claimClockForTest = clock
    return {
      [Symbol.dispose]() {
        if (runtimeState.claimClockForTest === clock) runtimeState.claimClockForTest = undefined
      },
    }
  },
  executeWithRuntimeSettlement,
}
