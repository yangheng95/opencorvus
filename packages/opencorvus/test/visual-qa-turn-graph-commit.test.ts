import { expect, test } from "bun:test"
import type { Tool as AITool } from "ai"
import { createVisualQaOutputTools } from "@/visual-qa/output-tools"
import { persistVisualReview } from "@/visual-qa/persist"
import { Identifier } from "@/id/id"
import { findArtifact, requireTask } from "@/engine/store"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { createEngineGitCheckpointTask, prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { memoryDirectory } from "./fixture/memory"

test("visual QA commits parallel check and dependent coverage as one turn-local graph", async () => {
  const output = createVisualQaOutputTools()
  const execute = (name: string, input: unknown) => {
    const tool: AITool = output.materializeExact(name)!
    return tool.execute!(input, { toolCallId: Identifier.ascending("tool"), messages: [], context: {} })
  }

  const [checkResult, coverageResult] = await Promise.all([
    execute("register_visual_qa_check_item", {
      id: "check-layout",
      category: "component-truth",
      question: "Does the rendered layout preserve the required structure?",
      region: "main",
      status: "passed",
      expected: "The required structure is visible.",
      observed: "The required structure is visible.",
      viewports: [],
      states: ["default"],
      source_refs: [],
      evidence_refs: [],
    }),
    execute("register_visual_qa_coverage", {
      check_ids: ["check-layout"],
      region: "main",
      viewports: [],
      states: ["default"],
      source_refs: [],
      evidence_refs: [],
      notes: "Main layout inspected.",
    }),
  ])

  expect(checkResult).toBe('OK: visual QA check_item "check-layout" registered (1 total)')
  expect(coverageResult).toBe('OK: visual QA coverage "main" registered (1 total)')
  const snapshot = await output.snapshotReview()
  expect(snapshot.review).toMatchObject({
    check_items: [{ id: "check-layout" }],
    coverage: [{ region: "main", check_ids: ["check-layout"] }],
  })
  await execute("register_visual_qa_coverage", {
    ...snapshot.review.coverage[0], region: "secondary", check_ids: ["check-layout", "check-missing"],
  })
  expect((await output.snapshotReview()).completenessFindings)
    .toContain('coverage "secondary#2" references unknown check_ids: check-missing.')
})

test("review judgment identity follows the exact completed turn when a child Session is reused", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Review scope" }, prepareDirectoryTaskBinding)
      const child = await Session.create({ kind: "visual-qa", parentID: requireTask(taskID).session_id!, title: "Review" })
      const sessionID = child.id
      const agent = "reviewer"
      const now = Date.now()
      const missing = "visual QA report has no registered check_items; register each inspected region/problem first."
      const rejected = "accepted=false was recorded without production_blockers or open critical/major findings."
      const turn = async (created: number, summaries: string[]) => {
        const parent = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID, role: "user", author: "orchestrator", time: { created },
          agent, model: { providerID: "test", modelID: "test-model" },
        })
        const assistant = (time: number, finish?: string) => Session.updateMessage({
          id: Identifier.ascending("message"), sessionID, role: "assistant", author: agent, agent,
          parentID: parent.id, time: { created: time, completed: finish ? time + 1 : undefined }, finish,
          providerID: "test", modelID: "test-model", path: { cwd: project.path, root: project.path },
          cost: 0, tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        const output = createVisualQaOutputTools({ taskID, projectRoot: project.path })
        const tool = "update_visual_qa_judgment"
        const update: AITool = output.materializeExact(tool)!
        let last: { message_id: string; part_id: string; call_id: string } | undefined
        for (const summary of summaries) {
          const message = await assistant(created + 1)
          if (message.role !== "assistant") throw new Error("Expected an assistant producer")
          const messageID = message.id
          const callID = Identifier.ascending("tool")
          const id = Identifier.ascending("part")
          const input = { accepted: false, summary }
          const result = await update.execute!(
            input, { toolCallId: callID, messages: [], context: {} },
          )
          // Permission recovery compares this exact collector receipt with its committed Tool Part.
          expect(result).toBe(`RECORDED: reviewer judgment updated (accepted=false). Graph findings: ${missing} Findings: ${missing}; ${rejected}`)
          await Session.updatePart({
            sessionID, messageID, id, type: "tool", tool, callID,
            state: { status: "completed", input, output: String(result), title: tool, metadata: {},
              time: { start: created + 1, end: created + 2 } },
          })
          await Session.updateMessage({ ...message, finish: "tool-calls", time: { created: created + 1, completed: created + 2 } })
          last = { message_id: messageID, part_id: id, call_id: callID }
        }
        const finalMessageID = (await assistant(created + 3, "stop")).id
        const { review, completenessFindings } = await output.snapshotReview()
        const input = { taskID, sessionID, finalMessageID, goalIDs: [], review, completenessFindings }
        const artifactID = await persistVisualReview(input)
        return { input, artifactID, last }
      }
      const initial = await turn(now, ["First assessment"])
      const next = await turn(now + 5, ["Investigating", "Revised assessment"])
      const open = await turn(now + 10, [])
      await Database.awaitEffectIdle(10_000)
      Database.close()
      const payload = (artifactID: string) => findArtifact({ taskID, artifactID })?.payload
      await expect(persistVisualReview({ ...open.input, review: next.input.review }))
        .rejects.toThrow(`No matching completed update_visual_qa_judgment in the Turn of ${open.input.finalMessageID}`)
      const foreign = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Separate task" }, prepareDirectoryTaskBinding)
      await expect(persistVisualReview({ ...initial.input, taskID: foreign }))
        .rejects.toThrow(`Producer session ${sessionID} does not belong to Task ${foreign}`)
      expect(payload(initial.artifactID)).toMatchObject({
        judgment_tool: initial.last, completeness_findings: [missing, rejected],
      })
      expect(payload(next.artifactID)).toMatchObject({
        review: { accepted: false, summary: "Revised assessment" }, judgment_tool: next.last,
      })
      expect(payload(open.artifactID)).toEqual({
        session_id: sessionID, final_message_id: open.input.finalMessageID, goal_ids: [],
        source_artifact_locators: [], observed_artifact_locators: [], evidence_artifact_locators: [],
        completeness_findings: [missing], review: open.input.review,
      })
    },
  })
})
