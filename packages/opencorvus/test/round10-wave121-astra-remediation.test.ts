import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ArtifactSpace } from "@/artifact-space"
import { ArtifactSpaceEntryTable } from "@/artifact-space/artifact-space.sql"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { goalContinuationFrontier } from "@/continuous-goal/admission"
import { createContinuousGoal, updateContinuousGoal } from "@/continuous-goal/store"
import { ConversationCapability } from "@/conversation/capability"
import { Identifier } from "@/id/id"
import { CrossSessionMemoryCoordinator } from "@/memory/cross-session-coordinator"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { ProjectMemoryOrganizer } from "@/memory/project-memory-organizer"
import { SessionRolloutMemory } from "@/memory/rollout-summary"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { removeProvider } from "@/provider/removal"
import { ExpertSquadPackageError } from "@/server/routes/squad-route-contracts"
import { replacePackageReferences } from "@/server/routes/squad-route-operations"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { SessionInbox } from "@/session/inbox"
import { Message } from "@/session/message"
import { writeMessageContent } from "@/session/message-bundle"
import { SessionPrompt } from "@/session/prompt"
import { SessionRewind } from "@/session/rewind"
import { SessionTable } from "@/session/session.sql"
import { SessionWake } from "@/session/wake"
import { SkillManager } from "@/skill/manager"
import { Skill } from "@/skill/skill"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { AttachmentStore } from "@/storage/attachment-store"
import { Database, eq } from "@/storage/db"
import { timelinePartOrderKey } from "@/timeline/order"
import {
  controlledProviderDefinition,
  startControlledStreamingProvider,
  writeControlledProject,
} from "./fixture/controlled-streaming-provider"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await resetMemoryDatabase()
})

function seedMessage(info: Message.Info, parts: Message.Part[] = []) {
  Database.immediateTransaction((db) => {
    writeMessageContent(db, { info, parts }, { publish: false, snapshot: true })
  })
}

async function waitForCompletedAssistants(sessionID: string, minAssistants: number) {
  const deadline = Date.now() + 25_000
  while (Date.now() < deadline) {
    const msgs = await Session.messages({ sessionID })
    const completed = msgs.filter((m) => m.info.role === "assistant" && m.info.time.completed !== undefined)
    if (completed.length >= minAssistants && SessionInbox.view(sessionID).nextTurn.length === 0) return msgs
    await Bun.sleep(50)
  }
  throw new Error(`Timed out waiting for ${minAssistants} completed assistant replies in ${sessionID}`)
}

test("AG-05 duplicate local skill install rejects even when policy is omitted", async () => {
  await using root = await memoryDirectory()
  await using project = await memoryProject("ag05")
  const firstDir = path.join(root.path, "skill-one")
  const secondDir = path.join(root.path, "skill-two")
  await fs.mkdir(firstDir, { recursive: true })
  await fs.mkdir(secondDir, { recursive: true })
  await fs.writeFile(
    path.join(firstDir, "SKILL.md"),
    "---\nname: r10-dup-skill\ndescription: First definition\n---\nBody one\n",
  )
  await fs.writeFile(
    path.join(secondDir, "SKILL.md"),
    "---\nname: r10-dup-skill\ndescription: Second definition\n---\nBody two\n",
  )

  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const installed = await SkillManager.install({ kind: "path", value: firstDir })
      expect(installed.kind).toBe("path")

      await expect(SkillManager.install({ kind: "path", value: secondDir })).rejects.toBeInstanceOf(Skill.InvalidError)

      const visible = await Skill.all()
      expect(visible.some((item) => item.name === "r10-dup-skill")).toBe(true)

      await SkillManager.remove({ kind: "path", source: firstDir })
    },
  })
}, 60_000)

test("AG-06 embedded NUL byte in local skill install rejects with typed SkillInvalidError instead of 500", async () => {
  await using project = await memoryProject("ag06")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await expect(
        SkillManager.install({ kind: "path", value: path.join(project.path, "bad\0skill") }),
      ).rejects.toBeInstanceOf(Skill.InvalidError)
    },
  })
}, 60_000)

