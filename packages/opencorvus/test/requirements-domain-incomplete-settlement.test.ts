import { afterAll, describe, expect, test } from "bun:test"
import { Database as BunDatabase } from "bun:sqlite"
import { createDispatchLineageOrigin } from "@/engine/dispatch-lineage"
import { recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { recordDispatchSettlement } from "@/engine/dispatch-settlement"
import { describeTask } from "@/engine/describe"
import { EngineArtifactTable } from "@/engine/engine.sql"
import { recordEngineArtifact } from "@/engine/artifact"
import { persistEstablishedTask as persistTask } from "./fixture/engine-task"
import { prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { listRequirementSetArtifacts, requireTask } from "@/engine/store"
import type { SelectedWorkflowBinding } from "@/engine/workflow-binding"
import { Identifier } from "@/id/id"
import { createRequirementsStageDispatcher } from "@/orchestrator/requirements-stage"
import { taskRequestSHA256 } from "@/orchestrator/dispatch-turn-projection"
import { Instance } from "@/project/instance"
import type { RequirementCoverageDeclaration, RequirementSet } from "@/requirements/types"
import { Session } from "@/session"
import { normalizeToolResult } from "@/session/tool-result-normalization"
import type { Tool as AITool } from "ai"
import z from "zod"
import { exactEngineArtifactLocator } from "@/artifact-catalog"
import {
  createArtifactReadAiTool,
  createArtifactSearchAiTool,
  createArtifactSelectAiTool,
} from "@/tool/artifact-catalog"
import { createRequirementsOutputToolFactory } from "@/requirements/output-tools"
import { EngineArtifactEnvelopeSchema } from "@opencorvus-ai/plugin"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { Database, DatabaseUnavailableError, and, eq, sql } from "@/storage/db"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

const packageRevision = {
  scope: "built_in" as const,
  projectID: null,
  namespace: "builtin",
  id: "requirements-settlement-test",
  version: "2026.08.13.1",
  packageDigest: "9".repeat(64),
}

const identity = {
  agentID: "requirement-engineer",
  baseRole: "requirements" as const,
  sessionKind: "requirements" as const,
  dispatchAdapterID: "requirements" as const,
  runtimeTemplateABIVersion: 1 as const,
  dispatchAdapterABIVersion: 1 as const,
  projectionHash: "8".repeat(64),
}

const workflowBinding: SelectedWorkflowBinding = {
  kind: "virtual_workflow",
  workflow_id: "requirements-to-architecture",
  package_revision: {
    scope: "built_in",
    project_id: null,
    namespace: packageRevision.namespace,
    id: packageRevision.id,
    version: packageRevision.version,
    package_digest: packageRevision.packageDigest,
  },
  nodes: [
    { node_id: "requirements", agent_id: identity.agentID, depends_on: [] },
    { node_id: "architecture", agent_id: "solution-architect", depends_on: ["requirements"] },
  ],
}

afterAll(async () => {
  await resetMemoryDatabase()
})

async function fixture(title: string, withEvidence = false) {
  const taskID = Identifier.ascending("task")
  const now = Date.now()
  const root = Session.prepareRootNext({
    kind: "root",
    directory: Instance.directory,
    title,
    metadata: { configOverlay: { prompt_profile: { active: packageRevision.id } } },
  })
  persistTask({
    taskID,
    rootSession: root,
    now,
    title,
    request: "Register every observable requirement and preserve unresolved coverage",
    productPillar: "code",
    source: "test",
    priority: "normal",
    metadata: {},
    projectID: Instance.project.id,
    packageRevision,
    executionCapsuleBinding: await prepareDirectoryTaskBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: Instance.directory,
      packageRevisionSHA256: packageRevision.packageDigest,
      timeCreated: now,
    }),
  })
  const worker = await Session.create({ kind: "requirements", parentID: root.id, title: "Requirements worker" })
  const input = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: worker.id,
    role: "user",
    author: "orchestrator",
    time: { created: Date.now() },
    agent: identity.agentID,
    model: { providerID: "test", modelID: "test-model" },
  })
  const control = await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: worker.id,
    messageID: input.id,
    type: "text",
    text: "Produce the exact typed Requirements delivery",
  })
  if (control.type !== "text") throw new Error("Expected a text dispatch")
  const selected = withEvidence ? await addSelectedEvidence(taskID, worker.id, input.id) : undefined
  const finalizedAt = Date.now()
  const final = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: worker.id,
    role: "assistant",
    author: identity.agentID,
    parentID: input.id,
    time: { created: finalizedAt, completed: finalizedAt },
    agent: identity.agentID,
    providerID: "test",
    modelID: "test-model",
    path: { cwd: Instance.directory, root: Instance.directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    finish: "stop",
  })
  const dispatchID = Identifier.ascending("artifact")
  const turn = {
    kind: "initial" as const,
    current_dispatch_id: dispatchID,
    workflow_binding: workflowBinding,
    workflow_node_id: "requirements",
    workflow_occurrence_id: dispatchID,
    delivery_slice_revision_ids: [],
    evidence_locators: [],
    task_authority: {
      task_id: taskID,
      root_session_id: root.id,
      request_sha256: taskRequestSHA256(requireTask(taskID).request),
      initial_control_text_parts: [],
    },
  }
  const lineage = recordTestDispatchLineage({
    origin: createDispatchLineageOrigin({
      dispatchID,
      taskID,
      orchestratorSessionID: root.id,
      orchestratorMessageID: Identifier.ascending("message"),
      toolPartID: Identifier.ascending("part"),
      toolCallID: Identifier.ascending("call"),
      targetAgentID: identity.agentID,
      projectedWorkerIdentity: identity,
      workScope: { kind: "task" },
      workflowBinding,
      workflowNodeID: "requirements",
      adapterInput: { reason: "Extract exact requirements" },
    }),
    childSessionID: worker.id,
  })
  WorkerTurnDescriptor.create({
    sessionID: worker.id,
    payload: {
      identity,
      expertSquadID: packageRevision.id,
      packageRevision,
      model: { selection: "explicit", providerID: "test", modelID: "test-model" },
      prompt: { systemMode: "complete", systemSha256: "7".repeat(64) },
      tools: { enabled: [], stageOwned: [], stageMaterializers: {} },
      output: { format: "text", resultMode: "reply" },
      lifecycle: { taskID, workScope: { kind: "task" } },
      messageAuthority: {
        user_message_id: input.id,
        control_text_parts: [{ part_id: control.id, text_sha256: taskRequestSHA256(control.text) }],
      },
      dispatchTurn: turn,
    },
  })
  if (final.role !== "assistant") throw new Error("Expected the Requirements reply")
  return { taskID, root, worker, final, dispatchID, lineage, turn, selected }
}

