import { describe, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Database, eq } from "@/storage/db"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { settleTurnPreparationFailure } from "@/session/loop-active-turn"
import { currentUnacceptedInputBatch } from "@/runtime/agent-loop"
import {
  CatalogBindingStaleError,
  HostSessionMcpCatalogPreparationError,
} from "@/mcp/contracts"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import {
  EngineControlActivationLeaseGrantTable,
  EngineTaskRootIngressPolicyTable,
  EngineTaskRootIngressTable,
  EngineTaskTable,
} from "@/engine/engine.sql"
import {
  acquireControlLeaseInTransaction,
  activeControlLeaseInTransaction,
  controlLeaseAuthorityInTransaction,
} from "@/engine/control-lease"
import { recordAbsorbingTaskRootIngressDisposition } from "@/engine/task-root-disposition"
import { orchestratorControlOccurrenceIdentity } from "@/engine/control-message-identity"
import { taskRootIngressFactsInTransaction } from "@/engine/task-root-fact-store"
import { readTaskRootIngressEvidence } from "@/engine/task-ingress-evidence"
import { reduceTaskRootIngressFacts } from "@/engine/task-root-ingress-reducer"
import {
  claimNextSchedulerDelivery,
  deadLetterSchedulerTaskDeliveriesInTransaction,
  enqueueSchedulerMessageInTransaction,
  settleSchedulerDeliveryInTransaction,
} from "@/protocol/delivery"
import { ensureMissionSession } from "@/mission/session"
import { memoryProject } from "./fixture/memory"

