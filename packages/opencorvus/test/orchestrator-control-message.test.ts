import { afterEach, expect, test } from "bun:test"
import { eq } from "drizzle-orm"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { Plugin } from "@/plugin"
import { declareNativeTaskProcessDeployment } from "@/runtime/task-process-deployment"
import { TestHooks, waitForIngressDeliveryHooksForTest } from "@/engine/task-root-ingress-delivery"
import { EngineService } from "@/task-api"
import { requireTask } from "@/engine/store"
import { Config } from "@/config/config"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { MCP } from "@/mcp"
import { SessionRuntimeContractStore } from "@/session/runtime-contract"
import { createRuntimeToolOwner } from "@/session/runtime-tool-owner"
import { writeControlledProject } from "./fixture/controlled-streaming-provider"
import { Message } from "@/session/message"
import { Bus } from "@/bus"
import { Database } from "@/storage/db"
import { Identifier } from "@/id/id"
import { SessionTable } from "@/session/session.sql"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { isHostRuntimeContextPart } from "@/session/runtime-context-part"
import { assertGlobalChatAcceptedInputFacts } from "@/engine/global-creation-target"
import { globalChatStartRequestContract } from "@/engine/task-creation-request"
import {
  currentOrchestratorControlMessage,
  materializeOrReuseCurrentOrchestratorControlMessage,
  OrchestratorControlIdentityConflictError,
} from "@/orchestrator/agent"
import { orchestratorControlOccurrenceIdentity } from "@/engine/control-message-identity"
import { OrchestratorEventSchema } from "@/engine/orchestrator-event"
import { taskRootIngressID } from "@/engine/task-root-ingress-identity"
import { resetDatabase } from "./fixture/db"
import { tmpdir } from "./fixture/fixture"

const model = { providerID: "test", modelID: "orchestrator-control-message" }

afterEach(async () => {
  await Instance.disposeAll()
  await resetDatabase()
})

function controlProject() {
  declareNativeTaskProcessDeployment()
  return tmpdir({ git: true, init: directory => writeControlledProject(directory, model, "http://127.0.0.1:1/v1") })
}

async function controlSession() {
  using runner = TestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
  const taskID = await EngineService.createTask({
    requestID: "exact-control", title: "Review", request: "Review the task", productPillar: "code",
    model: model.providerID + "/" + model.modelID, promptProfile: "base",
  }, { actor: "user" })
  await waitForIngressDeliveryHooksForTest()
  const root = await Session.get(requireTask(taskID).session_id!)
  const session = await Session.create({ kind: "orchestrator", parentID: root.id, title: "Coordinator" })
  const { schedulerCapability: capability, skillProjection } = await PromptProfileResolver.resolveSchedulerTurnProjection({
    projectDirectory: session.directory, config: await Config.get(),
  })
  const contract = SessionRuntimeContractStore.set(session.id, {
    identity: {
      identityKind: "projected-scheduler", sessionID: session.id, ...capability.identity,
      expertSquadID: capability.expertSquadID, packageRevision: capability.packageRevision,
      taskID, contractKind: "orchestrator-wake", installedAt: Date.now(),
    },
    skillProjection, projectDirectory: session.directory,
    harnessGrants: PromptProfileResolver.schedulerHarnessGrants({ taskID, capability, projectedToolIDs: [] }),
    resources: {
      mcp: MCP.createScopedConnectionOwner(session.id),
      tools: createRuntimeToolOwner({ leaves: [] }),
    },
  })
  return { root, taskID, session, [Symbol.asyncDispose]: () => SessionRuntimeContractStore.dispose(session.id, contract) }
}

async function onFirstMessage(run: (output: unknown) => void | Promise<void>) {
  await (await Plugin.extensionHost()).register({
    id: "test:control-preparation", kind: "js-plugin",
    register(ctx) {
      let first = true
      ctx.registerHook("chat.message", async (_, _input, output) => {
        if (!first) return
        first = false
        await run(output)
      })
    },
  })
}