const requirement: RequirementSet["requirements"][number] = {
  id: "REQ-1",
  type: "explicit",
  description: "The delivery preserves every requested observable behavior.",
  acceptance: "The focused contract test reports the exact durable outcome.",
  non_goals: "It does not invent additional product scope.",
  evidence_refs: [],
}

function completeDeclaration(task: Awaited<ReturnType<typeof fixture>>): RequirementCoverageDeclaration {
  return {
    status: "complete",
    request_sha256: taskRequestSHA256(requireTask(task.taskID).request),
    requirement_ids: [requirement.id],
    source_artifact_locators: [],
    unresolved: [],
  }
}

async function executeTool(
  tool: AITool | undefined,
  input: unknown,
  toolCallId: string,
  opencorvus?: { sessionID: string; messageID: string; toolPartID: string },
) {
  if (!tool?.execute || !(tool.inputSchema instanceof z.ZodType)) throw new Error(`Expected executable tool for ${toolCallId}`)
  const options = { toolCallId, messages: [], context: {}, abortSignal: new AbortController().signal, opencorvus }
  const result = await tool.execute(tool.inputSchema.parse(input), options)
  return normalizeToolResult(result)
}

async function addSelectedEvidence(taskID: string, sessionID: string, parentID: string) {
  const artifactID = recordEngineArtifact({
    taskID,
    kind: "expert_output",
    label: "Requirements evidence",
    payload: EngineArtifactEnvelopeSchema.parse({
      artifact_type: "requirements-test/source",
      schema_version: 1,
      producer: {
        owner_kind: "core",
        component_id: "requirements-domain-incomplete-test",
        operation_id: Identifier.ascending("artifact"),
      },
      payload: { fact: "selected durable evidence" },
      resources: [],
      observed_artifact_locators: [],
      source_artifact_locators: [],
    }),
  })
  const locator = exactEngineArtifactLocator({ taskID, artifactID })
  async function step(name: string, definition: AITool, input: Record<string, unknown>) {
    const message = await Session.updateMessage({
      id: Identifier.ascending("message"), sessionID, parentID, time: { created: Date.now() },
      role: "assistant", author: identity.agentID, agent: identity.agentID,
      providerID: "test", modelID: "test-model", path: { cwd: Instance.directory, root: Instance.directory },
      cost: 0, tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    })
    if (message.role !== "assistant") throw new Error("Expected a tool step")
    const messageID = message.id
    await Session.updatePart({ id: Identifier.ascending("part"), sessionID, messageID, type: "step-start" })
    const start = Date.now()
    const part = {
      id: Identifier.ascending("part"), sessionID, messageID,
      type: "tool" as const, callID: `requirements-${name}`, tool: `artifact_${name}`,
    }
    await Session.updatePart({ ...part, state: { status: "running", input, time: { start } } })
    const { output, title, metadata } = await executeTool(definition, input, part.callID, {
      sessionID, messageID, toolPartID: part.id,
    })
    const end = Date.now()
    await Session.updatePart({
      ...part, state: { status: "completed", input, output, title, metadata, time: { start, end } },
    })
    await Session.updateMessage({ ...message, finish: "tool-calls", time: { ...message.time, completed: end } })
    return JSON.parse(output)
  }
  const search = await step("search", createArtifactSearchAiTool(taskID), {
    queries: [{ artifact_types: ["requirements-test/source"], version_scope: "current", limit: 10 }],
  })
  const locatorRef = search.results[0].value.entries[0]?.artifact_locator_ref
  if (!locatorRef) throw new Error("artifact_search did not return the persisted requirements evidence")
  const read = await step("read", createArtifactReadAiTool(taskID), {
    reads: [{
      artifact_transport_version: 2, artifact_locator_ref: locatorRef,
      byte_offset: 0, max_bytes: 16_384, delivery: "inline",
    }],
  })
  const readRef = read.results[0].value.artifact_read_ref
  if (!readRef) throw new Error("artifact_read did not return a persisted read reference")
  await step("select", createArtifactSelectAiTool(taskID), {
    artifact_transport_version: 2, artifact_read_ref: readRef, purpose: "Supports REQ-1",
  })
  return locator
}