test("AJ-01 removing a local skill succeeds while Code explicitly enables it", async () => {
  await using root = await memoryDirectory()
  await using project = await memoryProject("aj01")
  const skillDir = path.join(root.path, "aj-orchid")
  await fs.mkdir(skillDir, { recursive: true })
  await fs.writeFile(
    path.join(skillDir, "SKILL.md"),
    "---\nname: aj-orchid-r10\ndescription: Orchid test skill\n---\nInstructions\n",
  )

  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await SkillManager.install({ kind: "path", value: skillDir, policy: "allow" })
      await ConversationCapability.update("chat", {
        kind: "skill",
        ref: "aj-orchid-r10",
        state: "enabled",
      })
      const before = await Config.getProject()
      expect(before.primary_assistant_capabilities?.chat?.skills?.enabled).toEqual(["aj-orchid-r10"])

      const removed = await SkillManager.remove({ kind: "path", source: skillDir })
      expect(removed).toBe(true)

      const after = await Config.getProject()
      expect(after.primary_assistant_capabilities?.chat?.skills?.enabled).toEqual([])
    },
  })
}, 60_000)

test("AG-03 global provider removal detaches orphaned session overlays and reports residue accurately when shared", async () => {
  await using projectA = await memoryProject("ag03-a")
  await using projectB = await memoryProject("ag03-b")
  const providerID = "r10drop"

  await Auth.set(providerID, { type: "api", key: "sk-r10-synthetic" })
  await updateGlobalConfigPatchAtomic(() => ({
    provider: {
      [providerID]: controlledProviderDefinition("local-v1", "http://127.0.0.1:17989/v1"),
    },
    model: `${providerID}/local-v1`,
  }))

  let sessionAID = ""
  await Instance.provide({
    directory: projectA.path,
    fn: async () => {
      const session = await Session.create({
        kind: "assistant",
        title: "AG03 Alpha",
        metadata: { configOverlay: { model: `${providerID}/local-v1` } },
      })
      sessionAID = session.id
    },
  })

  // Project B independently declares the provider so global credential is retained as residue.
  await Instance.provide({
    directory: projectB.path,
    fn: async () => {
      await Config.updateProjectPatchAtomic(() => ({
        provider: {
          [providerID]: controlledProviderDefinition("local-v1", "http://127.0.0.1:17989/v1"),
        },
      }))
    },
  })

  const receipt = await removeProvider({ providerID, scope: "global" })
  expect(receipt.removedReferences.some((ref) => ref.includes(sessionAID))).toBe(true)
  expect(receipt.credential).toBe("residue")
  expect(receipt.residue.length).toBe(1)

  const rowA = Database.use((db) =>
    db.select({ metadata: SessionTable.metadata }).from(SessionTable).where(eq(SessionTable.id, sessionAID)).get(),
  )
  expect((rowA?.metadata?.configOverlay as { model?: unknown } | undefined)?.model).toBeUndefined()

  await Instance.provide({
    directory: projectB.path,
    fn: async () => {
      await removeProvider({ providerID, scope: "project" })
    },
  })
}, 60_000)

test("AG-04 scheduled automation wake rejects unavailable model before persisting pendingDelivery", async () => {
  await using project = await memoryProject("ag04")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "AG04 Auto" })
      const wakeMessageID = Identifier.ascending("message")
      await expect(
        SessionWake.wakeWithReceipt({
          sessionID: session.id,
          messageID: wakeMessageID,
          prompt: "AG bound auto",
          author: "orchestrator",
          model: { providerID: "agdrop-removed", modelID: "local-v1" },
          reason: {
            source: "scheduler.automation",
            jobID: "atm_r10_ag04",
            jobName: "AG bound auto",
            fireID: "fire_r10_ag04",
            scope: "session",
            recurrence: "RRULE:FREQ=DAILY",
          },
        }),
      ).rejects.toBeInstanceOf(Provider.ModelNotFoundError)

      const persisted = await Session.messages({ sessionID: session.id })
      expect(persisted).toEqual([])
    },
  })
}, 60_000)

