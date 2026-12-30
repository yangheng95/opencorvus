import { afterEach, describe, expect, test } from "bun:test"
import { Hono } from "hono"
import { randomUUID } from "node:crypto"
import { Instance } from "@/project/instance"
import { Config } from "@/config/config"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { SessionWake } from "@/session/wake"
import { requireTask } from "@/engine/store"
import { prepareTaskRootMessageDelivery } from "@/task-api/task-root-message"
import { UsageLedger } from "@/usage"
import {
  captureContinuousGoalUsage,
  createContinuousGoal,
  goalContinuationIdentity,
  readContinuousGoal,
  requestGoalContinuation,
  updateContinuousGoal,
} from "@/continuous-goal/store"
import { GlobalBus } from "@/bus/global"
import {
  acknowledgeAllMailboxItemsRead,
  acknowledgeMailboxItem,
  deleteMailboxItems,
  recordMailboxMessage,
} from "@/engine/mailbox"
import { MailboxAcknowledgementPayload } from "@/engine/mailbox-event"
import {
  ProviderInUseByAutomationError,
  formatProviderInUseByAutomationMessage,
} from "@/config/automation-model-dependencies"
import { removeProvider } from "@/provider/removal"
import { AutomationTable } from "@/scheduler/automation.sql"
import { AutomationService } from "@/scheduler/automation-service"
import { DeclarativeHooks } from "@/hooks"
import { serverErrorResponse } from "@/server/error-handler"
import { Server } from "@/server/server"
import { toolFailureCauseFromUnknown } from "@/session/tool-failure-cause"
import {
  compactionControlFailurePayload,
  summaryControlFailure,
} from "@/session/loop-compaction-control"
import { Database } from "@/storage/db"
import { Identifier } from "@/id/id"
import { missionOwner, taskOwner } from "./fixture/continuous-goal-owner"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

function recordUsage(sessionID: string, total: number, onRecorded?: (id: string) => void) {
  UsageLedger.record({
    providerID: "r31-provider",
    modelID: "r31-model",
    sessionID,
    messageID: Identifier.ascending("message"),
    tokens: {
      total,
      input: Math.floor(total / 2),
      output: total - Math.floor(total / 2),
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
    costUSD: 0,
    onRecorded,
  })
}

async function persistUserMessage(input: {
  sessionID: string
  id?: string
  author?: string
  text: string
  extra?: Record<string, unknown>
  createdAt?: number
}) {
  const id = input.id ?? Identifier.ascending("message")
  const created = input.createdAt ?? Date.now()
  const info: Message.User = {
    id,
    sessionID: input.sessionID,
    role: "user",
    time: { created },
    agent: "default",
    model: { providerID: "r31-provider", modelID: "r31-model" },
    ...(input.author ? { author: input.author } : {}),
    ...(input.extra ? { extra: input.extra } : {}),
  }
  await Session.updateMessage(info)
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: input.sessionID,
    messageID: id,
    type: "text",
    text: input.text,
  })
  return info
}

async function persistAssistantMessage(input: {
  sessionID: string
  parentID: string
  createdAt?: number
  completedAt?: number
  finish?: string
}) {
  const id = Identifier.ascending("message")
  const created = input.createdAt ?? Date.now()
  const info: Message.Assistant = {
    id,
    sessionID: input.sessionID,
    role: "assistant",
    author: "mission",
    parentID: input.parentID,
    time: { created, ...(input.completedAt ? { completed: input.completedAt } : {}) },
    modelID: "r31-model",
    providerID: "r31-provider",
    mode: "default",
    agent: "mission",
    path: { cwd: Instance.directory, root: Instance.directory },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    ...(input.finish ? { finish: input.finish } : {}),
  }
  await Session.updateMessage(info)
  return info
}