test.each(["text", "predecessor"])("a changed control %s leaves the same occurrence available for retry", async field => {
  await using project = await controlProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    await using runtime = await controlSession()
    const { root, session, taskID } = runtime
    const wakeID = taskRootIngressID({ taskID, source: "task", sourceID: taskID })
    const occurrence = () => currentOrchestratorControlMessage({ note: "Review the task" }, taskID, wakeID)!
    const control = occurrence()
    const commitParticipantDelivery = () => Session.setTitleInTransaction({ sessionID: root.id, title: "Delivered" })
    await onFirstMessage(output => {
      const draft = output as { message: { extra: typeof control.extra }; parts: { text: string }[] }
      if (field === "text") draft.parts[0]!.text = "Edited control"
      else draft.message.extra.orchestrator_control_ingress.predecessor_id = "other"
    })
    await expect(materializeOrReuseCurrentOrchestratorControlMessage({ session, model, control, commitParticipantDelivery }))
      .rejects.toBeInstanceOf(OrchestratorControlIdentityConflictError)
    await Database.awaitEffectIdle(10_000)
    Database.close()
    expect((await Session.get(root.id)).title).toBe(root.title)
    const retry = { session, model, control: occurrence(), commitParticipantDelivery }
    expect(await materializeOrReuseCurrentOrchestratorControlMessage(retry)).toBe("created")
    expect(await materializeOrReuseCurrentOrchestratorControlMessage(retry)).toBe("reused")
    expect((await Session.get(root.id)).title).toBe("Delivered")
    expect(await Session.messages({ sessionID: session.id })).toMatchObject([{
      info: { id: control.messageID, extra: retry.control.extra },
      parts: [{ id: control.partID, text: retry.control.text }],
    }])
  } })
}, 60_000)

test("exact terminal ingress persists one visible Orchestrator control Message and reuses it", async () => {
  await using project = await controlProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await using runtime = await controlSession()
      const { session, taskID } = runtime
      const wakeID = taskRootIngressID({ taskID, source: "task", sourceID: taskID })
      const event = OrchestratorEventSchema.parse({
        dispatchInfrastructureFailure: {
          infrastructureFactID: "art_dispatch_infrastructure_failure",
          outcome: {
            kind: "infrastructure_failure",
            operation: "worker_dispatch",
            message: "worker dispatch could not acquire its physical owner",
            error_name: "WorkerDispatchUnavailableError",
            recovery_authority: { occurrence_status: "occurrence_not_committed" },
            infrastructure_error: {
              source: "engine_artifact",
              artifact_id: "art_dispatch_infrastructure_failure",
              catalog_revision: 1,
              expected_sha256: "a".repeat(64),
            },
          },
        },
      })
      const control = currentOrchestratorControlMessage(event, taskID, wakeID)!
      expect(control).toMatchObject(orchestratorControlOccurrenceIdentity(wakeID, wakeID))
      await materializeOrReuseCurrentOrchestratorControlMessage({ session, model, control })
      const first = await MessageStore.get({ sessionID: session.id, messageID: control.messageID })
      await materializeOrReuseCurrentOrchestratorControlMessage({ session, model, control })
      const second = await MessageStore.get({ sessionID: session.id, messageID: control.messageID })

      expect(second).toEqual(first)
      expect(first).toMatchObject({
        info: {
          role: "user",
          author: "orchestrator",
          agent: "orchestrator",
          extra: control.extra,
        },
        parts: [
          {
            id: control.partID,
            type: "text",
            text: control.text,
            kind: "control",
            source: "system",
          },
        ],
      })
      const messages: string[] = []
      for await (const message of MessageStore.stream(session.id)) messages.push(message.info.id)
      expect(messages).toEqual([control.messageID])
      const visibleTranscript = await Session.messages({ sessionID: session.id })
      expect(visibleTranscript).toEqual([first])
    },
  })
})

test("rejects an occupied reversible control identity before overwriting another Message", async () => {
  await using project = await tmpdir({ git: true })
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "root", title: "Orchestrator compact collision" })
      const taskID = Identifier.ascending("task")
      const wakeID = taskRootIngressID({ taskID, source: "task", sourceID: taskID })
      const control = currentOrchestratorControlMessage(
        OrchestratorEventSchema.parse({
          dispatchInfrastructureFailure: {
            infrastructureFactID: "art_compact_control_fact",
            outcome: {
              kind: "infrastructure_failure",
              operation: "worker_dispatch",
              message: "compact collision",
              error_name: "WorkerDispatchUnavailableError",
              recovery_authority: { occurrence_status: "occurrence_not_committed" },
              infrastructure_error: {
                source: "engine_artifact",
                artifact_id: "art_compact_control_fact",
                catalog_revision: 1,
                expected_sha256: "c".repeat(64),
              },
            },
          },
        }),
        taskID,
        wakeID,
      )!
      const foreign = {
        id: control.messageID,
        sessionID: session.id,
        role: "user" as const,
        author: "foreign",
        time: { created: Date.now() },
        agent: "orchestrator",
        model,
      }
      await Session.persistMessage({ info: foreign, parts: [] })
      const before = await MessageStore.get({ sessionID: session.id, messageID: control.messageID })
      await expect(
        materializeOrReuseCurrentOrchestratorControlMessage({ session, model, control }),
      ).rejects.toBeInstanceOf(OrchestratorControlIdentityConflictError)
      expect(await MessageStore.get({ sessionID: session.id, messageID: control.messageID })).toEqual(before)
    },
  })
})