test("AG-07 uninstalling an expert squad rejects with ExpertSquadPackageError when a live Mission holds it", async () => {
  await using project = await memoryProject("ag07")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const missionSession = await Session.create({
        kind: "mission",
        title: "Held Squad Mission",
        metadata: {
          mission: {
            id: "draft-r10-squad-held",
            channelKey: "mission:draft-r10-squad-held",
            cwd: project.path,
            productPillar: "work",
            visibleExpertSquadIDs: ["ag-team-r10"],
          },
        },
      })
      expect(missionSession.kind).toBe("mission")

      await expect(
        replacePackageReferences({
          id: "ag-team-r10",
          installationScope: "project",
          replacementID: "base",
          projectDirectory: project.path,
        }),
      ).rejects.toBeInstanceOf(ExpertSquadPackageError)
    },
  })
}, 60_000)

test("AG-08 explicit Continuous Goal resume after a settled non-retryable APIError yields an eligible continuation frontier", async () => {
  await using project = await memoryProject("ag08")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "AG08 Goal" })
      const owner = {
        kind: "chat" as const,
        id: session.id,
        sessionID: session.id,
        projectID: Instance.project.id,
        directory: project.path,
      }
      const created = createContinuousGoal(
        owner,
        {
          requestID: "req-ag08-create",
          objective: "Recover after HTTP 400",
          turnBudget: 3,
        },
        "operator",
      )

      const userID = Identifier.ascending("message")
      const assistantID = Identifier.ascending("message")
      const now = Date.now()
      seedMessage(
        {
          id: userID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "coding",
          model: { providerID: "agmock", modelID: "local-v1" },
        },
        [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: userID, type: "text", text: "go" }],
      )
      seedMessage({
        id: assistantID,
        sessionID: session.id,
        role: "assistant",
        author: "agent",
        parentID: userID,
        acceptedInputMessageIDs: [userID],
        time: { created: now + 1, completed: now + 2 },
        modelID: "local-v1",
        providerID: "agmock",
        agent: "coding",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { total: 10, input: 10, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "error",
        error: new Message.APIError({
          message: "Provider returned HTTP 400",
          statusCode: 400,
          isRetryable: false,
        }).toObject(),
      })
      Database.immediateTransaction((db) => {
        SessionEventLog.appendInTransaction(db, {
          sessionID: session.id,
          kind: "assistant_turn",
          refID: assistantID,
          payload: { status: "error" },
          timeCreated: now + 3,
        })
      })

      const blocked = updateContinuousGoal(
        owner,
        {
          goalID: created.id,
          expectedRevision: created.revision,
          requestID: "req-ag08-block",
          status: "blocked",
          reason: "provider_request_rejected: Provider returned HTTP 400",
        },
        "operator",
      )
      const resumed = updateContinuousGoal(
        owner,
        {
          goalID: blocked.id,
          expectedRevision: blocked.revision,
          requestID: "req-ag08-resume",
          status: "active",
          reason: "operator resumed after provider fix",
        },
        "operator",
      )

      const frontier = goalContinuationFrontier(owner, resumed)
      expect(frontier).toBe(`${assistantID}:${resumed.revision}`)
    },
  })
}, 60_000)

