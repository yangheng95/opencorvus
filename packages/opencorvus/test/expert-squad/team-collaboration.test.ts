import { Tool } from "@/tool/tool"
import { afterEach, describe, expect, test } from "bun:test"
import { Config } from "../../src/config/config"
import { EffectiveConfig } from "../../src/config/effective"
import { describeTask, renderTaskDescription } from "../../src/engine/describe"
import { createDispatchLineageOrigin } from "../../src/engine/dispatch-lineage"
import { EngineTaskRootIngressTable } from "../../src/engine/engine.sql"
import { acquireTaskRootIngressLease } from "../../src/engine/task-root-fact-store"
import { selectedWorkflowBinding } from "../../src/engine/workflow-binding"
import { prepareTaskProcessBinding } from "../../src/engine/task-execution-capsule-binding"
import { currentOrchestratorControlMessage } from "../../src/orchestrator/agent"
import { currentRuntimeOccurrenceID } from "../../src/runtime/process-occurrence"
import { Database, eq } from "../../src/storage/db"
import {
  claimTeamBoardItem,
  createTeamBoardItems,
  listTaskTeamMessages,
  projectTaskTeamSnapshot,
  recordTeamMessage,
  reduceTaskTeamBoard,
  renderTeamMessagesForContinuation,
  TeamBoardClaimConflictError,
  TeamBoardDependencyError,
  TeamBoardOwnershipError,
  updateTeamBoardItem,
} from "../../src/engine/team-collaboration"
import { PromptProfileResolver } from "../../src/expert-squad/prompt-profile-resolver"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { MCP } from "../../src/mcp"
import { Session } from "../../src/session"
import { SessionRuntimeContractStore } from "../../src/session/runtime-contract"
import { bindRuntimeToolFactories, createRuntimeToolOwner } from "../../src/session/runtime-tool-owner"
import { executeTeamCollab } from "../../src/tool/team-collab"
import { compileBoard } from "../../src/workbench/board"
import { recordTestDispatchLineage } from "../fixture/dispatch-lineage"
import { persistEstablishedTask } from "../fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function setupDynamicTeamFixture(projectPath: string) {
  const config = Config.mergeOverlay(await EffectiveConfig.snapshotCurrent(), {
    prompt_profile: { active: "dynamic" },
  })
  const packageRevision = await PromptProfileResolver.resolveActivePackageRevision({
    projectDirectory: projectPath,
    config,
  })
  const schedulerCap = await PromptProfileResolver.resolveSchedulerCapability({
    projectDirectory: projectPath,
    config,
    packageRevision,
  })
  const skillProjection = await PromptProfileResolver.resolveSkillProjection({
    projectDirectory: projectPath,
    config,
    packageRevision,
  })
  const generalistCap = await PromptProfileResolver.resolveWorkerCapability({
    projectDirectory: projectPath,
    config,
    packageRevision,
    agentID: "dynamic-generalist",
  })
  const builderCap = await PromptProfileResolver.resolveWorkerCapability({
    projectDirectory: projectPath,
    config,
    packageRevision,
    agentID: "dynamic-builder",
  })

  const taskID = Identifier.ascending("task")
  const now = Date.now()
  const root = Session.prepareRootNext({
    kind: "root",
    directory: projectPath,
    title: "Team collab fixture",
    metadata: {
      configOverlay: {
        model: "test/test-model",
        prompt_profile: { active: packageRevision.id },
      },
    },
  })
  persistEstablishedTask({
    taskID,
    rootSession: root,
    now,
    title: "Dynamic team collaboration",
    request: "Coordinate API contract, implementation, and verification",
    productPillar: "work",
    source: "test",
    priority: "normal",
    metadata: {},
    projectID: Instance.project.id,
    packageRevision,
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: projectPath,
      packageRevisionSHA256: packageRevision.packageDigest,
      timeCreated: now,
    }),
  })

  const creatorIngress = Database.use((db) =>
    db.select().from(EngineTaskRootIngressTable).where(eq(EngineTaskRootIngressTable.task_id, taskID)).get(),
  )
  if (!creatorIngress) throw new Error("Team collab fixture has no creator ingress")
  const activation = acquireTaskRootIngressLease({
    ingressID: creatorIngress.id,
    ownerOccurrenceID: currentRuntimeOccurrenceID(),
    now: now + 1,
    leaseMilliseconds: 120_000,
    assertControlOwnerInTransaction: () => undefined,
  })
  if (!activation.acquired) throw new Error("Team collab fixture could not acquire creator ingress")

  const orchestrator = await Session.create({
    kind: "orchestrator",
    parentID: root.id,
    title: "Orchestrator",
  })
  const control = currentOrchestratorControlMessage(
    { taskCreation: { taskID } },
    taskID,
    creatorIngress.id,
    creatorIngress.id,
  )
  if (!control) throw new Error("Team collab fixture has no creator control message")
  const orchMsgID = Identifier.ascending("message")
  await Session.persistMessage({
    info: {
      id: control.messageID,
      sessionID: orchestrator.id,
      role: "user",
      author: "orchestrator",
      extra: control.extra,
      time: { created: now + 1 },
      agent: "orchestrator",
      model: { providerID: "test", modelID: "test-model" },
    },
    parts: [
      {
        id: control.partID,
        sessionID: orchestrator.id,
        messageID: control.messageID,
        type: "text",
        text: control.text,
        kind: "control",
        source: "system",
      },
    ],
  })
  await Session.persistMessage({
    info: {
      id: orchMsgID,
      sessionID: orchestrator.id,
      parentID: control.messageID,
      role: "assistant",
      author: "orchestrator",
      time: { created: now + 2 },
      activationID: activation.activationID,
      agent: "orchestrator",
      providerID: "test",
      modelID: "test-model",
      path: { cwd: projectPath, root: projectPath },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    },
    parts: [],
  })

  const partID = Identifier.ascending("part")
  await Session.updatePart({
    id: partID,
    sessionID: orchestrator.id,
    messageID: orchMsgID,
    type: "tool",
    callID: partID,
    tool: "dispatch_agents",
    state: {
      status: "running",
      input: {
        team: [
          {
            name: "api-scout",
            target: "dynamic-generalist",
            responsibility: "Inspect existing auth schema and draft interface contract",
            boundary: "Read-only inspection of src/auth",
            expected_result: "Publish contract to api-builder",
            depends_on: [],
            owned_paths: ["src/auth/**"],
          },
          {
            name: "api-builder",
            target: "dynamic-builder",
            responsibility: "Implement token refresh endpoint",
            boundary: "Edit only src/auth/refresh.ts",
            expected_result: "Endpoint implemented and tested",
            depends_on: ["api-scout"],
            owned_paths: ["src/auth/refresh.ts"],
          },
        ],
        dispatches: [
          {
            dispatch: {
              target: "dynamic-generalist",
              work_scope: { kind: "task" },
              turn: { kind: "initial", use_worktree: false, input: { goal_ids: [], instruction: "Scout", reason: "Scout" } },
            },
          },
          {
            dispatch: {
              target: "dynamic-builder",
              work_scope: { kind: "task" },
              turn: { kind: "initial", use_worktree: true, input: { goal_ids: [], request: "Build", reason: "Build" } },
            },
          },
        ],
      },
      time: { start: now + 2 },
    },
  })

  const scoutSession = await Session.create({
    kind: "delegated-worker",
    parentID: orchestrator.id,
    title: "Scout session",
    metadata: {
      dynamicMember: {
        name: "api-scout",
        target: "dynamic-generalist",
        responsibility: "Inspect existing auth schema and draft interface contract",
        boundary: "Read-only inspection of src/auth",
        expectedResult: "Publish contract to api-builder",
        dependsOn: [],
        ownedPaths: ["src/auth/**"],
      },
    },
  })
  const builderSession = await Session.create({
    kind: "build",
    parentID: orchestrator.id,
    title: "Builder session",
    metadata: {
      dynamicMember: {
        name: "api-builder",
        target: "dynamic-builder",
        responsibility: "Implement token refresh endpoint",
        boundary: "Edit only src/auth/refresh.ts",
        expectedResult: "Endpoint implemented and tested",
        dependsOn: ["api-scout"],
        ownedPaths: ["src/auth/refresh.ts"],
      },
    },
  })

  const binding = selectedWorkflowBinding({
    projection: { packageRevision, virtualWorkflows: {} },
    workflowID: null,
  })
  recordTestDispatchLineage({
    origin: createDispatchLineageOrigin({
      dispatchID: Identifier.ascending("artifact"),
      taskID,
      orchestratorSessionID: orchestrator.id,
      orchestratorMessageID: orchMsgID,
      toolPartID: partID,
      toolCallID: partID,
      toolName: "dispatch_agents",
      collectionMemberIndex: 0,
      collectionMemberCount: 2,
      targetAgentID: "dynamic-generalist",
      projectedWorkerIdentity: generalistCap.identity,
      workScope: { kind: "task" },
      deliverySliceRevisionIDs: [],
      workflowBinding: binding,
      workflowNodeID: null,
      adapterInput: { goal_ids: [], instruction: "Scout", reason: "Scout" },
    }),
    childSessionID: scoutSession.id,
  })
  recordTestDispatchLineage({
    origin: createDispatchLineageOrigin({
      dispatchID: Identifier.ascending("artifact"),
      taskID,
      orchestratorSessionID: orchestrator.id,
      orchestratorMessageID: orchMsgID,
      toolPartID: partID,
      toolCallID: partID,
      toolName: "dispatch_agents",
      collectionMemberIndex: 1,
      collectionMemberCount: 2,
      targetAgentID: "dynamic-builder",
      projectedWorkerIdentity: builderCap.identity,
      workScope: { kind: "task" },
      deliverySliceRevisionIDs: [],
      workflowBinding: binding,
      workflowNodeID: null,
      adapterInput: { goal_ids: [], request: "Build", reason: "Build" },
    }),
    childSessionID: builderSession.id,
  })

  return {
    taskID,
    orchestrator,
    scoutSession,
    builderSession,
    schedulerCap,
    skillProjection,
    generalistCap,
    builderCap,
  }
}