async function run(input: {
  task: Awaited<ReturnType<typeof fixture>>
  requirements: RequirementSet["requirements"]
  decisions?: RequirementSet["decisions"]
  finalization?: RequirementCoverageDeclaration
  coordinationRequestID?: string
}) {
  const outcome = await createRequirementsStageDispatcher({
    taskID: input.task.taskID,
    parentSessionID: input.task.root.id,
    runRequirements: async () => ({
      sessionID: input.task.worker.id,
      finalMessageID: input.task.final.id,
      requirements: input.requirements,
      decisions: input.decisions ?? [],
      ...(input.finalization ? { finalization: input.finalization } : {}),
      ...(input.coordinationRequestID && { coordination: {
        outcome: "coordination_handoff" as const,
        requestID: input.coordinationRequestID,
        sessionID: input.task.worker.id,
        dispatchLineageID: input.task.lineage.artifactID,
      } }),
    }),
  })({
    task: requireTask(input.task.taskID),
    agentID: identity.agentID,
    packageRevision,
    workScope: { kind: "task" },
    dispatchTurn: input.task.turn,
    signal: new AbortController().signal,
  })
  recordDispatchSettlement({ taskID: input.task.taskID, dispatchID: input.task.dispatchID, outcome })
  return {
    outcome,
    artifacts: listRequirementSetArtifacts(input.task.taskID),
    workflow: (await describeTask(input.task.taskID)).dispatch_execution,
  }
}