test("AH-04 session fork preserves original source part chronology so tool never sorts before step-start and reasoning", async () => {
  await using project = await memoryProject("ah04")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const source = await Session.create({ kind: "assistant", title: "AH04 Source" })
      const baseTime = Date.now() - 60_000
      const userID = Identifier.ascending("message")
      const assistantID = Identifier.ascending("message")
      const stepStartID = Identifier.ascending("part")
      const reasoningID = Identifier.ascending("part")
      const toolID = Identifier.ascending("part")
      const stepFinishID = Identifier.ascending("part")

      seedMessage(
        {
          id: userID,
          sessionID: source.id,
          role: "user",
          author: "user",
          time: { created: baseTime },
          agent: "coding",
          model: { providerID: "mock", modelID: "m1" },
        },
        [{ id: Identifier.ascending("part"), sessionID: source.id, messageID: userID, type: "text", text: "write file" }],
      )
      seedMessage(
        {
          id: assistantID,
          sessionID: source.id,
          role: "assistant",
          author: "agent",
          parentID: userID,
          acceptedInputMessageIDs: [userID],
          time: { created: baseTime + 10, completed: baseTime + 500 },
          modelID: "m1",
          providerID: "mock",
          agent: "coding",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 35, input: 10, output: 20, reasoning: 5, cache: { read: 0, write: 0 } },
          finish: "stop",
        },
        [
          {
            id: stepStartID,
            sessionID: source.id,
            messageID: assistantID,
            type: "step-start",
            orderKey: timelinePartOrderKey({ id: stepStartID, timeCreated: baseTime + 20 }),
          },
          {
            id: reasoningID,
            sessionID: source.id,
            messageID: assistantID,
            type: "reasoning",
            text: "thinking before tool",
            time: { start: baseTime + 30, end: baseTime + 40 },
            orderKey: timelinePartOrderKey({ id: reasoningID, timeCreated: baseTime + 30 }),
          },
          {
            id: toolID,
            sessionID: source.id,
            messageID: assistantID,
            type: "tool",
            callID: "call-ah04",
            tool: "write",
            state: {
              status: "completed",
              input: { filePath: "demo.txt", content: "hi" },
              output: "ok",
              title: "Write demo.txt",
              metadata: {},
              time: { start: baseTime + 50, end: baseTime + 60 },
            },
            orderKey: timelinePartOrderKey({ id: toolID, timeCreated: baseTime + 50 }),
          },
          {
            id: stepFinishID,
            sessionID: source.id,
            messageID: assistantID,
            type: "step-finish",
            reason: "stop",
            cost: 0,
            tokens: { total: 35, input: 10, output: 20, reasoning: 5, cache: { read: 0, write: 0 } },
            orderKey: timelinePartOrderKey({ id: stepFinishID, timeCreated: baseTime + 70 }),
          },
        ],
      )

      const forked = await Session.fork({ sessionID: source.id, requestID: "fork-ah04" })
      const forkedMessages = await Session.messages({ sessionID: forked.id })
      const copiedAssistant = forkedMessages.find((m) => m.info.role === "assistant")!
      expect(copiedAssistant.parts.map((part) => part.type)).toEqual([
        "step-start",
        "reasoning",
        "tool",
        "step-finish",
      ])
    },
  })
}, 60_000)

test("AH-06 assistant inbox submission rejects nonexistent model up front even when variant is omitted", async () => {
  await using project = await memoryProject("ah06")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "AH06 Inbox Model" })
      const port = await Plugin.openHarnessPort(session.id)
      await expect(
        port.submit({
          type: "steer",
          requestID: "req-ah06-absent",
          lane: "next_turn",
          wakeup: true,
          sourceKind: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "nonexistent-r10", modelID: "absent-model" },
          parts: [{ type: "text", text: "should reject" }],
        }),
      ).rejects.toBeInstanceOf(Provider.ModelNotFoundError)
      expect(SessionInbox.view(session.id).nextTurn).toEqual([])
    },
  })
}, 60_000)

test("AH-07 CrossSessionMemoryCoordinator returns settled project result when global organizer throws", async () => {
  await using project = await memoryProject("ah07")
  const extractSpy = spyOn(SessionRolloutMemory, "extractEligibleForProject").mockResolvedValue({
    extracted: 1,
    skipped: 0,
    failed: 0,
  } as never)
  const projectSpy = spyOn(ProjectMemoryOrganizer, "run").mockResolvedValue({
    status: "idle",
    revision: 7,
  } as never)
  const globalSpy = spyOn(GlobalUserMemory, "organize").mockRejectedValue(
    new Error("Global USER_MEMORY.MD response baseRevision mismatch"),
  )
  try {
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const result = await CrossSessionMemoryCoordinator.syncProject({ projectID: Instance.project.id })
        expect(result.projectID).toBe(Instance.project.id)
        expect(result.projectMemory).toEqual({ status: "idle", revision: 7 })
        expect(typeof result.globalMemory.revision).toBe("number")
      },
    })
  } finally {
    extractSpy.mockRestore()
    projectSpy.mockRestore()
    globalSpy.mockRestore()
  }
}, 60_000)

