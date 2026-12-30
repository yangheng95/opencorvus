import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance } from "@/project/instance"
import { File } from "@/file"
import { AttachmentStore } from "@/storage/attachment-store"
import { WriteTool } from "@/tool/write"
import { EditTool } from "@/tool/edit"
import { ApplyPatchTool } from "@/tool/apply_patch"
import { Tool } from "@/tool/tool"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionLoop } from "@/session/loop"
import { LLM } from "@/session/llm"
import { projectExecutionToolIDs, resolveToolSurface } from "@/tool/surface-resolver"
import { structuredOutputReservation } from "@/runtime/turn-budget"
import { resolveSessionMessageIdentity } from "@/session/message-identity"
import { EffectiveConfig } from "@/config/effective"
import { SessionProcessor } from "@/session/processor"
import { Question } from "@/question"
import { hasUndecidedToolQuestionWait, recoverableToolQuestions } from "@/question/publication"
import { recoverMissionProcessSession } from "@/mission/process-recovery"
import { closeMissionExecutionOperation, currentMissionExecutionClosure } from "@/mission/execution-closure"
import { ensureMissionSession } from "@/mission/session"
import { appendMissionExecutionClosureInTransaction } from "@/mission/execution-closure-transactions"
import { EngineService } from "@/task-api"
import { EngineInteraction } from "@/engine/interaction"
import { EngineTaskTable } from "@/engine/engine.sql"
import { findInteractionByExternal } from "@/engine/store"
import {
  acceptTaskRootIngressInTransaction,
  acquireTaskRootIngressLease,
  DEFAULT_TASK_ROOT_INGRESS_POLICY,
  taskRootIngressFactsInTransaction,
} from "@/engine/task-root-fact-store"
import { readTaskRootIngressEvidence } from "@/engine/task-ingress-evidence"
import { reduceTaskRootIngressFacts } from "@/engine/task-root-ingress-reducer"
import { orchestratorControlOccurrenceIdentity } from "@/engine/control-message-identity"
import { releaseControlLeaseInTransaction } from "@/engine/control-lease"
import * as QuickNoteService from "@/quicknote/service"
import { Server } from "@/server/server"
import { Database, eq } from "@/storage/db"
import { Identifier } from "@/id/id"
import { TOOL_RESULT_CONTROL_METADATA_KEY } from "@/session/tool-result-control"
import type { Provider } from "@/provider/provider"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