describe("Round 31 Slice CU Backend Remediation", () => {
  test("CU-01: final budgeted Task turn attributes Orchestrator and Worker usage after Task-root delivery and keeps post-limit human turns unattributed", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
      const { owner, root } = await taskOwner()
      const task = requireTask(owner.id)
      const orchestrator = await Session.create({
        parentID: root.id,
        kind: "orchestrator",
        title: "CU-01 Orchestrator",
      })
      const worker = await Session.create({
        parentID: orchestrator.id,
        kind: "delegated-worker",
        title: "CU-01 Delegated Worker",
      })

      const created = createContinuousGoal(
        owner,
        { requestID: "cu01-task-create", objective: "Complete Task objective within 1 turn", turnBudget: 1 },
        "user",
      )
      expect(created.status).toBe("active")

      // Admit the final budgeted turn; projection immediately transitions to budget_limited (turn_budget).
      const continuation = requestGoalContinuation(owner, created, "frontier-turn-1")
      const { messageID } = goalContinuationIdentity(continuation)
      const afterAdmission = readContinuousGoal(owner)!
      expect(afterAdmission.status).toBe("budget_limited")
      expect(afterAdmission.reason).toBe("turn_budget")
      expect(afterAdmission.turnsAccepted).toBe(1)

      // Persist the goal-controller wake on Task root, then move it into Orchestrator via real delivery.
      await persistUserMessage({
        sessionID: root.id,
        id: messageID,
        author: "goal-controller",
        text: "Continue task objective",
        extra: SessionWake.reasonExtra({
          source: "continuous_goal",
          goalID: created.id,
          revision: created.revision,
          requestID: continuation.id,
        }),
      })
      const commitDelivery = await prepareTaskRootMessageDelivery({
        task,
        messageID,
        orchestratorSessionID: orchestrator.id,
      })
      commitDelivery()

      // Both Orchestrator and delegated Worker usage during the admitted final turn must attribute to the goal.
      const captureOrchestrator = captureContinuousGoalUsage(orchestrator.id)
      expect(captureOrchestrator).toBeDefined()
      recordUsage(orchestrator.id, 240, captureOrchestrator)

      const captureWorker = captureContinuousGoalUsage(worker.id)
      expect(captureWorker).toBeDefined()
      recordUsage(worker.id, 160, captureWorker)

      const withUsage = readContinuousGoal(owner)!
      expect(withUsage.tokensUsed).toBe(400)

      // Raising turnBudget while setting tokenBudget below recorded tokensUsed keeps goal budget_limited by token_budget.
      const tightened = updateContinuousGoal(
        owner,
        {
          requestID: "cu01-tighten-token-budget",
          goalID: withUsage.id,
          expectedRevision: withUsage.revision,
          status: "active",
          reason: "Tighten token budget after final turn usage",
          turnBudget: 3,
          tokenBudget: 350,
        },
        "user",
      )
      expect(tightened.status).toBe("budget_limited")
      expect(tightened.reason).toBe("token_budget")
      expect(tightened.tokensUsed).toBe(400)

      // A subsequent manual human turn after budget_limited must NOT drain the goal's token budget.
      const humanFollowUp = await persistUserMessage({
        sessionID: root.id,
        author: "user",
        text: "Manual follow-up after budget limit",
        createdAt: Date.now() + 50,
      })
      const commitHuman = await prepareTaskRootMessageDelivery({
        task,
        messageID: humanFollowUp.id,
        orchestratorSessionID: orchestrator.id,
      })
      commitHuman()

      const captureAfterHuman = captureContinuousGoalUsage(orchestrator.id)
      expect(captureAfterHuman).toBeUndefined()
      recordUsage(orchestrator.id, 999, captureAfterHuman)
      expect(readContinuousGoal(owner)!.tokensUsed).toBe(400)
      },
    })
  })

  test("CU-01: crash-recovered Mission reply attributes final budgeted goal turn while recovered post-limit human turn stays unattributed", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
      const { owner, session, missionID } = await missionOwner()
      const created = createContinuousGoal(
        owner,
        { requestID: "cu01-mission-create", objective: "Finish Mission turn across crash recovery", turnBudget: 1 },
        "user",
      )
      const continuation = requestGoalContinuation(owner, created, "mission-frontier-1")
      const { messageID } = goalContinuationIdentity(continuation)
      expect(readContinuousGoal(owner)!.status).toBe("budget_limited")

      const t0 = Date.now()
      await persistUserMessage({
        sessionID: session.id,
        id: messageID,
        author: "goal-controller",
        text: "Continue Mission objective",
        createdAt: t0,
        extra: SessionWake.reasonExtra({
          source: "continuous_goal",
          goalID: created.id,
          revision: created.revision,
          requestID: continuation.id,
        }),
      })
      // First crash before any usage row was persisted.
      const interrupted1 = await persistAssistantMessage({
        sessionID: session.id,
        parentID: messageID,
        createdAt: t0 + 10,
      })
      const recovery1 = await persistUserMessage({
        sessionID: session.id,
        author: "OpenCorvus runtime recovery",
        text: "Recover interrupted Mission turn #1",
        createdAt: t0 + 20,
        extra: SessionWake.reasonExtra({
          source: "mission.process_recovery",
          version: 3,
          missionID,
          occurrenceID: Identifier.ascending("session_control"),
          openedEventID: Identifier.ascending("protocol_event"),
          deadOwnerGeneration: "cal_test_1",
          interruptedFrontierDigest: SessionWake.recoveryFrontierDigest([interrupted1.id]),
          interruptedAssistantMessageIDs: [interrupted1.id],
        }),
      })
      // Second crash during first recovery wake to verify transitive lineage tracing.
      const interrupted2 = await persistAssistantMessage({
        sessionID: session.id,
        parentID: recovery1.id,
        createdAt: t0 + 30,
      })
      await persistUserMessage({
        sessionID: session.id,
        author: "OpenCorvus runtime recovery",
        text: "Recover interrupted Mission turn #2",
        createdAt: t0 + 40,
        extra: SessionWake.reasonExtra({
          source: "mission.process_recovery",
          version: 3,
          missionID,
          occurrenceID: Identifier.ascending("session_control"),
          openedEventID: Identifier.ascending("protocol_event"),
          deadOwnerGeneration: "cal_test_2",
          interruptedFrontierDigest: SessionWake.recoveryFrontierDigest([interrupted2.id]),
          interruptedAssistantMessageIDs: [interrupted2.id],
        }),
      })

      const captureRecovered = captureContinuousGoalUsage(session.id)
      expect(captureRecovered).toBeDefined()
      recordUsage(session.id, 320, captureRecovered)
      expect(readContinuousGoal(owner)!.tokensUsed).toBe(320)

      // A manual human turn submitted after budget_limited stays unattributed even if it also crashes and recovers.
      const humanMsg = await persistUserMessage({
        sessionID: session.id,
        author: "user",
        text: "Human message after goal exhausted turn budget",
        createdAt: t0 + 200,
      })
      const interruptedHuman = await persistAssistantMessage({
        sessionID: session.id,
        parentID: humanMsg.id,
        createdAt: t0 + 210,
      })
      await persistUserMessage({
        sessionID: session.id,
        author: "OpenCorvus runtime recovery",
        text: "Recover interrupted human turn",
        createdAt: t0 + 220,
        extra: SessionWake.reasonExtra({
          source: "mission.process_recovery",
          version: 3,
          missionID,
          occurrenceID: Identifier.ascending("session_control"),
          openedEventID: Identifier.ascending("protocol_event"),
          deadOwnerGeneration: "cal_test_3",
          interruptedFrontierDigest: SessionWake.recoveryFrontierDigest([interruptedHuman.id]),
          interruptedAssistantMessageIDs: [interruptedHuman.id],
        }),
      })

      const capturePostLimitHuman = captureContinuousGoalUsage(session.id)
      expect(capturePostLimitHuman).toBeUndefined()
      expect(readContinuousGoal(owner)!.tokensUsed).toBe(320)
      },
    })
  })

  test("CU-02: single, read-all, and bulk-delete mailbox acknowledgements emit canonical MailboxAcknowledgementPayload frames on GlobalBus", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
      const { owner, root } = await taskOwner()
      const msg1 = recordMailboxMessage({
        taskID: owner.id,
        sessionID: root.id,
        agentID: "worker-1",
        expertSquadID: "base",
        category: "status",
        subject: "Update 1",
        body: "First mailbox update",
        attention: false,
        evidenceLocators: [],
        summary: "Update 1",
        correlationID: "cu02-msg-1",
      })
      const msg2 = recordMailboxMessage({
        taskID: owner.id,
        sessionID: root.id,
        agentID: "worker-1",
        expertSquadID: "base",
        category: "status",
        subject: "Update 2",
        body: "Second mailbox update",
        attention: false,
        evidenceLocators: [],
        summary: "Update 2",
        correlationID: "cu02-msg-2",
      })
      const msg3 = recordMailboxMessage({
        taskID: owner.id,
        sessionID: root.id,
        agentID: "worker-1",
        expertSquadID: "base",
        category: "notification",
        subject: "Update 3",
        body: "Third mailbox update",
        attention: true,
        evidenceLocators: [],
        summary: "Update 3",
        correlationID: "cu02-msg-3",
      })

      const received: Array<{ directory?: string; payload: { type: string; properties: unknown } }> = []
      const onGlobalEvent = (event: { directory?: string; payload: { type: string; properties: unknown } }) => {
        if (event.payload?.type === "mailbox.acknowledged") received.push(event)
      }
      GlobalBus.on("event", onGlobalEvent)
      try {
        const readReceipt = acknowledgeMailboxItem({ messageID: msg1.id, action: "read" })
        expect(readReceipt).toMatchObject({ changed: true, messageID: msg1.id, action: "read" })
        expect(typeof readReceipt.eventID).toBe("string")

        const archiveReceipt = acknowledgeMailboxItem({ messageID: msg1.id, action: "archive" })
        expect(archiveReceipt).toMatchObject({ changed: true, messageID: msg1.id, action: "archive" })

        const restoreReceipt = acknowledgeMailboxItem({ messageID: msg1.id, action: "restore" })
        expect(restoreReceipt).toMatchObject({ changed: true, messageID: msg1.id, action: "restore" })

        const readAllReceipt = acknowledgeAllMailboxItemsRead()
        expect(readAllReceipt).toEqual({ changedCount: 2 })

        const deleteReceipt = deleteMailboxItems({ messageIDs: [msg1.id, msg2.id, msg3.id] })
        expect(deleteReceipt).toEqual({ changedCount: 3 })
      } finally {
        GlobalBus.off("event", onGlobalEvent)
      }

      // 3 single acks + 2 read-all acks + 3 delete acks = 8 canonical per-item frames.
      expect(received).toHaveLength(8)
      const parsedFrames = received.map((frame) => {
        expect(frame.directory).toBe("global")
        return MailboxAcknowledgementPayload.parse(frame.payload.properties)
      })
      const summaryKeys = parsedFrames.map((frame) => `${frame.taskID}:${frame.messageID}:${frame.action}`)
      expect(summaryKeys.slice(0, 3)).toEqual([
        `${owner.id}:${msg1.id}:read`,
        `${owner.id}:${msg1.id}:archive`,
        `${owner.id}:${msg1.id}:restore`,
      ])
      expect(summaryKeys.slice(3, 5).sort()).toEqual([
        `${owner.id}:${msg2.id}:read`,
        `${owner.id}:${msg3.id}:read`,
      ].sort())
      expect(summaryKeys.slice(5, 8)).toEqual([
        `${owner.id}:${msg1.id}:delete`,
        `${owner.id}:${msg2.id}:delete`,
        `${owner.id}:${msg3.id}:delete`,
      ])
      },
    })
  })

  test("CU-03: ProviderInUseByAutomationError reports paused/mixed automation states accurately and advises updating or deleting bindings", async () => {
    expect(
      formatProviderInUseByAutomationMessage({
        operation: "remove",
        providerID: "prov-a",
        scope: "global",
        bindings: [{ definitionID: "auto_paused", status: "paused" }],
      }),
    ).toBe(
      'Cannot remove provider "prov-a" from global scope while paused scheduled automation(s) bind it: auto_paused. Update their model binding or delete those automations first.',
    )

    expect(
      formatProviderInUseByAutomationMessage({
        operation: "config_unavailable",
        providerID: "prov-a",
        scope: "project",
        bindings: [
          { definitionID: "auto_b", status: "paused" },
          { definitionID: "auto_a", status: "active" },
        ],
      }),
    ).toBe(
      'Cannot make provider "prov-a" unavailable in project scope while active and paused scheduled automation(s) bind it: auto_a, auto_b. Update their model binding or delete those automations first.',
    )

    expect(
      formatProviderInUseByAutomationMessage({
        operation: "disconnect",
        providerID: "prov-a",
        scope: "global",
        bindings: [{ definitionID: "auto_active", status: "active" }],
      }),
    ).toBe(
      'Cannot disconnect credentials for provider "prov-a" while active scheduled automation(s) depend on it: auto_active. Update their model binding or delete those automations first.',
    )

    const providerID = `cu03prov_${crypto.randomUUID().slice(0, 8)}`
    const modelID = "cu03-model"
    const pausedAutoID = Identifier.ascending("automation")
    let globalAdded = false
    const app = Server.App()
    const jsonRequest = (method: string, route: string, body: unknown) =>
      app.request(route, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })

    try {
      const seeded = await jsonRequest("PATCH", "/global/config", {
        provider: {
          [providerID]: {
            name: "CU-03 Test Provider",
            npm: "@ai-sdk/openai-compatible",
            options: { baseURL: "http://127.0.0.1:9/v1", apiKey: "test-key" },
            models: { [modelID]: { name: "CU-03 Model" } },
          },
        },
      })
      expect(seeded.status).toBe(200)
      globalAdded = true

      const now = Date.now()
      Database.immediateTransaction((db) => {
        db.insert(AutomationTable)
          .values({
            id: pausedAutoID,
            definition_id: pausedAutoID,
            revision: 1,
            project_id: null,
            session_id: null,
            name: "CU-03 Paused Schedule",
            kind: "recurring",
            scope: "global",
            status: "paused",
            prompt: "Reply ok",
            recurrence: "DTSTART:20301230T000000Z\nRRULE:FREQ=DAILY",
            agent: "default",
            model_provider_id: providerID,
            model_id: modelID,
            reasoning_effort: null,
            execution_mode: "worktree",
            time_created: now,
          })
          .run()
      })

      const patchRes = await jsonRequest("PATCH", "/global/config", {
        disabled_providers: [providerID],
      })
      expect(patchRes.status).toBe(409)
      const patchBody = await patchRes.json()
      expect(patchBody).toEqual({
        name: ProviderInUseByAutomationError.name,
        data: {
          providerID,
          scope: "global",
          automationIDs: [pausedAutoID],
          message: `Cannot make provider "${providerID}" unavailable in global scope while paused scheduled automation(s) bind it: ${pausedAutoID}. Update their model binding or delete those automations first.`,
        },
      })

      let caught: unknown
      try {
        await removeProvider({ providerID, scope: "global" })
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(ProviderInUseByAutomationError)
      const errObj = (caught as InstanceType<typeof ProviderInUseByAutomationError>).toObject()
      expect(errObj.data.message).toBe(
        `Cannot remove provider "${providerID}" from global scope while paused scheduled automation(s) bind it: ${pausedAutoID}. Update their model binding or delete those automations first.`,
      )
    } finally {
      try {
        AutomationService.remove(pausedAutoID, pausedAutoID)
      } catch {}
      if (globalAdded) {
        await jsonRequest("PATCH", "/global/config", {
          provider: { [providerID]: null },
        }).catch(() => undefined)
        await Config.getGlobal().catch(() => undefined)
      }
    }
  }, 60_000)

  test("CU-04: fail-closed HTTP hook failures classify as causeClass=http with sanitized httpStatus while preserving policy and command classifications", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const pathname = new URL(req.url).pathname
        if (pathname === "/error-500") {
          return new Response("SECRET_UPSTREAM_BODY_TOKEN_999", {
            status: 500,
            headers: { "x-internal-secret": "top-secret-header" },
          })
        }
        if (pathname === "/policy-403") {
          return new Response("Blocked by upstream policy", { status: 403 })
        }
        if (pathname === "/malformed-200") {
          return new Response('{"decision":"allow",', {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        }
        return new Response("ok", { status: 200 })
      },
    })

    try {
      const base = `http://127.0.0.1:${server.port}`

      // 1. HTTP 500 fail-closed -> causeClass: "http", sanitized httpStatus: 500
      let http500Err: unknown
      try {
        await DeclarativeHooks.dispatchPluginLifecycle({
          name: "tool.execute.before",
          inlineHooks: {
            PreToolUse: [{ type: "http", url: `${base}/error-500`, allow_private_network: true, fail_closed: true }],
          },
          input: { tool: "write", sessionID: "ses_cu04_1", callID: "call_1" },
          output: { args: { filePath: "demo.txt" } },
        })
      } catch (error) {
        http500Err = error
      }
      expect(http500Err).toBeInstanceOf(DeclarativeHooks.DeclarativeHookBlockedError)
      const typedHttp500 = http500Err as InstanceType<typeof DeclarativeHooks.DeclarativeHookBlockedError>
      expect(typedHttp500.causeClass).toBe("http")
      expect(typedHttp500.httpStatus).toBe(500)

      const app = new Hono()
      app.onError(serverErrorResponse)
      app.post("/hook-http-500", () => {
        throw typedHttp500
      })
      const httpRes = await app.request("/hook-http-500", { method: "POST" })
      expect(httpRes.status).toBe(403)
      const wireBody = await httpRes.json()
      expect(wireBody).toEqual({
        name: "DeclarativeHookBlockedError",
        data: {
          event: "PreToolUse",
          causeClass: "http",
          httpStatus: 500,
          message: "Request blocked because a fail-closed HTTP declarative hook failed with status 500 on PreToolUse.",
        },
      })

      // Tool failure cause and compaction control round-trip preserve causeClass="http" and httpStatus=500.
      const failureCause = toolFailureCauseFromUnknown({
        error: typedHttp500,
        originSite: "tool.execute.before",
        classification: "policy",
      })
      expect(failureCause.message).toBe(
        "Request blocked because a fail-closed HTTP declarative hook failed with status 500 on PreToolUse.",
      )
      expect((failureCause.data as Record<string, unknown>)?.canonical_error_metadata).toEqual({
        event: "PreToolUse",
        causeClass: "http",
        httpStatus: 500,
      })

      const compactPayload = compactionControlFailurePayload(typedHttp500)
      const reconstructed = summaryControlFailure({
        id: "sc_cu04",
        sessionID: "ses_cu04_1",
        kind: "compaction",
        status: "failed",
        payload: compactPayload ?? {},
        timeCreated: Date.now(),
        timeUpdated: Date.now(),
      } as never)
      expect(reconstructed).toBeInstanceOf(DeclarativeHooks.DeclarativeHookBlockedError)
      if (reconstructed instanceof DeclarativeHooks.DeclarativeHookBlockedError) {
        expect(reconstructed.causeClass).toBe("http")
        expect(reconstructed.httpStatus).toBe(500)
      }

      // 2. HTTP 403 -> policy decision preserves causeClass: "policy"
      let policyErr: unknown
      try {
        await DeclarativeHooks.dispatchPluginLifecycle({
          name: "tool.execute.before",
          inlineHooks: {
            PreToolUse: [{ type: "http", url: `${base}/policy-403`, allow_private_network: true, fail_closed: false }],
          },
          input: { tool: "write", sessionID: "ses_cu04_2", callID: "call_2" },
          output: { args: { filePath: "demo.txt" } },
        })
      } catch (error) {
        policyErr = error
      }
      expect(policyErr).toBeInstanceOf(DeclarativeHooks.DeclarativeHookBlockedError)
      expect((policyErr as InstanceType<typeof DeclarativeHooks.DeclarativeHookBlockedError>).toObject()).toEqual({
        name: "DeclarativeHookBlockedError",
        data: {
          event: "PreToolUse",
          causeClass: "policy",
          message: "Request blocked by a declarative hook on PreToolUse.",
        },
      })

      // 3. HTTP 200 malformed JSON fail-closed -> causeClass: "http", httpStatus: 200
      let malformedErr: unknown
      try {
        await DeclarativeHooks.dispatchPluginLifecycle({
          name: "tool.execute.before",
          inlineHooks: {
            PreToolUse: [{ type: "http", url: `${base}/malformed-200`, allow_private_network: true, fail_closed: true }],
          },
          input: { tool: "write", sessionID: "ses_cu04_3", callID: "call_3" },
          output: { args: { filePath: "demo.txt" } },
        })
      } catch (error) {
        malformedErr = error
      }
      expect(malformedErr).toBeInstanceOf(DeclarativeHooks.DeclarativeHookBlockedError)
      const typedMalformed = malformedErr as InstanceType<typeof DeclarativeHooks.DeclarativeHookBlockedError>
      expect(typedMalformed.causeClass).toBe("http")
      expect(typedMalformed.httpStatus).toBe(200)

      // 4. Failing shell command hook -> keeps causeClass: "command" with no httpStatus
      let cmdErr: unknown
      try {
        await DeclarativeHooks.dispatchPluginLifecycle({
          name: "tool.execute.before",
          inlineHooks: {
            PreToolUse: [
              {
                command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify("process.exit(1)")}`,
                fail_closed: true,
              },
            ],
          },
          input: { tool: "write", sessionID: "ses_cu04_4", callID: "call_4" },
          output: { args: { filePath: "demo.txt" } },
        })
      } catch (error) {
        cmdErr = error
      }
      expect(cmdErr).toBeInstanceOf(DeclarativeHooks.DeclarativeHookBlockedError)
      expect((cmdErr as InstanceType<typeof DeclarativeHooks.DeclarativeHookBlockedError>).toObject()).toEqual({
        name: "DeclarativeHookBlockedError",
        data: {
          event: "PreToolUse",
          causeClass: "command",
          message: "Request blocked because a fail-closed declarative hook failed on PreToolUse.",
        },
      })
    } finally {
      server.stop(true)
    }
  }, 30_000)
})