describe("Round 20 Slices BW & BX positive backend remediation contracts", () => {
  test("BW-01: MCP pre-admission catalog errors share one class identity and durably settle accepted inputs", async () => {
    expect(HostSessionMcpRuntime.CatalogPreparationError).toBe(HostSessionMcpCatalogPreparationError)

    await using project = await memoryProject("r20-bw01-mcp-settlement")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "BW-01 MCP catalog settlement" })
        const now = Date.now()
        const failedMsgID = Identifier.ascending("message")
        const failedUser = Message.User.parse({
          id: failedMsgID,
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "chat",
          model: { providerID: "mock", modelID: "mock-model" },
          pendingDelivery: true,
          time: { created: now },
        })
        await Session.persistMessage({
          info: failedUser,
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: failedMsgID,
              type: "text",
              kind: "user_content",
              source: "user",
              text: "BWMEM first request",
            },
          ],
        })

        const staleError = new CatalogBindingStaleError(["mcp.bw-demo.generation"])
        await settleTurnPreparationFailure({
          sessionID: session.id,
          lastUser: failedUser,
          acceptedInputMessageIDs: [failedMsgID],
          error: staleError,
        })

        const nextMsgID = Identifier.ascending("message")
        const nextUser = Message.User.parse({
          id: nextMsgID,
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "chat",
          model: { providerID: "mock", modelID: "mock-model" },
          time: { created: now + 5 },
        })
        await Session.persistMessage({
          info: nextUser,
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: nextMsgID,
              type: "text",
              kind: "user_content",
              source: "user",
              text: "BWMEM second request",
            },
          ],
        })

        const messages = await Session.messages({ sessionID: session.id })
        const settledAssistant = messages.find((item) => item.info.role === "assistant")?.info as
          | Message.Assistant
          | undefined
        expect(settledAssistant?.finish).toBe("error")
        expect(settledAssistant?.parentID).toBe(failedMsgID)
        expect(settledAssistant?.acceptedInputMessageIDs).toEqual([failedMsgID])
        expect(settledAssistant?.time.completed).toBeGreaterThan(0)
        expect((settledAssistant?.error?.data as { message?: string } | undefined)?.message).toContain(
          "mcp.bw-demo.generation",
        )

        // The settled failure retires failedMsgID so the next turn admits only nextMsgID.
        const nextBatch = currentUnacceptedInputBatch(messages, nextUser, [])
        expect(nextBatch).toEqual([nextMsgID])
      },
    })
  })

  test("BW-02: absorbing Task-root disposition and terminal protocol deliveries hand back physical leases atomically", async () => {
    await using project = await memoryProject("r20-bw02-lease-handback")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const now = Date.now()
        const taskID = Identifier.ascending("task")
        const missionID = `msn-bw02-${Identifier.uuid4First8()}`
        const missionSession = await ensureMissionSession({
          missionID,
          defaultCwd: project.path,
          productPillar: "code",
          heldExpertSquadIDs: ["base"],
          initialTitle: "BW-02 mission",
        })
        const rootSession = await Session.create({ kind: "root", title: "BW-02 task root" })
        const orchestratorSession = await Session.create({
          kind: "orchestrator",
          parentID: rootSession.id,
          title: "BW-02 task orchestrator",
        })
        const policyID = Identifier.deterministic("artifact", `bw02-policy-${taskID}`)
        const ingressID = Identifier.deterministic("artifact", `bw02-ingress-${taskID}`)
        const activationID = Identifier.ascending("activity")
        const ownerOccurrenceID = `proc:bw02:${Identifier.uuid4First8()}`
        const controlIdentity = orchestratorControlOccurrenceIdentity(ingressID, ingressID)
        const assistantID = Identifier.deterministic("message", `task-root-assistant-v1\0${controlIdentity.messageID}`)
        const missionCreatorMetadata = {
          actor: "mission" as const,
          mission: { id: missionID, session_id: missionSession.id },
        }

        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: rootSession.id,
              title: "BW-02 resolved lease handback",
              request: "Resolve cleanly and release physical grant",
              product_pillar: "code",
              metadata: missionCreatorMetadata,
              time_created: now,
            })
            .run()
          db.insert(EngineTaskRootIngressPolicyTable)
            .values({
              id: policyID,
              semantic_turn_limit: 3,
              activation_limit: 4,
              absolute_deadline: null,
              time_created: now,
            })
            .run()
          db.insert(EngineTaskRootIngressTable)
            .values({
              id: ingressID,
              task_id: taskID,
              project_id: Instance.project.id,
              source: "task",
              source_id: taskID,
              execution_epoch: 1,
              sequence: 1,
              policy_id: policyID,
              time_accepted: now,
            })
            .run()
          const acquired = acquireControlLeaseInTransaction(db, {
            target: "task_root_ingress",
            targetID: ingressID,
            ownerOccurrenceID,
            now,
            leaseMilliseconds: 120_000,
            leaseID: activationID,
          })
          expect(acquired.acquired).toBe(true)
        })

        await Session.persistMessage({
          info: Message.User.parse({
            id: controlIdentity.messageID,
            sessionID: orchestratorSession.id,
            role: "user",
            author: "orchestrator",
            agent: "orchestrator",
            model: { providerID: "mock", modelID: "mock-model" },
            extra: {
              orchestrator_control_ingress: {
                ingress_id: ingressID,
                predecessor_id: ingressID,
              },
            },
            time: { created: now + 10 },
          }),
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: orchestratorSession.id,
              messageID: controlIdentity.messageID,
              type: "text",
              kind: "user_content",
              source: "system",
              text: "Process task ingress",
            },
          ],
        })
        await Session.beginAssistantReply(
          Message.Assistant.parse({
            id: assistantID,
            sessionID: orchestratorSession.id,
            role: "assistant",
            author: "orchestrator",
            agent: "orchestrator",
            parentID: controlIdentity.messageID,
            acceptedInputMessageIDs: [controlIdentity.messageID],
            activationID,
            providerID: "mock",
            modelID: "mock-model",
            path: { cwd: Instance.directory, root: Instance.worktree },
            cost: 0,
            tokens: { total: 10, input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "stop",
            time: { created: now + 20, completed: now + 30 },
          }),
        )

        const settleAt = now + 40
        const facts = Database.transaction((db) =>
          taskRootIngressFactsInTransaction(db, ingressID, readTaskRootIngressEvidence),
        )
        const projection = reduceTaskRootIngressFacts(facts, settleAt)
        expect(projection.state).toBe("resolved")
        if (projection.state !== "resolved") throw new Error(`Expected resolved state, got ${projection.state}`)

        // Before disposition commits, the physical grant is still active.
        const beforeAuthority = Database.use((db) =>
          controlLeaseAuthorityInTransaction(db, "task_root_ingress", ingressID),
        )
        expect(beforeAuthority?.released).toBe(false)

        recordAbsorbingTaskRootIngressDisposition({
          taskID,
          ingressID,
          expected: projection,
          now: settleAt,
        })

        // Immediately after disposition commits, the physical lease is handed back while immutable grant history stays intact.
        const afterState = Database.use((db) => {
          const authority = controlLeaseAuthorityInTransaction(db, "task_root_ingress", ingressID)
          const active = activeControlLeaseInTransaction(db, "task_root_ingress", ingressID, settleAt)
          const grants = db
            .select()
            .from(EngineControlActivationLeaseGrantTable)
            .where(eq(EngineControlActivationLeaseGrantTable.lease_id, activationID))
            .all()
          return { authority, active, grants }
        })
        expect(afterState.authority?.released).toBe(true)
        expect(afterState.authority?.lease.expires_at).toBe(settleAt)
        expect(afterState.authority?.grant.expires_at).toBe(now + 120_000)
        expect(afterState.active).toBeUndefined()
        expect(afterState.grants.length).toBe(1)

        // Horizontal parity: protocol_delivery terminal settlement & dead-letter hand back their leases atomically too.
        const targetTaskID = Identifier.ascending("task")
        const targetRootSession = await Session.create({ kind: "root", title: "BW-02 protocol delivery target" })
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: targetTaskID,
              project_id: Instance.project.id,
              session_id: targetRootSession.id,
              title: "BW-02 delivery target task",
              request: "Target task for protocol delivery lease verification",
              product_pillar: "code",
              metadata: missionCreatorMetadata,
              time_created: now + 45,
            })
            .run()
        })
        const deliverySourceAssistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          parentID: controlIdentity.messageID,
          sessionID: orchestratorSession.id,
          role: "assistant",
          author: "orchestrator",
          agent: "orchestrator",
          providerID: "mock",
          modelID: "mock-model",
          path: { cwd: Instance.directory, root: Instance.worktree },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 48 },
        })
        const sourcePart = await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: orchestratorSession.id,
          messageID: deliverySourceAssistant.id,
          type: "tool",
          callID: `call-bw02-${Identifier.uuid4First8()}`,
          tool: "scheduler_message",
          state: {
            status: "running",
            input: { message: "Verify atomic protocol_delivery lease handback" },
            time: { start: now + 50 },
          },
        })

        const deliveryReceipt1 = Database.immediateTransaction((db) =>
          enqueueSchedulerMessageInTransaction(db, {
            invocationID: `bw02-deliv-1-${Identifier.uuid4First8()}`,
            kind: "notification",
            source: { kind: "task_scheduler", project_id: Instance.project.id, task_id: taskID, root_session_id: rootSession.id },
            target: { kind: "task_scheduler", project_id: Instance.project.id, task_id: targetTaskID, root_session_id: targetRootSession.id },
            subject: "Terminal delivered lease check",
            sourceMessageID: deliverySourceAssistant.id,
            sourcePartID: sourcePart.id,
            correlationID: "bw02-corr-1",
            threadID: "bw02-thread-1",
            now: now + 55,
          }),
        )
        const owner1 = `owner-1-${Identifier.uuid4First8()}`
        const claimed1 = claimNextSchedulerDelivery({
          actor: "task",
          actorID: targetTaskID,
          ownerID: owner1,
          leaseMilliseconds: 120_000,
          now: now + 60,
        })
        expect(claimed1?.id).toBe(deliveryReceipt1.inboxID)

        Database.immediateTransaction((db) =>
          settleSchedulerDeliveryInTransaction(db, {
            inboxID: deliveryReceipt1.inboxID,
            ownerID: owner1,
            result: { kind: "dead_letter", error_name: "TerminalTestError", message: "Terminal receipt check" },
            now: now + 70,
          }),
        )
        const settledProtocol = Database.use((db) => ({
          authority: controlLeaseAuthorityInTransaction(db, "protocol_delivery", deliveryReceipt1.inboxID),
          active: activeControlLeaseInTransaction(db, "protocol_delivery", deliveryReceipt1.inboxID, now + 70),
        }))
        expect(settledProtocol.authority?.released).toBe(true)
        expect(settledProtocol.active).toBeUndefined()

        const deliveryReceipt2 = Database.immediateTransaction((db) =>
          enqueueSchedulerMessageInTransaction(db, {
            invocationID: `bw02-deliv-2-${Identifier.uuid4First8()}`,
            kind: "notification",
            source: { kind: "task_scheduler", project_id: Instance.project.id, task_id: taskID, root_session_id: rootSession.id },
            target: { kind: "task_scheduler", project_id: Instance.project.id, task_id: targetTaskID, root_session_id: targetRootSession.id },
            subject: "Dead-letter lease check",
            sourceMessageID: deliverySourceAssistant.id,
            sourcePartID: sourcePart.id,
            correlationID: "bw02-corr-2",
            threadID: "bw02-thread-2",
            now: now + 75,
          }),
        )
        const owner2 = `owner-2-${Identifier.uuid4First8()}`
        const claimed2 = claimNextSchedulerDelivery({
          actor: "task",
          actorID: targetTaskID,
          ownerID: owner2,
          leaseMilliseconds: 120_000,
          now: now + 80,
        })
        expect(claimed2?.id).toBe(deliveryReceipt2.inboxID)

        Database.immediateTransaction((db) =>
          deadLetterSchedulerTaskDeliveriesInTransaction(db, {
            taskIDs: [targetTaskID],
            errorName: "TaskClosedError",
            message: "Target task closed",
            now: now + 90,
          }),
        )
        const deadLetterProtocol = Database.use((db) => ({
          authority: controlLeaseAuthorityInTransaction(db, "protocol_delivery", deliveryReceipt2.inboxID),
          active: activeControlLeaseInTransaction(db, "protocol_delivery", deliveryReceipt2.inboxID, now + 90),
        }))
        expect(deadLetterProtocol.authority?.released).toBe(true)
        expect(deadLetterProtocol.active).toBeUndefined()
      },
    })
  })

  test("BW-03: continued_user_input steering context reflects next-step delivery timing accurately", async () => {
    const reminder = SessionRuntimeContext.formatContinuedUserInputText()
    expect(reminder).toContain("<system-reminder>")
    expect(reminder).toContain("delivered for the next step")
    expect(reminder).toContain("Do not assume the user saw the preceding completed assistant response")

    await using project = await memoryProject("r20-bw03-steering-context")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "BW-03 steering context" })
        const messageID = Identifier.ascending("message")
        await Session.persistMessage({
          info: Message.User.parse({
            id: messageID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "chat",
            model: { providerID: "mock", modelID: "mock-model" },
            deliveryLane: "next_step",
            time: { created: Date.now() },
          }),
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID,
              type: "text",
              kind: "user_content",
              source: "user",
              text: "BWSTEER switch focus",
            },
          ],
        })
        const stored = await MessageStore.get({ sessionID: session.id, messageID })
        const contextPart = stored.parts.find(
          (part): part is Message.TextPart => part.type === "text" && part.kind === "context" && part.source === "system",
        )
        expect(contextPart?.text).toBe(reminder)
      },
    })
  })
})
