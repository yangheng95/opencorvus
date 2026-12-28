import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { tmpdir } from "./fixture/fixture"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { Identifier } from "@/id/id"
import { Database, eq } from "@/storage/db"
import { Worktree } from "@/worktree"
import { Recurrence, InvalidAutomationRecurrenceError } from "@/scheduler/recurrence"
import { CreateAutomationBody } from "@/scheduler/automation/commands"
import { isPermanentWakeFailure } from "@/scheduler/automation/wake"
import { AutomationService } from "@/scheduler/automation-service"
import {
  AutomationDelaySettlementTable,
  AutomationFireTable,
  AutomationRunTable,
  AutomationTable,
} from "@/scheduler/automation.sql"
import { settleSessionDelaysAtAssistantAcceptanceInTransaction } from "@/scheduler/session-delay-admission"
import { acquireControlLeaseInTransaction } from "@/engine/control-lease"
import { EngineTaskTable } from "@/engine/engine.sql"
import { currentTaskObservationAnchor } from "@/engine/task-observation"
import {
  TaskObservationAnchorSchema,
  sameTaskObservationAnchor,
} from "@/engine/task-observation-schema"
import { settleIdleTaskInTransaction } from "@/engine/task-idle-settlement"
import { Bus } from "@/bus"
import { Event as EngineEvent } from "@/engine/model"
import { ProtocolStore } from "@/protocol/store"
import { Pty } from "@/pty"
import { ConfigCommand } from "@/cli/cmd/config"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import {
  createProcessorToolState,
  isUncheckpointedWorkspaceMutatingToolPart,
} from "@/session/processor-tool-state"
import { SessionRewind } from "@/session/rewind"
import {
  collectHabitGuardEvidence,
  evaluateHabitDeliveryGuard,
} from "@/session/habit-guard"
import { Config } from "@/config/config"
import yargs from "yargs"

const VALID_RECURRENCE = "DTSTART;TZID=UTC:20300101T080000\nRRULE:FREQ=DAILY;INTERVAL=1"