describe("Dynamic Team Collaboration engine & team_collab tool", () => {
  test("supports P2P, broadcast, reply threading, idempotent replay, directed reading, and continuation projection", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { taskID, orchestrator, scoutSession, builderSession } = await setupDynamicTeamFixture(project.path)

        const first = recordTeamMessage({
          taskID,
          sessionID: scoutSession.id,
          senderAgentID: "dynamic-generalist",
          recipientType: "member",
          recipientMemberName: "api-builder",
          kind: "contract",
          subject: "Refresh endpoint response contract",
          body: "Return { accessToken, expiresIn } with HTTP 200.",
          correlationID: "corr-msg-1",
        })
        expect(first.createdNow).toBe(true)
        expect(first.item.senderMemberName).toBe("api-scout")
        expect(first.item.recipientMemberName).toBe("api-builder")
        expect(first.item.recipientSessionID).toBe(builderSession.id)

        // Exact replay by correlationID returns same event idempotently.
        const replayed = recordTeamMessage({
          taskID,
          sessionID: scoutSession.id,
          senderAgentID: "dynamic-generalist",
          recipientType: "member",
          recipientMemberName: "api-builder",
          kind: "contract",
          subject: "Refresh endpoint response contract",
          body: "Return { accessToken, expiresIn } with HTTP 200.",
          correlationID: "corr-msg-1",
        })
        expect(replayed.createdNow).toBe(false)
        expect(replayed.id).toBe(first.id)

        // Broadcast from orchestrator and threaded reply from builder.
        const broadcast = recordTeamMessage({
          taskID,
          sessionID: orchestrator.id,
          senderAgentID: "orchestrator",
          recipientType: "all",
          kind: "warning",
          subject: "Freeze schema v2",
          body: "Keep backward-compatible JWT claims.",
          correlationID: "corr-msg-2",
        })
        const reply = recordTeamMessage({
          taskID,
          sessionID: builderSession.id,
          senderAgentID: "dynamic-builder",
          recipientType: "member",
          recipientMemberName: "api-scout",
          kind: "reply",
          subject: "Re: Refresh endpoint response contract",
          body: "Adopted { accessToken, expiresIn } in src/auth/refresh.ts.",
          replyToMessageID: first.id,
          correlationID: "corr-msg-3",
        })
        expect(reply.item.replyToMessageID).toBe(first.id)

        // Scoped inbox for builder sees scout's contract + orchestrator's broadcast,
        // and supports cursor pagination via afterID.
        const builderInbox = listTaskTeamMessages(taskID, {
          scope: "mine",
          viewerSessionID: builderSession.id,
          viewerMemberName: "api-builder",
          viewerIsOrchestrator: false,
        })
        expect(builderInbox.map((m) => m.id)).toEqual([first.id, broadcast.id])

        const afterFirst = listTaskTeamMessages(taskID, {
          scope: "mine",
          viewerSessionID: builderSession.id,
          viewerMemberName: "api-builder",
          viewerIsOrchestrator: false,
          afterID: first.id,
        })
        expect(afterFirst.map((m) => m.id)).toEqual([broadcast.id])

        // Continuation projection surfaces directed peer messages visibly.
        const continuationSection = renderTeamMessagesForContinuation({
          taskID,
          sessionID: builderSession.id,
          agentID: "dynamic-builder",
        })
        expect(continuationSection).toContain("## Recent Team Messages for api-builder")
        expect(continuationSection).toContain("Refresh endpoint response contract")
        expect(continuationSection).toContain("Freeze schema v2")
      },
    })
  })

  test("enforces shared team board dependencies, atomic lock-and-claim conflicts, ownership, and unlocks downstream items", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { taskID, orchestrator, scoutSession, builderSession } = await setupDynamicTeamFixture(project.path)

        const created = createTeamBoardItems({
          taskID,
          sessionID: orchestrator.id,
          actorAgentID: "orchestrator",
          items: [
            {
              tempID: "contract",
              title: "Draft token refresh contract",
              priority: "high",
              ownedPaths: ["src/auth/schema.ts"],
            },
            {
              tempID: "impl",
              title: "Implement refresh endpoint",
              priority: "critical",
              dependsOn: ["contract"],
              ownedPaths: ["src/auth/refresh.ts"],
            },
          ],
          correlationID: "corr-board-create-1",
        })
        expect(created.createdNow).toBe(true)
        expect(created.createdItemIDs).toEqual(["item-1", "item-2"])
        expect(created.board.readyItemIDs).toEqual(["item-1"])
        expect(created.board.blockedItemIDs).toEqual(["item-2"])

        // Cycle rejection on creation.
        expect(() =>
          createTeamBoardItems({
            taskID,
            sessionID: orchestrator.id,
            actorAgentID: "orchestrator",
            items: [
              { tempID: "a", title: "A", dependsOn: ["b"] },
              { tempID: "b", title: "B", dependsOn: ["a"] },
            ],
            correlationID: "corr-board-cycle",
          }),
        ).toThrow(TeamBoardDependencyError)

        // Claiming item-2 before item-1 is completed fails with typed TeamBoardDependencyError.
        expect(() =>
          claimTeamBoardItem({
            taskID,
            sessionID: builderSession.id,
            actorAgentID: "dynamic-builder",
            itemID: "item-2",
            correlationID: "corr-claim-early",
          }),
        ).toThrow(TeamBoardDependencyError)

        // Scout claims item-1 atomically.
        const claimed = claimTeamBoardItem({
          taskID,
          sessionID: scoutSession.id,
          actorAgentID: "dynamic-generalist",
          itemID: "item-1",
          correlationID: "corr-claim-1",
        })
        expect(claimed.claimedNow).toBe(true)
        expect(claimed.item.status).toBe("in_progress")
        expect(claimed.item.ownerMemberName).toBe("api-scout")

        // Second member claiming item-1 gets typed TeamBoardClaimConflictError.
        expect(() =>
          claimTeamBoardItem({
            taskID,
            sessionID: builderSession.id,
            actorAgentID: "dynamic-builder",
            itemID: "item-1",
            correlationID: "corr-claim-conflict",
          }),
        ).toThrow(TeamBoardClaimConflictError)

        // Non-owner updating item-1 gets typed TeamBoardOwnershipError.
        expect(() =>
          updateTeamBoardItem({
            taskID,
            sessionID: builderSession.id,
            actorAgentID: "dynamic-builder",
            itemID: "item-1",
            status: "completed",
            correlationID: "corr-update-unowned",
          }),
        ).toThrow(TeamBoardOwnershipError)

        // Owner marks item-1 completed -> unlocks item-2!
        const completed = updateTeamBoardItem({
          taskID,
          sessionID: scoutSession.id,
          actorAgentID: "dynamic-generalist",
          itemID: "item-1",
          status: "completed",
          note: "Published contract schema to api-builder.",
          correlationID: "corr-complete-1",
        })
        expect(completed.item.status).toBe("completed")
        expect(completed.newlyReadyItemIDs).toEqual(["item-2"])

        // Builder can now claim item-2.
        const claim2 = claimTeamBoardItem({
          taskID,
          sessionID: builderSession.id,
          actorAgentID: "dynamic-builder",
          itemID: "item-2",
          correlationID: "corr-claim-2",
        })
        expect(claim2.claimedNow).toBe(true)
        expect(claim2.item.ownerMemberName).toBe("api-builder")

        // Verify describeTask, compileBoard, and team snapshot all reflect the single source of truth.
        const snapshot = projectTaskTeamSnapshot(taskID)
        expect(snapshot.board.counts).toEqual({
          total: 2,
          open: 0,
          ready: 0,
          in_progress: 1,
          blocked: 0,
          completed: 1,
          cancelled: 0,
        })
        expect(snapshot.board.fileOwnershipMap).toEqual({
          "src/auth/refresh.ts": ["item-2"],
        })

        const desc = await describeTask(taskID)
        expect(desc.team_board?.items.map((item) => [item.itemID, item.status])).toEqual([
          ["item-1", "completed"],
          ["item-2", "in_progress"],
        ])
        const rendered = renderTaskDescription(desc)
        expect(rendered).toContain("## Shared team board (1/2 completed")
        expect(rendered).toContain("item-2 [in_progress, critical] (owner=api-builder")

        const board = compileBoard({ taskID })
        expect(board.team?.board.items.length).toBe(2)
        expect(board.team?.members.map((m) => m.memberName)).toEqual(["api-scout", "api-builder"])
      },
    })
  })

  test("executes team_collab end-to-end for projected Orchestrator sessions", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { taskID, orchestrator, schedulerCap, skillProjection } = await setupDynamicTeamFixture(project.path)
        const projectedToolIDs = PromptProfileResolver.schedulerRuntimeToolIDs(schedulerCap)
        const contract = SessionRuntimeContractStore.set(orchestrator.id, {
          identity: {
            identityKind: "projected-scheduler",
            sessionID: orchestrator.id,
            ...schedulerCap.identity,
            expertSquadID: schedulerCap.expertSquadID,
            packageRevision: schedulerCap.packageRevision,
            taskID,
            contractKind: "orchestrator-wake",
            installedAt: Date.now(),
          },
          skillProjection,
          harnessGrants: PromptProfileResolver.schedulerHarnessGrants({
            taskID,
            capability: schedulerCap,
            projectedToolIDs,
          }),
          projectDirectory: project.path,
          includeMcpTools: false,
          system: ["test"],
          systemMode: "complete",
          runOnce: true,
          resources: {
            mcp: MCP.createScopedConnectionOwner(`test:${taskID}:${orchestrator.id}`),
            tools: createRuntimeToolOwner({
              leaves: bindRuntimeToolFactories({
                toolIDs: projectedToolIDs,
                kind: "projected",
                factoryInput: (toolID) => ({ source: "scheduler-projection", tool_id: toolID }),
                materialize: async toolID => { throw new Error(`Unexpected materialization of ${toolID}`) },
              }),
            }),
          },
        })
        try {
          const ctx = {
            sessionID: orchestrator.id,
            messageID: Identifier.ascending("message"),
            callID: Identifier.ascending("call"),
            agent: "orchestrator",
            abort: new AbortController().signal,
            executionAuthority: {
              kind: "task" as const, taskID, projectID: Instance.project.id, sessionID: orchestrator.id, directory: project.path,
            },
            executionSurface: Tool.executionSurface(projectedToolIDs, orchestrator.permission ?? []),
            messages: [],
            extra: {},
            metadata() {},
            ask: async () => {},
          }

          const created = await executeTeamCollab(
            {
              action: "create_item",
              items: [{ title: "Verify auth refresh end-to-end", priority: "high", assignee: "api-builder" }],
            },
            ctx,
          )
          expect(created.metadata).toMatchObject({ action: "create_item", createdItemIDs: ["item-1"], totalItems: 1 })

          const sent = await executeTeamCollab(
            {
              action: "send_message",
              to: "all",
              kind: "finding",
              subject: "Board initialized",
              body: "Claim item-1 once implementation lands.",
            },
            { ...ctx, callID: Identifier.ascending("call") },
          )
          expect(sent.metadata).toMatchObject({ action: "send_message", recipientType: "all", kind: "finding" })

          const roster = await executeTeamCollab(
            { action: "roster" },
            { ...ctx, callID: Identifier.ascending("call") },
          )
          const parsedRoster = JSON.parse(roster.output)
          expect(parsedRoster.members.map((m: { memberName: string }) => m.memberName)).toEqual(["api-scout", "api-builder"])
          expect(parsedRoster.board.items[0].title).toBe("Verify auth refresh end-to-end")
          expect(parsedRoster.recent_messages[0].subject).toBe("Board initialized")
          expect(reduceTaskTeamBoard(taskID).counts.total).toBe(1)
        } finally {
          await SessionRuntimeContractStore.dispose(orchestrator.id, contract)
        }
      },
    })
  })
})
