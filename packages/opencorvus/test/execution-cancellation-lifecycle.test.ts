import { registerFixtureModel } from "./fixture/controlled-streaming-provider"
import { afterEach, expect, mock, spyOn, test } from "bun:test"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { requireTask } from "@/engine/store"
import { latestTaskIngressFrontierInTransaction } from "@/engine/task-stop-fence"
import {
  TestHooks as TaskControlTestHooks,
  waitForIngressDeliveryHooksForTest,
} from "@/engine/task-root-ingress-delivery"
import { Identifier } from "@/id/id"
import { Orchestrator } from "@/orchestrator/agent"
import {
  ensureTaskMessageProtocolBridge,
  awaitTaskMessageProtocolBridgeIdle,
} from "@/orchestrator/protocol/message-bridge"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Provider } from "@/provider/provider"
import { Session } from "@/session"
import { SessionLoop } from "@/session/loop"
import { SessionPrompt } from "@/session/prompt"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionRuntimeContractStore } from "@/session/runtime-contract"
import { ExecutionCancellationError, createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { SessionStatus } from "@/session/status"
import { Database } from "@/storage/db"
import { EngineService } from "@/task-api"
import { DelegateAgentTool } from "@/tool/delegate-agent"
import { Tool } from "@/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  mock.restore()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const model = {
  id: "cancellation-lifecycle",
  providerID: "test",
  name: "Cancellation lifecycle contract",
  limit: { context: 1_000_000, input: 900_000, output: 4_096 },
  cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
  capabilities: {
    toolcall: true,
    attachment: false,
    reasoning: false,
    temperature: true,
    interleaved: false,
    input: { text: true, image: false, audio: false, video: false, pdf: false },
    output: { text: true, image: false, audio: false, video: false, pdf: false },
  },
  api: { id: "cancellation-lifecycle", url: "https://cancellation.test.invalid", npm: "@ai-sdk/anthropic" },
  options: {},
  headers: {},
  status: "active",
  release_date: "2026-10-15",
} as Provider.Model

function lifecycle(sessionID: string, inputMessageID: string) {
  return ProtocolStore.latestSessionOccurrenceEvent(sessionID, "agent.execution.lifecycle", inputMessageID)?.payload
}

async function inputOccurrence(sessionID: string, agent: string) {
  const input = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID,
    role: "user",
    author: "user",
    agent,
    time: { created: Date.now() },
    model: { providerID: model.providerID, modelID: model.id },
  })
  SessionStatus.beginExecutionOccurrence(sessionID, input.id)
  await SessionStatus.set(sessionID, { type: "streaming" })
  return input.id
}