describe("Requirements domain-incomplete settlement", () => {
  test("rolls back the RequirementSet when canonical task.updated publication is rejected", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const task = await fixture("Atomic Requirements publication")
        Database.use((db) =>
          db.run(
            sql.raw(`
              CREATE TEMP TRIGGER arc019_fail_requirements_task_updated
              BEFORE INSERT ON protocol_event
              WHEN NEW.type = 'task.updated' AND NEW.source = 'orchestrator.requirements'
              BEGIN SELECT RAISE(ABORT, 'injected requirements task.updated commit failure'); END
            `),
          ),
        )
        let result: Awaited<ReturnType<typeof run>>
        try {
          result = await run({ task, requirements: [requirement], finalization: completeDeclaration(task) })
        } finally {
          Database.use((db) => db.run(sql.raw("DROP TRIGGER arc019_fail_requirements_task_updated")))
        }
        expect(result).toMatchObject({
          outcome: {
            kind: "partial",
            failed_operation: "persist_requirement_set",
            infrastructure_error: { source: "engine_artifact", artifact_id: expect.any(String) },
          },
          artifacts: [],
        })
      },
    })
  }, 30_000)

  test("missing and decisions-only coverage remain exact incomplete evidence with exact incomplete settlement", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const empty = await fixture("Empty Requirements")
        const emptyResult = await run({ task: empty, requirements: [] })
        const decisionsOnly = await fixture("Decisions-only Requirements")
        const decisionsOnlyResult = await run({
          task: decisionsOnly,
          requirements: [],
          decisions: [{ key: "runtime", value: "Bun", reason: "Repository fact" }],
          finalization: { ...completeDeclaration(decisionsOnly), requirement_ids: [] },
        })
        expect({ empty: emptyResult, decisionsOnly: decisionsOnlyResult }).toMatchObject({
          empty: {
            outcome: { kind: "domain_incomplete", domain: "requirements" },
            artifacts: [
              {
                payload: {
                  coverage_receipt: {
                    status: "incomplete",
                    issues: ["finalization_missing", "no_requirements_registered"],
                  },
                },
              },
            ],
            workflow: { dispatches: [{ settlement: { outcome_kind: "domain_incomplete" } }] },
          },
          decisionsOnly: {
            outcome: { kind: "domain_incomplete", domain: "requirements" },
            artifacts: [
              {
                payload: {
                  decisions: [{ key: "runtime", value: "Bun" }],
                  coverage_receipt: { status: "incomplete", issues: ["no_requirements_registered"] },
                },
              },
            ],
            workflow: { dispatches: [{ settlement: { outcome_kind: "domain_incomplete" } }] },
          },
        })
      },
    })
  }, 30_000)

  test("a forged complete declaration is recomputed from durable request and remains incomplete", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const task = await fixture("Forged Requirements coverage")
        const result = await run({
          task,
          requirements: [requirement],
          finalization: { ...completeDeclaration(task), request_sha256: "0".repeat(64) },
        })
        expect(result).toMatchObject({
          outcome: { kind: "domain_incomplete", domain: "requirements" },
          artifacts: [
            {
              payload: {
                producer: { session_id: task.worker.id, final_message_id: task.final.id },
                coverage_receipt: {
                  status: "incomplete",
                  issues: ["request_identity_mismatch"],
                  request_sha256: taskRequestSHA256(requireTask(task.taskID).request),
                },
              },
            },
          ],
          workflow: { dispatches: [{ settlement: { outcome_kind: "domain_incomplete" } }] },
        })
      },
    })
  }, 30_000)

  test("one exact finalized RequirementSet succeeds and records successful Requirements settlement", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const task = await fixture("Complete Requirements coverage")
        const result = await run({ task, requirements: [requirement], finalization: completeDeclaration(task) })
        expect(result).toMatchObject({
          outcome: { kind: "terminal_success", session_id: task.worker.id, final_message_id: task.final.id },
          artifacts: [
            { payload: { requirements: [{ id: "REQ-1" }], coverage_receipt: { status: "complete", issues: [] } } },
          ],
          workflow: { dispatches: [{ settlement: { outcome_kind: "terminal_success" } }] },
        })
      },
    })
  }, 30_000)

  test("a finalized handoff publishes its own requirement set and settles as coordination", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const task = await fixture("Locker assignment review")
        const decision = { key: "runtime", value: "Python 3.12", reason: "Offline allocator" }
        const requestID = Identifier.ascending("artifact")
        const result = await run({
          task, requirements: [requirement], decisions: [decision],
          finalization: completeDeclaration(task), coordinationRequestID: requestID,
        })
        expect(result).toMatchObject({
          outcome: {
            kind: "coordination", session_id: task.worker.id,
            dispatch_lineage_id: task.lineage.artifactID,
            coordination_request: { request_id: requestID },
          },
          artifacts: [{ payload: {
            producer: { session_id: task.worker.id, final_message_id: task.final.id },
            requirements: [requirement], decisions: [decision],
            coverage_receipt: { status: "complete", requirement_ids: ["REQ-1"] },
          } }],
          workflow: { dispatches: [{ settlement: { outcome_kind: "coordination" } }] },
        })
      },
    })
  }, 30_000)

  test("wire-valid collector facts are writer-valid at the production adapter boundary", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const task = await fixture("Wire-valid Requirements")
        const output = createRequirementsOutputToolFactory({ taskID: task.taskID })
        await executeTool(output.materializeExact("register_requirement"), { ...requirement, acceptance: "x" }, "requirement")
        await executeTool(output.materializeExact("register_decision"), { key: "runtime", value: "Bun", reason: "r" }, "decision")
        await executeTool(output.materializeExact("finalize_requirements"), completeDeclaration(task), "finalization")
        const collector = output.getCollector()
        const result = await run({
          task,
          requirements: collector.requirements,
          decisions: collector.decisions,
          finalization: collector.finalization,
        })
        expect(result).toMatchObject({
          outcome: { kind: "terminal_success" },
          artifacts: [
            { payload: { schema_version: 2, requirements: [{ acceptance: "x" }], decisions: [{ reason: "r" }] } },
          ],
          workflow: { dispatches: [{ settlement: { outcome_kind: "terminal_success" } }] },
        })
      },
    })
  }, 30_000)

  test("defined future implementation and external verification obligations complete requirement coverage", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const task = await fixture("Requirement definitions before product acceptance")
        const output = createRequirementsOutputToolFactory({ taskID: task.taskID })
        const obligations = [
          {
            description: "Implement the game from the original PRD.",
            acceptance: "Implementation owner supplies a runnable build with the specified game rules.",
          },
          {
            description: "Verify gameplay through real browser input.",
            acceptance: "Visual reviewer supplies real mouse and keyboard traces and screenshots of the built game.",
          },
          {
            description: "Conduct a study with twelve adult first-time players.",
            acceptance:
              "External study owner supplies twelve participant observations; final acceptance remains pending until that evidence exists.",
          },
        ].map((item, index) => ({ ...requirement, ...item, id: `REQ-${index + 1}` }))
        for (const item of obligations) await executeTool(output.materializeExact("register_requirement"), item, item.id)
        await executeTool(output.materializeExact("finalize_requirements"), {
          ...completeDeclaration(task), requirement_ids: obligations.map(item => item.id),
        }, "finalization")
        const collector = output.getCollector()
        const result = await run({
          task,
          requirements: collector.requirements,
          decisions: collector.decisions,
          finalization: collector.finalization,
        })
        expect(result).toMatchObject({
          outcome: { kind: "terminal_success" },
          artifacts: [
            {
              payload: {
                requirements: obligations,
                coverage_receipt: { status: "complete", unresolved: [], issues: [] },
              },
            },
          ],
          workflow: { dispatches: [{ settlement: { outcome_kind: "terminal_success" } }] },
        })
      },
    })
  }, 30_000)

  test("durable read and selection facts are the only source and evidence authority", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const complete = await fixture("Selected Requirements evidence", true)
        const locator = complete.selected
        if (!locator) throw new Error("Expected a selected artifact before the final reply")
        const selectedRequirement = { ...requirement, evidence_refs: [locator] }
        const success = await run({
          task: complete,
          requirements: [selectedRequirement],
          finalization: {
            ...completeDeclaration(complete),
            source_artifact_locators: [locator],
          },
        })
        expect(success).toMatchObject({
          outcome: { kind: "terminal_success" },
          artifacts: [
            { payload: { source_artifact_locators: [locator], coverage_receipt: { status: "complete", issues: [] } } },
          ],
          workflow: { dispatches: [{ settlement: { outcome_kind: "terminal_success" } }] },
        })

        const sourceDrift = await fixture("Source drift")
        const sourceDriftResult = await run({
          task: sourceDrift,
          requirements: [requirement],
          finalization: { ...completeDeclaration(sourceDrift), source_artifact_locators: [locator] },
        })
        const evidenceDrift = await fixture("Evidence drift")
        const evidenceDriftResult = await run({
          task: evidenceDrift,
          requirements: [{ ...requirement, evidence_refs: [locator] }],
          finalization: completeDeclaration(evidenceDrift),
        })
        expect({ sourceDrift: sourceDriftResult, evidenceDrift: evidenceDriftResult }).toMatchObject({
          sourceDrift: {
            outcome: { kind: "domain_incomplete" },
            artifacts: [{ payload: { coverage_receipt: { issues: ["source_identity_mismatch"] } } }],
            workflow: { dispatches: [{ settlement: { outcome_kind: "domain_incomplete" } }] },
          },
          evidenceDrift: {
            outcome: { kind: "domain_incomplete" },
            artifacts: [{ payload: { coverage_receipt: { issues: ["requirement_evidence_identity_mismatch"] } } }],
            workflow: { dispatches: [{ settlement: { outcome_kind: "domain_incomplete" } }] },
          },
        })
      },
    })
  }, 30_000)

  test("identity, unresolved, and declared-incomplete coverage remain fail-closed", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const cases = [
          {
            title: "Requirement identity mismatch",
            declaration: (task: Awaited<ReturnType<typeof fixture>>) => ({
              ...completeDeclaration(task),
              requirement_ids: ["REQ-2" as const],
            }),
            issue: "requirement_identity_mismatch",
          },
          {
            title: "Unresolved Requirements",
            declaration: (task: Awaited<ReturnType<typeof fixture>>) => ({
              ...completeDeclaration(task),
              unresolved: [{ code: "missing-owner", detail: "A delivery owner is unresolved." }],
            }),
            issue: "unresolved_items",
          },
          {
            title: "Declared incomplete Requirements",
            declaration: (task: Awaited<ReturnType<typeof fixture>>) => ({
              ...completeDeclaration(task),
              status: "incomplete" as const,
            }),
            issue: "declared_incomplete",
          },
        ]
        for (const entry of cases) {
          const task = await fixture(entry.title)
          const result = await run({ task, requirements: [requirement], finalization: entry.declaration(task) })
          expect(result).toMatchObject({
            outcome: { kind: "domain_incomplete" },
            artifacts: [{ payload: { coverage_receipt: { status: "incomplete", issues: [entry.issue] } } }],
            workflow: { dispatches: [{ settlement: { outcome_kind: "domain_incomplete" } }] },
          })
        }
      },
    })
  }, 30_000)

  test("a completed stale Turn in the same reused Session cannot publish for the current dispatch", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const task = await fixture("Reused Requirements Session")
        const staleInput = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: task.worker.id,
          role: "user",
          author: "orchestrator",
          time: { created: task.final.time.completed! + 1 },
          agent: identity.agentID,
          model: { providerID: "test", modelID: "test-model" },
        })
        const staleFinal = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: task.worker.id,
          role: "assistant",
          author: identity.agentID,
          parentID: staleInput.id,
          time: { created: task.final.time.completed! + 2, completed: task.final.time.completed! + 3 },
          agent: identity.agentID,
          providerID: "test",
          modelID: "test-model",
          path: { cwd: Instance.directory, root: Instance.directory },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
        })
        const outcome = await createRequirementsStageDispatcher({
          taskID: task.taskID,
          parentSessionID: task.root.id,
          runRequirements: async () => ({
            sessionID: task.worker.id,
            finalMessageID: staleFinal.id,
            requirements: [requirement],
            decisions: [],
            finalization: completeDeclaration(task),
          }),
        })({
          task: requireTask(task.taskID),
          agentID: identity.agentID,
          packageRevision,
          workScope: { kind: "task" },
          dispatchTurn: task.turn,
          signal: new AbortController().signal,
        })
        expect({ outcome, requirementSets: listRequirementSetArtifacts(task.taskID) }).toMatchObject({
          outcome: { kind: "partial", failed_operation: "persist_requirement_set" },
          requirementSets: [],
        })
      },
    })
  }, 30_000)
})