test.each(["before", "during"])("a control Part occupied %s preparation retains its actual owner", async timing => {
  await using project = await controlProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    await using runtime = await controlSession()
    const { session, taskID } = runtime
    const wakeID = taskRootIngressID({ taskID, source: "task", sourceID: taskID })
    const control = currentOrchestratorControlMessage({ note: "Continue" }, taskID, wakeID)!
    const id = Identifier.ascending("message")
    const occupy = () => Session.persistMessage({
      info: {
        id, sessionID: session.id, role: "user", author: "foreign",
        agent: "orchestrator", model, time: { created: Date.now() },
      },
      parts: [{ id: control.partID, messageID: id, sessionID: session.id, type: "text", text: "Foreign Part" }],
    })
    if (timing === "before") await occupy()
    else await onFirstMessage(async () => { await occupy() })
    await expect(materializeOrReuseCurrentOrchestratorControlMessage({ session, model, control }))
      .rejects.toBeInstanceOf(OrchestratorControlIdentityConflictError)
    expect(await Session.messages({ sessionID: session.id })).toMatchObject([{
      info: { id, author: "foreign" },
      parts: [{ id: control.partID, messageID: id, text: "Foreign Part" }],
    }])
  } })
}, 60_000)

test("publishes the staged control runtime before the visible Message event", async () => {
  await using project = await controlProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await using runtime = await controlSession()
      const { session, taskID } = runtime
      const wakeID = taskRootIngressID({ taskID, source: "task", sourceID: taskID })
      const event = OrchestratorEventSchema.parse({
        dispatchInfrastructureFailure: {
          infrastructureFactID: "art_atomic_dispatch_failure",
          outcome: {
            kind: "infrastructure_failure",
            operation: "worker_dispatch",
            message: "worker dispatch lost its physical owner",
            error_name: "WorkerDispatchUnavailableError",
            recovery_authority: { occurrence_status: "occurrence_not_committed" },
            infrastructure_error: {
              source: "engine_artifact",
              artifact_id: "art_atomic_dispatch_failure",
              catalog_revision: 1,
              expected_sha256: "b".repeat(64),
            },
          },
        },
      })
      const control = currentOrchestratorControlMessage(event, taskID, wakeID)!
      const order: string[] = []
      const visible = Promise.withResolvers<void>()
      const unsubscribe = Bus.subscribe(Message.Event.Updated, (messageEvent) => {
        if (messageEvent.properties.info.id === control.messageID) {
          order.push("visible-message")
          visible.resolve()
        }
      })
      try {
        expect(
          await materializeOrReuseCurrentOrchestratorControlMessage({
            session,
            model,
            control,
            beforeVisibilityEffects: () => Database.effect(() => order.push("runtime-armed")),
          }),
        ).toBe("created")
        await Database.awaitEffectIdle(5_000)
        await visible.promise
        expect(order).toEqual(["runtime-armed", "visible-message"])
        expect(await materializeOrReuseCurrentOrchestratorControlMessage({ session, model, control })).toBe("reused")
      } finally {
        unsubscribe()
      }
    },
  })
})

test("cross-midnight calendar runtime context on an Orchestrator control Message is created and reused without conflict", async () => {
  await using project = await controlProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await using runtime = await controlSession()
      const { session, taskID } = runtime
      const yesterday = Date.now() - 24 * 60 * 60 * 1000
      Database.use((db) => {
        db.update(SessionTable).set({ time_created: yesterday }).where(eq(SessionTable.id, session.id)).run()
      })
      const wakeID = taskRootIngressID({ taskID, source: "task", sourceID: taskID })
      const event = OrchestratorEventSchema.parse({
        dispatchInfrastructureFailure: {
          infrastructureFactID: "art_midnight_control_fact",
          outcome: {
            kind: "infrastructure_failure",
            operation: "worker_dispatch",
            message: "midnight rollover worker failure",
            error_name: "Error",
            recovery_authority: { occurrence_status: "occurrence_not_committed" },
            infrastructure_error: {
              source: "engine_artifact",
              artifact_id: "art_midnight_control_fact",
              catalog_revision: 1,
              expected_sha256: "f".repeat(64),
            },
          },
        },
      })
      const control = currentOrchestratorControlMessage(event, taskID, wakeID)!
      expect(await materializeOrReuseCurrentOrchestratorControlMessage({ session, model, control })).toBe("created")
      const stored = await MessageStore.get({ sessionID: session.id, messageID: control.messageID })
      expect(stored.parts.length).toBe(2)
      expect(stored.parts.some((part) => part.id === control.partID && part.type === "text" && part.text === control.text)).toBe(true)
      expect(stored.parts.filter((part) => part.id !== control.partID).every(isHostRuntimeContextPart)).toBe(true)
      expect(await materializeOrReuseCurrentOrchestratorControlMessage({ session, model, control })).toBe("reused")
    },
  })
})