function makeModel(toolcall: boolean): Provider.Model {
  return {
    id: toolcall ? "test-tools" : "test-text-only",
    providerID: "test",
    name: toolcall ? "Test Tools" : "Test Text Only",
    api: { id: toolcall ? "test-tools" : "test-text-only", url: "http://127.0.0.1:1", npm: "@ai-sdk/openai-compatible", protocol: "openai-chat" },
    capabilities: {
      temperature: true,
      reasoning: false,
      attachment: false,
      toolcall,
      input: { text: true, audio: false, image: false, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 64_000, output: 4_096 },
    status: "active",
    options: {},
    headers: {},
    release_date: "2026-01-01",
  }
}

describe("Round 28 (Slices CO & CP) backend remediation", () => {
  test("CO-01 / CP-01 / CP-03: write, edit, and apply_patch create new files while rejecting read-only and managed-attachment targets with typed reasons", async () => {
    await using project = await memoryProject("r28-co01")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CO-01 file creation" })
        const ctx: Tool.Context = {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          agent: "coding",
          abort: new AbortController().signal,
          callID: Identifier.ascending("call"),
          messages: [],
          metadata() {},
          ask: async () => {},
          executionSurface: Tool.executionSurface(["read", "write", "edit", "apply_patch"], []),
          executionAuthority: {
            kind: "conversation",
            sessionID: session.id,
            projectID: Instance.project.id,
            directory: Instance.directory,
          },
        }
        const writer = await WriteTool.init()
        const editor = await EditTool.init()
        const patcher = await ApplyPatchTool.init()

        // 1. Brand-new files succeed across all three create-capable tools.
        const writeTarget = path.join(project.path, "new-by-write.txt")
        const editTarget = path.join(project.path, "new-by-edit.txt")
        const patchTarget = path.join(project.path, "new-by-patch.txt")
        const movedTarget = path.join(project.path, "moved-by-patch.txt")

        await writer.execute({ filePath: writeTarget, content: "created by write\n" }, ctx)
        await editor.execute({ filePath: editTarget, oldString: "", newString: "created by edit\n" }, ctx)
        await patcher.execute(
          {
            patchText: [
              "*** Begin Patch",
              "*** Add File: new-by-patch.txt",
              "+created by patch",
              "*** End Patch",
            ].join("\n"),
          },
          ctx,
        )
        await patcher.execute(
          {
            patchText: [
              "*** Begin Patch",
              "*** Update File: new-by-patch.txt",
              "*** Move to: moved-by-patch.txt",
              "@@",
              "-created by patch",
              "+moved by patch",
              "*** End Patch",
            ].join("\n"),
          },
          ctx,
        )

        expect(await fs.readFile(writeTarget, "utf8")).toBe("created by write\n")
        expect(await fs.readFile(editTarget, "utf8")).toBe("created by edit\n")
        expect(await fs.readFile(movedTarget, "utf8")).toBe("moved by patch\n")

        // 2. Existing read-only file rejects with structured reason "read_only".
        const locked = path.join(project.path, "locked.txt")
        await fs.writeFile(locked, "immutable\n", "utf8")
        await fs.chmod(locked, 0o444)
        try {
          await expect(writer.execute({ filePath: locked, content: "overwrite\n" }, ctx)).rejects.toMatchObject({
            name: "FileInvalidPathError",
            data: { path: locked, reason: "read_only", message: `Cannot edit read-only file: ${locked}` },
          })
          await expect(
            editor.execute({ filePath: locked, oldString: "immutable", newString: "changed" }, ctx),
          ).rejects.toMatchObject({
            name: "FileInvalidPathError",
            data: { path: locked, reason: "read_only", message: `Cannot edit read-only file: ${locked}` },
          })
          expect(await fs.readFile(locked, "utf8")).toBe("immutable\n")
        } finally {
          await fs.chmod(locked, 0o644)
        }

        // 3. Managed attachment path rejects with structured reason "managed_attachment".
        const ref = await AttachmentStore.write(Instance.project.id, Buffer.from("managed\n"), "text/plain", "managed.txt")
        const located = AttachmentStore.nameFromUrl(ref.url)!
        const managedPath = AttachmentStore.resolveAbsolute(located.projectID, located.name)!
        await expect(File.assertEditableTarget(managedPath, undefined, { allowMissing: true })).rejects.toMatchObject({
          name: "FileInvalidPathError",
          data: { path: managedPath, reason: "managed_attachment", message: `Cannot edit read-only file: ${managedPath}` },
        })
      },
    })
  }, 30_000)

  test("CO-02: models with toolcall=false resolve an empty tool surface and reject StructuredOutput before provider call", async () => {
    await using project = await memoryProject("r28-co02")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CO-02 text-only model" })
        const config = await EffectiveConfig.effective({ sessionID: session.id })
        const identity = await resolveSessionMessageIdentity({ session, requestedAgentID: "work", config })
        const agent = identity.runtime
        const textOnlyModel = makeModel(false)
        const toolModel = makeModel(true)

        const grants = await SessionLoop.resolveOccurrenceHarnessGrants({
          agentID: identity.agentID,
          session,
          agent,
          config,
          includeMcpTools: false,
        })

        const textOnlyIDs = await projectExecutionToolIDs({
          agent,
          model: textOnlyModel,
          config,
          grants,
          permission: agent.permission,
        })
        const toolCapableIDs = await projectExecutionToolIDs({
          agent,
          model: toolModel,
          config,
          grants,
          permission: agent.permission,
        })
        expect(textOnlyIDs).toEqual([])
        expect(toolCapableIDs.length).toBeGreaterThan(0)

        const userMsgID = Identifier.ascending("message")
        const assistantMsg = Message.Assistant.parse({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          parentID: userMsgID,
          acceptedInputMessageIDs: [userMsgID],
          author: "assistant",
          agent: "assistant",
          providerID: textOnlyModel.providerID,
          modelID: textOnlyModel.id,
          path: { cwd: project.path, root: project.path },
          time: { created: Date.now() },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        const processor = SessionProcessor.create({
          assistantMessage: assistantMsg,
          sessionID: session.id,
          model: textOnlyModel,
          abort: new AbortController().signal,
        })
        const resolved = await resolveToolSurface({
          agent,
          agentID: identity.agentID,
          model: textOnlyModel,
          session,
          includeMcpTools: false,
          processor,
          messages: [],
          config,
          harnessGrants: grants,
          occurrenceID: userMsgID,
          prompt: async () => ({ info: assistantMsg, parts: [] }),
        })
        expect(Object.keys(resolved)).toEqual([])

        const rawTools = { read: {} as never, write: {} as never }
        expect(Object.keys(LLM.resolveTools({ tools: rawTools, agent, model: textOnlyModel }))).toEqual([])
        expect(Object.keys(LLM.resolveTools({ tools: rawTools, agent, model: toolModel })).length).toBeGreaterThan(0)

        expect(() =>
          structuredOutputReservation({
            format: { type: "json_schema", schema: { type: "object", properties: { ok: { type: "boolean" } } } },
            model: textOnlyModel,
            assistantMessageID: assistantMsg.id,
            onSuccess() {},
          }),
        ).toThrow(Message.StructuredOutputUnsupportedModelError)
      },
    })
  }, 30_000)

  test("CO-03 (Mission): pending Mission question survives cold restart with original deadline and settles on reply; abort abandons cleanly", async () => {
    await using project = await memoryProject("r28-co03-mission")
    const deadlineAt = Date.now() + 300_000

    const seeded = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const mission = await ensureMissionSession({
          missionID: "mission-co03-recovery",
          defaultCwd: project.path,
          productPillar: "work",
          heldExpertSquadIDs: ["dynamic"],
          initialTitle: "CO-03 Mission Recovery",
        })
        const openedAt = Date.now()
        Database.immediateTransaction(() => {
          appendMissionExecutionClosureInTransaction({
            missionID: mission.missionID,
            sessionID: mission.id,
            operationID: crypto.randomUUID(),
            state: "opened",
            source: "mission.dispatch",
            requestID: "req_co03_mission_open",
            requestFingerprint: "a".repeat(64),
          })
        })
        const userMsgID = Identifier.ascending("message")
        const assistantMsgID = Identifier.ascending("message")
        const callID = "call_mission_q_co03"
        const requestID = Identifier.ascending("question")
        const owner = SessionPromptState.start(mission.id, project.path)!
        try {
          await Session.processorWrites(mission.id, owner)(async () => {
            await Session.updateMessage({
              id: userMsgID,
              sessionID: mission.id,
              role: "user",
              author: "user",
              agent: "mission",
              model: { providerID: "test", modelID: "test-tools" },
              time: { created: openedAt },
            })
            await Session.beginAssistantReply({
              id: assistantMsgID,
              sessionID: mission.id,
              role: "assistant",
              parentID: userMsgID,
              acceptedInputMessageIDs: [userMsgID],
              author: "mission",
              agent: "mission",
              providerID: "test",
              modelID: "test-tools",
              path: { cwd: project.path, root: project.path },
              time: { created: openedAt + 1 },
              cost: 0,
              tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            })
            await Session.updatePart({
              id: Identifier.ascending("part"),
              sessionID: mission.id,
              messageID: assistantMsgID,
              type: "tool",
              callID,
              tool: "question",
              state: {
                status: "running",
                input: { questions: [{ header: "Color", question: "Red or Blue?", options: [] }] },
                time: { start: openedAt + 2 },
              },
            })
          })
        } finally {
          await SessionPromptState.finish(mission.id, owner, project.path)
        }
        // Publish durable question.asked with fixed expiry and leave in-process waiter dangling before dispose.
        void Question.ask({
          sessionID: mission.id,
          requestID,
          tool: { messageID: assistantMsgID, callID },
          expiry: { origin: "deadline", timeoutMs: 300_000, timeExpires: deadlineAt },
          questions: [
            {
              header: "Color",
              question: "Red or Blue?",
              options: [
                { value: "Red", label: "Red", description: "Red option" },
                { value: "Blue", label: "Blue", description: "Blue option" },
              ],
            },
          ],
        }).catch(() => undefined)
        for (let attempt = 0; attempt < 30; attempt++) {
          if ((await Question.list()).some((q) => q.id === requestID)) break
          await Bun.sleep(10)
        }
        expect(hasUndecidedToolQuestionWait({ sessionID: mission.id })).toBe(true)
        return { missionID: mission.missionID, sessionID: mission.id, assistantMsgID, callID, requestID }
      },
    })

    // Simulate cold restart by disposing all in-memory instances.
    await Instance.disposeAll()

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        // Mission recovery MUST keep the undecided question waiting instead of abandoning it.
        const recovery = await recoverMissionProcessSession(seeded.sessionID)
        expect(recovery).toEqual({ status: "not_needed", sessionID: seeded.sessionID })

        const restored = (await Question.list()).find((q) => q.id === seeded.requestID)
        expect(restored).toBeDefined()
        expect(restored!.expiry?.timeExpires).toBe(deadlineAt)

        // Reply settles the persisted ToolPart and completes the recovered assistant message.
        await Question.reply({ requestID: seeded.requestID, answers: [["Blue"]] })
        expect(hasUndecidedToolQuestionWait({ sessionID: seeded.sessionID })).toBe(false)

        const invocation = MessageStore.toolInvocation({
          sessionID: seeded.sessionID,
          messageID: seeded.assistantMsgID,
          callID: seeded.callID,
        })
        expect(invocation.info.role).toBe("assistant")
        expect(invocation.info.role === "assistant" ? invocation.info.time.completed : undefined).toBeNumber()
        expect(invocation.toolPart?.state.status).toBe("completed")
        if (invocation.toolPart?.state.status === "completed") {
          expect(invocation.toolPart.state.output).toContain("Blue")
        }

        // Wait for the resumed background Mission loop to settle before verifying explicit abort on a second Mission.
        for (let attempt = 0; attempt < 50; attempt++) {
          if (!SessionPromptState.hasOwnedPromptInAnyDirectory(seeded.sessionID)) break
          await Bun.sleep(20)
        }

        // Verify explicit Mission close on a second pending question abandons it cleanly.
        const secondMission = await ensureMissionSession({
          missionID: "mission-co03-abort",
          defaultCwd: project.path,
          productPillar: "work",
          heldExpertSquadIDs: ["dynamic"],
          initialTitle: "CO-03 Mission Abort",
        })
        Database.immediateTransaction(() => {
          appendMissionExecutionClosureInTransaction({
            missionID: secondMission.missionID,
            sessionID: secondMission.id,
            operationID: crypto.randomUUID(),
            state: "opened",
            source: "mission.dispatch",
            requestID: "req_co03_mission_open_2",
            requestFingerprint: "b".repeat(64),
          })
        })
        const secondUserID = Identifier.ascending("message")
        const secondAssistantID = Identifier.ascending("message")
        const secondCallID = "call_mission_q_abort"
        const secondRequestID = Identifier.ascending("question")
        const now = Date.now()
        const abortOwner = SessionPromptState.start(secondMission.id, project.path)!
        try {
          await Session.processorWrites(secondMission.id, abortOwner)(async () => {
            await Session.updateMessage({
              id: secondUserID,
              sessionID: secondMission.id,
              role: "user",
              author: "user",
              agent: "mission",
              model: { providerID: "test", modelID: "test-tools" },
              time: { created: now },
            })
            await Session.beginAssistantReply({
              id: secondAssistantID,
              sessionID: secondMission.id,
              role: "assistant",
              parentID: secondUserID,
              acceptedInputMessageIDs: [secondUserID],
              author: "mission",
              agent: "mission",
              providerID: "test",
              modelID: "test-tools",
              path: { cwd: project.path, root: project.path },
              time: { created: now + 1 },
              cost: 0,
              tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            })
            await Session.updatePart({
              id: Identifier.ascending("part"),
              sessionID: secondMission.id,
              messageID: secondAssistantID,
              type: "tool",
              callID: secondCallID,
              tool: "question",
              state: {
                status: "running",
                input: { questions: [{ header: "Confirm", question: "Continue?", options: [] }] },
                time: { start: now + 2 },
              },
            })
          })
        } finally {
          await SessionPromptState.finish(secondMission.id, abortOwner, project.path)
        }
        void Question.ask({
          sessionID: secondMission.id,
          requestID: secondRequestID,
          tool: { messageID: secondAssistantID, callID: secondCallID },
          expireOnDeadline: false,
          questions: [{ header: "Confirm", question: "Continue?", options: [] }],
        }).catch(() => undefined)
        for (let attempt = 0; attempt < 30; attempt++) {
          if ((await Question.list()).some((q) => q.id === secondRequestID)) break
          await Bun.sleep(10)
        }
        await closeMissionExecutionOperation({
          missionID: secondMission.missionID,
          sessionID: secondMission.id,
          source: "mission.abort",
          requestID: "req_co03_mission_abort",
          provenance: { kind: "request", surface: "api", reason: "operator aborted mission" },
        })
        expect(currentMissionExecutionClosure(secondMission.id)?.state).toBe("closed")
        await expect(Question.reply({ requestID: secondRequestID, answers: [["Yes"]] })).rejects.toMatchObject({
          name: "QuestionRequestAbandonedError",
        })
      },
    })
  }, 30_000)

  test("CO-03 (Task Orchestrator): pending Task question survives cold restart in waiting state and transitions ingress to ready on reply", async () => {
    await using project = await memoryProject("r28-co03-task")
    const deadlineAt = Date.now() + 300_000

    const seeded = await Instance.provide({
      directory: project.path,
      fn: async () => {
        EngineService.init()
        const root = await Session.create({ kind: "root", title: "CO-03 Task Root" })
        const orchestrator = await Session.create({
          kind: "orchestrator",
          parentID: root.id,
          title: "CO-03 Task Orchestrator",
        })
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        const ingressID = Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: root.id,
              product_pillar: "work",
              title: "CO-03 Task Question",
              request: "Ask color then finish",
              time_created: now,
            })
            .run()
          return acceptTaskRootIngressInTransaction(db, {
            taskID,
            executionEpoch: 1,
            source: "task",
            sourceID: taskID,
            ...DEFAULT_TASK_ROOT_INGRESS_POLICY,
            now,
          }).id
        })
        const acquired = acquireTaskRootIngressLease({
          ingressID,
          ownerOccurrenceID: "dead-process-occurrence:co03",
          leaseMilliseconds: 60_000,
          readEvidence: readTaskRootIngressEvidence,
          assertControlOwnerInTransaction: () => {},
        })
        expect(acquired.acquired).toBe(true)
        if (!acquired.acquired) throw new Error("Expected initial Task-root lease acquisition")
        const activationID = acquired.activationID
        const control = orchestratorControlOccurrenceIdentity(ingressID, ingressID)
        const assistantMsgID = Identifier.deterministic("message", `task-root-assistant-v1\0${control.messageID}`)
        const callID = "call_task_q_co03"
        const requestID = Identifier.ascending("question")

        const owner = SessionPromptState.start(orchestrator.id, project.path)!
        try {
          await Session.processorWrites(orchestrator.id, owner)(async () => {
            await Session.updateMessage({
              id: control.messageID,
              sessionID: orchestrator.id,
              role: "user",
              author: "orchestrator",
              agent: "orchestrator",
              model: { providerID: "test", modelID: "test-tools" },
              time: { created: now + 1 },
              extra: {
                orchestrator_control_ingress: {
                  ingress_id: ingressID,
                  predecessor_id: ingressID,
                },
              },
            })
            await Session.beginAssistantReply({
              id: assistantMsgID,
              sessionID: orchestrator.id,
              role: "assistant",
              parentID: control.messageID,
              acceptedInputMessageIDs: [control.messageID],
              author: "orchestrator",
              agent: "orchestrator",
              activationID,
              providerID: "test",
              modelID: "test-tools",
              path: { cwd: project.path, root: project.path },
              time: { created: now + 2 },
              cost: 0,
              tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            })
            await Session.updatePart({
              id: Identifier.ascending("part"),
              sessionID: orchestrator.id,
              messageID: assistantMsgID,
              type: "tool",
              callID,
              tool: "question",
              state: {
                status: "running",
                input: { questions: [{ header: "Color", question: "Pick Red or Blue", options: [] }] },
                time: { start: now + 3 },
              },
            })
          })
        } finally {
          await SessionPromptState.finish(orchestrator.id, owner, project.path)
        }

        void Question.ask({
          sessionID: orchestrator.id,
          requestID,
          tool: { messageID: assistantMsgID, callID },
          expiry: { origin: "deadline", timeoutMs: 300_000, timeExpires: deadlineAt },
          questions: [
            {
              header: "Color",
              question: "Pick Red or Blue",
              options: [
                { value: "Red", label: "Red", description: "Red option" },
                { value: "Blue", label: "Blue", description: "Blue option" },
              ],
            },
          ],
        }).catch(() => undefined)
        for (let attempt = 0; attempt < 50; attempt++) {
          if (findInteractionByExternal(requestID)) break
          await Bun.sleep(10)
        }
        const interaction = findInteractionByExternal(requestID)!
        expect(interaction.status).toBe("pending")

        // Simulate dead process lease release before cold restart.
        Database.immediateTransaction((db) => {
          releaseControlLeaseInTransaction(db, {
            target: "task_root_ingress",
            targetID: ingressID,
            leaseID: activationID,
            ownerOccurrenceID: "dead-process-occurrence:co03",
            now: Date.now(),
          })
        })
        return {
          projectID: Instance.project.id,
          taskID,
          ingressID,
          activationID,
          orchestratorID: orchestrator.id,
          assistantMsgID,
          callID,
          requestID,
          interactionID: interaction.id,
        }
      },
    })

    // Simulate cold restart.
    await Instance.disposeAll()

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        EngineService.init()
        const recovery = await EngineInteraction.reconcileRecoveredPendingWaiters({
          projectID: seeded.projectID,
          timeResolved: Date.now(),
        })
        expect(recovery.abandoned).toEqual([])
        expect(recovery.retainedRecoverableQuestions).toEqual([
          { interactionID: seeded.interactionID, externalID: seeded.requestID },
        ])

        const restored = (await Question.list()).find((q) => q.id === seeded.requestID)
        expect(restored?.expiry?.timeExpires).toBe(deadlineAt)

        // Task-root ingress reducer MUST park in `waiting` (NOT `reconcile_required`).
        const waitingFacts = Database.use((db) =>
          taskRootIngressFactsInTransaction(db, seeded.ingressID, readTaskRootIngressEvidence),
        )
        expect(reduceTaskRootIngressFacts(waitingFacts, Date.now())).toEqual({
          state: "waiting",
          interactionID: seeded.interactionID,
          resumeAt: deadlineAt,
        })

        // Answering settles ToolPart + assistant with immediate_park and moves ingress to `ready`.
        await Question.reply({ requestID: seeded.requestID, answers: [["Blue"]] })

        const invocation = MessageStore.toolInvocation({
          sessionID: seeded.orchestratorID,
          messageID: seeded.assistantMsgID,
          callID: seeded.callID,
        })
        expect(invocation.info.role).toBe("assistant")
        if (invocation.info.role === "assistant") {
          expect(invocation.info.time.completed).toBeNumber()
          expect(invocation.info.finish).toBe("tool-calls")
        }
        expect(invocation.toolPart?.state.status).toBe("completed")
        if (invocation.toolPart?.state.status === "completed") {
          expect(invocation.toolPart.state.output).toContain("Blue")
          expect(invocation.toolPart.state.metadata?.[TOOL_RESULT_CONTROL_METADATA_KEY]).toEqual({
            kind: "immediate_park",
          })
        }
        expect(findInteractionByExternal(seeded.requestID)?.status).toBe("answered")

        const readyFacts = Database.use((db) =>
          taskRootIngressFactsInTransaction(db, seeded.ingressID, readTaskRootIngressEvidence),
        )
        expect(reduceTaskRootIngressFacts(readyFacts, Date.now())).toEqual({ state: "ready" })
        const nextLease = acquireTaskRootIngressLease({
          ingressID: seeded.ingressID,
          ownerOccurrenceID: "recovered-owner:co03",
          leaseMilliseconds: 60_000,
          readEvidence: readTaskRootIngressEvidence,
          assertControlOwnerInTransaction: () => {},
        })
        expect(nextLease.acquired).toBe(true)
        if (nextLease.acquired) {
          expect(nextLease.predecessorID).toBe(seeded.assistantMsgID)
        }
      },
    })
  }, 30_000)

  test("CO-04 / CO-05 / CO-06: OpenAPI documents ContextOverflowError (502), OwnedPromptControllersError (409), and shared request-identity headers on summarize + expectedCompactionRequestID on abort", async () => {
    const doc = (await Server.openapi()) as {
      paths: Record<
        string,
        Record<
          string,
          {
            parameters?: Array<{ in: string; name: string; required?: boolean }>
            requestBody?: unknown
            responses?: Record<string, unknown>
          }
        >
      >
    }

    const summarizeOp = doc.paths["/session/{sessionID}/summarize"]?.post
    expect(summarizeOp).toBeDefined()
    const summarize502 = JSON.stringify(summarizeOp?.responses?.["502"] ?? {})
    expect(summarize502).toContain("ContextOverflowError")
    expect(summarize502).toContain("CompactionSummaryInvalidError")
    for (const headerName of ["x-opencorvus-request-id", "Idempotency-Key", "X-Request-Id"]) {
      expect(
        summarizeOp?.parameters?.some(
          (param) => param.in === "header" && param.name === headerName && !param.required,
        ),
      ).toBe(true)
    }
    expect(JSON.stringify(summarizeOp?.requestBody ?? {})).toContain("requestID")

    const abortOp = doc.paths["/session/{sessionID}/abort"]?.post
    expect(abortOp).toBeDefined()
    expect(JSON.stringify(abortOp?.requestBody ?? {})).toContain("expectedCompactionRequestID")

    const createTaskOp = doc.paths["/task"]?.post
    expect(createTaskOp).toBeDefined()
    const task409 = JSON.stringify(createTaskOp?.responses?.["409"] ?? {})
    expect(task409).toContain("OwnedPromptControllersError")
  }, 30_000)

  test("CO-07: QuickNote search matches canonically equivalent NFC and NFD accented text while preserving original strings", async () => {
    await using project = await memoryProject("r28-co07")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const original = "晨光 hello_world Cafe\u0301 @plan.v2"
        const created = QuickNoteService.createNote({ content: original })

        for (const query of ["Café", "CAFÉ", "Cafe\u0301", "CAFE\u0301", "晨光", "@plan.v2"]) {
          const results = QuickNoteService.listNotes({ query })
          expect(results).toHaveLength(1)
          expect(results[0]!.id).toBe(created.note_id)
          expect(results[0]!.content).toBe(original)
          expect(results[0]!.summary).toBe(created.summary)
        }
      },
    })
  }, 30_000)
})