for (const source of ["user", "mission", "provider", "standby", "before-step"] as const) {
  test(`Orchestrator records the exact ${source} disposition while its wake signal remains active`, async () => {
    await using project = await memoryProject(`orchestrator-disposition-${source}`)
    await registerFixtureModel(project.path, { providerID: model.providerID, modelID: model.id })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        ensureTaskMessageProtocolBridge()
        let standbyOwner: AbortSignal | undefined
        let standbyReceipt: SessionPromptState.CancellationReceipt | undefined
        using runner = TaskControlTestHooks.replaceTaskIngressRunner({
          runner: async (input) => {
            if (!input.signal) throw new Error("Expected the Task ingress owner signal")
            input.signal.throwIfAborted()
            try {
              return {
                finalMessageID: await Orchestrator.processTask(
                  input.taskID,
                  input.event,
                  input.signal,
                  input.wakeID,
                  input.activationID,
                  input.predecessorID,
                ),
              }
            } finally {
              if (standbyOwner) SessionPromptState.clearCancellationReceipt(sessionID, standbyOwner)
            }
          },
        })
        spyOn(Provider, "getModel").mockResolvedValue(model)
        let sessionID = "",
          inputID = "",
          taskID = ""
        const reason = source === "provider" ? "Actual provider failure contract" : `Original ${source} cancellation`
        spyOn(SessionPrompt, "loop").mockImplementation(async (input) => {
          sessionID = input.sessionID
          inputID = input.reply_to_message_id!
          const contract = SessionPrompt.getSessionRuntimeContract(sessionID)
          taskID = contract!.identity.taskID!
          if (source === "standby" || source === "before-step") {
            standbyOwner = SessionPromptState.start(sessionID, project.path)
            if (!standbyOwner) throw new Error("Expected the actual standby Prompt owner")
            SessionPrompt.capturePromptOwner(sessionID, project.path)
            if (source === "standby") SessionRuntimeContractStore.consumeWake(sessionID)
          }
          if (standbyOwner) SessionPromptState.beginExecutionOccurrence(sessionID, inputID, standbyOwner)
          else SessionStatus.beginExecutionOccurrence(sessionID, inputID)
          const statusOptions = { taskID, promptGenerationOwner: standbyOwner }
          await SessionStatus.set(sessionID, { type: "streaming" }, statusOptions)
          if (source === "standby") {
            await SessionPromptState.enterStandby(sessionID, standbyOwner!)
            SessionRuntimeContractStore.settleConsumedWake(sessionID)
          }
          if (source === "provider") throw new Error(reason)
          const origin = {
            actor: source === "mission" ? "mission" : "user",
            source: source === "mission" ? "mission.abort" : "task.stop",
            surface: "runtime",
            reason,
            taskID,
            requestID: `${taskID}:original-cancel`,
            ...(source === "mission" ? { missionID: "mission-lifecycle-contract" } : {}),
          } as const
          const requested = Database.immediateTransaction((db) => {
            const frontier = latestTaskIngressFrontierInTransaction(db, taskID)
            return EngineProtocol.emitInTransaction(
              Event.TaskStopRequested,
              {
                taskID,
                actor: origin.actor,
                surface: origin.surface,
                reason,
                summary: reason,
                stopped_through_epoch: frontier.epoch,
                stopped_through_sequence: frontier.sequence,
                ...(origin.missionID ? { missionID: origin.missionID } : {}),
              },
              { source: origin.source, correlationID: origin.requestID },
            )
          })
          const cancellation = new ExecutionCancellationError({
            source: "session_prompt",
            sessionID,
            message: reason,
            origin: createExecutionCancellationOrigin({ ...origin, causationEventID: requested.id }),
          })
          if (source === "standby" || source === "before-step") {
            const receipt = SessionPromptState.cancel(sessionID, project.path, {
              origin: cancellation.origin,
              settlementRequired: true,
            })
            if (!receipt) throw new Error("Expected the actual settled-input cancellation receipt")
            standbyReceipt = receipt
            await SessionPromptState.finish(sessionID, receipt.owner, project.path, receipt.error)
            throw receipt.error
          }
          throw cancellation
        })
        const peer = await Session.create({ kind: "assistant", title: "Independent active peer" })
        const peerInput = await inputOccurrence(peer.id, "work")
        await EngineService.createTask(
          {
            requestID: `disposition-${Identifier.ascending("artifact")}`,
            title: `Orchestrator ${source} disposition`,
            request: "Verify the original execution disposition",
            productPillar: "work",
            model: `${model.providerID}/${model.id}`,
            promptProfile: "base",
          },
          { actor: "user" },
        )
        await waitForIngressDeliveryHooksForTest()
        await awaitTaskMessageProtocolBridgeIdle()
        if (source === "standby" || source === "before-step") {
          expect(standbyReceipt?.owner).toBe(standbyOwner)
          expect(standbyReceipt?.outcome).toBe("succeeded")
        }
        expect(lifecycle(sessionID, inputID)).toMatchObject({
          inputMessageID: inputID,
          status:
            source === "standby"
              ? { type: "idle" }
              : {
                  type: "terminal",
                  reason: source === "provider" ? "error" : "aborted",
                  error: source === "provider" ? `Error: ${reason}` : reason,
                },
        })
        expect(lifecycle(peer.id, peerInput)).toMatchObject({
          inputMessageID: peerInput,
          status: { type: "streaming" },
        })
        if (source === "provider") expect(requireTask(taskID).activity_status).toBe("inactive")
      },
    })
  }, 60_000)
}

for (const source of ["user", "mission", "provider"] as const) {
  test(`standalone delegation preserves the exact ${source} rejection and publishes its disposition`, async () => {
    await using project = await memoryProject(`delegate-disposition-${source}`)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        ensureTaskMessageProtocolBridge()
        const parent = await Session.create({ kind: "assistant", title: "Independent parent" })
        const parentInput = await inputOccurrence(parent.id, "work")
        const parentAbort = new AbortController()
        const reason = `Original ${source} rejection`
        const failure =
          source === "provider"
            ? new Error(reason)
            : new ExecutionCancellationError({
                source: "session_prompt",
                message: reason,
                origin: createExecutionCancellationOrigin({
                  actor: source,
                  source: source === "user" ? "session.abort" : "mission.abort",
                  surface: "runtime",
                  reason,
                }),
              })
        // Keep real Prompt admission, including its durable occurrence and commit notification.
        const loop = spyOn(SessionLoop, "loop").mockRejectedValue(failure)
        const tool = await DelegateAgentTool.init()
        const actual = await tool
          .execute(
            { instruction: "Verify one original rejection" },
            {
              sessionID: parent.id,
              messageID: parentInput,
              callID: "call_disposition",
              agent: "work",
              abort: parentAbort.signal,
              extra: { model },
              messages: [],
              executionAuthority: await resolveSessionExecutionAuthority({
                sessionID: parent.id,
                projectID: Instance.project.id,
                expected: { kind: "conversation" },
              }),
              executionSurface: Tool.executionSurface(["delegate_agent"], []),
              metadata() {},
            },
          )
          .then(
            () => {
              throw new Error("Expected the original rejection")
            },
            (error) => error,
          )
        await awaitTaskMessageProtocolBridgeIdle()
        expect(actual).toBe(failure)
        const { sessionID: childID, reply_to_message_id: inputID } = loop.mock.calls[0]![0]
        if (!inputID) throw new Error("Expected the admitted child input")
        expect(lifecycle(parent.id, parentInput)).toMatchObject({ status: { type: "streaming" } })
        expect(lifecycle(childID, inputID)).toMatchObject({
          inputMessageID: inputID,
          status: { type: "terminal", reason: source === "provider" ? "error" : "aborted", error: reason },
        })
      },
    })
  }, 30_000)
}
