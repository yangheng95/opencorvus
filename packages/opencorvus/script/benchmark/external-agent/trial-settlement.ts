import { redactor } from "./trial-provider"
import {
  advanceBenchmarkActivityWindow,
  benchmarkActivitySignature,
  benchmarkInactivityDeadline,
  benchmarkObservationPollDelay,
  auditMissionOutcome,
  auditMissionQuiescence,
} from "./contract"
import { observations } from "./trial-observation"
import { trial, arguments_, throwIfTerminationRequested, scheduledWakeEvidence } from "./trial-context"
import { within } from "./operation"
import { CLEANUP_TIMEOUT_MS } from "./trial-input"

function missionActivitySignature(current: Awaited<ReturnType<typeof observations>>) {
  return benchmarkActivitySignature({
    board: current.board,
    transcript: current.allTranscript,
    trace: current.trace,
    benchmarkEventCount: current.benchmarkEvents.length,
    scheduledWakes: current.scheduledWakes,
    sessionActivity: current.sessionActivity,
  })
}

function missionReachedNaturalTerminal(current: Awaited<ReturnType<typeof observations>>) {
  const statuses = Array.isArray(current.missionStatus.tasks) ? current.missionStatus.tasks : []
  return (
    current.missionStatus.status === "inactive" &&
    current.missionRecord.interruptible === false &&
    statuses.every((task) => String(task.status) === "inactive")
  )
}

function missionOutcomeForObservation(current: Awaited<ReturnType<typeof observations>>) {
  return auditMissionOutcome({
    missionRecord: current.missionRecord,
    missionStatus: current.missionStatus,
    missionTranscript: current.missionTranscript,
    taskTranscripts: current.tasks.map((task) => ({
      task_id: task.task_id,
      observation: task.board.observation,
      lifecycle_status: task.board?.task?.status,
      transcript: task.transcript,
    })),
  })
}

function requestMissionSchedulerDrain() {
  if (!trial.drainMissionSchedulerMessages || trial.activeMissionSchedulerDrain) return
  trial.activeMissionSchedulerDrain = trial
    .drainMissionSchedulerMessages()
    .catch((error) => {
      trial.missionSchedulerDrainError = error
    })
    .finally(() => {
      trial.activeMissionSchedulerDrain = undefined
    })
}

function throwIfMissionSchedulerDrainFailed() {
  if (!trial.missionSchedulerDrainError) return
  const error = trial.missionSchedulerDrainError
  trial.missionSchedulerDrainError = undefined
  throw error
}

function currentMissionSchedulerSettlement() {
  const settlement = trial.missionSchedulerSettlement?.()
  if (settlement?.deadLetterInboxIDs.length || settlement?.invalidTerminalInboxIDs.length) {
    throw new Error(`AutomationBench Mission scheduler delivery settlement failed: ${JSON.stringify(settlement)}`)
  }
  return settlement
}

export async function waitForTerminal() {
  let signature = ""
  let consecutiveUnchanged = 0
  let inactivityDeadline = Date.now() + arguments_.inactivityMs
  let current: Awaited<ReturnType<typeof observations>>
  while (true) {
    throwIfTerminationRequested()
    throwIfMissionSchedulerDrainFailed()
    current = await observations(inactivityDeadline)
    const status = String(current.missionStatus.status ?? "")
    // The shared outcome audit accepts completed and naturally failed Missions.
    // Both proceed to the same delivery/occurrence quiescence checks below.
    if (missionOutcomeForObservation(current).scored_terminal) {
      return current
    }
    const activity = advanceBenchmarkActivityWindow({
      now: Date.now(),
      currentDeadline: inactivityDeadline,
      inactivityMs: arguments_.inactivityMs,
      previousSignature: signature,
      observedSignature: missionActivitySignature(current),
    })
    signature = activity.signature
    inactivityDeadline = activity.deadline
    consecutiveUnchanged = activity.changed ? 0 : consecutiveUnchanged + 1
    if (activity.changed) {
      process.stdout.write(
        redactor.serialize({
          event: "activity",
          profile: arguments_.profile,
          missionID: trial.missionID,
          taskIDs: trial.taskIDs,
          status,
          messages: current.allTranscript.length,
          traceEvents: current.trace.length,
          benchmarkCalls: current.benchmarkEvents.filter((event) => event.kind === "tool").length,
          pendingInteractions: current.interactions.filter((item) => item.status === "pending").length,
        }) + "\n",
      )
    }
    const extendedDeadline = benchmarkInactivityDeadline({
      now: Date.now(),
      currentDeadline: inactivityDeadline,
      inactivityMs: arguments_.inactivityMs,
      scheduledWakes: current.scheduledWakes,
    })
    if (extendedDeadline > inactivityDeadline) {
      const previousDeadline = inactivityDeadline
      inactivityDeadline = extendedDeadline
      scheduledWakeEvidence.push({
        kind: "deadline_extension",
        observed_at: Date.now(),
        previous_deadline: previousDeadline,
        extended_deadline: extendedDeadline,
        inactivity_ms: arguments_.inactivityMs,
        wakes: current.scheduledWakes,
      })
      process.stdout.write(
        redactor.serialize({
          event: "scheduled_wait_observed",
          profile: arguments_.profile,
          missionID: trial.missionID,
          taskIDs: trial.taskIDs,
          nextRun: extendedDeadline - arguments_.inactivityMs,
          inactivityDeadline,
        }) + "\n",
      )
    }
    const schedulerDrainPending =
      missionReachedNaturalTerminal(current) && currentMissionSchedulerSettlement()?.passed === false
    if (schedulerDrainPending) {
      requestMissionSchedulerDrain()
    }
    if (Date.now() >= inactivityDeadline) break
    await Bun.sleep(
      benchmarkObservationPollDelay({
        consecutiveUnchanged,
        now: Date.now(),
        deadline: inactivityDeadline,
        immediate: schedulerDrainPending,
      }),
    )
  }
  throwIfMissionSchedulerDrainFailed()
  if (trial.activeMissionSchedulerDrain || currentMissionSchedulerSettlement()?.passed === false) {
    throw new Error("AutomationBench Mission scheduler delivery remained active through the full inactivity window")
  }
  const outcome = missionOutcomeForObservation(current)
  if (missionReachedNaturalTerminal(current) && outcome.mission_assistant_healthy) {
    process.stdout.write(
      redactor.serialize({
        event: "mission_incomplete_terminal",
        profile: arguments_.profile,
        missionID: trial.missionID,
        taskIDs: trial.taskIDs,
        status: current.missionStatus.status,
      }) + "\n",
    )
    return current
  }
  if (!outcome.mission_assistant_healthy) {
    throw new Error(
      `AutomationBench ${arguments_.profile} Mission assistant did not settle cleanly: ${JSON.stringify(outcome)}`,
    )
  }
  throw new Error(
    `AutomationBench ${arguments_.profile} Mission had no observable activity for ${arguments_.inactivityMs}ms; ` +
      `pending interactions=${current.interactions.filter((item) => item.status === "pending").length}`,
  )
}

