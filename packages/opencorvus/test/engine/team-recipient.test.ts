import { afterEach, expect, test } from "bun:test"
import { createDispatchLineageOrigin } from "@/engine/dispatch-lineage"
import { requireTask } from "@/engine/store"
import { listTaskTeamMessages, recordTeamMessage, TeamMessageCursorError, TeamMessageTargetError } from "@/engine/team-collaboration"
import { selectedWorkflowBinding } from "@/engine/workflow-binding"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { materializeTestDispatchCreatorOccurrence, recordTestDispatchLineage } from "../fixture/dispatch-lineage"
import { createEngineGitCheckpointTask } from "../fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("a team message targets one durable Session and advances by protocol order", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Team recipients" })
    const sessionID = requireTask(taskID).session_id!
    await Session.mergeMetadata({ sessionID, patch: { taskConfigSnapshot: { prompt_profile: { active: "base" } } } })
    const child = await Session.create({ kind: "goal-workload-analyst", parentID: sessionID, title: "Scout" })
    const target = "goal-workload-analyst"
    const adapterInput = { goal_ids: [], reason: "Inspect workload" }
    const origin = createDispatchLineageOrigin({
      taskID, orchestratorSessionID: sessionID, orchestratorMessageID: Identifier.ascending("message"),
      toolPartID: Identifier.ascending("part"), toolCallID: Identifier.ascending("call"), toolName: "dispatch_agents",
      collectionMemberIndex: 0, collectionMemberCount: 1, targetAgentID: target,
      projectedWorkerIdentity: {
        agentID: target, baseRole: target, sessionKind: target, dispatchAdapterID: "workload_analysis",
        runtimeTemplateABIVersion: 1, dispatchAdapterABIVersion: 1, projectionHash: "b".repeat(64),
      },
      workScope: { kind: "task" }, deliverySliceRevisionIDs: [], workflowNodeID: null, adapterInput,
      workflowBinding: selectedWorkflowBinding({ workflowID: null, projection: {
        virtualWorkflows: {}, packageRevision: { scope: "built_in", projectID: null, namespace: "builtin",
          id: "base", version: "2026.08.06.1", packageDigest: "a".repeat(64) },
      } }),
    })
    const dispatch = { origin, childSessionID: child.id }
    materializeTestDispatchCreatorOccurrence(dispatch, { toolName: "dispatch_agents", toolInput: {
      team: [{ name: "scout", target, responsibility: "Inspect", boundary: "Read", expected_result: "Report", depends_on: [] }],
      dispatches: [{ dispatch: { target, work_scope: { kind: "task" }, turn: { kind: "initial", use_worktree: false, input: adapterInput } } }],
    } })
    recordTestDispatchLineage(dispatch)
    const message = {
      taskID, sessionID, senderAgentID: "orchestrator", recipientType: "member", recipientMemberName: "scout",
      kind: "question", body: "Report status", subject: "Status", correlationID: "first",
    } as const
    expect(() => recordTeamMessage({ ...message, recipientMemberName: "other", recipientSessionID: child.id }))
      .toThrow(TeamMessageTargetError)
    const first = recordTeamMessage(message)
    expect(first.item).toMatchObject({ recipientSessionID: child.id, recipientMemberName: "scout" })
    const second = recordTeamMessage({ ...message, recipientSessionID: child.id, correlationID: "second" })
    recordTeamMessage({ ...message, correlationID: "third" })
    expect(listTaskTeamMessages(taskID, { scope: "mine", viewerSessionID: child.id, afterID: first.id, limit: 1 }))
      .toEqual([second.item])
    expect(() => listTaskTeamMessages(taskID, { afterID: Identifier.ascending("protocol_event") }))
      .toThrow(TeamMessageCursorError)
  } })
}, 30_000)
