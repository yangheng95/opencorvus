import { afterEach, expect, test } from "bun:test"
import type { AcceptanceSpec } from "@/acceptance/types"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { exactEngineArtifactLocator } from "@/artifact-catalog"
import { recordEngineArtifact } from "@/engine/artifact"
import { createDispatchLineageOrigin } from "@/engine/dispatch-lineage"
import { applyGoalGraphMutationInTransaction } from "@/engine/goal-mutation"
import { TaskBoard } from "@/engine/model-task"
import { persistArchitectGoalProjection } from "@/engine/persist"
import { requireTask } from "@/engine/store"
import { requireTaskResolvedPackageRevision } from "@/engine/task-package-revision-binding"
import { selectedWorkflowBinding } from "@/engine/workflow-binding"
import { Identifier } from "@/id/id"
import { controlTextSHA256, taskRequestSHA256 } from "@/orchestrator/dispatch-turn-projection"
import { PanelQueryTaskSummaryRow } from "@/panel/task-query"
import { Instance } from "@/project/instance"
import { RequirementSetArtifactPayloadSchema } from "@/requirements/types"
import { Session } from "@/session"
import { taskStatusDetailFromBoard } from "@/status/task-status-snapshot"
import { Database } from "@/storage/db"
import { EngineService } from "@/task-api"
import { timelineOrderKey } from "@/timeline/order"
import { panelQueryTaskRow } from "@/tool/panel/views"
import { compileConversationBoard } from "@/workbench/board"
import { deriveDeliverySliceFacts } from "@/workbench/delivery-slice-facts"
import { recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { createEngineGitCheckpointTask, prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("F-194 projects distinct activity and one association per review of the exact Slice revision", () => {
  const first = { artifactID: "review-1", deliverySliceRevisionID: "rev-2", judgment: "accepted" } as const
  const second = { artifactID: "review-2", deliverySliceRevisionID: "rev-2", judgment: "inconclusive" } as const
  const facts = deriveDeliverySliceFacts({
    deliverySliceRevisionID: "rev-2",
    associatedSessionIDs: ["builder", "reviewer", "builder"],
    activeSessionIDs: ["reviewer", "reviewer"],
    evidenceArtifactIDs: ["dispatch", "review-1", "dispatch", "review-2"],
    reviewAssociations: [
      first,
      { ...first, artifactID: "prior-review", deliverySliceRevisionID: "rev-1" },
      second,
      { ...first },
    ],
  })
  expect(facts).toStrictEqual({
    activity: {
      sessionIDs: ["builder", "reviewer"],
      activeSessionIDs: ["reviewer"],
      evidenceArtifactIDs: ["dispatch", "review-1", "review-2"],
    },
    reviewAssociations: [first, second],
  })
})

function recordReview(taskID: string, revisionID: string) {
  return recordEngineArtifact({
    taskID,
    kind: "visual_review",
    label: "Report review",
    payload: {
      session_id: Identifier.ascending("session"),
      final_message_id: Identifier.ascending("message"),
      goal_ids: [revisionID],
      observed_artifact_locators: [],
      source_artifact_locators: [],
      evidence_artifact_locators: [],
      completeness_findings: [],
      review: { accepted: true, summary: "The report contains the requested totals." },
    },
  })
}

async function dispatchBuild(taskID: string, revisionID: string) {
  const task = requireTask(taskID)
  const rootID = task.session_id!
  const packageRevision = requireTaskResolvedPackageRevision(taskID)
  await Session.mergeMetadata({
    sessionID: rootID,
    patch: { taskConfigSnapshot: { prompt_profile: { active: packageRevision.id } } },
  })
  const worker = await Session.create({ kind: "build", parentID: rootID, title: "Report builder" })
  const origin = createDispatchLineageOrigin({
    taskID,
    orchestratorSessionID: rootID,
    orchestratorMessageID: Identifier.ascending("message"),
    toolPartID: Identifier.ascending("part"),
    toolCallID: Identifier.ascending("call"),
    targetAgentID: "report-builder",
    projectedWorkerIdentity: {
      agentID: "report-builder",
      baseRole: "build",
      sessionKind: "build",
      dispatchAdapterID: "build",
      runtimeTemplateABIVersion: 1,
      dispatchAdapterABIVersion: 1,
      projectionHash: controlTextSHA256("report-builder"),
    },
    workScope: { kind: "task" },
    deliverySliceRevisionIDs: [revisionID],
    workflowBinding: selectedWorkflowBinding({
      workflowID: null,
      projection: { packageRevision, virtualWorkflows: {} },
    }),
    workflowNodeID: null,
    adapterInput: { goal_ids: [revisionID], reason: "Build report" },
  })
  const lineage = recordTestDispatchLineage({ origin, childSessionID: worker.id })
  const model = { providerID: "test", modelID: "board" }
  const message = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: worker.id,
    role: "user",
    author: "orchestrator",
    time: { created: Date.now() },
    agent: origin.targetAgentID,
    model,
  })
  const control = await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: worker.id,
    messageID: message.id,
    type: "text",
    text: task.request,
  })
  WorkerTurnDescriptor.create({
    sessionID: worker.id,
    payload: {
      identity: origin.projectedWorkerIdentity,
      expertSquadID: packageRevision.id,
      packageRevision,
      model: { selection: "explicit", ...model },
      prompt: { systemMode: "complete", systemSha256: controlTextSHA256("Build report") },
      tools: { enabled: [], stageOwned: [], stageMaterializers: {} },
      output: { format: "text", resultMode: "reply" },
      lifecycle: { taskID, workScope: origin.workScope },
      messageAuthority: {
        user_message_id: message.id,
        control_text_parts: [{ part_id: control.id, text_sha256: controlTextSHA256(task.request) }],
      },
      dispatchTurn: {
        kind: "initial",
        current_dispatch_id: origin.dispatchID,
        workflow_binding: origin.workflowBinding,
        workflow_node_id: null,
        workflow_occurrence_id: origin.dispatchID,
        delivery_slice_revision_ids: [revisionID],
        evidence_locators: [],
        task_authority: {
          task_id: taskID,
          root_session_id: rootID,
          request_sha256: taskRequestSHA256(task.request),
          initial_control_text_parts: [],
        },
      },
    },
  })
  return { sessionID: worker.id, dispatchArtifactID: lineage.artifactID }
}