test("rejects an Orchestrator control Message carrying a non-runtime-context extra Part", async () => {
  await using project = await tmpdir({ git: true })
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "root", title: "Orchestrator forged extra part" })
      const taskID = Identifier.ascending("task")
      const wakeID = taskRootIngressID({ taskID, source: "task", sourceID: taskID })
      const control = currentOrchestratorControlMessage(
        OrchestratorEventSchema.parse({
          dispatchInfrastructureFailure: {
            infrastructureFactID: "art_forged_extra_part_fact",
            outcome: {
              kind: "infrastructure_failure",
              operation: "worker_dispatch",
              message: "forged extra part",
              error_name: "Error",
              recovery_authority: { occurrence_status: "occurrence_not_committed" },
              infrastructure_error: {
                source: "engine_artifact",
                artifact_id: "art_forged_extra_part_fact",
                catalog_revision: 1,
                expected_sha256: "1".repeat(64),
              },
            },
          },
        }),
        taskID,
        wakeID,
      )!
      await Session.persistMessage({
        info: {
          id: control.messageID,
          role: "user",
          author: "orchestrator",
          sessionID: session.id,
          time: { created: Date.now() },
          agent: "orchestrator",
          model,
          extra: control.extra,
        },
        parts: [
          {
            id: control.partID,
            sessionID: session.id,
            messageID: control.messageID,
            type: "text",
            text: control.text,
            kind: "control",
            source: "system",
          },
          {
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: control.messageID,
            type: "text",
            text: "Injected participant text",
          },
        ],
      })
      await expect(
        materializeOrReuseCurrentOrchestratorControlMessage({ session, model, control }),
      ).rejects.toBeInstanceOf(OrchestratorControlIdentityConflictError)
    },
  })
})

test("Global Chat accepted input facts accept host runtime context Parts and reject extra participant Parts", () => {
  const requestID = "req-midnight-global-chat"
  const requestFingerprint = "a".repeat(64)
  const material = `global.chat.start.v1\0${requestID}`
  const messageID = Identifier.deterministic("message", `${material}\0message`)
  const textPartID = Identifier.deterministic("part", `${material}\0text`)
  const controlID = Identifier.deterministic("session_control", `${material}\0control`)
  const sessionID = Identifier.ascending("session")
  const wakeReason = { source: "api.chat", requestID, requestFingerprint }
  const calendar = SessionRuntimeContext.formatCalendar()
  const calendarPart = SessionRuntimeContext.buildContextPart({
    sessionID,
    messageID,
    kind: "calendar",
    snapshot: calendar,
    text: SessionRuntimeContext.formatCalendarUpdateText(calendar),
  })
  const baseInput = {
    requestID,
    requestFingerprint,
    requestContract: globalChatStartRequestContract({ text: "Hello world" }),
    projectID: "prj_test",
    sessionID,
    message: {
      id: messageID,
      sessionID,
      data: { role: "user", extra: { wake_reason: wakeReason } },
    },
    control: {
      id: controlID,
      sessionID,
      kind: "wake_reason",
      source: "api.chat",
      payload: { messageID, wake_reason: wakeReason },
    },
    controlTerminal: { kind: "consumed", payload: null },
  }
  expect(isHostRuntimeContextPart(calendarPart)).toBe(true)
  assertGlobalChatAcceptedInputFacts({
    ...baseInput,
    parts: [
      { id: textPartID, data: { type: "text", text: "Hello world" } },
      { id: calendarPart.id, data: calendarPart },
    ],
  })
  expect(() =>
    assertGlobalChatAcceptedInputFacts({
      ...baseInput,
      parts: [
        { id: textPartID, data: { type: "text", text: "Hello world" } },
        { id: Identifier.ascending("part"), data: { type: "text", text: "Forged extra part" } },
      ],
    }),
  ).toThrow("Global Chat input Part set diverges from its frozen request")
})