export async function waitForTerminalQuiescence(initial: Awaited<ReturnType<typeof observations>>) {
  let current = initial
  let signature = missionActivitySignature(current)
  let consecutiveUnchanged = 0
  let inactivityDeadline = Date.now() + arguments_.inactivityMs
  while (Date.now() < inactivityDeadline) {
    throwIfTerminationRequested()
    throwIfMissionSchedulerDrainFailed()
    const audit = auditMissionQuiescence({
      missionRecord: current.missionRecord,
      missionStatus: current.missionStatus,
      taskBoards: current.tasks.map((task) => ({ task_id: task.task_id, board: task.board })),
    })
    if (audit.passed) {
      await within(
        trial.waitForIngressDeliveryHooks?.() ?? Promise.resolve(),
        CLEANUP_TIMEOUT_MS,
        "Terminal ingress settlement",
      )
      if (currentMissionSchedulerSettlement()?.passed === false) {
        requestMissionSchedulerDrain()
        await Bun.sleep(
          benchmarkObservationPollDelay({
            consecutiveUnchanged,
            now: Date.now(),
            deadline: inactivityDeadline,
            immediate: true,
          }),
        )
        const next = await observations(inactivityDeadline)
        const nextSignature = missionActivitySignature(next)
        if (nextSignature !== signature) {
          inactivityDeadline = Date.now() + arguments_.inactivityMs
          consecutiveUnchanged = 0
        } else {
          consecutiveUnchanged += 1
        }
        current = next
        signature = nextSignature
        continue
      }
      await within(
        trial.waitForProtocolDeliveryIdle?.() ?? Promise.resolve(),
        CLEANUP_TIMEOUT_MS,
        "Mission protocol delivery settlement",
      )
      await Bun.sleep(2_000)
      const confirmed = await observations(inactivityDeadline)
      const confirmedSignature = missionActivitySignature(confirmed)
      const confirmedAudit = auditMissionQuiescence({
        missionRecord: confirmed.missionRecord,
        missionStatus: confirmed.missionStatus,
        taskBoards: confirmed.tasks.map((task) => ({ task_id: task.task_id, board: task.board })),
      })
      if (confirmedAudit.passed && confirmedSignature === signature) {
        return { terminal: confirmed, audit: confirmedAudit }
      }
      current = confirmed
      signature = confirmedSignature
      consecutiveUnchanged = 0
      inactivityDeadline = Date.now() + arguments_.inactivityMs
      continue
    }
    await Bun.sleep(
      benchmarkObservationPollDelay({
        consecutiveUnchanged,
        now: Date.now(),
        deadline: inactivityDeadline,
      }),
    )
    const next = await observations(inactivityDeadline)
    const nextSignature = missionActivitySignature(next)
    if (nextSignature !== signature) {
      signature = nextSignature
      inactivityDeadline = Date.now() + arguments_.inactivityMs
      consecutiveUnchanged = 0
    } else {
      consecutiveUnchanged += 1
    }
    current = next
  }
  throw new Error(
    `AutomationBench ${arguments_.profile} Mission did not reach terminal execution quiescence; ${JSON.stringify(
      auditMissionQuiescence({
        missionRecord: current.missionRecord,
        missionStatus: current.missionStatus,
        taskBoards: current.tasks.map((task) => ({ task_id: task.task_id, board: task.board })),
      }),
    )}`,
  )
}