test("AH-08 ArtifactSpace clears sourceDownload when backing attachment file is absent and restores it when present", async () => {
  await using project = await memoryProject("ah08")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "AH08 Attachment" })
      const stored = await AttachmentStore.write(
        Instance.project.id,
        Buffer.from("markdown AH test", "utf8"),
        "text/markdown",
        "sample.md",
      )
      const absPath = AttachmentStore.resolveAbsolute(Instance.project.id, path.basename(stored.url))!
      const entryID = `ia:${session.id}:art_r10_ah08`
      const now = Date.now()
      Database.immediateTransaction((db) => {
        db.insert(ArtifactSpaceEntryTable)
          .values({
            id: entryID,
            project_id: Instance.project.id,
            directory: project.path,
            owner_kind: "chat",
            owner_id: session.id,
            owner_title: session.title,
            session_id: session.id,
            task_id: null,
            message_id: null,
            source_kind: "interactive",
            category: "document",
            renderer_or_mime: "file-preview@1",
            title: "Sample Preview",
            subtitle: "16 B",
            subtitle_metrics_json: null,
            byte_size: stored.size,
            cover_url: null,
            source_download_json: JSON.stringify({
              kind: "attachment",
              url: stored.url,
              mime: stored.mime,
              filename: stored.filename,
              bytes: stored.size,
              sha: stored.sha,
            }),
            locator_json: JSON.stringify({
              kind: "interactive",
              sessionID: session.id,
              artifactID: "art_r10_ah08",
              renderer: "file-preview@1",
              messageID: Identifier.ascending("message"),
            }),
            search_text: "sample preview",
            is_fork_copy: 0,
            time_created: now,
            time_updated: now,
          })
          .run()
      })

      const present = ArtifactSpace.get(entryID, { projectID: Instance.project.id })
      expect(present.sourceDownload).toMatchObject({ kind: "attachment", url: stored.url })

      const backup = await fs.readFile(absPath)
      await fs.unlink(absPath)
      const missing = ArtifactSpace.get(entryID, { projectID: Instance.project.id })
      expect(missing.sourceDownload).toBeNull()

      await fs.writeFile(absPath, backup)
      const restored = ArtifactSpace.get(entryID, { projectID: Instance.project.id })
      expect(restored.sourceDownload).toMatchObject({ kind: "attachment", url: stored.url })
    },
  })
}, 60_000)

test("AI-04 SessionRewind.preview excludes newly created files that are already absent after rewind apply", async () => {
  await using project = await memoryProject("ai04")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "AI04 Rewind" })
      const targetUserID = Identifier.ascending("message")
      const targetAssistantID = Identifier.ascending("message")
      const writeUserID = Identifier.ascending("message")
      const writeAssistantID = Identifier.ascending("message")
      const now = Date.now()

      seedMessage(
        {
          id: targetUserID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "coding",
          model: { providerID: "mock", modelID: "m1" },
        },
        [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: targetUserID, type: "text", text: "t1" }],
      )
      seedMessage({
        id: targetAssistantID,
        sessionID: session.id,
        role: "assistant",
        author: "agent",
        parentID: targetUserID,
        acceptedInputMessageIDs: [targetUserID],
        time: { created: now + 1, completed: now + 2 },
        modelID: "m1",
        providerID: "mock",
        agent: "coding",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "stop",
      })
      seedMessage(
        {
          id: writeUserID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now + 3 },
          agent: "coding",
          model: { providerID: "mock", modelID: "m1" },
        },
        [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: writeUserID, type: "text", text: "t2" }],
      )
      seedMessage({
        id: writeAssistantID,
        sessionID: session.id,
        role: "assistant",
        author: "agent",
        parentID: writeUserID,
        acceptedInputMessageIDs: [writeUserID],
        time: { created: now + 4, completed: now + 5 },
        modelID: "m1",
        providerID: "mock",
        agent: "coding",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "stop",
      })

      const createdFile = path.join(project.path, "review.txt")
      const contentBytes = Buffer.from("Version one\n", "utf8")
      await fs.writeFile(createdFile, contentBytes)
      await FileCheckpoints.record({
        sessionID: session.id,
        messageID: writeAssistantID,
        tool: "write",
        files: [{ filePath: createdFile, existedBefore: false, afterBytes: contentBytes }],
      })

      const firstPreview = await SessionRewind.preview(session.id, targetAssistantID)
      expect(firstPreview.affectedFiles).toEqual(["review.txt"])

      const applied = await SessionRewind.rewindAndFork({
        sessionID: session.id,
        targetMessageID: targetAssistantID,
        expectedPreviewToken: firstPreview.previewToken,
        applyFiles: true,
        forkConversation: false,
      })
      expect(applied.filesReverted).toBe(true)

      const secondPreview = await SessionRewind.preview(session.id, targetAssistantID)
      expect(secondPreview.affectedFiles).toEqual([])
    },
  })
}, 60_000)

