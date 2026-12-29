import { describe, expect, setDefaultTimeout, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import { Hono } from "hono"
import yargs from "yargs"

setDefaultTimeout(30_000)

import { Instance } from "../src/project/instance"
import { InstanceBootstrap } from "../src/project/bootstrap"
import { Server } from "../src/server/server"
import { tmpdir } from "./fixture/fixture"
import { recordTestProcessIdentity } from "./fixture/process-liveness"
import { Message, Session, SessionStatus } from "../src/session"
import { Database, eq } from "../src/storage/db"
import {
  MessageTable,
  PartTable,
  ProviderActivityOutcomeTable,
  ProviderActivityRequestTable,
} from "../src/session/session.sql"
import { Identifier } from "../src/id/id"
import { Event as EngineEvent } from "../src/engine/model"
import { EngineProtocol } from "../src/engine/protocol"
import { EngineService } from "../src/task-api"
import {
  EngineControlActivationLeaseGrantTable,
  EngineControlActivationLeaseTable,
  EngineTaskTable,
} from "../src/engine/engine.sql"
import { ProtocolStore } from "../src/protocol/store"
import { orchestratorControlOccurrenceIdentity } from "../src/engine/control-message-identity"
import {
  acceptTaskRootIngressInTransaction,
  DEFAULT_TASK_ROOT_INGRESS_POLICY,
} from "../src/engine/task-root-fact-store"
import { SessionPromptOwner } from "../src/session/prompt/owner"
import { publishSessionStatus } from "../src/session/status-publication"
import { hostGit } from "../src/util/git"
import { validator } from "../src/server/validator"
import { turnOptions } from "../src/cli/run-options"
import { ExportCommand } from "../src/cli/cmd/export"
import { SessionCommand } from "../src/cli/cmd/session"
import { BrowserUseService } from "../src/browser-use/service"
import { BrowserRuntimeHost } from "../src/browser-use/runtime-host"
import { SkillManager } from "../src/skill/manager"
import { SkillMount } from "../src/skill/mounts"
import { Config } from "../src/config/config"
import { defaultSkillRefFromName } from "../src/skill/default-skill-ref"

const PROJECT_HEADERS = (directory: string) => ({
  "x-opencorvus-directory": directory,
})

describe("Round 30 Astra Backend Remediation (Wave 183: DQ-01..DQ-03, DR-01..DR-02, DT-01)", () => {
  test("DQ-01: Cold task stop settlement records MessageAbortedError and terminal/aborted while retaining provider interruption diagnostics", async () => {
    await using tmp = await tmpdir({ git: true })
    let taskID = ""
    let orchestratorSessionID = ""
    let inputMessageID = ""
    let assistantMessageID = ""
    let providerRequestID = ""

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const rootSession = await Session.create({ kind: "root", title: "DQ-01 root" })
        const orchestratorSession = await Session.create({
          kind: "orchestrator",
          parentID: rootSession.id,
          title: "DQ-01 orchestrator",
        })
        orchestratorSessionID = orchestratorSession.id
        taskID = Identifier.ascending("task")
        const now = Date.now()
        const activationID = Identifier.ascending("activity")
        const predecessorID = Identifier.ascending("message")
        assistantMessageID = Identifier.ascending("message")
        const openTextPartID = Identifier.ascending("part")
        providerRequestID = Identifier.ascending("activity")
        recordTestProcessIdentity("dead-process-dq01", "dead")

        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: rootSession.id,
              title: "DQ-01 cold cancellation classification",
              request: "Verify accepted cold stop settles as MessageAbortedError and terminal/aborted",
              priority: "normal",
              source: "api",
              product_pillar: "code",
              time_created: now,
            })
            .run()
          const ingress = acceptTaskRootIngressInTransaction(db, {
            taskID,
            executionEpoch: 1,
            source: "inline",
            sourceID: "dq01-inline-request",
            inlinePayload: { text: "DQ-01 cold stop" },
            semanticTurnLimit: DEFAULT_TASK_ROOT_INGRESS_POLICY.semanticTurnLimit,
            activationLimit: DEFAULT_TASK_ROOT_INGRESS_POLICY.activationLimit,
            now,
          })
          const ingressID = ingress.id
          inputMessageID = orchestratorControlOccurrenceIdentity(ingressID, predecessorID).messageID
          db.insert(EngineControlActivationLeaseTable)
            .values({
              id: activationID,
              target: "task_root_ingress",
              target_id: ingressID,
              owner_occurrence_id: "dead-process-dq01",
              time_activated: now - 5_000,
              expires_at: now - 1_000,
            })
            .run()
          db.insert(EngineControlActivationLeaseGrantTable)
            .values({
              lease_id: activationID,
              ordinal: 1,
              expires_at: now - 1_000,
              time_created: now - 5_000,
            })
            .run()
          db.insert(MessageTable)
            .values({
              id: inputMessageID,
              session_id: orchestratorSessionID,
              time_created: now,
              time_updated: now,
              data: {
                role: "user",
                time: { created: now },
                agent: "orchestrator",
                model: { providerID: "local", modelID: "mock" },
                extra: {
                  orchestrator_control_ingress: {
                    ingress_id: ingressID,
                    predecessor_id: predecessorID,
                  },
                },
              } as typeof MessageTable.$inferInsert.data,
            })
            .run()
          db.insert(MessageTable)
            .values({
              id: assistantMessageID,
              session_id: orchestratorSessionID,
              time_created: now + 1,
              time_updated: now + 1,
              data: {
                role: "assistant",
                parentID: inputMessageID,
                acceptedInputMessageIDs: [inputMessageID],
                activationID,
                time: { created: now + 1 },
                agent: "orchestrator",
                author: "orchestrator",
                mode: "orchestrator",
                providerID: "local",
                modelID: "mock",
                path: { cwd: tmp.path, root: tmp.path },
                cost: 0,
                tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              } as typeof MessageTable.$inferInsert.data,
            })
            .run()
          db.insert(PartTable)
            .values({
              id: openTextPartID,
              message_id: assistantMessageID,
              session_id: orchestratorSessionID,
              time_created: now + 2,
              time_updated: now + 2,
              data: {
                type: "text",
                text: "Streaming before crash + accepted stop",
                time: { start: now + 2 },
              } as typeof PartTable.$inferInsert.data,
            })
            .run()
          db.insert(ProviderActivityRequestTable)
            .values({
              id: providerRequestID,
              session_id: orchestratorSessionID,
              assistant_message_id: assistantMessageID,
              time_created: now + 2,
              data: {
                providerID: "local",
                modelID: "mock",
                startedAt: now + 2,
              },
            })
            .run()
          EngineProtocol.emitInTransaction(
            EngineEvent.TaskStopRequested,
            {
              taskID,
              stopped_through_epoch: 1,
              stopped_through_sequence: ingress.sequence,
              summary: "Task stop requested",
              reason: "operator stop dq01",
              actor: "user",
              surface: "api",
            },
            {
              source: "task.cancel",
              correlationID: "dq01-cold-stop",
            },
          )
        })

        await publishSessionStatus(
          orchestratorSession,
          { type: "streaming" },
          {
            taskID,
            inputMessageID,
          },
        )

        const settled = await EngineService.reconcilePendingTaskCancellation(taskID)
        expect(settled).toBe(true)

        // 1. Assistant message error is MessageAbortedError (NOT ProcessExecutionInterruptedError)
        const storedMsg = Database.use((db) =>
          db.select().from(MessageTable).where(eq(MessageTable.id, assistantMessageID)).get(),
        )
        const parsedAssistant = Message.Assistant.parse({
          ...storedMsg!.data,
          id: storedMsg!.id,
          sessionID: storedMsg!.session_id,
        })
        expect(parsedAssistant.time.completed).toBeNumber()
        expect(parsedAssistant.error?.name).toBe("MessageAbortedError")
        expect(parsedAssistant.error?.data?.message).toBe("operator stop dq01")

        // 2. Session lifecycle terminal event is terminal/aborted with final_message_id
        const latestLifecycle = ProtocolStore.latestSessionOccurrenceEvent(
          orchestratorSessionID,
          SessionStatus.Event.Status.type,
          inputMessageID,
        )
        const status = latestLifecycle?.payload?.status as SessionStatus.Info | undefined
        expect(status?.type).toBe("terminal")
        if (status?.type === "terminal") {
          expect(status.reason).toBe("aborted")
          expect(status.final_message_id).toBe(assistantMessageID)
        }

        // 3. Provider interruption diagnostic fact is still preserved
        const providerOutcome = Database.use((db) =>
          db
            .select()
            .from(ProviderActivityOutcomeTable)
            .where(eq(ProviderActivityOutcomeTable.request_id, providerRequestID))
            .get(),
        )
        expect(providerOutcome).toBeDefined()
        expect(providerOutcome?.data.outcome).not.toBe("done")
      },
    })
  })

  test("DQ-02: Ordinary `git branch -m` does not trigger warm-cache disposal while a lease is held, whereas real directory replacement still fails with 409", async () => {
    await using repo = await tmpdir({ git: true })
    await fs.writeFile(path.join(repo.path, "README.md"), "# DQ-02\n", "utf8")
    expect(await hostGit(["add", "README.md"], { cwd: repo.path }).then((r) => r.exitCode)).toBe(0)
    expect(await hostGit(["commit", "-m", "init"], { cwd: repo.path }).then((r) => r.exitCode)).toBe(0)

    const app = Server.App()
    const opened = await app.request("/session/provision", {
      method: "POST",
      headers: {
        ...PROJECT_HEADERS(repo.path),
        "idempotency-key": "dq02-register",
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: "DQ-02 register" }),
    })
    expect(opened.status).toBe(200)
    const first = await app.request("/project/current", {
      headers: PROJECT_HEADERS(repo.path),
    })
    expect(first.status).toBe(200)
    const firstBody = (await first.json()) as { id: string }

    // Hold an active serving lease (simulating an active streaming prompt) and rename the branch
    let nestedStatus = 0
    let nestedProjectID = ""
    let timedOut = false
    await Instance.provide({
      directory: repo.path,
      fn: async () => {
        const renamed = await hostGit(["branch", "-m", "dq02-renamed-branch"], { cwd: repo.path })
        expect(renamed.exitCode).toBe(0)

        // While the outer serving lease is still active, a concurrent admission must complete immediately
        // without blocking on disposeInvalidDirectory!
        const race = await Promise.race([
          app.request("/project/current", { headers: PROJECT_HEADERS(repo.path) }).then(async (res) => {
            nestedStatus = res.status
            const body = (await res.json()) as { id: string }
            nestedProjectID = body.id
            return "done"
          }),
          Bun.sleep(3_000).then(() => "timeout"),
        ])
        timedOut = race === "timeout"
      },
    })

    expect(timedOut).toBe(false)
    expect(nestedStatus).toBe(200)
    expect(nestedProjectID).toBe(firstBody.id)

    // Verify DM-07 protection remains intact: replacing a registered worktree with an independent Git repo still returns 409
    let worktreeDir = ""
    await Instance.provide({
      directory: repo.path,
      fn: async () => {
        const { Worktree } = await import("../src/worktree")
        const wt = await Worktree.create({ name: "dq02-replaceable-wt" })
        worktreeDir = wt.directory
      },
    })
    const warmWt = await app.request("/project/current", {
      headers: PROJECT_HEADERS(worktreeDir),
    })
    expect(warmWt.status).toBe(200)

    await fs.rm(worktreeDir, { recursive: true, force: true })
    await fs.mkdir(worktreeDir, { recursive: true })
    expect(await hostGit(["init"], { cwd: worktreeDir }).then((r) => r.exitCode)).toBe(0)

    const replaced = await app.request("/project/current", {
      headers: PROJECT_HEADERS(worktreeDir),
    })
    expect(replaced.status).toBe(409)
    const conflict = (await replaced.json()) as { name?: string }
    expect(conflict.name).toBe("ProjectRegisteredDirectoryConflictError")
  })

  test("DQ-03: Skill remove cleans live session configOverlay.skill_mounts and PATCH override:null clears any stale mount", async () => {
    await using tmp = await tmpdir({ git: true })
    const skillName = `dq03-probe-${Date.now().toString(36)}`
    const skillDir = path.join(tmp.path, ".opencorvus", "skill", skillName)
    await fs.mkdir(skillDir, { recursive: true })
    await fs.writeFile(
      path.join(skillDir, "SKILL.md"),
      `---\nname: ${skillName}\ndescription: DQ-03 probe skill\n---\n\nProbe instructions.\n`,
      "utf8",
    )

    await Instance.provide({
      directory: tmp.path,
      init: InstanceBootstrap,
      fn: async () => {
        const root = await Session.create({ kind: "root", title: "DQ-03 session" })
        const ref = defaultSkillRefFromName(skillName)
        const initialMatrix = await SkillMount.matrix({ sessionID: root.id })
        const activeSquadID = initialMatrix.active_profile

        // Mount on session only (project config has no skill_mounts)
        const mounted = await SkillMount.setOverride({
          scope: "session",
          sessionID: root.id,
          expertSquadID: activeSquadID,
          agentID: "orchestrator",
          defaultSkillRef: ref,
          override: true,
        })
        const grantRow = mounted.matrix
          .find((row) => row.agent_id === "orchestrator")
          ?.grants.find((g) => g.ref === ref)
        expect(grantRow?.session_override).toBe(true)

        // Remove the project skill -> must also clear live session configOverlay.skill_mounts
        const removed = await SkillManager.remove({ source: skillDir })
        expect(removed).toBe(true)

        // Session mount matrix read must now succeed cleanly without SkillMountReferenceError
        const afterMatrix = await SkillMount.matrix({ sessionID: root.id })
        expect(afterMatrix.scope).toBe("session")
        expect(afterMatrix.skills.some((s) => s.ref === ref)).toBe(false)

        // Independently verify stale mount self-healing: if a stale ref exists directly in session overlay,
        // PATCH override:null clears it cleanly instead of failing with SkillSelectionError(not_installed)
        const staleRef = defaultSkillRefFromName("dq03-externally-deleted")
        await Session.reconcileSessionSkillMountsInProject({
          sessionID: root.id,
          projectID: Instance.project.id,
          computePatch: () =>
            Config.Overlay.parse({
              skill_mounts: { [activeSquadID]: { orchestrator: { [staleRef]: true } } },
            }),
        })
        const cleared = await SkillMount.setOverride({
          scope: "session",
          sessionID: root.id,
          expertSquadID: activeSquadID,
          agentID: "orchestrator",
          defaultSkillRef: staleRef,
          override: null,
        })
        expect(cleared.scope).toBe("session")
      },
    })
  })

  test("DR-01: Shared validator accepts 0-byte application/json for all-optional strict object schemas while rejecting required-field schemas", async () => {
    const app = new Hono()
    const OptionalStrictBody = z.object({ messageID: z.string().optional() }).strict()
    const RequiredBody = z.object({ title: z.string().min(1) }).strict()

    app.post("/optional-strict", validator("json", OptionalStrictBody), (c) => {
      return c.json({ validated: c.req.valid("json") })
    })
    app.post("/required-field", validator("json", RequiredBody), (c) => {
      return c.json({ validated: c.req.valid("json") })
    })

    // 0-byte body with application/json succeeds on all-optional strict object schema (matches OpenAPI optional body)
    const okRes = await app.request("/optional-strict", {
      method: "POST",
      headers: { "content-type": "application/json" },
    })
    expect(okRes.status).toBe(200)
    expect(await okRes.json()).toEqual({ validated: {} })

    // 0-byte body with application/json still returns 400 on schema with required field
    const badRes = await app.request("/required-field", {
      method: "POST",
      headers: { "content-type": "application/json" },
    })
    expect(badRes.status).toBe(400)
  })

  test("DR-02: Bare --format and --color flags fail CLI argument parsing instead of silently applying default values", async () => {
    const parseRun = async (argv: string[]) => {
      let failedMessage = ""
      await new Promise<void>((resolve) => {
        yargs(argv)
          .exitProcess(false)
          .options(turnOptions)
          .fail((msg) => {
            failedMessage = msg ?? "failed"
            resolve()
          })
          .parseAsync()
          .then(() => resolve())
          .catch((err) => {
            failedMessage = err instanceof Error ? err.message : String(err)
            resolve()
          })
      })
      return failedMessage
    }

    const bareFormatErr = await parseRun(["--format"])
    expect(bareFormatErr.length).toBeGreaterThan(0)
    expect(bareFormatErr.toLowerCase()).toContain("format")

    const bareColorErr = await parseRun(["--color"])
    expect(bareColorErr.length).toBeGreaterThan(0)
    expect(bareColorErr.toLowerCase()).toContain("color")

    let exportFailed = ""
    await new Promise<void>((resolve) => {
      const parser = ExportCommand.builder!(yargs(["ses_123", "--format"]).exitProcess(false))
      parser
        .fail((msg) => {
          exportFailed = msg ?? "failed"
          resolve()
        })
        .parseAsync()
        .then(() => resolve())
        .catch((err) => {
          exportFailed = err instanceof Error ? err.message : String(err)
          resolve()
        })
    })
    expect(exportFailed.length).toBeGreaterThan(0)
    expect(exportFailed.toLowerCase()).toContain("format")

    let sessionListFailed = ""
    await new Promise<void>((resolve) => {
      const parser = SessionCommand.builder!(yargs(["list", "--format"]).exitProcess(false))
      parser
        .fail((msg) => {
          sessionListFailed = msg ?? "failed"
          resolve()
        })
        .parseAsync()
        .then(() => resolve())
        .catch((err) => {
          sessionListFailed = err instanceof Error ? err.message : String(err)
          resolve()
        })
    })
    expect(sessionListFailed.length).toBeGreaterThan(0)
    expect(sessionListFailed.toLowerCase()).toContain("format")
  })

  test("DT-01: BrowserUseService persists session-authorized loopback origins across back/forward/reload while re-enforcing blocked origins", async () => {
    const sentRequests: Array<{ method: string; params: Record<string, unknown> }> = []
    const host = new BrowserRuntimeHost()
    const fakeHost = host as unknown as {
      request: BrowserRuntimeHost["request"]
    }
    fakeHost.request = async (_ownerKey, method, params) => {
      sentRequests.push({ method, params })
      if (method === "session" && params.action === "open") {
        return {
          session_id: "brs_dt01",
          active_tab_id: "tab_1",
          mode: "isolated",
          viewport: { width: 1280, height: 800 },
          can_go_back: false,
          can_go_forward: false,
          tabs: [{ tab_id: "tab_1", url: String(params.url ?? "about:blank"), title: "One", active: true }],
        }
      }
      if (method === "session" && params.action === "tabs") {
        return {
          session_id: "brs_dt01",
          active_tab_id: "tab_1",
          mode: "isolated",
          viewport: { width: 1280, height: 800 },
          can_go_back: true,
          can_go_forward: false,
          tabs: [{ tab_id: "tab_1", url: "http://127.0.0.1:41234/two", title: "Two", active: true }],
        }
      }
      return {
        session_id: "brs_dt01",
        tab_id: "tab_1",
        url: "http://127.0.0.1:41234/one",
        title: "One",
        can_go_back: false,
        can_go_forward: true,
      }
    }

    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const service = new BrowserUseService(host)
        await service.operatorOpen("ses_dt01", {
          mode: "isolated",
          url: "http://127.0.0.1:41234/one",
        })
        await service.operatorInput("brs_dt01", {
          tabId: "tab_1",
          action: { kind: "navigate", url: "http://127.0.0.1:41234/two" },
        }, "ses_dt01")
        await service.operatorInput("brs_dt01", {
          tabId: "tab_1",
          action: { kind: "back" },
        }, "ses_dt01")
        await service.operatorInput("brs_dt01", {
          tabId: "tab_1",
          action: { kind: "forward" },
        }, "ses_dt01")
        await service.operatorInput("brs_dt01", {
          tabId: "tab_1",
          action: { kind: "reload" },
        }, "ses_dt01")

        const inputCalls = sentRequests.filter((r) => r.method === "operator_input")
        expect(inputCalls.length).toBe(4)
        for (const call of inputCalls) {
          const policy = call.params._networkPolicy as { trusted_loopback_origins?: string[] }
          expect(policy.trusted_loopback_origins).toContain("http://127.0.0.1:41234")
        }

        // Unrelated loopback port never opened by operator must NOT be in trusted_loopback_origins
        for (const call of inputCalls) {
          const policy = call.params._networkPolicy as { trusted_loopback_origins?: string[] }
          expect(policy.trusted_loopback_origins).not.toContain("http://127.0.0.1:59999")
        }
      },
    })
  })
})
