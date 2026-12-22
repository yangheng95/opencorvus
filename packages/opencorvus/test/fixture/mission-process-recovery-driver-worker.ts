import fs from "node:fs/promises"
import path from "node:path"
import { recoverStartedTaskExecutions } from "@/engine/host-recovery"
import { currentMissionExecutionClosure, openMissionExecutionWithWake } from "@/mission/execution-closure"
import { MissionProcessRecoveryTestHooks, recoverMissionProcessSession } from "@/mission/process-recovery"
import { ensureMissionSession } from "@/mission/session"
import { Instance } from "@/project/instance"
import { declareNativeTaskProcessDeployment } from "@/runtime/task-process-deployment"
import { SessionPromptState } from "@/session/prompt/state"
import { ExecutionCancellationError, createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { SessionWake } from "@/session/wake"
import { Database } from "@/storage/db"
import { MissionRoutes } from "@/server/routes/mission"
import { serverErrorResponse } from "@/server/error-handler"
import { Hono } from "hono"
import { MissionRetentionTestHooks } from "@/mission/retention"
import { PersistedProjectContext } from "@/server/persisted-project-context"
import "@/task-api"
import { publishJSONBarrier } from "./json-barrier"

const [
  mode,
  projectDirectory,
  barrierDirectory,
  workerLabel = "first",
  deadlineMilliseconds,
  callerAbortMilliseconds,
  callerAbortKind,
] = process.argv.slice(2)
if (!mode || !projectDirectory || !barrierDirectory) {
  throw new Error("Mission recovery driver worker requires mode, project, and barrier")
}

declareNativeTaskProcessDeployment()
await publishJSONBarrier(path.join(barrierDirectory, `loaded-${process.pid}.json`), { mode })
const missionID = "mission-process-recovery-driver"

async function waitFor(name: string): Promise<void> {
  const file = path.join(barrierDirectory, name)
  while (!(await fs.stat(file).catch(() => undefined))) await Bun.sleep(10)
}

async function ensureOpenedMission() {
  const mission = await ensureMissionSession({
    missionID,
    defaultCwd: projectDirectory,
    productPillar: "work",
    heldExpertSquadIDs: ["base"],
  })
  if (!currentMissionExecutionClosure(mission.id)) {
    using _loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
    await openMissionExecutionWithWake({
      missionID,
      sessionID: mission.id,
      source: "mission.wake",
      requestID: "mission-recovery-driver-open",
      acceptedInput: {
        text: "Open the Mission process-recovery driver occurrence.",
        model: null,
        attachments: [],
        configPatch: {},
        context: {},
      },
      wake: (admission) => {
        if (!admission.operatorRequest) throw new Error("Mission operator admission is missing request authority")
        return SessionWake.wakeWithReceipt({
          sessionID: mission.id,
          messageID: admission.messageID,
          textPartID: admission.textPartID,
          controlID: admission.controlID,
          prompt: "Open the Mission process-recovery driver occurrence.",
          author: "user",
          agent: "mission",
          surface: "panel",
          userAuthored: true,
          reason: {
            source: "mission.operator",
            missionID,
            requestID: admission.operatorRequest.requestID,
            requestFingerprint: admission.operatorRequest.requestFingerprint,
            openedEventID: admission.closureEventID,
          },
          commitBundle: admission.commitBundle,
          preflightBundle: admission.preflightBundle,
          ownerPreflight: admission.ownerPreflight,
          ownerLifecycle: admission.ownerLifecycle,
        })
      },
    })
  }
  return mission
}

async function run() {
  return Instance.provide({
    directory: projectDirectory,
    fn: async () => {
      const mission = await ensureOpenedMission()
      if (mode === "live-owner") {
        const receipt = await openMissionExecutionWithWake({
          missionID,
          sessionID: mission.id,
          source: "mission.wake",
          requestID: `mission-recovery-driver-live-owner:${workerLabel}`,
          acceptedInput: {
            text: `Hold real streamed Mission turn ${workerLabel} until this backend process exits.`,
            model: null,
            attachments: [],
            configPatch: {},
            context: {},
          },
          wake: (admission) => {
            if (!admission.operatorRequest) throw new Error("Mission operator admission is missing request authority")
            return SessionWake.wakeWithReceipt({
              sessionID: mission.id,
              messageID: admission.messageID,
              textPartID: admission.textPartID,
              controlID: admission.controlID,
              prompt: `Hold real streamed Mission turn ${workerLabel} until this backend process exits.`,
              author: "user",
              agent: "mission",
              surface: "panel",
              userAuthored: true,
              reason: {
                source: "mission.operator",
                missionID,
                requestID: admission.operatorRequest.requestID,
                requestFingerprint: admission.operatorRequest.requestFingerprint,
                openedEventID: admission.closureEventID,
              },
              commitBundle: admission.commitBundle,
              preflightBundle: admission.preflightBundle,
              ownerPreflight: admission.ownerPreflight,
              ownerLifecycle: admission.ownerLifecycle,
            })
          },
        })
        await publishJSONBarrier(path.join(barrierDirectory, "owner-ready.json"), {
          sessionID: mission.id,
          messageID: receipt.messageID,
        })
        await waitFor("owner-exit")
        return { mode, sessionID: mission.id, messageID: receipt.messageID }
      }
      if (mode === "writeahead-blocked") {
        using _hook = MissionProcessRecoveryTestHooks.installAfterWriteAhead(async (input) => {
          await publishJSONBarrier(path.join(barrierDirectory, "writeahead-ready.json"), input)
          await waitFor("writeahead-release")
        })
        const caller = new AbortController()
        const callerAbortDelay = Number.parseInt(callerAbortMilliseconds ?? "0", 10)
        const callerAbort =
          callerAbortDelay > 0
            ? setTimeout(() => caller.abort(new Error("Mission recovery fixture caller aborted")), callerAbortDelay)
            : undefined
        try {
          const deadlineDelay = Number.parseInt(deadlineMilliseconds ?? "0", 10)
          const recovered = await recoverMissionProcessSession(mission.id, {
            signal: caller.signal,
            ...(deadlineDelay > 0 ? { admissionDeadlineAt: Date.now() + deadlineDelay } : {}),
          })
          return { mode, recovered }
        } finally {
          if (callerAbort) clearTimeout(callerAbort)
        }
      }
      if (mode === "observe-owner") {
        // A concurrent lifecycle scan can hold the lease before recovery gets
        // to inspect the prompt owner. Keep one deadline for the whole probe.
        const admissionDeadlineAt = Date.now() + Number(deadlineMilliseconds)
        for (;;) {
          const recovered = await recoverMissionProcessSession(mission.id, { admissionDeadlineAt })
          if (recovered.status !== "owned") return { mode, recovered }
          if (Date.now() >= admissionDeadlineAt) throw new Error("Mission owner observation exceeded its deadline")
          await Bun.sleep(20)
        }
      }
      if (mode === "recovery-run") {
        const deadlineDelay = Number.parseInt(deadlineMilliseconds ?? "0", 10)
        const callerAbortDelay = Number.parseInt(callerAbortMilliseconds ?? "0", 10)
        const caller = new AbortController()
        let callerTimer: ReturnType<typeof setTimeout> | undefined
        const callerTrigger =
          callerAbortDelay > 0
            ? waitFor("caller-abort").then(() => {
                callerTimer = setTimeout(
                  () =>
                    caller.abort(
                      callerAbortKind === "typed"
                        ? new ExecutionCancellationError({
                            source: "session_prompt",
                            sessionID: mission.id,
                            message: "Mission recovery fixture caller aborted",
                            origin: createExecutionCancellationOrigin({
                              actor: "user",
                              source: "session.abort",
                              surface: "api",
                              requestID: "exact-caller-cancellation",
                              reason: "Mission recovery fixture caller aborted",
                              targetSessionID: mission.id,
                            }),
                          })
                        : new Error("Mission recovery fixture caller aborted"),
                    ),
                  callerAbortDelay,
                )
              })
            : undefined
        let recovered
        try {
          const admissionDeadlineAt = deadlineDelay > 0 ? Date.now() + deadlineDelay : undefined
          if (admissionDeadlineAt !== undefined) {
            await publishJSONBarrier(path.join(barrierDirectory, "admission-deadline.json"), { admissionDeadlineAt })
          }
          recovered = await recoverMissionProcessSession(mission.id, {
            signal: caller.signal,
            ...(admissionDeadlineAt !== undefined ? { admissionDeadlineAt } : {}),
          })
          if (recovered.status !== "woken") {
            console.log(JSON.stringify({ mode, recovered }))
            throw new Error(`Mission recovery settled before the expected stream: ${recovered.status}`)
          }
        } finally {
          if (callerTimer) clearTimeout(callerTimer)
        }
        await callerTrigger
        await publishJSONBarrier(path.join(barrierDirectory, "recovery-ready.json"), recovered)
        await waitFor("recovery-exit")
        await SessionPromptState.release(mission.id, mission.directory)
        return { mode, recovered }
      }
      if (mode === "close-route") {
        const app = new Hono().route("/mission", MissionRoutes())
        app.onError(serverErrorResponse)
        const response = await app.fetch(
          new Request(`http://opencorvus.test/mission/${missionID}/abort`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-opencorvus-request-id": "close-after-recovery-writeahead-owner-death",
            },
            body: JSON.stringify({
              surface: "api",
              reason: "Close takes over the dead recovery write-ahead owner",
            }),
          }),
        )
        return {
          mode,
          status: response.status,
          body: await response.json(),
          closure: currentMissionExecutionClosure(mission.id),
        }
      }
      if (mode === "delete-route-blocked") {
        const app = new Hono().route("/mission", MissionRoutes())
        app.onError(serverErrorResponse)
        const abort = await app.fetch(
          new Request(`http://opencorvus.test/mission/${missionID}/abort`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              surface: "api",
              reason: "Close before accepting the cross-process delete request",
            }),
          }),
        )
        if (abort.status !== 200) throw new Error(`Mission abort failed before delete: ${await abort.text()}`)
        using _deleteIntent = MissionRetentionTestHooks.installAfterDeleteIntentCommitted(async (intent) => {
          await publishJSONBarrier(path.join(barrierDirectory, "delete-intent-ready.json"), intent)
          await waitFor("delete-intent-release")
        })
        const response = await PersistedProjectContext.provide({
          directory: projectDirectory,
          fn: () =>
            app.fetch(
              new Request(`http://opencorvus.test/mission/${missionID}`, {
                method: "DELETE",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  surface: "api",
                  reason: "Accept delete before the route owner is killed",
                }),
              }),
            ),
        })
        return { mode, status: response.status, body: await response.json() }
      }
      if (mode === "host-driver") {
        const result = await recoverStartedTaskExecutions({ scopeProjectWorktree: projectDirectory })
        await publishJSONBarrier(path.join(barrierDirectory, "driver-ready.json"), { sessionID: mission.id, result })
        await waitFor("driver-exit")
        await SessionPromptState.release(mission.id, mission.directory)
        return { mode, sessionID: mission.id, result }
      }
      throw new Error(`Unknown Mission recovery driver mode: ${mode}`)
    },
  })
}

try {
  const result = await run()
  await Instance.disposeAll()
  console.log(JSON.stringify(result))
  Database.close()
} catch (error) {
  console.error(error instanceof Error ? error.stack : String(error))
  process.exit(1)
}
