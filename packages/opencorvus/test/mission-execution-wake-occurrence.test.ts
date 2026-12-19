import { afterAll, describe, expect, spyOn, test } from "bun:test"
import { fn } from "@opencorvus-ai/util/fn"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import {
  closeMissionExecutionOperation,
  currentMissionExecutionClosure,
  missionOperatorWakeReason,
  type MissionOperatorWakeAdmission,
  MissionExecutionClosureTestHooks,
  MissionExecutionWakeClosedError,
  MissionExecutionWakeInputConflictError,
  openMissionExecutionWithWake,
} from "@/mission/execution-closure"
import { ensureMissionSession } from "@/mission/session"
import { Instance } from "@/project/instance"
import { provideInitializedProjectExecution } from "@/project/independent-project-owner"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Session } from "@/session"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionWake } from "@/session/wake"
import { serverErrorResponse } from "@/server/error-handler"
import { MissionRoutes } from "@/server/routes/mission"
import { Database, and, eq } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { Hono } from "hono"
import { Provider } from "@/provider/provider"

afterAll(resetMemoryDatabase)

describe("Mission operator wake occurrence", () => {
  test("commits an explicit model overlay with its accepted Message bundle", async () => {
    await using project = await memoryProject()
    const providerID = "mission-atomic-config"
    await Instance.provide({
      directory: project.path,
      fn: () =>
        Config.updateProjectPatch({
          model: `${providerID}/base-model`,
          provider: {
            [providerID]: {
              name: "Mission atomic config test provider",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:1/v1",
              models: Object.fromEntries(
                ["base-model", "accepted-model"].map((modelID) => [
                  modelID,
                  {
                    name: modelID,
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 32_000, output: 4_096 },
                  },
                ]),
              ),
            },
          },
        }),
    })
    await provideInitializedProjectExecution({
      directory: project.path,
      fn: async () => {
        const mission = await ensureMissionSession({
          missionID: "operator-atomic-config",
          defaultCwd: project.path,
          productPillar: "work",
          heldExpertSquadIDs: ["base"],
        })
        let overlayBeforeBundle: unknown
        using _beforeBundle = MissionExecutionClosureTestHooks.installBeforeOperatorWakeBundleCommit(async () => {
          overlayBeforeBundle = (await Session.get(mission.id)).metadata?.configOverlay
        })
        let committed = false
        let activated: string | undefined
        const get = Session.get
        using observation = spyOn(Session, "get").mockImplementation(fn(get.schema, async id => {
          if (committed && !activated && id === mission.id) throw new Error("Session read interrupted before wake")
          return get.force(id)
        }))
        using _loop = SessionWake.TestHooks.installWakeLoopExecutor(async ({ messageID }) => {
          activated = messageID
        })
        const model = `${providerID}/accepted-model`
        const receipt = await openMissionExecutionWithWake({
          missionID: mission.missionID,
          sessionID: mission.id,
          source: "mission.wake",
          requestID: "operator-atomic-config-request",
          acceptedInput: {
            text: "Commit this Message and explicit model together.",
            model,
            attachments: [],
            configPatch: { model },
            context: { surface: "test.atomic-config" },
          },
          wake: (admission) =>
            SessionWake.wakeWithReceipt({
              sessionID: mission.id,
              messageID: admission.messageID,
              textPartID: admission.textPartID,
              controlID: admission.controlID,
              prompt: "Commit this Message and explicit model together.",
              author: "user",
              agent: "mission",
              model: Provider.parseModel(model),
              reason: missionOperatorWakeReason(admission, mission.missionID),
              commitBundle: (info, parts) => {
                admission.commitBundle(info, parts)
                committed = true
              },
              preflightBundle: admission.preflightBundle,
              ownerPreflight: admission.ownerPreflight,
              ownerLifecycle: admission.ownerLifecycle,
            }),
        })
        expect(await receipt.completion).toMatchObject({ ok: true })
        expect(activated).toBe(receipt.messageID)
        const persisted = (await Session.messages({ sessionID: mission.id })).find(
          (entry) => entry.info.id === receipt.messageID,
        )
        expect({
          overlayBeforeBundle,
          overlayAfterBundle: (await Session.get(mission.id)).metadata?.configOverlay,
          messageModel: persisted?.info.role === "user" ? persisted.info.model : undefined,
        }).toEqual({
          overlayBeforeBundle: undefined,
          overlayAfterBundle: { model },
          messageModel: { providerID, modelID: "accepted-model" },
        })
      },
    })
  }, 60_000)

  test("persists one opened boundary and deterministic real Messages for exact operator requests", async () => {
    await using project = await memoryProject()
    const model = { providerID: "mission-wake-test", modelID: "wake-model" }
    await Instance.provide({
      directory: project.path,
      fn: () =>
        Config.updateProjectPatch({
          model: `${model.providerID}/${model.modelID}`,
          provider: {
            [model.providerID]: {
              name: "Mission wake occurrence test provider",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:1/v1",
              models: {
                [model.modelID]: {
                  name: "Mission wake occurrence model",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 32_000, output: 4_096 },
                },
              },
            },
          },
        }),
    })
    await provideInitializedProjectExecution({
      directory: project.path,
      fn: async () => {
        const mission = await ensureMissionSession({
          missionID: "operator-wake-occurrence",
          defaultCwd: project.path,
          productPillar: "work",
          heldExpertSquadIDs: ["base"],
        })
        const activated: string[] = []
        const admissions: MissionOperatorWakeAdmission[] = []
        using _loop = SessionWake.TestHooks.installWakeLoopExecutor(async ({ messageID }) => {
          activated.push(messageID)
        })
        const wake = (requestID: string, prompt: string, duringPreparation?: () => Promise<unknown>) =>
          openMissionExecutionWithWake({
            missionID: mission.missionID,
            sessionID: mission.id,
            source: "mission.wake",
            requestID,
            acceptedInput: async () => {
              await duringPreparation?.()
              return {
                text: prompt,
                model: null,
                attachments: [],
                configPatch: {},
                context: { surface: "test.operator-wake" },
              }
            },
            wake: (admission) => {
              admissions.push(admission)
              return SessionWake.wakeWithReceipt({
                sessionID: mission.id,
                messageID: admission.messageID,
                textPartID: admission.textPartID,
                controlID: admission.controlID,
                prompt,
                author: "user",
                agent: "mission",
                surface: "panel",
                userAuthored: true,
                reason: missionOperatorWakeReason(admission, mission.missionID),
                commitBundle: admission.commitBundle,
                preflightBundle: admission.preflightBundle,
                ownerPreflight: admission.ownerPreflight,
                ownerLifecycle: admission.ownerLifecycle,
              })
            },
          })

        const first = await wake("operator-request-1", "First exact operator request")
        const replay = await wake("operator-request-1", "First exact operator request")
        let drift: ReturnType<InstanceType<typeof MissionExecutionWakeInputConflictError>["toObject"]> | undefined
        try {
          await wake("operator-request-1", "Changed text under the same request identity")
        } catch (error) {
          if (!MissionExecutionWakeInputConflictError.isInstance(error)) throw error
          drift = error.toObject()
        }
        const second = await wake("operator-request-2", "Second request in the same opened occurrence")
        const closure = currentMissionExecutionClosure(mission.id)
        const openedEvents = Database.use((db) =>
          db
            .select({ id: ProtocolEventTable.id })
            .from(ProtocolEventTable)
            .where(
              and(
                eq(ProtocolEventTable.aggregate_type, "session"),
                eq(ProtocolEventTable.aggregate_id, mission.id),
                eq(ProtocolEventTable.type, "mission.execution.opened"),
              ),
            )
            .all(),
        )
        const userMessages = (await Session.messages({ sessionID: mission.id })).flatMap(({ info }) =>
          info.role === "user" ? [{ id: info.id, reason: info.extra?.wake_reason }] : [])

        expect({
          closure,
          openedEvents,
          firstMessageID: first.messageID,
          replayMessageID: replay.messageID,
          secondMessageID: second.messageID,
          persistedMessages: userMessages,
          activated,
          drift,
        }).toEqual({
          closure: expect.objectContaining({
            state: "opened",
            missionID: mission.missionID,
            eventID: openedEvents[0]!.id,
          }),
          openedEvents: [{ id: openedEvents[0]!.id }],
          firstMessageID: first.messageID,
          replayMessageID: first.messageID,
          secondMessageID: second.messageID,
          persistedMessages: [
            {
              id: first.messageID,
              reason: expect.objectContaining({ source: "mission.operator", missionID: mission.missionID }),
            },
            {
              id: second.messageID,
              reason: expect.objectContaining({ source: "mission.operator", missionID: mission.missionID }),
            },
          ],
          activated: [first.messageID, first.messageID, second.messageID],
          drift: expect.objectContaining({
            name: "MissionExecutionWakeInputConflictError",
            data: expect.objectContaining({
              requestID: "operator-request-1",
              acceptedFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
              receivedFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
              closureEventID: openedEvents[0]!.id,
            }),
          }),
        })

        const stopDuringPreparation = () => closeMissionExecutionOperation({
          missionID: mission.missionID,
          sessionID: mission.id,
          source: "mission.abort",
          requestID: "close-first-operator-occurrence",
          provenance: {
            kind: "request",
            surface: "api",
            reason: "Close the first operator occurrence before explicit reopen",
          },
          signal: AbortSignal.timeout(20_000),
        })
        await expect(wake("operator-preparing", "Submitted before Stop", stopDuringPreparation))
          .rejects.toBeInstanceOf(MissionExecutionWakeClosedError)
        const closed = currentMissionExecutionClosure(mission.id)!
        expect((await Session.messages({ sessionID: mission.id })).filter(({ info }) => info.role === "user")
          .map(({ info }) => info.id)).toEqual([first.messageID, second.messageID])
        const other = await Session.create({ kind: "assistant", title: "Independent prompt" })
        const closedWake = admissions[0]!
        await SessionPromptState.withPromptOwnerCapture(mission.id, () => {}, async () => {
          try {
            const owner = SessionPromptState.start(other.id, project.path)
            expect(owner).toBeInstanceOf(AbortSignal)
            expect(SessionPromptState.promptOwner(other.id)).toBe(owner)
            expect(() => SessionPromptState.start(mission.id, project.path)).toThrow(MissionExecutionWakeClosedError)
          } finally {
            await SessionPromptState.release(other.id, project.path)
          }
        }, closedWake.ownerPreflight, closedWake.ownerLifecycle)
        const reopened = await wake("operator-request-3", "Open the next explicit operator occurrence")
        let oldRequestTerminal: ReturnType<InstanceType<typeof MissionExecutionWakeClosedError>["toObject"]> | undefined
        try {
          await wake("operator-request-1", "First exact operator request")
        } catch (error) {
          if (!MissionExecutionWakeClosedError.isInstance(error)) throw error
          oldRequestTerminal = error.toObject()
        }
        const reopenedClosure = currentMissionExecutionClosure(mission.id)
        const allOpenedEvents = Database.use((db) =>
          db
            .select({ id: ProtocolEventTable.id })
            .from(ProtocolEventTable)
            .where(
              and(
                eq(ProtocolEventTable.aggregate_type, "session"),
                eq(ProtocolEventTable.aggregate_id, mission.id),
                eq(ProtocolEventTable.type, "mission.execution.opened"),
              ),
            )
            .all(),
        )
        expect({
          closed,
          reopenedMessageID: reopened.messageID,
          reopenedClosure,
          allOpenedEvents,
          oldRequestTerminal,
        }).toMatchObject({
          closed: { state: "closed" },
          reopenedMessageID: expect.any(String),
          reopenedClosure: { state: "opened", eventID: allOpenedEvents[1]!.id },
          allOpenedEvents: [{ id: openedEvents[0]!.id }, { id: allOpenedEvents[1]!.id }],
          oldRequestTerminal: {
            name: "MissionExecutionWakeClosedError",
            data: {
              state: "closed",
              operationID: closed.operationID,
              closureEventID: closed.eventID,
            },
          },
        })

        // Replay through the production wake loop while the reopened Mission
        // already has a local owner. Only its own input can attach to it.
        _loop[Symbol.dispose]()
        const current = admissions.find(entry => entry.messageID === reopened.messageID)!
        const owner = SessionPromptState.withPromptOwnerCapture(
          mission.id, () => {}, () => SessionPromptState.start(mission.id, project.path),
          current.ownerPreflight, current.ownerLifecycle,
        )
        if (!owner) throw new Error("Expected the reopened Mission to own its prompt")
        const restore = (entry: MissionOperatorWakeAdmission) => SessionWake.resumePersistedWakeWithReceipt({
          directory: project.path, sessionID: mission.id, messageID: entry.messageID,
          ownerPreflight: entry.ownerPreflight, ownerLifecycle: entry.ownerLifecycle,
        })
        const stale = restore(closedWake)
        const valid = restore(current)
        const [whileReopened, accepted] = await Promise.allSettled([stale.activation, valid.activation])
        try {
          expect(SessionPromptState.attachedReplyTargets(mission.id, project.path)).toEqual([reopened.messageID])
          expect(accepted).toEqual({ status: "fulfilled", value: { owner } })
        } finally {
          await SessionPromptState.release(mission.id, project.path)
          await Promise.all([stale.completion, valid.completion])
        }
        const later = await closeMissionExecutionOperation({
          missionID: mission.missionID,
          sessionID: mission.id,
          source: "mission.abort",
          requestID: "close-second-operator-occurrence",
          provenance: { kind: "request", surface: "api", reason: "Stop the second operator occurrence" },
          signal: AbortSignal.timeout(20_000),
        })
        const retries = [restore(closedWake), restore(current)]
        const attempts = [whileReopened, ...(await Promise.allSettled(retries.map(wake => wake.activation)))]
        const completions = await Promise.all([stale, ...retries].map(wake => wake.completion))
        const failures = attempts.map(attempt => {
          if (attempt.status !== "rejected" || !(attempt.reason instanceof MissionExecutionWakeClosedError)) {
            throw new Error("Expected a typed Mission closure receipt")
          }
          return attempt.reason
        })
        expect(failures.map(error => error.data)).toMatchObject([closed, closed, later].map(terminal => ({
          missionID: mission.missionID, sessionID: mission.id, state: "closed",
          operationID: terminal.operationID, closureEventID: terminal.eventID,
        })))
        expect(completions).toEqual(failures.map(error => ({ ok: false, error: error.message })))
      },
    })
  }, 60_000)

  test("returns the typed closure outcome when close wins after Message commit and before Prompt ownership", async () => {
    await using project = await memoryProject()
    const model = { providerID: "mission-wake-race", modelID: "wake-model" }
    await Instance.provide({
      directory: project.path,
      fn: () =>
        Config.updateProjectPatch({
          model: `${model.providerID}/${model.modelID}`,
          provider: {
            [model.providerID]: {
              name: "Mission wake close-race provider",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:1/v1",
              models: {
                [model.modelID]: {
                  name: "Mission wake close-race model",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 32_000, output: 4_096 },
                },
              },
            },
          },
        }),
    })
    await Auth.set(model.providerID, { type: "api", key: "mission-wake-race-key" })
    await provideInitializedProjectExecution({
      directory: project.path,
      fn: async () => {
        const mission = await ensureMissionSession({
          missionID: "message-before-owner-close-race",
          defaultCwd: project.path,
          productPillar: "work",
          heldExpertSquadIDs: ["base"],
        })
        let entered!: () => void
        const beforeOwner = new Promise<void>((resolve) => {
          entered = resolve
        })
        let release!: () => void
        const released = new Promise<void>((resolve) => {
          release = resolve
        })
        using _barrier = SessionWake.TestHooks.installBeforeWakeLoopActivation(async () => {
          entered()
          await released
        })
        const app = new Hono().route("/mission", MissionRoutes())
        app.onError(serverErrorResponse)
        const responsePromise = app.fetch(
          new Request("http://opencorvus.test/mission/wake", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-opencorvus-request-id": "message-before-owner-request",
            },
            body: JSON.stringify({
              missionID: mission.missionID,
              productPillar: "work",
              text: "Persist this exact operator Message before Prompt ownership.",
            }),
          }),
        )
        await beforeOwner
        const message = (await Session.messages({ sessionID: mission.id })).find((entry) => entry.info.role === "user")
        const closed = await closeMissionExecutionOperation({
          missionID: mission.missionID,
          sessionID: mission.id,
          source: "mission.abort",
          requestID: "close-after-message-before-owner",
          provenance: {
            kind: "request",
            surface: "api",
            reason: "Close after the real Message commit and before Prompt ownership",
          },
          signal: AbortSignal.timeout(20_000),
        })
        release()
        const response = await responsePromise

        expect({
          response: { status: response.status, body: await response.json() },
          closure: currentMissionExecutionClosure(mission.id),
          closed,
          message: message?.info.role === "user" && {
            id: message.info.id,
            reason: message.info.extra?.wake_reason,
          },
        }).toMatchObject({
          response: {
            status: 409,
            body: {
              name: "MissionExecutionWakeClosedError",
              data: {
                missionID: mission.missionID,
                sessionID: mission.id,
                state: "closed",
                closureEventID: closed.eventID,
              },
            },
          },
          closure: { state: "closed", eventID: closed.eventID },
          closed: { state: "closed" },
          message: {
            id: expect.any(String),
            reason: expect.objectContaining({ source: "mission.operator", missionID: mission.missionID }),
          },
        })
      },
    })
  }, 60_000)
})
