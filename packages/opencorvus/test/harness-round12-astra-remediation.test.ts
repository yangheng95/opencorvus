import { describe, expect, test } from "bun:test"
import path from "node:path"
import fs from "node:fs/promises"
import yargs from "yargs"
import { Database, eq } from "@/storage/db"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionTable } from "@/session/session.sql"
import { SessionPromptState } from "@/session/prompt/state"
import { prepareTaskCreateDirectory } from "@/server/task-create-preflight"
import { OwnedPromptControllersError } from "@/engine/runtime"
import {
  reduceTaskRootIngressFacts,
  type TaskRootIngressFacts,
} from "@/engine/task-root-ingress-reducer"
import { recordAbsorbingTaskRootIngressDisposition } from "@/engine/task-root-disposition"
import { taskRootIngressFactsInTransaction } from "@/engine/task-root-fact-store"
import { recordTaskInfrastructureErrorInTransaction } from "@/engine/persist"
import { recordTaskRootIngressDispositionInTransaction } from "@/engine/task-root-ingress-disposition"
import { controlPreflight, currentOrchestratorControlMessage } from "@/orchestrator/orchestrator-control"
import { prepareTaskRootMessageDelivery } from "@/task-api/task-root-message"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import {
  EngineTaskRootIngressPolicyTable,
  EngineTaskRootIngressTable,
  EngineTaskTable,
} from "@/engine/engine.sql"
import { TaskRootIngressDebugProjection } from "@/engine/model-task"
import { Identifier } from "@/id/id"
import { Server } from "@/server/server"
import * as Automation from "@/scheduler/automation/commands"
import { AutomationTable } from "@/scheduler/automation.sql"
import {
  coerceSingleChoice,
  coerceSingleString,
  parseCliPageLimit,
} from "@/cli/cmd/attach-options"
import { ConfigCommand } from "@/cli/cmd/config"
import { encodeDbJsonCell, formatDbQueryOutput } from "@/cli/cmd/db"
import { SandboxCommand } from "@/cli/cmd/sandbox"
import { assertValidCliBooleanFlags, executionInvocation } from "@/cli/run-error"
import { BrowserUseService } from "@/browser-use/service"
import { Config } from "@/config/config"
import { memoryDirectory, memoryProject } from "./fixture/memory"

