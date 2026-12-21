import { afterEach, expect, spyOn, test } from "bun:test"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { executionProjectionLifecycleEvents, projectConversationAgentView } from "@/conversation/view"
import { createDispatchLineageOrigin } from "@/engine/dispatch-lineage"
import { requireTask } from "@/engine/store"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import type { SelectedWorkflowBinding } from "@/engine/workflow-binding"
import {
  listTaskConversationAgentSessions,
  sessionInvocationTopologyForTask,
  taskExecutionProjectionForTask,
} from "@/orchestrator/task-event"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { protocolTaskEvent } from "@/server/routes/orchestrator"
import { protocolSessionEvent } from "@/server/routes/session"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { Database, eq } from "@/storage/db"
import { timelineOrderKey } from "@/timeline/order"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { controlTextSHA256, taskRequestSHA256 } from "@/orchestrator/dispatch-turn-projection"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { persistEstablishedTask as persistTask } from "./fixture/engine-task"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("projects normalized Part ownership and Protocol envelope identity into conversation transport", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const now = Date.now()
      const taskID = Identifier.ascending("task")
      const root = await Session.create({ kind: "root", title: "Envelope projection root" })
      const child = await Session.create({
        kind: "orchestrator",
        parentID: root.id,
        title: "Envelope projection child",
      })
      Database.transaction((db) => db.insert(EngineTaskTable).values({
        id: taskID,
        project_id: Instance.project.id,
        session_id: root.id,
        source: "test",
        product_pillar: "code",
        title: "Envelope projection",
        request: "Project one normalized conversation",
        metadata: { actor: "user" },
        time_created: now,
      }).run())
      const message = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: child.id,
        role: "user",
        author: "orchestrator",
        time: { created: now + 1 },
        agent: "orchestrator",
        model: { providerID: "test", modelID: "projection" },
      })
      const part = await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: child.id,
        messageID: message.id,
        type: "text",
        text: "Normalized Part is reached through its Message owner.",
      })
      const persistedMessage = await MessageStore.get({ sessionID: child.id, messageID: message.id })

      const event = Database.transaction((db) => ProtocolStore.appendEventInTransaction({
        kind: "event",
        type: "agent.execution.lifecycle",
        aggregate: "task",
        aggregate_id: taskID,
        task_id: null,
        session_id: child.id,
        source: "test.envelope-projection",
        emitted_at: now + 10,
        order_key: timelineOrderKey({ domain: "session", time: message.time.created, id: message.id }),
        payload: {
          inputMessageID: message.id,
          status: { type: "terminal", reason: "completed" },
        },
      }))
      const durable = ProtocolStore.listTaskEvents(taskID).find((candidate) => candidate.id === event.id)!
      const persistedPayload = Database.use((db) => db
        .select({ payload: ProtocolEventTable.payload })
        .from(ProtocolEventTable)
        .where(eq(ProtocolEventTable.id, event.id))
        .get()?.payload)
      const execution = taskExecutionProjectionForTask(taskID).occurrences.find(
        (candidate) => candidate.inputMessageID === message.id,
      )

      expect({
        persistedPart: persistedMessage.parts.find((candidate) => candidate.id === part.id),
        taskEvent: protocolTaskEvent(durable),
        sessionEvent: protocolSessionEvent(durable),
        execution,
        persistedPayload,
      }).toMatchObject({
        persistedPart: {
          id: part.id,
          sessionID: child.id,
          messageID: message.id,
          text: "Normalized Part is reached through its Message owner.",
        },
        taskEvent: {
          event_id: event.id,
          task_id: taskID,
          session_id: child.id,
          payload: {
            sessionID: child.id,
            agentID: "orchestrator",
            channel: "orchestrator",
            resolvedRole: "orchestrator",
            parentSessionID: root.id,
            inputMessageID: message.id,
            status: { type: "terminal", reason: "completed" },
          },
        },
        sessionEvent: {
          event_id: event.id,
          session_id: child.id,
          payload: {
            sessionID: child.id,
            agentID: "orchestrator",
            channel: "orchestrator",
            resolvedRole: "orchestrator",
            parentSessionID: root.id,
            inputMessageID: message.id,
            status: { type: "terminal", reason: "completed" },
          },
        },
        execution: {
          sessionID: child.id,
          inputMessageID: message.id,
          agent: "orchestrator",
          kind: "orchestrator",
          latest: {
            eventID: event.id,
            status: { type: "terminal", reason: "completed" },
          },
        },
        persistedPayload: {
          inputMessageID: message.id,
          status: { type: "terminal", reason: "completed" },
        },
      })
    },
  })
})

