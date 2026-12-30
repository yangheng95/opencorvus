import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Config } from "../src/config/config"
import { loadCodexCachedModels } from "../src/provider/discovery/static"
import { listTaskDirectOperatorFollowUps } from "../src/engine/task-observation"
import { acceptTaskRootIngressInTransaction } from "../src/engine/task-root-fact-store"
import { prepareTaskProcessBinding } from "../src/engine/task-execution-capsule-binding"
import { PromptProfileResolver } from "../src/expert-squad/prompt-profile-resolver"
import { Identifier } from "../src/id/id"
import { ensureMissionSession } from "../src/mission/session"
import { Instance } from "../src/project/instance"
import { TaskRootMessageProvenance } from "../src/protocol/task-root-message-schema"
import { Session } from "../src/session"
import { Database } from "../src/storage/db"
import { handleQueries } from "../src/tool/panel/queries"
import { panelQueryTaskRow } from "../src/tool/panel/views"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

test("R2-01 & R2-02: panel_query_task surfaces direct operator follow-ups and accepts taskIDs with limit", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const now = Date.now()
      const taskID = Identifier.ascending("task")
      const config = Config.Info.parse({ prompt_profile: { active: "base" } })
      const scheduler = await PromptProfileResolver.resolveSchedulerCapability({
        projectDirectory: project.path,
        config,
      })
      const packageRevision = scheduler.packageRevision
      const mission = await ensureMissionSession({
        missionID: "mission-r2-operator-followups",
        defaultCwd: project.path,
        title: "Markdown extractor mission",
        productPillar: "code",
        heldExpertSquadIDs: ["base"],
      })
      const rootSession = Session.prepareRootNext({
        kind: "root",
        directory: Instance.directory,
        title: "Implement markdown extractor",
      })
      persistEstablishedTask({
        taskID,
        rootSession,
        now,
        title: "Implement markdown extractor",
        request: "Implement extractHeadings and extractLinks in src/markdown.ts",
        productPillar: "code",
        source: "mission",
        priority: "normal",
        metadata: { actor: "mission", mission: { id: mission.missionID, session_id: mission.id } },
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

      const operatorMsgID = Identifier.ascending("message")
      const operatorText = "同时导出 countWords(text: string): number 并在测试中覆盖中英文混合输入"
      await Session.updateMessage({
        id: operatorMsgID,
        sessionID: rootSession.id,
        role: "user",
        author: "user",
        agent: "orchestrator",
        model: { providerID: "openai", modelID: "gpt-6.3-astra" },
        time: { created: now + 10 },
        extra: {
          task_root_message: TaskRootMessageProvenance.parse({
            protocol: "task-root-message",
            taskID,
            kind: "operator",
            source: "api",
          }),
        },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"),
        messageID: operatorMsgID,
        sessionID: rootSession.id,
        type: "text",
        text: operatorText,
        kind: "user_content",
      })
      Database.immediateTransaction((db) => {
        acceptTaskRootIngressInTransaction(db, {
          taskID,
          executionEpoch: "current",
          source: "message",
          sourceID: operatorMsgID,
          semanticTurnLimit: 8,
          activationLimit: 8,
          now: now + 10,
        })
      })

      const followUps = listTaskDirectOperatorFollowUps(taskID)
      expect(followUps).toHaveLength(1)
      expect(followUps[0]).toMatchObject({
        messageID: operatorMsgID,
        sessionID: rootSession.id,
        text: operatorText,
      })

      const row = await panelQueryTaskRow(taskID, {})
      expect("operatorFollowUps" in row && row.operatorFollowUps).toEqual(followUps)

      // R2-02: passing limit alongside explicit taskIDs succeeds without pagination error
      const queryResult = await handleQueries(
        { action: "query_task", taskIDs: [taskID], limit: 50 },
        { sessionID: mission.id, messageID: operatorMsgID, agent: "mission", abort: new AbortController().signal } as never,
        "mission",
      )
      const parsed = JSON.parse(queryResult.output) as { tasks: Array<{ taskID: string; operatorFollowUps?: unknown[] }> }
      expect(parsed.tasks[0]?.taskID).toBe(taskID)
      expect(parsed.tasks[0]?.operatorFollowUps).toHaveLength(1)

      // Explicit cursor with taskIDs still throws pagination error
      await expect(
        handleQueries(
          { action: "query_task", taskIDs: [taskID], cursor: "cur_1" },
          { sessionID: mission.id, messageID: operatorMsgID, agent: "mission", abort: new AbortController().signal } as never,
          "mission",
        ),
      ).rejects.toThrow("Mission pagination applies only when listing Tasks.")
    },
  })
})

test("R2-10: loadCodexCachedModels projects real Codex CLI gpt-6.3-astra rows without non-Codex fields", async () => {
  await using dir = await memoryProject()
  await fs.writeFile(
    path.join(dir.path, "models_cache.json"),
    JSON.stringify({
      fetched_at: "2026-12-30T10:00:00.000Z",
      models: [
        {
          slug: "gpt-6.3-astra",
          display_name: "GPT-6.3-Astra",
          visibility: "list",
          supported_in_api: true,
          shell_type: "unified_exec",
          apply_patch_tool_type: "freeform",
          context_window: 272000,
          input_modalities: ["text", "image", "audio"],
          supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }],
        },
      ],
    }),
  )
  const models = await loadCodexCachedModels(dir.path)
  expect(models["gpt-6.3-astra"]).toMatchObject({
    id: "gpt-6.3-astra",
    name: "GPT-6.3-Astra",
    release_date: "2026-12-30",
    tool_call: true,
    reasoning: true,
    attachment: true,
    limit: { context: 272000, output: 128000 },
    modalities: { input: ["text", "image", "audio"], output: ["text"] },
  })
})