test("AH-03 forked session copied from inbox-origin user turn executes only the new queued input", async () => {
  await using project = await memoryProject("ah03")
  const model = { providerID: "r10mock", modelID: "local-v1" }
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const source = await Session.create({ kind: "assistant", title: "AH03 Origin" })
        const port = await Plugin.openHarnessPort(source.id)
        await port.submit({
          type: "steer",
          requestID: "ah03-origin",
          lane: "next_turn",
          wakeup: true,
          sourceKind: "user",
          author: "user",
          agent: "coding",
          parts: [{ type: "text", text: "first-01" }],
        })
        const sourceMsgs = await waitForCompletedAssistants(source.id, 1)
        const firstUserID = sourceMsgs.find((m) => m.info.role === "user")!.info.id

        const forked = await Session.fork({
          sessionID: source.id,
          requestID: "ah03-fork",
          throughMessageID: firstUserID,
        })
        const beforePrompts = provider.promptRequests().length
        const childPort = await Plugin.openHarnessPort(forked.id)
        await childPort.submit({
          type: "steer",
          requestID: "ah03-next",
          lane: "next_turn",
          wakeup: true,
          sourceKind: "user",
          author: "user",
          agent: "coding",
          parts: [{ type: "text", text: "actual NEXT" }],
        })
        const childMsgs = await waitForCompletedAssistants(forked.id, 1)
        const childAssistants = childMsgs.filter((m) => m.info.role === "assistant")
        expect(childAssistants).toHaveLength(1)
        expect(provider.promptRequests().length - beforePrompts).toBe(1)
      },
    })
  } finally {
    await provider.server.stop(true)
  }
}, 60_000)

test("AH-01 busy direct slash command waits behind older pending inbox entries and gets its own reply", async () => {
  await using project = await memoryProject("ah01")
  const model = { providerID: "r10cmd", modelID: "local-v1" }
  const provider = startControlledStreamingProvider({ autoRelease: false })
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatchAtomic(() => ({
          command: {
            audit: {
              template: "EXPANDED $ARGUMENTS",
            },
          },
        }))
        const session = await Session.create({ kind: "assistant", title: "AH01 FIFO" })
        const port = await Plugin.openHarnessPort(session.id)
        const firstTurn = SessionPrompt.prompt({
          sessionID: session.id,
          author: "user",
          agent: "coding",
          model,
          parts: [{ type: "text", text: "HOLD-A" }],
        })
        const waitForPromptCount = async (count: number) => {
          const deadline = Date.now() + 15_000
          while (Date.now() < deadline) {
            if (provider.promptRequests().length >= count) return provider.promptRequests()[count - 1]!
            await Bun.sleep(25)
          }
          throw new Error(`Timed out waiting for prompt request #${count}`)
        }
        const firstReq = await waitForPromptCount(1)

        await port.submit({
          type: "steer",
          requestID: "ah01-fifo",
          lane: "next_turn",
          wakeup: true,
          sourceKind: "user",
          author: "user",
          agent: "coding",
          parts: [{ type: "text", text: "FIFO-before-slash" }],
        })

        const cmdMessageID = Identifier.ascending("message")
        const commandTurn = SessionPrompt.command({
          sessionID: session.id,
          messageID: cmdMessageID,
          command: "audit",
          arguments: "red blue #2",
        })

        firstReq.release()
        await firstTurn
        const secondReq = await waitForPromptCount(2)
        secondReq.release()
        const thirdReq = await waitForPromptCount(3)
        thirdReq.release()

        const cmdReply = await commandTurn
        const allMsgs = await waitForCompletedAssistants(session.id, 3)
        const users = allMsgs.filter((m) => m.info.role === "user")
        const texts = users.map((u) => u.parts.find((p) => p.type === "text")?.text ?? "")
        expect(texts).toEqual(["HOLD-A", "FIFO-before-slash", "EXPANDED red blue #2"])
        if (cmdReply.info.role !== "assistant") throw new Error("Expected an assistant reply to the audit command")
        expect(cmdReply.info.parentID).toBe(cmdMessageID)
        expect(Message.acceptedInputMessageIDs(cmdReply.info)).toEqual([cmdMessageID])
      },
    })
  } finally {
    await provider.server.stop(true)
  }
}, 60_000)