describe("Round 12 Astra Slices AO–AR positive contract suite", () => {
  test("AO-01: prepareTaskCreateDirectory rejects Git initialization with 409 OwnedPromptControllersError when directory has a live prompt owner", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "AO-01 live prompt" })
        const owner = SessionPromptState.start(session.id, session.directory)!
        try {
          let caught: unknown
          try {
            await prepareTaskCreateDirectory({ directory: project.path, initGit: true })
          } catch (error) {
            caught = error
          }
          expect(OwnedPromptControllersError.isInstance(caught as Error)).toBe(true)
          expect((caught as { data?: { operation?: string } }).data?.operation).toBe("Git initialization")
          const gitExists = await fs
            .access(path.join(project.path, ".git"))
            .then(() => true)
            .catch(() => false)
          expect(gitExists).toBe(false)
        } finally {
          SessionPromptState.finish(session.id, owner, session.directory)
        }
      },
    })
  })

  test("AO-02: fresh-conversation controlPreflight atomically moves accepted root participant message into Orchestrator session", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const now = Date.now()
        const taskID = Identifier.ascending("task")
        const rootSession = await Session.create({ kind: "root", title: "AO-02 root" })
        const orchestratorSession = await Session.create({
          kind: "orchestrator",
          parentID: rootSession.id,
          title: "AO-02 orchestrator",
        })
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: rootSession.id,
              title: "AO-02 task",
              request: "AO-02 original brief",
              product_pillar: "code",
              time_created: now,
            })
            .run()
        })
        const rootMsgID = Identifier.ascending("message")
        const partID = Identifier.ascending("part")
        const rootInfo = Message.User.parse({
          id: rootMsgID,
          sessionID: rootSession.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "orchestrator",
          model: { providerID: "mock", modelID: "mock-1" },
        })
        const rootPart = Message.TextPart.parse({
          id: partID,
          sessionID: rootSession.id,
          messageID: rootMsgID,
          type: "text",
          text: "first follow-up after early stop",
        })
        Database.immediateTransaction(() => {
          Session.persistMessageWithCommitInTransaction({ info: rootInfo, parts: [rootPart] }, () => {})
        })
        const taskRow = Database.use((db) =>
          db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get(),
        )!
        const commitDelivery = await prepareTaskRootMessageDelivery({
          task: taskRow,
          messageID: rootMsgID,
          orchestratorSessionID: orchestratorSession.id,
        })
        const wakeID = Identifier.deterministic("artifact", `ao02-wake-${taskID}`)
        const control = currentOrchestratorControlMessage(
          {
            type: "user_message",
            rootMessage: { messageID: rootMsgID, text: "first follow-up after early stop", source: "api" },
          } as never,
          taskID,
          wakeID,
          wakeID,
        )
        expect(control).toBeDefined()
        const creatorInfo = Message.User.parse({
          id: Identifier.ascending("message"),
          sessionID: orchestratorSession.id,
          role: "user",
          author: "user",
          time: { created: now + 1 },
          agent: "orchestrator",
          model: { providerID: "mock", modelID: "mock-1" },
        })
        const creatorPart = Message.TextPart.parse({
          id: Identifier.ascending("part"),
          sessionID: orchestratorSession.id,
          messageID: creatorInfo.id,
          type: "text",
          text: "Task brief creator message",
        })
        const controlInfo = Message.User.parse({
          id: control!.messageID,
          sessionID: orchestratorSession.id,
          role: "user",
          author: "orchestrator",
          time: { created: now + 3 },
          agent: "orchestrator",
          model: { providerID: "mock", modelID: "mock-1" },
          extra: control!.extra,
        })
        const controlPart = Message.TextPart.parse({
          id: control!.partID,
          sessionID: orchestratorSession.id,
          messageID: controlInfo.id,
          type: "text",
          text: control!.text,
          kind: "control",
          source: "system",
        })
        Database.immediateTransaction(() => {
          Session.persistMessageWithCommitInTransaction({ info: creatorInfo, parts: [creatorPart] }, () => {})
          controlPreflight(control!, commitDelivery)(controlInfo, [controlPart])
          Session.persistMessageWithCommitInTransaction({ info: controlInfo, parts: [controlPart] }, () => {})
        })
        const moved = await MessageStore.get({ sessionID: orchestratorSession.id, messageID: rootMsgID })
        expect(moved.info.sessionID).toBe(orchestratorSession.id)
        expect(MessageStore.latestPosition(orchestratorSession.id, "user")?.id).toBe(control!.messageID)
      },
    })
  })

  test("AO-03: committed runtime_error exhaustion preserves reason through reducer, fact store, debug schema, and rescan", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const now = Date.now()
        const taskID = Identifier.ascending("task")
        const session = await Session.create({ kind: "root", title: "AO-03 task" })
        const policyID = Identifier.deterministic("artifact", `ao03-policy-${taskID}`)
        const ingressID = Identifier.deterministic("artifact", `ao03-ingress-${taskID}`)
        const runtimeGateID = Identifier.deterministic(
          "artifact",
          `task-control-operator-gate-v2\0${ingressID}\0exhausted\0runtime`,
        )

        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: session.id,
              title: "AO-03 runtime exhaustion",
              request: "AO-03 probe",
              product_pillar: "code",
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
          recordTaskInfrastructureErrorInTransaction(db, {
            id: runtimeGateID,
            taskID,
            component: "orchestrator-runtime",
            operation: "surface-operator-gated-ingress",
            reason: "ProviderError: AO deliberate streamed invalid request",
            errorName: "ProviderError",
            sessionID: session.id,
            context: { ingressID, state: "exhausted", gateReason: "runtime_error" },
            now,
          })
          recordTaskRootIngressDispositionInTransaction(db, {
            taskID,
            ingressID,
            executionEpoch: 1,
            disposition: "exhausted",
            evidenceIDs: [runtimeGateID],
            now,
          })
        })

        const facts: TaskRootIngressFacts = Database.transaction((db) =>
          taskRootIngressFactsInTransaction(db, ingressID),
        )
        expect(facts.exhaustedDisposition?.reason).toBe("runtime_error")
        const projection = reduceTaskRootIngressFacts(facts, now)
        if (projection.state !== "exhausted") throw new Error(`Expected exhausted ingress, got ${projection.state}`)
        expect(projection).toEqual({ state: "exhausted", reason: "runtime_error" })
        const debugParsed = TaskRootIngressDebugProjection.safeParse({
          status: "available",
          entries: [
            {
              ingressID,
              source: "task",
              sourceID: taskID,
              executionEpoch: 1,
              sequence: 1,
              acceptedAt: now,
              activationIDs: [],
              activations: [],
              semanticTurnIDs: [],
              semanticAttemptIDs: [],
              decisions: [],
              projection,
            },
          ],
        })
        expect(debugParsed.success).toBe(true)

        // Repeated disposition surfacing reuses committed runtime evidence without throwing drift errors.
        recordAbsorbingTaskRootIngressDisposition({
          taskID,
          ingressID,
          expected: projection,
          now: now + 1000,
        })
        const afterFacts = Database.transaction((db) => taskRootIngressFactsInTransaction(db, ingressID))
        expect(afterFacts.exhaustedDisposition?.evidenceIDs).toEqual([runtimeGateID])
        expect(afterFacts.exhaustedDisposition?.reason).toBe("runtime_error")
      },
    })
  })

  test("AO-04: duplicate Session.setArchived preserves original time_archived while still allowing restore and rearchive", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "AO-04 archive target" })
        const firstTime = 1798350907882
        const first = await Session.setArchived({ sessionID: session.id, time: firstTime })
        expect(first.time.archived).toBe(firstTime)

        const second = await Session.setArchived({ sessionID: session.id, time: firstTime + 500 })
        expect(second.time.archived).toBe(firstTime)
        const storedRow = Database.use((db) =>
          db.select({ archived: SessionTable.time_archived }).from(SessionTable).where(eq(SessionTable.id, session.id)).get(),
        )
        expect(storedRow?.archived).toBe(firstTime)

        const restored = await Session.setArchived({ sessionID: session.id, time: null })
        expect(restored.time.archived).toBeUndefined()

        const rearchived = await Session.setArchived({ sessionID: session.id, time: firstTime + 1000 })
        expect(rearchived.time.archived).toBe(firstTime + 1000)
      },
    })
  })

  test("AO-05, AO-06, AO-07: Mission delete validates conflicting archive timestamps on replay, sidebar/title PATCH schemas are strict, and GET /question OpenAPI matches project scope", async () => {
    await using project = await memoryProject()
    const app = Server.App()
    const dirQ = encodeURIComponent(project.path)

    // AO-06: create sidebar chat session and verify strict PATCH validation
    const createChat = await app.request(`/coding/chat/session?directory=${dirQ}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestID: "ao06-chat" }),
    })
    expect(createChat.status).toBe(201)
    const { session: chat } = (await createChat.json()) as { session: { id: string; title: string } }

    const archiveOnlyPatch = await app.request(`/coding/chat/session/${chat.id}?directory=${dirQ}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ archived: true }),
    })
    expect(archiveOnlyPatch.status).toBe(400)

    const mixedPatch = await app.request(`/coding/chat/session/${chat.id}?directory=${dirQ}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Renamed", archived: true }),
    })
    expect(mixedPatch.status).toBe(400)

    const validRename = await app.request(`/coding/chat/session/${chat.id}?directory=${dirQ}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Valid Renamed" }),
    })
    expect(validRename.status).toBe(200)
    const renamedBody = (await validRename.json()) as { session: { title: string } }
    expect(renamedBody.session.title).toBe("Valid Renamed")

    // AO-05 & AO-06: Mission draft title strict check and conflicting archive timestamp check even after deletion
    const createDraft = await app.request(`/mission/draft?directory=${dirQ}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "AO-05 draft title",
        request: "AO-05 draft",
        productPillar: "work",
        requestID: "ao05-draft",
      }),
    })
    expect(createDraft.status).toBe(200)
    const draft = (await createDraft.json()) as { missionID: string }

    const badMissionTitle = await app.request(`/mission/${draft.missionID}/title?directory=${dirQ}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Updated", archived: true }),
    })
    expect(badMissionTitle.status).toBe(400)

    const deleteDraft = await app.request(`/mission/${draft.missionID}?directory=${dirQ}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ surface: "api", reason: "AO-05 cleanup" }),
    })
    expect(deleteDraft.status).toBe(200)

    const conflictingReplay = await app.request(
      `/mission/${draft.missionID}?directory=${dirQ}&expectedArchivedAt=15`,
      {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ surface: "api", reason: "AO-05 replay", expectedArchivedAt: 10 }),
      },
    )
    expect(conflictingReplay.status).toBe(400)
    const conflictPayload = (await conflictingReplay.json()) as { errors?: Array<{ message?: string }>; message?: string }
    expect(JSON.stringify(conflictPayload)).toContain("Conflicting archive timestamps")

    // AO-07: live OpenAPI /doc describes GET /question as project-directory scoped
    const docRes = await app.request("/doc")
    expect(docRes.status).toBe(200)
    const doc = (await docRes.json()) as { paths?: Record<string, { get?: { description?: string } }> }
    expect(doc.paths?.["/question"]?.get?.description).toContain("selected project directory")
  })

  test("AP-02: pure status-only pause succeeds when a registered project directory is temporarily missing", async () => {
    await using project = await memoryProject()
    let projectID = ""
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        projectID = Instance.project.id
      },
    })
    const created = await Automation.create(
      {
        name: "AP-02 missing dir pause",
        prompt: "Check status",
        target: { scope: "project", projectIds: [projectID] },
        recurrence: "DTSTART:20301228T130000Z\nRRULE:FREQ=DAILY",
      },
      "ap02-create",
    )
    expect(created.id).toMatch(/^atm_/)
    expect(created.revisionId).toBe(created.id)

    await Instance.disposeAll()
    const movedPath = `${project.path}.moved`
    await fs.rename(project.path, movedPath)
    try {
      const paused = await Automation.update(
        {
          id: created.id,
          expectedRevisionId: created.revisionId,
          status: "paused",
        },
        "ap02-pause",
      )
      expect(paused.status).toBe("paused")
      expect(paused.revisionId).toMatch(/^atm_/)
      const rows = Database.use((db) =>
        db
          .select({ status: AutomationTable.status, revision: AutomationTable.revision })
          .from(AutomationTable)
          .where(eq(AutomationTable.definition_id, created.id))
          .all(),
      )
      expect(rows.map((r) => [r.status, r.revision])).toEqual([
        ["active", 1],
        ["paused", 2],
      ])
    } finally {
      await fs.rename(movedPath, project.path)
    }
  })

  test("AP-01, AP-03, AP-04, AP-05, AP-07, AP-08, AP-09: shared CLI scalar, boolean, arity, DB JSON, and limit contracts", async () => {
    // AP-01 & AP-04: singleton choice validator rejects duplicate and invalid values
    const parseFmt = coerceSingleChoice(["table", "json"] as const, "--format")
    expect(parseFmt("json")).toBe("json")
    expect(() => parseFmt(["json", "json"])).toThrow(/--format may only be specified once/)
    expect(() => parseFmt("xml")).toThrow(/Invalid --format value/)

    // AP-01: executionInvocation keeps JSON error channel regardless of repeated-format order
    expect(executionInvocation(["task", "list", "--format", "json", "--format", "text"]).json).toBe(true)
    expect(executionInvocation(["task", "list", "--format", "text", "--format", "json"]).json).toBe(true)

    // AP-04: SandboxCommand rejects repeated --preset and --mode
    const parseSandbox = async (argv: string[]) =>
      await yargs(argv)
        .command(SandboxCommand)
        .fail((msg, err) => {
          throw err ?? new Error(msg)
        })
        .exitProcess(false)
        .parseAsync()
    await expect(parseSandbox(["sandbox", "check", "--preset", "read-only", "--preset", "read-only"])).rejects.toThrow(
      /--preset may only be specified once/,
    )
    await expect(parseSandbox(["sandbox", "check", "--mode", "read-only", "--mode", "read-only"])).rejects.toThrow(
      /--mode may only be specified once/,
    )
    await expect(parseSandbox(["sandbox", "check", "--workspace", "/a", "--workspace", "/b"])).rejects.toThrow(
      /--workspace requires one non-empty value/,
    )

    // AP-03: ConfigCommand rejects surplus positional arguments on unset, validate, and get
    const parseConfig = async (argv: string[]) =>
      await yargs(argv)
        .command(ConfigCommand)
        .fail((msg, err) => {
          throw err ?? new Error(msg)
        })
        .exitProcess(false)
        .parseAsync()
    await expect(parseConfig(["config", "unset", "model", "extra-arg"])).rejects.toThrow(/accepts at most one key/)
    await expect(parseConfig(["config", "validate", "extra"])).rejects.toThrow(/does not accept positional arguments/)
    await expect(parseConfig(["config", "get", "model", "ignored"])).rejects.toThrow(/accepts at most one key/)
    await expect(parseConfig(["config", "set", "model", "a/b", "surplus"])).rejects.toThrow(/Unexpected extra argument/)

    // AP-05: DB JSON encoder rejects non-finite numbers with row and column diagnostics while preserving nulls & safe bigints
    expect(encodeDbJsonCell(null, { row: 0, column: "nil" })).toBeNull()
    expect(encodeDbJsonCell(9007199254740993n, { row: 0, column: "big" })).toBe("9007199254740993")
    expect(() => formatDbQueryOutput(["pos", "nil"], [[Infinity, null]], "json")).toThrow(
      /non-finite number \(Infinity\) at row 1, column "pos"/,
    )
    expect(() => formatDbQueryOutput(["neg"], [[-Infinity]], "json")).toThrow(
      /non-finite number \(-Infinity\) at row 1, column "neg"/,
    )

    // AP-07: strict boolean flag validator rejects invalid spellings and contradictory pairs
    expect(() => assertValidCliBooleanFlags(["status", "--json=bogus"])).toThrow(/Invalid --json value "bogus"/)
    expect(() => assertValidCliBooleanFlags(["doctor", "--json=1"])).toThrow(/Invalid --json value "1"/)
    expect(() => assertValidCliBooleanFlags(["sandbox", "check", "--network=garbage"])).toThrow(
      /Invalid --network value "garbage"/,
    )
    expect(() => assertValidCliBooleanFlags(["status", "--json=true", "--json=false"])).toThrow(
      /Conflicting --json values/,
    )
    expect(() => assertValidCliBooleanFlags(["status", "--json", "--no-json"])).toThrow(/Conflicting --json values/)
    expect(assertValidCliBooleanFlags(["status", "--json=true", "--strict=false"])).toBeUndefined()

    // AP-08: singleton string validator rejects duplicate --dir flags
    const parseDir = coerceSingleString("--dir")
    expect(parseDir("/proj")).toBe("/proj")
    expect(() => parseDir(["/a", "/b"])).toThrow(/--dir requires one non-empty value/)
    expect(() => parseDir("   ")).toThrow(/--dir requires one non-empty value/)

    // AP-09: parseCliPageLimit aligns with HTTP decimal integer grammar (accepts leading zeros within bounds, rejects 0/out-of-range)
    expect(parseCliPageLimit("01", "--limit", "project-task")).toBe(1)
    expect(parseCliPageLimit("00050", "--limit", "project-task")).toBe(50)
    expect(() => parseCliPageLimit("0", "--limit", "project-task")).toThrow(/--limit must be an integer from 1 to 100/)
    expect(() => parseCliPageLimit("101", "--limit", "project-task")).toThrow(/--limit must be an integer from 1 to 100/)
    expect(() => parseCliPageLimit("1e2", "--limit", "project-task")).toThrow(/--limit must be an integer from 1 to 100/)
  })

  test("AR-06: BrowserUseService.operatorOpen distinguishes inherited and explicit headless options", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ browser: { mode: "isolated", headless: false } })
        const service = new BrowserUseService()
        const capturedHeadless: (boolean | undefined)[] = []
        const fakeOpen = async (_ownerSessionID: string, _params: unknown, options?: { headless?: boolean }) => {
          capturedHeadless.push(options?.headless)
          throw new Error("STOP_AFTER_CAPTURE")
        }
        ;(service as unknown as { openSession: typeof fakeOpen }).openSession = fakeOpen
        const input = { mode: "isolated" as const, url: "http://127.0.0.1:18169/one" }
        await expect(service.operatorOpen("ses_ar06_test", input)).rejects.toThrow("STOP_AFTER_CAPTURE")
        await expect(service.operatorOpen("ses_ar06_test", { ...input, headless: true })).rejects.toThrow(
          "STOP_AFTER_CAPTURE",
        )
        expect(capturedHeadless).toEqual([undefined, true])
      },
    })
  })
})