function mockModel() {
  return {
    id: "model",
    providerID: "test",
    api: { id: "model", url: "http://127.0.0.1:9", npm: "@ai-sdk/openai-compatible", protocol: "openai-chat" },
    name: "Model",
    capabilities: {
      temperature: true,
      reasoning: false,
      attachment: false,
      toolcall: true,
      input: { text: true, audio: false, image: false, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 128000, output: 8192 },
    status: "active",
    options: {},
    headers: {},
    release_date: "2026-01-01",
  } as const
}

describe("Slices CS & CS-2 backend, protocol, CLI, and runtime remediation", () => {
  test("CS-01: worktree automations reject non-Git projects with HTTP 412 and classify Worktree.NotGitError as permanent", async () => {
    await using nonGit = await tmpdir({ git: false })
    await using gitProject = await tmpdir({ git: true })

    const nonGitProj = await Project.fromDirectory(nonGit.path)
    const gitProj = await Project.fromDirectory(gitProject.path)
    const app = Server.App()

    // Non-Git project create with executionMode="worktree" -> HTTP 412 WorktreeNotGitError
    const createRes = await app.request("/global/automations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Non-git worktree test",
        target: { scope: "project", projectIds: [nonGitProj.project.id] },
        recurrence: VALID_RECURRENCE,
        executionMode: "worktree",
        prompt: "Check repo",
      }),
    })
    expect(createRes.status).toBe(412)
    const createErr = (await createRes.json()) as { name?: string }
    expect(createErr.name).toBe("WorktreeNotGitError")

    // Creating a local automation on non-Git succeeds, then patching it to worktree -> HTTP 412
    const localRes = await app.request("/global/automations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Non-git local then patch",
        target: { scope: "project", projectIds: [nonGitProj.project.id] },
        recurrence: VALID_RECURRENCE,
        executionMode: "local",
        prompt: "Check repo",
      }),
    })
    expect(localRes.status).toBe(201)
    const createdLocal = (await localRes.json()) as { id: string; revisionId: string }

    const patchRes = await app.request(`/global/automations/${createdLocal.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expectedRevisionId: createdLocal.revisionId,
        executionMode: "worktree",
      }),
    })
    expect(patchRes.status).toBe(412)
    const patchErr = (await patchRes.json()) as { name?: string }
    expect(patchErr.name).toBe("WorktreeNotGitError")

    // Git project worktree automation is accepted with HTTP 201
    const gitCreateRes = await app.request("/global/automations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Git worktree ok",
        target: { scope: "project", projectIds: [gitProj.project.id] },
        recurrence: VALID_RECURRENCE,
        executionMode: "worktree",
        prompt: "Check git repo",
      }),
    })
    expect(gitCreateRes.status).toBe(201)
    const createdGit = (await gitCreateRes.json()) as { id: string; revisionId: string }

    // Wake retryability classifies Worktree.NotGitError as permanent (non-retryable)
    expect(isPermanentWakeFailure(new Worktree.NotGitError({ message: "Not a git repository" }))).toBe(true)

    AutomationService.remove(createdLocal.id, createdLocal.revisionId)
    AutomationService.remove(createdGit.id, createdGit.revisionId)
  })

  test("CS-02: write and PTY routes reject unknown query parameters with HTTP 400", async () => {
    await using project = await tmpdir({ git: true })
    const app = Server.App()
    const dir = encodeURIComponent(project.path)

    const automationRes = await app.request("/global/automations?validateOnly=true", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Should fail",
        target: { scope: "global" },
        recurrence: VALID_RECURRENCE,
        executionMode: "local",
        prompt: "hello",
      }),
    })
    expect(automationRes.status).toBe(400)

    const fileCreateRes = await app.request(`/file/item?directory=${dir}&dryRun=true`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ parentPath: ".", name: "should-not-write.txt", type: "file" }),
    })
    expect(fileCreateRes.status).toBe(400)
    await expect(fs.stat(path.join(project.path, "should-not-write.txt"))).rejects.toThrow()

    const fileCopyRes = await app.request(`/file/item/copy?directory=${dir}&validateOnly=true`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourcePath: "a.txt", targetParentPath: "." }),
    })
    expect(fileCopyRes.status).toBe(400)

    const ptyCreateRes = await app.request(`/pty?directory=${dir}&validateOnly=true`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profileID: "default" }),
    })
    expect(ptyCreateRes.status).toBe(400)

    const ptyListRes = await app.request(`/pty?directory=${dir}&dryRun=true`, { method: "GET" })
    expect(ptyListRes.status).toBe(400)

    const squadImportRes = await app.request(`/expert-squad/import-file?directory=${dir}&validateOnly=true`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        archiveBase64: "",
        filename: "test.zip",
        installationScope: "project",
      }),
    })
    expect(squadImportRes.status).toBe(400)

    const squadReleaseRes = await app.request(`/expert-squad/release-payload?directory=${dir}&dryRun=true`, {
      method: "POST",
    })
    expect(squadReleaseRes.status).toBe(400)
  })

  test("CS-03: Recurrence rejects RRULE/EXRULE parameters, unknown date parameters, and VALUE=DATE mismatches", () => {
    // Valid VALUE=DATE with YYYYMMDD succeeds
    const validWithExdateDate = Recurrence.parse(
      "DTSTART;TZID=UTC:20300101T080000\nRRULE:FREQ=DAILY\nEXDATE;VALUE=DATE:20300102",
    )
    expect(validWithExdateDate.normalized).toContain("RRULE:FREQ=DAILY")

    // Valid VALUE=DATE-TIME with YYYYMMDDTHHMMSSZ succeeds
    const validWithExdateDateTime = Recurrence.parse(
      "DTSTART:20300101T080000Z\nRRULE:FREQ=DAILY\nEXDATE;VALUE=DATE-TIME:20300102T080000Z",
    )
    expect(validWithExdateDateTime.normalized).toContain("EXDATE:20300102T080000Z")

    const invalidRules = [
      "DTSTART;TZID=UTC:20300101T080000\nRRULE;TZID=UTC:FREQ=DAILY",
      "DTSTART;TZID=UTC:20300101T080000\nRRULE:FREQ=DAILY\nEXRULE;TZID=UTC:FREQ=WEEKLY",
      "DTSTART;TZID=UTC:20300101T080000\nRRULE:FREQ=DAILY\nEXDATE;VALUE=DATE:20300102T080000Z",
      "DTSTART;TZID=UTC:20300101T080000\nRRULE:FREQ=DAILY\nEXDATE;VALUE=DATE;TZID=UTC:20300102",
      "DTSTART;TZID=UTC:20300101T080000\nRRULE:FREQ=DAILY\nEXDATE;UNKNOWN=1:20300102T080000Z",
      "DTSTART;TZID=UTC:20300101T080000\nRRULE:FREQ=DAILY\nEXDATE;VALUE=PERIOD:20300102T080000Z",
    ]
    for (const rule of invalidRules) {
      expect(() => Recurrence.parse(rule)).toThrow(InvalidAutomationRecurrenceError)
    }
  })

  test("CS-04 & CS-05: paused automation with deleted target session rejects explicit model patches while permitting rename/clear, and automationModel rejects extra keys", async () => {
    await using project = await tmpdir({ git: true })
    const app = Server.App()

    // CS-05: strict model schema rejects unrecognized keys
    const extraParsed = CreateAutomationBody.safeParse({
      name: "Strict model test",
      target: { scope: "global" },
      recurrence: VALID_RECURRENCE,
      executionMode: "local",
      prompt: "Check",
      model: { providerID: "google", modelID: "gemini-3-flash-preview", extra: true },
    })
    expect(extraParsed.success).toBe(false)
    if (!extraParsed.success) {
      expect(extraParsed.error.issues.some((issue) => issue.code === "unrecognized_keys")).toBe(true)
    }

    // CS-04: paused automation whose target session was deleted
    let sessionID = ""
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CS-04 Target Session" })
        sessionID = session.id
      },
    })

    const created = await AutomationService.create({
      name: "CS-04 Automation",
      target: { scope: "session", sessionId: sessionID },
      recurrence: VALID_RECURRENCE,
      executionMode: "local",
      prompt: "Check target",
    })
    const paused = await AutomationService.update({
      id: created.id,
      expectedRevisionId: created.revisionId,
      status: "paused",
    })

    const deleteSessionRes = await app.request(
      `/session/${sessionID}?directory=${encodeURIComponent(project.path)}`,
      { method: "DELETE" },
    )
    expect(deleteSessionRes.status).toBe(200)

    // Renaming paused automation with deleted target still succeeds
    const renamed = await AutomationService.update({
      id: paused.id,
      expectedRevisionId: paused.revisionId,
      name: "CS-04 Renamed While Paused",
    })
    expect(renamed.name).toBe("CS-04 Renamed While Paused")

    // Clearing model/effort on paused automation with deleted target still succeeds
    const cleared = await AutomationService.update({
      id: renamed.id,
      expectedRevisionId: renamed.revisionId,
      model: null,
      reasoningEffort: null,
    })
    expect(cleared.model).toBeNull()

    // Explicitly supplying a non-null bogus model while target session is missing MUST return HTTP 404
    const badModelRes = await app.request(`/global/automations/${cleared.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expectedRevisionId: cleared.revisionId,
        model: { providerID: "nonexistent-provider", modelID: "nonexistent-model" },
      }),
    })
    expect(badModelRes.status).toBe(404)

    AutomationService.remove(cleared.id, cleared.revisionId)
  })

  test("CS-06 & CS-07: CLI config accepts explicit --global=false --project=true, rejects both true, and Pty.Title OpenAPI schema enforces non-whitespace", async () => {
    await using project = await tmpdir({ git: false })

    // CS-06: yargs builder accepts --global=false --project=true and rejects --global=true --project=true
    const buildParser = (argv: string[]) =>
      ConfigCommand.builder(yargs(argv).exitProcess(false).fail(false))

    const okParsed = await buildParser(["path", "--global=false", "--project=true", "--json", "--dir", project.path]).parseAsync()
    expect(okParsed.global).toBe(false)
    expect(okParsed.project).toBe(true)

    let conflictError: unknown
    try {
      await buildParser(["path", "--global=true", "--project=true", "--dir", project.path]).parseAsync()
    } catch (error) {
      conflictError = error
    }
    expect(conflictError).toBeInstanceOf(Error)
    expect((conflictError as Error).message).toMatch(/mutually exclusive|不能同时启用/)

    // CS-07: Pty.Title Zod and JSON Schema both reject whitespace-only strings while accepting non-blank strings
    expect(Pty.Title.safeParse("   ").success).toBe(false)
    expect(Pty.Title.safeParse("  Shell 1  ").success).toBe(true)
    const jsonSchema = z.toJSONSchema(Pty.Title) as { type?: string; minLength?: number; pattern?: string }
    expect(jsonSchema.type).toBe("string")
    expect(jsonSchema.minLength).toBe(1)
    expect(jsonSchema.pattern).toBe("\\S")
  })

  test("CS2-01 & CS2-02: rewind never claims unowned concurrent operator files during bash and marks uncheckpointed/aborted/killed bash as partial", async () => {
    await using project = await tmpdir({ git: true, config: { snapshot: true } })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CS2-01/02 Rewind Ownership" })
        const now = Date.now()
        const baseUser = await Session.updateMessage(
          Message.User.parse({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "test", modelID: "model" },
            time: { created: now },
          }),
        )
        const assistantMsg = await Session.updateMessage({
          id: Identifier.ascending("message"),
          parentID: baseUser.id,
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          agent: "coding",
          providerID: "test",
          modelID: "model",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 10 },
          finish: "stop",
        })

        const abort = new AbortController()
        const state = createProcessorToolState({
          assistantMessage: assistantMsg,
          sessionID: session.id,
          model: mockModel(),
          abort: abort.signal,
          promptGenerationOwner: abort.signal,
        })

        const ownedPath = path.join(project.path, "owned.txt")
        const operatorPath = path.join(project.path, "operator.txt")
        const bashCreatedPath = path.join(project.path, "bash-out.txt")

        // Step runs both a checkpointed write AND a bash tool while concurrent operator creates operator.txt
        const monitor = state.beginToolBatch(10_000)
        await state.observeWorkspaceAccess("write", { filePath: ownedPath, content: "owned" })
        await fs.writeFile(ownedPath, "owned", "utf8")
        await FileCheckpoints.recordCommitted({
          sessionID: session.id,
          messageID: assistantMsg.id,
          tool: "write",
          files: [
            {
              filePath: ownedPath,
              existedBefore: false,
              ...FileCheckpoints.afterImage(Buffer.from("owned", "utf8")),
            },
          ],
        })
        state.recordWorkspaceToolOutcome("write", { filePath: ownedPath }, "completed")

        await state.observeWorkspaceAccess("bash", { command: "echo shell > bash-out.txt" })
        await fs.writeFile(bashCreatedPath, "shell", "utf8")
        await fs.writeFile(operatorPath, "operator concurrent file", "utf8")
        state.recordWorkspaceToolOutcome("bash", { command: "echo shell > bash-out.txt" }, "completed")
        state.endToolBatch(monitor)
        const afterSnapshot = await state.captureStepEnd()
        expect(afterSnapshot).toBeTruthy()
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: assistantMsg.id,
          type: "step-finish",
          reason: "stop",
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          snapshot: afterSnapshot,
        })

        const published = await state.publishSnapshotPatch()
        expect(published).toBe(true)

        // Persist the bash tool part so SessionRewind sees the uncheckpointed shell execution
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: assistantMsg.id,
          type: "tool",
          callID: "call-bash-1",
          tool: "bash",
          state: {
            status: "completed",
            input: { command: "echo shell > bash-out.txt" },
            output: "",
            title: "bash",
            metadata: { exit: 0 },
            time: { start: now + 11, end: now + 15 },
          },
        })

        const stored = await MessageStore.get({ sessionID: session.id, messageID: assistantMsg.id })
        const patchParts = stored.parts.filter((part) => part.type === "patch")
        expect(patchParts.length).toBe(1)
        // CS2-01: ONLY checkpoint-owned owned.txt is in patch.files (operator.txt is protected!)
        expect(patchParts[0]!.files).toEqual(["owned.txt"])

        // CS2-02: preview marks completeness "partial" because uncheckpointed bash executed
        const preview = await SessionRewind.preview(session.id, baseUser.id)
        expect(preview.affectedFiles).toEqual(["owned.txt"])
        expect(preview.completeness).toBe("partial")

        // Applying rewind reverts owned.txt while keeping operator.txt untouched on disk
        const applied = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: baseUser.id,
          applyFiles: true,
          expectedPreviewToken: preview.previewToken,
        })
        expect(applied.completeness).toBe("partial")
        await expect(fs.stat(ownedPath)).rejects.toThrow()
        expect(await fs.readFile(operatorPath, "utf8")).toBe("operator concurrent file")

        // CS2-02 classifier checks: aborted/killed bash => partial; pre-execution permission rejection => complete
        expect(
          isUncheckpointedWorkspaceMutatingToolPart({
            tool: "bash",
            state: {
              status: "error",
              input: { command: "sleep 10" },
              failure: {
                kind: "error",
                name: "MessageAbortedError",
                message: "Aborted",
                originSite: "test",
                classification: "cancelled",
              },
              time: { start: 1, end: 2 },
            },
          }),
        ).toBe(true)
        expect(
          isUncheckpointedWorkspaceMutatingToolPart({
            tool: "bash",
            state: {
              status: "error",
              input: { command: "sleep 10" },
              failure: {
                kind: "error",
                name: "ProcessExecutionInterruptedError",
                message: "Interrupted",
                originSite: "test",
                classification: "interrupted",
              },
              time: { start: 1, end: 2 },
            },
          }),
        ).toBe(true)
        expect(
          isUncheckpointedWorkspaceMutatingToolPart({
            tool: "bash",
            state: {
              status: "error",
              input: { command: "rm -rf /" },
              failure: {
                kind: "error",
                name: "PermissionRejectedError",
                message: "Denied",
                originSite: "test",
                classification: "denied",
              },
              time: { start: 1, end: 2 },
            },
          }),
        ).toBe(false)
      },
    })
  })

  test("CS2-03: TaskObservationAnchor exposes latestOrchestratorSessionID and TaskSettled exposes assistantSessionID", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root = await Session.create({ kind: "root", title: "CS2-03 Root" })
        const orchestrator = await Session.create({
          kind: "orchestrator",
          parentID: root.id,
          title: "CS2-03 Orchestrator",
        })
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        Database.use((db) =>
          db
            .insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: root.id,
              title: "CS2-03 Task",
              request: "Verify session anchor",
              product_pillar: "code",
              time_created: now,
            })
            .run(),
        )

        const userMsg = await Session.updateMessage(
          Message.User.parse({
            id: Identifier.ascending("message"),
            sessionID: orchestrator.id,
            role: "user",
            author: "orchestrator",
            agent: "orchestrator",
            model: { providerID: "test", modelID: "model" },
            time: { created: now + 10 },
          }),
        )
        const assistantMsg = await Session.updateMessage({
          id: Identifier.ascending("message"),
          parentID: userMsg.id,
          sessionID: orchestrator.id,
          role: "assistant",
          author: "orchestrator",
          agent: "orchestrator",
          providerID: "test",
          modelID: "model",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 20, completed: now + 30 },
          finish: "stop",
        })

        const anchor = currentTaskObservationAnchor(taskID)
        expect(anchor.latestOrchestratorMessageID).toBe(assistantMsg.id)
        expect(anchor.latestOrchestratorSessionID).toBe(orchestrator.id)

        // Legacy anchor without latestOrchestratorSessionID remains valid & compatible
        const legacyAnchor = TaskObservationAnchorSchema.parse({
          taskID: anchor.taskID,
          latestIngressID: anchor.latestIngressID,
          latestArtifactRevision: anchor.latestArtifactRevision,
          latestOrchestratorMessageID: anchor.latestOrchestratorMessageID,
          settled: anchor.settled,
        })
        expect(sameTaskObservationAnchor(anchor, legacyAnchor)).toBe(true)

        // Event.TaskSettled includes assistantSessionID when assistantMessageID is settled
        Database.immediateTransaction((db) => {
          settleIdleTaskInTransaction(db, {
            taskID,
            ingressID: Identifier.ascending("artifact"),
            dispositionID: Identifier.ascending("artifact"),
            assistantMessageID: assistantMsg.id,
            now: now + 40,
          })
        })
        const persistedSettled = ProtocolStore.latestTaskEvent(taskID, "task.settled")
        expect(persistedSettled?.payload).toMatchObject({
          assistantMessageID: assistantMsg.id,
          assistantSessionID: orchestrator.id,
        })
      },
    })
  })

  test("CS2-04: open tool-turn continuation with next_step steer coexists cleanly with due scheduled wait", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CS2-04 Due Delay + Steer" })
        const now = Date.now()

        // Turn 1 user input + completed tool-calls step
        const u1 = await Session.updateMessage(
          Message.User.parse({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "test", modelID: "model" },
            time: { created: now },
          }),
        )
        await Session.updateMessage({
          id: Identifier.ascending("message"),
          parentID: u1.id,
          acceptedInputMessageIDs: [u1.id],
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          agent: "coding",
          providerID: "test",
          modelID: "model",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 10, completed: now + 20 },
          finish: "tool-calls",
        })

        // Mid-turn next_step steer arrives while a one-shot delay becomes due with a live lease and persisted due wake
        const steer = await Session.updateMessage(
          Message.User.parse({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            deliveryLane: "next_step",
            model: { providerID: "test", modelID: "model" },
            time: { created: now + 30 },
          }),
        )

        const delayDefID = Identifier.ascending("automation")
        const delayRevID = Identifier.ascending("automation")
        const fireID = Identifier.ascending("automation")
        const runID = Identifier.ascending("automation")
        const dueWakeID = Identifier.ascending("message")

        Database.immediateTransaction((db) => {
          db.insert(AutomationTable)
            .values({
              id: delayRevID,
              definition_id: delayDefID,
              revision: 1,
              name: "CS2-04 one-shot delay",
              kind: "delay",
              scope: "session",
              recurrence: null,
              fire_at: now + 25,
              execution_mode: "local",
              prompt: "Resume after wait",
              session_id: session.id,
              status: "active",
              time_created: now + 15,
            })
            .run()
          db.insert(AutomationFireTable)
            .values({
              id: fireID,
              automation_revision_id: delayRevID,
              scheduled_due_at: now + 25,
              origin: "scheduled",
              time_created: now + 25,
            })
            .run()
          db.insert(AutomationRunTable)
            .values({
              id: runID,
              automation_revision_id: delayRevID,
              fire_id: fireID,
              origin: "scheduled",
              target_scope: "session",
              target_project_id: Instance.project.id,
              session_id: session.id,
              attempt: 1,
              started_at: now + 25,
              time_created: now + 25,
            })
            .run()
          acquireControlLeaseInTransaction(db, {
            target: "automation",
            targetID: delayDefID,
            ownerOccurrenceID: "test-scheduler",
            leaseMilliseconds: 30_000,
            now: now + 25,
          })
        })

        await Session.updateMessage(
          Message.User.parse({
            id: dueWakeID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            pendingDelivery: true,
            extra: {
              wake_reason: {
                source: "scheduler.automation",
                jobID: delayDefID,
                fireID,
                runID,
              },
            },
            model: { providerID: "test", modelID: "model" },
            time: { created: now + 26 },
          }),
        )

        // Step 2 continuation accepting [u1, steer] must NOT throw or supersede the pending due delay
        const step2ID = Identifier.ascending("message")
        expect(() =>
          Database.immediateTransaction((db) => {
            settleSessionDelaysAtAssistantAcceptanceInTransaction(db, {
              sessionID: session.id,
              assistantMessageID: step2ID,
              acceptedInputs: [u1, steer],
              now: now + 35,
            })
          }),
        ).not.toThrow()

        // Confirm delay was NOT superseded/settled prematurely
        const settlements = Database.readSnapshot((db) =>
          db
            .select()
            .from(AutomationDelaySettlementTable)
            .where(eq(AutomationDelaySettlementTable.definition_id, delayDefID))
            .all(),
        )
        expect(settlements.length).toBe(0)

        // Once step 2 completes with finish="stop", a fresh ordinary turn MUST still respect the live due delay lease
        await Session.updateMessage({
          id: step2ID,
          parentID: steer.id,
          acceptedInputMessageIDs: [u1.id, steer.id],
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          agent: "coding",
          providerID: "test",
          modelID: "model",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 35, completed: now + 40 },
          finish: "stop",
        })

        const u2 = await Session.updateMessage(
          Message.User.parse({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "test", modelID: "model" },
            time: { created: now + 45 },
          }),
        )
        expect(() =>
          Database.immediateTransaction((db) => {
            settleSessionDelaysAtAssistantAcceptanceInTransaction(db, {
              sessionID: session.id,
              assistantMessageID: Identifier.ascending("message"),
              acceptedInputs: [u2],
              now: now + 50,
            })
          }),
        ).toThrow(/owns a live due occurrence/)
      },
    })
  })

  test("CS2-05: Habit Guard reviews long replies losslessly up to 64K chars and ignores incomplete_request flags on truncated evidence", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CS2-05 Habit Guard Coverage" })
        const now = Date.now()
        const userMsg = await Session.updateMessage(
          Message.User.parse({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "test", modelID: "model" },
            time: { created: now },
          }),
        )
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: userMsg.id,
          type: "text",
          text: "Write 20 numbered paragraphs covering sections 1 through 20.",
        })
        const assistantMsg = await Session.updateMessage({
          id: Identifier.ascending("message"),
          parentID: userMsg.id,
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          agent: "coding",
          providerID: "test",
          modelID: "model",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 10 },
          finish: "stop",
        })

        // 20 paragraphs (~12,000 chars) must be 100% lossless with complete=true and zero splicing
        const twentyParagraphs = Array.from(
          { length: 20 },
          (_, i) => `Paragraph ${i + 1}: ` + "Detailed maritime operational analysis. ".repeat(15),
        ).join("\n\n")
        expect(twentyParagraphs.length).toBeGreaterThan(10_000)

        const evidence = collectHabitGuardEvidence({
          message: assistantMsg,
          source: userMsg,
          replyText: twentyParagraphs,
        })
        expect(evidence.replyCoverage.complete).toBe(true)
        expect(evidence.replyCoverage.omittedChars).toBe(0)
        expect(evidence.reply).toContain("Paragraph 10:")
        expect(evidence.reply).toBe(twentyParagraphs.trim())

        // Oversized >64K reply marks replyCoverage.complete=false and refuses false incomplete_request interception
        const oversizedReply = "Section ".repeat(10_000) // 80,000 chars
        const oversizedEvidence = collectHabitGuardEvidence({
          message: assistantMsg,
          source: userMsg,
          replyText: oversizedReply,
        })
        expect(oversizedEvidence.replyCoverage.complete).toBe(false)
        expect(oversizedEvidence.replyCoverage.omittedChars).toBeGreaterThan(0)

        const config = Config.Info.parse({
          habit_guard: { mode: "intercept", max_interceptions: 2 },
        })
        const result = await evaluateHabitDeliveryGuard({
          message: assistantMsg,
          source: userMsg,
          replyText: oversizedReply,
          model: mockModel(),
          config,
          abort: new AbortController().signal,
          habits: {
            habits: [{ source: "project_memory", text: "Always deliver all requested sections completely." }],
            sourceRevisions: [{ source: "project_memory", revision: "rev-1" }],
          },
          reviewStream: async () =>
            JSON.stringify({
              decision: "flag",
              category: "incomplete_request",
              violatedHabit: "Always deliver all requested sections completely.",
              summary: "Middle paragraphs appear missing.",
              evidence: "Ellipsis seen in reply.",
              actionableFix: "Include missing paragraphs.",
              habitSources: ["project_memory"],
            }),
        })
        expect(result.action).toBe("pass")
      },
    })
  })
})