test("F-194 Board, Status and Panel project current claims, activity and review evidence from SQLite", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const taskID = await createEngineGitCheckpointTask(
        { projectPath: project.path, title: "Report totals" },
        prepareDirectoryTaskBinding,
      )
      const description = "Display the report totals"
      const criterion = "The report shows totals."
      const requirement = {
        id: "REQ-1",
        type: "explicit",
        description,
        acceptance: criterion,
        non_goals: "Export",
        evidence_refs: [],
      }
      const coverage = {
        status: "complete",
        request_sha256: taskRequestSHA256(requireTask(taskID).request),
        requirement_ids: ["REQ-1", "REQ-2"],
        source_artifact_locators: [],
        unresolved: [],
      }
      const requirementSetID = recordEngineArtifact({
        taskID,
        kind: "requirement_set",
        label: "Report requirements",
        payload: RequirementSetArtifactPayloadSchema.parse({
          schema_version: 2,
          requirements: [
            requirement,
            {
              ...requirement,
              id: "REQ-2",
              type: "implicit",
              description: "Label the units",
              acceptance: "The totals have units.",
            },
          ],
          decisions: [],
          observed_artifact_locators: [],
          source_artifact_locators: [],
          producer: { session_id: Identifier.ascending("session"), final_message_id: Identifier.ascending("message") },
          coverage_receipt: { ...coverage, declaration: coverage, issues: [] },
        }),
      })
      const requirementSetArtifactLocator = exactEngineArtifactLocator({ taskID, artifactID: requirementSetID })
      const acceptanceSpecs: AcceptanceSpec[] = [
        {
          id: "totals",
          source: { kind: "requirement", id: requirement.id },
          title: criterion,
          severity: "essential",
          scorers: [{ type: "llm_judge", name: "totals", criteria: "Are the report totals present?" }],
        },
      ]
      const sliceID = Identifier.ascending("goal")
      const goal = {
        goalID: sliceID,
        llmID: sliceID,
        title: "Initial report",
        objective: description,
        acceptance_specs: acceptanceSpecs,
        owned_paths: ["reports"],
        priority: "blocking" as const,
        kind: "feature",
      }
      const graph = Database.immediateTransaction((db) =>
        persistArchitectGoalProjection(db, {
          taskID,
          requirementSetArtifactLocator,
          producer: {
            kind: "architect_turn",
            session_id: Identifier.ascending("session"),
            final_message_id: Identifier.ascending("message"),
          },
          architectGoals: [goal],
          removals: [],
          graph: { contracts: [] },
          fidelity: { sourceCoverage: [], referenceCoverage: [], assemblyOwners: [] },
          now: Date.now(),
        }),
      )
      recordReview(taskID, sliceID)
      const title = "Report with totals"
      const now = Date.now()
      const revision = Database.immediateTransaction((db) =>
        applyGoalGraphMutationInTransaction(db, {
          taskID,
          now,
          producer: { kind: "operator_command", operation: "modify", target_goal_id: sliceID, reason: "Clarify title" },
          mutation: { operation: "modify", goalID: sliceID, values: { title } },
        }),
      )
      const revisionID = revision.goalID!
      const { sessionID, dispatchArtifactID } = await dispatchBuild(taskID, revisionID)
      const file = { file: "reports/totals.txt", status: "added", additions: 2, deletions: 0 }
      const observationID = recordEngineArtifact({
        taskID,
        kind: "build_host_observation",
        label: "Report files",
        payload: {
          task_id: taskID,
          session_id: sessionID,
          execution_mode: "current_project",
          diffs: [{ ...file, is_binary: false, before: null, after: null }],
        },
      })
      const reviewID = recordReview(taskID, revisionID)
      const board = await EngineService.getBoard(taskID)
      const requirements: typeof board.requirements = [
        {
          id: `${requirementSetID}:REQ-1`,
          description,
          acceptanceCriteria: criterion,
          nonGoals: "Export",
          type: "explicit",
          priority: "blocking",
          claimingDeliverySliceRevisionIDs: [revisionID],
        },
        {
          id: `${requirementSetID}:REQ-2`,
          description: "Label the units",
          acceptanceCriteria: "The totals have units.",
          nonGoals: "Export",
          type: "inferred",
          priority: "blocking",
          claimingDeliverySliceRevisionIDs: [],
        },
      ]
      const facts = {
        goalID: revisionID,
        deliverySliceID: sliceID,
        deliverySliceRevisionID: revisionID,
        revision: 2,
        orderIndex: 0,
        priority: "blocking" as const,
        activity: {
          sessionIDs: [sessionID],
          activeSessionIDs: [sessionID],
          evidenceArtifactIDs: [dispatchArtifactID, reviewID],
        },
        reviewAssociations: [{ artifactID: reviewID, deliverySliceRevisionID: revisionID, judgment: "accepted" as const }],
      }
      const goals = [
        {
          ...facts,
          priorRevisionID: sliceID,
          goalTitle: title,
          goalObjective: description,
          orderKey: timelineOrderKey({ domain: "board_goal", time: now, id: revisionID }),
          kind: "feature",
          ownedPaths: ["reports"],
          acceptanceSpecs,
          contribution: {
            observationArtifactIDs: [observationID],
            sessionIDs: [sessionID],
            files: [{ ...file, isBinary: false }],
            contributionCommitRefs: [],
            publishedCommitRefs: [],
            diffRefs: [],
          },
        },
      ]
      for (const view of [board, TaskBoard.parse(board), compileConversationBoard(taskID).board]) {
        expect(view.goals).toStrictEqual(goals)
        expect(view.requirements).toStrictEqual(requirements)
      }
      const detail = taskStatusDetailFromBoard(board)
      expect(detail.goals).toStrictEqual([{ ...facts, title, objective: description }])
      expect(detail.requirements).toStrictEqual(requirements)
      const row = PanelQueryTaskSummaryRow.parse(await panelQueryTaskRow(taskID, { include: ["plan"] }))
      expect(row.plan).toStrictEqual({
        goals: [{ title, activeSessionIDs: [sessionID], reviewCount: 1 }],
        artifacts: [
          { kind: "requirement_set", locator: requirementSetArtifactLocator },
          { kind: "architect_contract_graph", locator: graph.contractGraphArtifactLocator },
        ],
      })
    },
  })
}, 30_000)