test("projects each reused Session lifecycle event from its exact occurrence descriptor", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const now = Date.now()
      const taskID = Identifier.ascending("task")
      const packageRevision = {
        scope: "built_in" as const,
        projectID: null,
        namespace: "test",
        id: "test-package",
        version: "1",
        packageDigest: "a".repeat(64),
      }
      const workflowBinding: SelectedWorkflowBinding = {
        kind: "direct",
        package_revision: {
          scope: "built_in",
          project_id: null,
          namespace: packageRevision.namespace,
          id: packageRevision.id,
          version: packageRevision.version,
          package_digest: packageRevision.packageDigest,
        },
      }
      const root = Session.prepareRootNext({
        kind: "root",
        directory: Instance.directory,
        title: "Exact lifecycle occurrence root",
        metadata: { configOverlay: { prompt_profile: { active: packageRevision.id } } },
      })
      persistTask({
        taskID,
        rootSession: root,
        now,
        title: "Exact lifecycle occurrence",
        request: "Keep occurrence routing exact",
        productPillar: "code",
        source: "test",
        priority: "normal",
        metadata: {},
        projectID: Instance.project.id,
        packageRevision,
        executionCapsuleBinding: await prepareTaskProcessBinding({
          mode: "native",
          taskID,
          projectID: Instance.project.id,
          rootDirectory: Instance.directory,
          packageRevisionSHA256: packageRevision.packageDigest,
          timeCreated: now,
        }),
      })
      const worker = await Session.create({ kind: "delegated-worker", parentID: root.id, title: "Reused worker Session" })
      const descriptorPayload = (
        agentID: string,
        inputMessageID: string,
        control: { id: string; text: string },
        dispatchID: string,
      ): WorkerTurnDescriptor.Payload => ({
        identity: {
          agentID,
          baseRole: "delegated-worker",
          sessionKind: "delegated-worker",
          dispatchAdapterID: "delegated_worker",
          runtimeTemplateABIVersion: 1,
          dispatchAdapterABIVersion: 1,
          projectionHash: (agentID === "occurrence-one" ? "1" : "2").repeat(64),
        },
        expertSquadID: "test-package",
        packageRevision,
        model: { selection: "explicit", providerID: "test", modelID: "projection" },
        prompt: { systemMode: "complete", systemSha256: "b".repeat(64) },
        tools: { enabled: [], stageOwned: [], stageMaterializers: {} },
        output: { format: "text", resultMode: "reply" },
        lifecycle: { taskID, workScope: { kind: "task" } },
        messageAuthority: {
          user_message_id: inputMessageID,
          control_text_parts: [{ part_id: control.id, text_sha256: controlTextSHA256(control.text) }],
        },
        dispatchTurn: {
          kind: "initial",
          current_dispatch_id: dispatchID,
          workflow_binding: workflowBinding,
          workflow_node_id: null,
          workflow_occurrence_id: dispatchID,
          delivery_slice_revision_ids: [],
          evidence_locators: [],
          task_authority: {
            task_id: taskID,
            root_session_id: root.id,
            request_sha256: taskRequestSHA256(requireTask(taskID).request),
            initial_control_text_parts: [],
          },
        },
      })
      const appendOccurrence = async (agentID: string, offset: number, sessionID = worker.id) => {
        const message = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID,
          role: "user",
          author: agentID,
          time: { created: now + offset },
          agent: agentID,
          model: { providerID: "test", modelID: "projection" },
        })
        const control = await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID,
          messageID: message.id,
          type: "text",
          text: `Execute ${agentID}`,
          kind: "control",
          source: "system",
        })
        const dispatchID = Identifier.ascending("artifact")
        if (control.type !== "text") throw new Error("Expected a persisted control text part")
        const descriptor = descriptorPayload(agentID, message.id, control, dispatchID)
        recordTestDispatchLineage({
          origin: createDispatchLineageOrigin({
            dispatchID,
            taskID,
            orchestratorSessionID: root.id,
            orchestratorMessageID: Identifier.ascending("message"),
            toolPartID: Identifier.ascending("part"),
            toolCallID: Identifier.ascending("call"),
            targetAgentID: agentID,
            projectedWorkerIdentity: descriptor.identity,
            workScope: { kind: "task" },
            workflowBinding,
            workflowNodeID: null,
            adapterInput: { reason: `Execute ${agentID}` },
          }),
          childSessionID: sessionID,
        })
        WorkerTurnDescriptor.create({
          sessionID,
          payload: descriptor,
        })
        return Database.transaction((db) => ProtocolStore.appendEventInTransaction({
          kind: "event",
          type: "agent.execution.lifecycle",
          aggregate: "task",
          aggregate_id: taskID,
          task_id: null,
          session_id: sessionID,
          source: "test.exact-lifecycle-occurrence",
          emitted_at: now + offset + 1,
          order_key: timelineOrderKey({ domain: "session", time: message.time.created, id: message.id }),
          payload: { inputMessageID: message.id, status: { type: "terminal", reason: "completed" } },
        }))
      }
      const first = await appendOccurrence("occurrence-one", 10)
      const second = await appendOccurrence("occurrence-two", 20)
      const inputs = [first, second, first].map((event) => String(event.payload?.inputMessageID))
      const window = (ids: string[]) => Database.readSnapshot(db => {
        using reads = spyOn(db, "select")
        const receipts = ProtocolStore.latestSessionOccurrenceEvents(worker.id, "agent.execution.lifecycle", ids)
        return { reads: reads.mock.calls.length, actors: receipts.map(event => [event.id, event.payload?.agentID]) }
      })
      const single = window([inputs[0]!])
      const batch = window(inputs)
      expect(single.actors).toEqual([[first.id, "occurrence-one"]])
      expect(batch.actors).toEqual([
        [second.id, "occurrence-two"],
        [first.id, "occurrence-one"],
      ])
      expect(single.reads).toBeGreaterThan(0)
      expect(batch.reads).toBe(single.reads)
      const events = ProtocolStore.listTaskEvents(taskID)
      expect(taskExecutionProjectionForTask(taskID).occurrences.map(({ agent, sessionID }) => ({ agent, sessionID }))).toEqual([
        { agent: "occurrence-one", sessionID: worker.id },
        { agent: "occurrence-two", sessionID: worker.id },
      ])

      expect(events.filter((event) => event.id === first.id || event.id === second.id).map((event) => ({
        eventID: event.id,
        sessionID: event.payload?.sessionID,
        agentID: event.payload?.agentID,
        resolvedRole: event.payload?.resolvedRole,
      }))).toEqual([
        { eventID: first.id, sessionID: worker.id, agentID: "occurrence-one", resolvedRole: "occurrence-one" },
        { eventID: second.id, sessionID: worker.id, agentID: "occurrence-two", resolvedRole: "occurrence-two" },
      ])

      const missingDescriptorMessage = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: worker.id,
        role: "user",
        author: "missing-occurrence",
        time: { created: now + 30 },
        agent: "missing-occurrence",
        model: { providerID: "test", modelID: "projection" },
      })
      const diagnostic = Database.transaction(() => {
        expect(() => ProtocolStore.appendEventInTransaction({
          kind: "event",
          type: "agent.execution.lifecycle",
          aggregate: "task",
          aggregate_id: taskID,
          task_id: null,
          session_id: worker.id,
          source: "test.missing-lifecycle-occurrence",
          emitted_at: now + 31,
          order_key: timelineOrderKey({
            domain: "session",
            time: missingDescriptorMessage.time.created,
            id: missingDescriptorMessage.id,
          }),
          payload: {
            inputMessageID: missingDescriptorMessage.id,
            status: { type: "terminal", reason: "completed" },
          },
        })).toThrow(`Worker session ${worker.id} (delegated-worker) is missing projected agent evidence`)
        // The caller can handle the rejected occurrence and commit its diagnostic.
        return ProtocolStore.appendEventInTransaction({
          kind: "event",
          type: "session.error",
          aggregate: "task",
          aggregate_id: taskID,
          session_id: worker.id,
          source: "test.missing-lifecycle-occurrence",
          order_key: timelineOrderKey({ domain: "session", time: worker.time.created, id: worker.id }),
          payload: { summary: "Worker input has no descriptor" },
        })
      })
      expect(ProtocolStore.listTaskEventsAfter(taskID, second.sequence)).toEqual([diagnostic])
      expect(diagnostic.sequence).toBe(second.sequence + 1)
      const sibling = await Session.create({ kind: "delegated-worker", parentID: root.id, title: "Sibling worker" })
      const committed = ProtocolStore.createTaskEventReader()
      const connected = ProtocolStore.createSessionExecutionReader(id => id === worker.id || id === sibling.id)
      const observe = (after: number, expected: typeof first[]) => {
        const replay = () => ProtocolStore.listTaskEventsAfter(taskID, after)
        return [replay, committed, connected].map(read => Database.readSnapshot(db => {
          using queries = spyOn(db, "select")
          const results = read().filter(event => event.taskID === taskID && event.type === "agent.execution.lifecycle")
          const identity = (event: typeof first) => [event.id, event.sessionID, event.payload?.agentID, event.orderKey]
          expect(results.map(identity)).toEqual(expected.map(identity))
          return queries.mock.calls.length
        }))
      }
      const history = [first, second]
      const third = await appendOccurrence("occurrence-one", 40)
      history.push(third)
      const early = observe(diagnostic.sequence, [third])
      for (let i = 3; i < 16; i++) {
        history.push(await appendOccurrence(i % 2 ? "occurrence-two" : "occurrence-one", i * 10 + 20))
      }
      expect(observe(third.sequence, history.slice(3))).toEqual(early)
      const page = window(history.map(event => String(event.payload?.inputMessageID)))
      expect(page.reads).toBe(single.reads)
      expect(page.actors).toEqual(history.map((event, i) => [event.id, i % 2 ? "occurrence-two" : "occurrence-one"]).reverse())
      observe(history.at(-1)!.sequence, [
        await appendOccurrence("occurrence-one", 200),
        await appendOccurrence("occurrence-two", 201, sibling.id),
        await appendOccurrence("occurrence-one", 202),
      ])
    },
  })
})

