import { ProviderPacket } from "./fixture/provider-packet"
import { SessionLoop } from "@/session/loop"
import { afterEach, expect, spyOn, test } from "bun:test"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { projectTaskRootIngress } from "@/engine/task-root-fact-store"
import { taskRootIngressDispositionInTransaction } from "@/engine/task-root-ingress-disposition"
import { TestHooks as Ingress, readTaskRootIngressEvidence, waitForIngressDeliveryHooksForTest } from "@/engine/task-root-ingress-delivery"
import * as Projection from "@/engine/task-package-projection"
import { Orchestrator, currentOrchestratorControlMessage } from "@/orchestrator/agent"
import { Instance } from "@/project/instance"
import { MCP } from "@/mcp"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageTable } from "@/session/session.sql"
import { SessionRuntimeContractBusyError, SessionRuntimeContractStore } from "@/session/runtime-contract"
import { Database, eq } from "@/storage/db"
import { EngineService } from "@/task-api"
import { controlledMemoryReply, controlledProviderRequestKind } from "./fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("operator inputs move to their exact runtime reply, and a newer model selection applies to the next Turn", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const heldPrompt = Promise.withResolvers<void>()
      const releasePrompt = Promise.withResolvers<void>()
      const heldScope = Promise.withResolvers<void>()
      const releaseScope = Promise.withResolvers<void>()
      const modelRequests: Array<{ input: string; model: string; stream: boolean }> = []
      // Explicit streamed protocol input with the production Task and Session writers.
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const body = ProviderPacket.parse(await request.json())
          const messages = body.messages
          const isMemory = controlledProviderRequestKind(messages) === "memory"
          const userHistory = JSON.stringify(messages.filter((message) => message.role === "user"))
          const input = userHistory.includes("Review the separate scope edit.") ? "scope"
            : userHistory.includes("Use the revised delivery date.") ? "date"
            : userHistory.includes("Use the current budget of 1200.") ? "budget" : undefined
          const firstBudget = !isMemory && input === "budget" && modelRequests.every((request) => request.input !== "budget")
          const firstScope = !isMemory && input === "scope" && modelRequests.every((request) => request.input !== "scope")
          if (!isMemory && input) modelRequests.push({ input, model: body.model, stream: body.stream })
          if (firstBudget) {
            heldPrompt.resolve()
            await releasePrompt.promise
          }
          if (firstScope) {
            heldScope.resolve()
            await releaseScope.promise
          }
          const text = isMemory ? controlledMemoryReply(messages) : "Local input delivered."
          const chunks = [{ role: "assistant" }, { content: text }].map(
            (delta) => ({
              id: "local-input-runtime",
              object: "chat.completion.chunk",
              created: 1,
              model: body.model,
              choices: [{ index: 0, delta, finish_reason: null }],
            }),
          )
          const finish = {
            id: "local-input-runtime",
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          }
          return new Response(
            [...chunks, finish].map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n",
            { headers: { "content-type": "text/event-stream" } },
          )
        },
      })
      try {
        await Config.updateProjectPatch({
          model: "input-runtime/fixture",
          small_model: "input-runtime/fixture",
          permission_mode: "full_access",
          provider: {
            "input-runtime": {
              name: "Local input runtime",
              npm: "@ai-sdk/openai-compatible",
              api: `http://127.0.0.1:${server.port}/v1`,
              models: {
                fixture: {
                  name: "Local fixture",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 1_000_000, output: 4096 },
                },
                "next-fixture": {
                  name: "Next local fixture",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 1_000_000, output: 4096 },
                },
              },
            },
          },
        })
        let repeatIngress!: () => ReturnType<typeof Orchestrator.processTask>
        using runner = Ingress.replaceTaskIngressRunner({
          runner: async (input) => {
            const invoke = (signal?: AbortSignal) => Orchestrator.processTask(
              input.taskID, input.event, signal, input.wakeID, input.activationID, input.predecessorID,
            )
            repeatIngress = () => invoke(new AbortController().signal)
            return { finalMessageID: await invoke(input.signal) }
          },
        })
        async function settleInputs() {
          for (let pass = 0; pass < 3; pass++) await waitForIngressDeliveryHooksForTest()
          await Database.awaitEffectIdle(30_000)
        }
        const taskID = await EngineService.createTask(
          {
            requestID: "root-input-runtime",
            title: "Exact input runtime",
            request: "Return the current local status.",
            productPillar: "work",
            model: "input-runtime/fixture",
            promptProfile: "base",
          },
          { actor: "user" },
        )
        await settleInputs()
        const task = await EngineService.getTask(taskID)
        if (!task.sessionID) throw new Error("Expected a root task session")
        const entered = Promise.withResolvers<void>(),
          release = Promise.withResolvers<void>()
        const original = Projection.resolvePinnedTaskSchedulerTurnProjection
        using preparation = spyOn(Projection, "resolvePinnedTaskSchedulerTurnProjection").mockImplementationOnce(
          async (input) => {
            entered.resolve()
            await release.promise
            return original(input)
          },
        )
        const moved: Array<{ messageID: string; runtimeInput: string | undefined; taskID: string | undefined }> = []
        const unsubscribe = Bus.subscribe(Message.Event.Moved, (event) => {
          const contract = SessionRuntimeContractStore.get(event.properties.info.sessionID)
          moved.push({
            messageID: event.properties.info.id,
            runtimeInput: contract && "inputMessageID" in contract.identity ? contract.identity.inputMessageID : undefined,
            taskID: contract?.identity.taskID,
          })
        })
        let prior!: NonNullable<ReturnType<typeof SessionRuntimeContractStore.get>>
        let accepted: Awaited<ReturnType<typeof EngineService.handleTaskMessage>> | undefined
        let next: Awaited<ReturnType<typeof EngineService.handleTaskMessage>> | undefined
        try {
          accepted = await EngineService.handleTaskMessage(taskID, {
            text: "Use the current budget of 1200.",
            source: "api",
          })
          await entered.promise
          const competing = repeatIngress().catch((error: unknown) => error)
          const firstOutcome = await Promise.race([
            competing,
            heldPrompt.promise.then(() => modelRequests.at(-1)),
          ])
          const source = Database.use((db) =>
            db.select().from(MessageTable).where(eq(MessageTable.id, accepted!.user_message.info.id)).get(),
          )!
          expect({
            firstOutcome,
            sessionID: source.session_id,
            body: accepted.user_message.parts[0]?.type === "text" ? accepted.user_message.parts[0].text : undefined,
          }).toEqual({
            firstOutcome: expect.any(SessionRuntimeContractBusyError),
            sessionID: task.sessionID,
            body: "Use the current budget of 1200.",
          })
          release.resolve()
          await heldPrompt.promise
          const activeSessionID = Database.use((db) =>
            db.select({ sessionID: MessageTable.session_id }).from(MessageTable)
              .where(eq(MessageTable.id, accepted!.user_message.info.id)).get(),
          )!.sessionID
          const active = SessionRuntimeContractStore.get(activeSessionID)!
          expect(SessionLoop.validateSessionRuntimeContractForContinuation({
            sessionID: activeSessionID, expectedTaskID: taskID, requireRuntimeContract: true,
          })).toBe(active)
          prior = active
          expect(() => SessionRuntimeContractStore.set(activeSessionID, active)).toThrow(SessionRuntimeContractBusyError)
          // The installed Turn still owns its model even if the persisted selection becomes unavailable.
          await Session.mergeConfigOverlay({ sessionID: task.sessionID!, patch: { model: "input-runtime/withdrawn" } })
          await expect(repeatIngress()).rejects.toBeInstanceOf(SessionRuntimeContractBusyError)
          if (active.identity.identityKind !== "projected-scheduler") throw new Error("Expected scheduler ownership")
          expect(projectTaskRootIngress(accepted.ingress_id!, Date.now(), readTaskRootIngressEvidence)).toMatchObject({
            state: "leased", activationID: active.identity.taskIngressActivationID,
          })
          expect(SessionRuntimeContractStore.get(activeSessionID)).toBe(active)
          expect(SessionRuntimeContractStore.hasPendingWake(activeSessionID)).toBe(true)
          expect(active.resources.mcp.catalogSnapshot()).toMatchObject({ owner_id: active.resources.mcp.id })
          const perAgentModel = await Session.prepareConfigOverlayMergeInProject({
            sessionID: task.sessionID!,
            projectID: Instance.project.id,
            patch: { agent: { orchestrator: { model: "input-runtime/fixture", temperature: 0.3 } } },
          })
          const switching = EngineService.handleTaskMessage(taskID, {
            text: "Use the revised delivery date.",
            source: "api",
            requestID: "next-root-input-model",
            model: "input-runtime/next-fixture",
          })
          // A role edit lands after the initial lineage read, before the switch is prepared.
          Database.immediateTransaction((db) => perAgentModel.commitInTransaction(db))
          next = await switching
          expect(next.user_message.info).toMatchObject({
            role: "user",
            model: { providerID: "input-runtime", modelID: "next-fixture" },
          })
        } finally {
          release.resolve()
          releasePrompt.resolve()
          await settleInputs()
          unsubscribe()
        }
        const current = currentOrchestratorControlMessage(
          { rootMessage: { messageID: accepted!.user_message.info.id, kind: "operator" } },
          taskID,
          accepted!.ingress_id!,
        )!
        const successor = currentOrchestratorControlMessage(
          { rootMessage: { messageID: next!.user_message.info.id, kind: "operator" } },
          taskID,
          next!.ingress_id!,
        )!
        expect(moved).toEqual([
          { messageID: accepted!.user_message.info.id, runtimeInput: current.messageID, taskID },
          { messageID: next!.user_message.info.id, runtimeInput: successor.messageID, taskID },
        ])
        const located = Database.use((db) =>
          db.select().from(MessageTable).where(eq(MessageTable.id, accepted!.user_message.info.id)).get(),
        )!
        const parents = [current.messageID, successor.messageID]
        const replies = (await Session.messages({ sessionID: located.session_id })).flatMap(({ info, parts }) =>
          info.role === "assistant" && parents.includes(info.parentID) && info.time.completed
            ? [{ parentID: info.parentID, agent: info.agent, model: info.modelID,
                completedTextSteps: parts.filter((part) => part.type === "step-finish" && part.reason === "stop").length,
                text: parts.flatMap((part) => part.type === "text" ? [part.text] : []).join("") }]
            : [],
        )
        expect(Database.transaction((db) =>
          taskRootIngressDispositionInTransaction(db, { taskID, ingressID: accepted!.ingress_id! }),
        )).toMatchObject({ disposition: "resolved" })
        const stored = await Session.get(task.sessionID!)
        expect({
          requests: modelRequests,
          role: stored.metadata?.configOverlay?.agent?.orchestrator,
        }).toEqual({
          requests: [
            { input: "budget", model: "fixture", stream: true },
            { input: "date", model: "next-fixture", stream: true },
          ],
          role: { temperature: 0.3 },
        })
        expect(replies).toEqual([
          { parentID: current.messageID, agent: "orchestrator", model: "fixture", completedTextSteps: 1, text: "Local input delivered." },
          { parentID: successor.messageID, agent: "orchestrator", model: "next-fixture", completedTextSteps: 1, text: "Local input delivered." },
        ])
        // The same missing catalog entry is a real startup failure once the prior Turn has finished.
        await Session.mergeConfigOverlay({ sessionID: task.sessionID!, patch: { model: "input-runtime/withdrawn" } })
        const failed = await EngineService.handleTaskMessage(taskID, {
          text: "Try the stored selection.",
          source: "api",
        })
        await settleInputs()
        expect(Database.transaction((db) =>
          taskRootIngressDispositionInTransaction(db, { taskID, ingressID: failed.ingress_id! }),
        )).toMatchObject({ disposition: "exhausted" })
        await Session.mergeConfigOverlay({ sessionID: task.sessionID!, patch: { model: "input-runtime/next-fixture" } })

        let closeAttempts = 0
        const mcp = MCP.createScopedConnectionOwner(`task-cleanup:${taskID}`, {
          async onClose() {
            if (++closeAttempts === 1) throw new Error("Interrupted prior cleanup")
          },
        })
        const interrupted = SessionRuntimeContractStore.set(located.session_id, {
          ...prior, resources: { ...prior.resources, mcp },
        })
        await expect(SessionRuntimeContractStore.dispose(located.session_id, interrupted))
          .rejects.toThrow("Interrupted prior cleanup")
        const scope = await EngineService.handleTaskMessage(taskID, {
          text: "Review the separate scope edit.",
          source: "api",
        })
        try {
          await heldScope.promise
          expect(closeAttempts).toBe(2)
          expect(modelRequests.at(-1)).toEqual({ input: "scope", model: "next-fixture", stream: true })
          const scopeEdit = await Session.prepareConfigOverlayMergeInProject({
            sessionID: task.sessionID!,
            projectID: Instance.project.id,
            patch: { model: "input-runtime/fixture", prompt: { chat: "Changed prompt scope." } },
          })
          Database.immediateTransaction((db) => scopeEdit.commitInTransaction(db))
        } finally {
          releaseScope.resolve()
          await settleInputs()
        }
        const scopeInput = currentOrchestratorControlMessage(
          { rootMessage: { messageID: scope.user_message.info.id, kind: "operator" } }, taskID, scope.ingress_id!,
        )!
        const scopeReply = (await Session.messages({ sessionID: located.session_id })).find(
          ({ info }) => info.role === "assistant" && info.parentID === scopeInput.messageID,
        )
        expect(scopeReply?.info).toMatchObject({
          role: "assistant",
          parentID: scopeInput.messageID,
          modelID: "next-fixture",
          finish: "stop",
          acceptedInputMessageIDs: [scope.user_message.info.id, scopeInput.messageID],
          time: { completed: expect.any(Number) },
        })
        expect(scopeReply?.parts.flatMap((part) => part.type === "text" ? [part.text] : []))
          .toEqual(["Local input delivered."])
      } finally {
        await server.stop(true)
      }
    },
  })
}, 120_000)