test("resolves latest session lifecycle across session and task aggregates and preserves cached execution identity", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const now = Date.now()
      const taskID = Identifier.ascending("task")
      const root = await Session.create({ kind: "root", title: "Indexed lookup root" })
      const child = await Session.create({
        kind: "orchestrator",
        parentID: root.id,
        title: "Indexed lookup child",
      })
      Database.transaction((db) =>
        db
          .insert(EngineTaskTable)
          .values({
            id: taskID,
            project_id: Instance.project.id,
            session_id: root.id,
            source: "test",
            product_pillar: "code",
            title: "Indexed lifecycle lookup",
            request: "Verify indexed latest session lifecycle reads",
            metadata: { actor: "user" },
            time_created: now,
          })
          .run(),
      )
      const message = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: child.id,
        role: "user",
        author: "orchestrator",
        time: { created: now + 1 },
        agent: "orchestrator",
        model: { providerID: "test", modelID: "projection" },
      })

      const sessionEvent = Database.transaction(() =>
        ProtocolStore.appendEventInTransaction({
          kind: "event",
          type: "agent.execution.lifecycle",
          aggregate: "session",
          aggregate_id: child.id,
          task_id: null,
          session_id: null,
          source: "test.indexed-lookup",
          emitted_at: now + 10,
          order_key: timelineOrderKey({ domain: "session", time: message.time.created, id: message.id }),
          payload: { inputMessageID: message.id, status: { type: "streaming" } },
        }),
      )
      const taskStreamingEvent = Database.transaction(() =>
        ProtocolStore.appendEventInTransaction({
          kind: "event",
          type: "agent.execution.lifecycle",
          aggregate: "task",
          aggregate_id: taskID,
          task_id: null,
          session_id: child.id,
          source: "test.indexed-lookup",
          // The task clock moves back before the terminal publication.
          emitted_at: now + 40,
          order_key: timelineOrderKey({ domain: "session", time: message.time.created, id: message.id }),
          payload: { inputMessageID: message.id, status: { type: "streaming" } },
        }),
      )
      const taskTerminalEvent = Database.transaction(() =>
        ProtocolStore.appendEventInTransaction({
          kind: "event",
          type: "agent.execution.lifecycle",
          aggregate: "task",
          aggregate_id: taskID,
          task_id: null,
          session_id: child.id,
          source: "test.indexed-lookup",
          emitted_at: now + 30,
          order_key: timelineOrderKey({ domain: "session", time: message.time.created, id: message.id }),
          payload: { inputMessageID: message.id, status: { type: "terminal", reason: "completed" } },
        }),
      )

      const latest = ProtocolStore.latestSessionEvent(child.id, "agent.execution.lifecycle")
      const latestOccurrence = ProtocolStore.latestSessionOccurrenceEvent(
        child.id,
        "agent.execution.lifecycle",
        message.id,
      )
      expect(latest?.id).toBe(taskTerminalEvent.id)
      expect(latestOccurrence?.id).toBe(taskTerminalEvent.id)
      const receipts = ProtocolStore.latestSessionOccurrenceEvents(child.id, "agent.execution.lifecycle", [
        message.id,
        Identifier.ascending("message"),
      ])
      expect(receipts.map((event) => event.id)).toEqual([taskTerminalEvent.id])
      expect(sessionEvent).toMatchObject({ aggregate: "session", time: { emitted: now + 10 } })

      const sessions = listTaskConversationAgentSessions(taskID)
      const childLedger = sessions.find((entry) => entry.sessionID === child.id)
      expect(childLedger?.latestStatus).toEqual({ type: "terminal", reason: "completed" })
      expect(childLedger?.latestStatusEmittedAt).toBe(now + 30)
      expect(childLedger?.latestInputMessageID).toBe(message.id)

      const projectionDefault = taskExecutionProjectionForTask(taskID)
      const projectionReused = taskExecutionProjectionForTask(taskID, { sessions })
      expect(projectionReused).toEqual(projectionDefault)
      expect(projectionReused.occurrences).toHaveLength(1)
      expect(projectionReused.occurrences[0]?.events.map((event) => event.eventID)).toEqual([
        taskStreamingEvent.id,
        taskTerminalEvent.id,
      ])

      const view = projectConversationAgentView(
        [], executionProjectionLifecycleEvents(projectionReused), sessions, new Map(), new Map(), projectionReused.occurrences,
      )
      expect(view.sessions.find((row) => row.inputMessageID === message.id)).toMatchObject({
        sessionID: child.id, status: "completed",
      })
      const topologyDefault = sessionInvocationTopologyForTask(taskID)
      const topologyReused = sessionInvocationTopologyForTask(taskID, { sessions })
      expect(topologyReused).toEqual(topologyDefault)
    },
  })
})

test("indexed ProtocolStore task-scoped helpers preserve aggregate/task_id union and corruption visibility", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const now = Date.now()
      const root = await Session.create({ kind: "root", title: "Indexed task-scoped root" })
      const otherRoot = await Session.create({ kind: "root", title: "Other indexed root" })
      const session = await Session.create({ kind: "delegated-worker", parentID: root.id, title: "Child worker" })
      const taskID = Identifier.ascending("task")
      const otherTaskID = Identifier.ascending("task")
      Database.use((db) => {
        for (const [id, sessionID, title] of [
          [taskID, root.id, "Indexed task-scoped lookup"],
          [otherTaskID, otherRoot.id, "Other task isolation"],
        ] as const) {
          db.insert(EngineTaskTable)
            .values({
              id,
              project_id: Instance.project.id,
              session_id: sessionID,
              source: "test",
              product_pillar: "code",
              title,
              request: "Verify indexed task-scoped protocol queries",
              metadata: { actor: "user" },
              time_created: now,
            })
            .run()
        }
      })
      const sessionID = session.id

      const taskAggOld = Database.transaction(() =>
        ProtocolStore.appendEventInTransaction({
          kind: "event",
          type: "task.rewound",
          aggregate: "task",
          aggregate_id: taskID,
          task_id: null,
          session_id: sessionID,
          source: "test.indexed-task-scoped",
          correlation_id: "corr-agg",
          emitted_at: now + 10,
          payload: { cursorTime: 100 },
        }),
      )
      const sessionOwnedMid = Database.transaction(() =>
        ProtocolStore.appendEventInTransaction({
          kind: "event",
          type: "task.rewound",
          aggregate: "session",
          aggregate_id: sessionID,
          task_id: taskID,
          session_id: null,
          source: "test.indexed-task-scoped",
          correlation_id: "corr-owned",
          emitted_at: now + 20,
          payload: { cursorTime: 200 },
        }),
      )
      // An origin can describe a different task. Only the validated event owns the receipt.
      const origin = { taskID, sessionID, source: taskAggOld.source, correlationID: "corr-other", emittedAt: now + 25 }
      const otherTaskEvent = Database.transaction(() =>
        EngineProtocol.emitInTransaction(
          Event.TaskRewound,
          { taskID: otherTaskID, cursorTime: 999, anchorKind: "cursorTime" },
          origin,
        ),
      )
      const stored = Database.use((db) =>
        db.select().from(ProtocolEventTable).where(eq(ProtocolEventTable.id, otherTaskEvent.id)).get(),
      )
      expect(stored).toMatchObject({
        aggregate_type: "task",
        aggregate_id: otherTaskID,
        session_id: sessionID,
        correlation_id: origin.correlationID,
        payload: { cursorTime: 999, anchorKind: "cursorTime" },
      })

      expect(ProtocolStore.countTaskScopedEventsByType(taskID, "task.rewound")).toBe(2)
      expect(
        ProtocolStore.listTaskScopedEventRowsByType(taskID, "task.rewound", { order: "emitted_asc" }).map((r) => r.id),
      ).toEqual([taskAggOld.id, sessionOwnedMid.id])
      expect(
        ProtocolStore.listTaskScopedEventRowsByType(taskID, "task.rewound", { order: "emitted_desc", limit: 1 }).map(
          (r) => r.id,
        ),
      ).toEqual([sessionOwnedMid.id])

      const foundAgg = Database.use((db) =>
        ProtocolStore.findTaskScopedEventRowInTransaction(db, {
          taskID,
          type: "task.rewound",
          sessionID,
          correlationID: "corr-agg",
        }),
      )
      const foundOwned = Database.use((db) =>
        ProtocolStore.findTaskScopedEventRowInTransaction(db, {
          taskID,
          type: "task.rewound",
          correlationID: "corr-owned",
        }),
      )
      expect(foundAgg?.id).toBe(taskAggOld.id)
      expect(foundOwned?.id).toBe(sessionOwnedMid.id)
      expect(ProtocolStore.listTaskEvents(otherTaskID)).toEqual([otherTaskEvent])

      // latestTaskEvent must surface a newer corrupted non-task aggregate claiming taskID via aggregate_id
      const validTerminal = Database.transaction(() =>
        ProtocolStore.appendEventInTransaction({
          kind: "event",
          type: "task.cancelled",
          aggregate: "task",
          aggregate_id: taskID,
          task_id: null,
          source: "test.indexed-latest",
          emitted_at: now + 30,
          payload: { reason: "valid" },
        }),
      )
      expect(ProtocolStore.latestTaskEvent(taskID, "task.cancelled")?.id).toBe(validTerminal.id)

      const corruptedTerminalID = Identifier.ascending("protocol_event")
      Database.use((db) =>
        db
          .insert(ProtocolEventTable)
          .values({
            id: corruptedTerminalID,
            kind: "event",
            type: "task.cancelled",
            aggregate_type: "session",
            aggregate_id: taskID,
            project_id: Instance.project.id,
            task_id: null,
            session_id: null,
            source: "test.indexed-latest",
            seq: validTerminal.sequence + 5,
            emitted_at: now + 40,
            payload: { reason: "corrupted-aggregate" },
          })
          .run(),
      )
      const observed = ProtocolStore.latestTaskEvent(taskID, "task.cancelled")
      expect(observed?.id).toBe(corruptedTerminalID)
      expect(observed?.aggregate).toBe("session")
    },
  })
})
