import type { Tool } from "ai"
import { afterEach, expect, test } from "bun:test"
import path from "node:path"
import fs from "node:fs/promises"
import sharp from "sharp"
import { Instance } from "@/project/instance"
import { Identifier } from "@/id/id"
import { Database, eq, sql } from "@/storage/db"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { createEngineGitCheckpointTask, prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { createRecoveredDispatchStageToolFactory } from "@/agent/dispatch-stage-tool-factory"
import { DispatchAdapterContractRegistry as Registry } from "@/agent/dispatch-adapter-contract"
import { createStageToolMaterializerBinding } from "@/agent/stage-tool-materializer"
import type { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { deriveDispatchStageOccurrenceBindingsFromPayload } from "@/capability/catalog-binding"
import { createFrontendDesignOutputTools } from "@/frontend-design/output-tools"
import { materializeVisualRegionBindingPackage } from "@/frontend-design/visual-region-binding-tool"
import { createRequirementsOutputToolFactory, type materializeRequirementsRegisterDecisionTool } from "@/requirements/output-tools"
import { createDecisionLog } from "@/decision-log"
import { ensureFrozenScorers } from "@/tool/metric-evaluation-host"
import { readTaskArtifact, exactEngineArtifactLocator } from "@/artifact-catalog"
import { recordEngineArtifact } from "@/engine/artifact"
import { createDispatchLineageOrigin } from "@/engine/dispatch-lineage"
import { requireTask } from "@/engine/store"
import { Session } from "@/session"
import { SessionTable } from "@/session/session.sql"
import { executeMetrics, orderMetricSpecsForEvaluation } from "@/metrics/executor"
import { readSpecsForTask } from "@/metrics/store"
import { MetricScorerSpecSchema } from "@opencorvus-ai/plugin"
import { recordTestDispatchLineage } from "./fixture/dispatch-lineage"

afterEach(resetMemoryDatabase)

function task() {
  return createEngineGitCheckpointTask(
    { projectPath: Instance.directory, title: "Wave 12" },
    prepareDirectoryTaskBinding,
  )
}

test("unordered scorers freeze together, bind physical dependencies and replay in any order after a rejected graph", async () => {
  await using dir = await memoryDirectory()
  await Instance.provide({
    directory: dir.path,
    fn: async () => {
      const taskID = await task()
      const scorer_revision = "b".repeat(64)
      const scorer = (scorer_id: string, evaluator_kind: string, config: object) =>
        MetricScorerSpecSchema.parse({
          scorer_id,
          scorer_revision,
          scope: "global",
          goal_id: null,
          description: "measure",
          unit: "ratio",
          direction: "higher_better",
          target: 1,
          floor: 0,
          weight: 1,
          observation_class: "quality",
          evaluator_kind,
          evaluator_config: { scorer_revision, ...config },
        })
      const raw = scorer("raw", "query", { query: "constant_value", value: 1 })
      const query = scorer("project", "query", {
        query: "metric_result_value",
        metric_spec_id: "raw",
        iteration_offset: 0,
        result_column: "raw_value",
      })
      const aggregate = (id: string, dependency: string) =>
        scorer(id, "aggregator", { of: [dependency], op: "mean", iteration_offset: 0 })
      const before = readSpecsForTask(taskID)
      expect(() => ensureFrozenScorers(taskID, [raw, aggregate("bad", "unknown")])).toThrow(
        "references unknown scorer unknown",
      )
      expect(() => ensureFrozenScorers(taskID, [raw, aggregate("a", "b"), aggregate("b", "a")])).toThrow(
        "Cyclic metric dependencies",
      )
      expect(readSpecsForTask(taskID)).toEqual(before)
      const scorers = [aggregate("total", "mean"), aggregate("mean", "project"), query, raw]
      Database.use((db) =>
        db.run(sql`CREATE TEMP TRIGGER freeze_cut BEFORE INSERT ON engine_metric_spec
      WHEN NEW.name='project' BEGIN SELECT RAISE(ABORT,'freeze interrupted'); END`),
      )
      try {
        expect(() => ensureFrozenScorers(taskID, scorers)).toThrow("freeze interrupted")
        expect(readSpecsForTask(taskID)).toEqual(before)
      } finally {
        Database.use((db) => db.run(sql`DROP TRIGGER freeze_cut`))
      }
      const ids = ensureFrozenScorers(taskID, scorers)
      expect(ensureFrozenScorers(taskID, scorers.toReversed())).toEqual(ids)
      const rows = orderMetricSpecsForEvaluation(readSpecsForTask(taskID))
      expect(rows.map((row) => row.name)).toEqual(["raw", "project", "mean", "total"])
      expect(rows[1]!.evaluator_config.metric_spec_id).toBe(ids.get("raw")!)
      expect(rows[2]!.evaluator_config.of).toEqual([ids.get("project")])
      expect(rows[3]!.evaluator_config.of).toEqual([ids.get("mean")])
    },
  })
})

test("the evaluator propagates the caller cancellation through a judge transport failure", async () => {
  await using dir = await memoryDirectory()
  await Instance.provide({
    directory: dir.path,
    fn: async () => {
      const taskID = await task()
      const scorer_revision = "b".repeat(64)
      ensureFrozenScorers(taskID, [
        MetricScorerSpecSchema.parse({
          scorer_id: "judge",
          scorer_revision,
          scope: "global",
          goal_id: null,
          description: "Review evidence",
          unit: "score",
          direction: "higher_better",
          target: 1,
          floor: 0,
          weight: 1,
          observation_class: "quality",
          evaluator_kind: "judge",
          evaluator_config: {
            scorer_revision,
            provider_id: "test",
            model_id: "test",
            inactivity_timeout_ms: 1000,
            max_evidence_bytes: 2048,
            criteria: "Check evidence",
            rubric: [{ score: 1, label: "complete", anchor: "Complete evidence", passes: true }],
          },
        }),
      ])
      const artifactID = recordEngineArtifact({ taskID, kind: "expert_output", label: "score", payload: { score: 1 } })
      const locator = exactEngineArtifactLocator({ taskID, artifactID })
      const controller = new AbortController()
      const reason = new Error("Review cancelled")
      const authority = { projectID: Instance.project.id, projectDirectory: Instance.directory, taskID }
      const pending = executeMetrics(
        { task_id: taskID, iteration: 1, selected_evidence_locators: [locator] },
        {
          signal: controller.signal,
          evidenceReader: { read: (read) => readTaskArtifact({ authority, read }) },
          subject: {} as never,
          taskArtifacts: {} as never,
          async *judge(request) {
            expect(request.signal).toBe(controller.signal)
            expect(request.selectedEvidence[0]!.locator).toEqual(locator)
            controller.abort(reason)
            throw new Error("transport closed")
          },
        },
      )
      await expect(pending).rejects.toBe(reason)
    },
  })
})

test("every declared collector resolves from its occurrence, including frontend read_attachment and integrity evidence", async () => {
  await using dir = await memoryDirectory()
  await Instance.provide({
    directory: dir.path,
    fn: async () => {
      const taskID = await task()
      const bindings = {
        capture_frontend_visual_evidence: createStageToolMaterializerBinding({
          id: "frontend-design.capture-visual-evidence",
          input: { taskID, workspaceRoot: dir.path, artifactRoot: dir.path, mode: "greenfield_original" },
        }),
        register_decision: createStageToolMaterializerBinding({
          id: "requirements.register-decision",
          input: { taskID, decisionPhase: "requirements" },
        }),
        register_visual_qa_problem_dom_region: createStageToolMaterializerBinding({
          id: "visual-qa.problem-dom-region",
          input: { taskID, projectRoot: dir.path },
        }),
        run_command: createStageToolMaterializerBinding({
          id: "integrity.run-command",
          input: { taskID, projectDirectory: dir.path },
        }),
      }
      for (const adapter of Registry.ids) {
        const stageOwned = Registry.privateStageToolIDs(adapter)
        const effectful = Registry.permissionBearingStageToolIDSet(adapter)
        const names = stageOwned.filter((id) => !effectful.has(id))
        if (!names.length) continue
        const agentID = adapter.replaceAll("_", "-")
        let dispatchTurn: WorkerTurnDescriptor.Payload["dispatchTurn"]
        if (adapter === "frontend_research") {
          const dispatchID = Identifier.ascending("call")
          const rootID = requireTask(taskID).session_id
          if (!rootID) throw new Error("Expected a task root session")
          Database.immediateTransaction((db) =>
            db
              .update(SessionTable)
              .set({ metadata: { configOverlay: { prompt_profile: { active: "base" } } } })
              .where(eq(SessionTable.id, rootID))
              .run(),
          )
          const orchestratorSession = await Session.create({
            kind: "orchestrator",
            parentID: rootID,
            title: "Wave 12 orchestrator",
          })
          const childSessionID = Identifier.ascending("session")
          const origin = createDispatchLineageOrigin({
            taskID,
            dispatchID,
            orchestratorSessionID: orchestratorSession.id,
            orchestratorMessageID: Identifier.ascending("message"),
            toolPartID: Identifier.ascending("part"),
            toolCallID: dispatchID,
            targetAgentID: agentID,
            projectedWorkerIdentity: {
              agentID,
              baseRole: "frontend-research",
              sessionKind: "frontend-research",
              dispatchAdapterID: adapter,
              runtimeTemplateABIVersion: 1,
              dispatchAdapterABIVersion: Registry.get(adapter).abiVersion,
              projectionHash: "c".repeat(64),
            },
            workScope: { kind: "task" },
            workflowBinding: {
              kind: "direct",
              package_revision: {
                scope: "built_in",
                project_id: null,
                namespace: "builtin",
                id: "base",
                version: "2026.08.06.1",
                package_digest: "a".repeat(64),
              },
            },
            workflowNodeID: null,
            adapterInput: {
              goal_ids: [],
              reason: "Recover frontend research collector with primary source authority",
              source_urls: ["https://example.com/frontend-source"],
            },
          })
          recordTestDispatchLineage({ origin, childSessionID })
          dispatchTurn = {
            current_dispatch_id: dispatchID,
            workflow_occurrence_id: null,
            workflow_node_id: null,
            delivery_slice_revision_ids: [],
            evidence_locators: [],
          } as unknown as WorkerTurnDescriptor.Payload["dispatchTurn"]
        }
        const payload = {
          identity: {
            dispatchAdapterID: adapter,
            dispatchAdapterABIVersion: Registry.get(adapter).abiVersion,
            agentID,
          },
          lifecycle: { taskID },
          messageAuthority: { user_message_id: Identifier.ascending("message") },
          ...(dispatchTurn ? { dispatchTurn } : {}),
          tools: {
            stageOwned,
            stageMaterializers: Object.fromEntries(Object.entries(bindings).filter(([id]) => effectful.has(id))),
          },
        } as WorkerTurnDescriptor.Payload
        const [occurrenceBinding] = deriveDispatchStageOccurrenceBindingsFromPayload(payload)
        const factory = createRecoveredDispatchStageToolFactory({
          payload,
          occurrenceBinding,
          historyParts: [],
          continuationRequestID: "resume-" + adapter,
          signal: new AbortController().signal,
        })
        for (const name of names)
          expect((await factory.materializeCollectorExact(name)).execute, adapter + "/" + name).toBeFunction()
      }
    },
  })
})

test("decision registration retries a failed insert and reports the exact normalized stored value once", async () => {
  const taskID = Identifier.ascending("task")
  const kit = createRequirementsOutputToolFactory({ taskID })
  const tool = kit.materializeExact("register_decision") as ReturnType<typeof materializeRequirementsRegisterDecisionTool>
  const register = () =>
    tool.execute!(
      { key: "runtime", value: "data:text/plain,hello", reason: "test" },
      {
        toolCallId: "decide",
        messages: [],
        context: {},
      },
    )
  Database.use((db) =>
    db.run(sql`CREATE TEMP TRIGGER decision_cut BEFORE INSERT ON decision_log
    BEGIN SELECT RAISE(ABORT,'decision rejected'); END`),
  )
  try {
    await expect(register()).rejects.toThrow("decision rejected")
  } finally {
    Database.use((db) => db.run(sql`DROP TRIGGER decision_cut`))
  }
  const result = await register()
  const [stored] = createDecisionLog(taskID).read()
  expect(stored.value).toStartWith("inline_payload_omitted")
  expect(result).toBe(`OK: decision "runtime=${stored.value}" registered`)
  expect(kit.getCollector().decisions).toEqual([{ key: "runtime", value: stored.value, reason: "test" }])
})

test("isolated calls retain their own crop and manifest for the same task and package name", async () => {
  await using dir = await memoryDirectory()
  await Instance.provide({
    directory: dir.path,
    fn: async () => {
      const taskID = await task()
      const sourceImagePath = "input.png"
      await fs.writeFile(
        path.join(dir.path, sourceImagePath),
        await sharp({
          create: {
            width: 200,
            height: 120,
            channels: 4,
            background: "#202020",
          },
        })
          .png()
          .toBuffer(),
      )
      const inputs = [
        ["first", "one"],
        ["first", "two"],
        ["second", "one"],
      ]
      const results = await Promise.all(
        inputs.map(([sessionID, toolPartID], i) =>
          materializeVisualRegionBindingPackage({
            taskID,
            sourceImagePath,
            sessionID,
            toolPartID,
            packageName: "same",
            slicing_strategy: "horizontal_component_bands",
            regions: [
              {
                region_id: "panel",
                source_order: 1,
                source_bbox: { x: 0, y: 0, width: 200, height: 80 + i },
                viewport: "desktop",
                state_id: "default",
                region_scope: "panel",
                crop_intent: "full-region",
                target_route: "/",
                implementation_locator: "panel",
                component_files: ["panel.ts"],
              },
            ],
          }),
        ),
      )
      expect(new Set(results.map((r) => r.cropDirectory)).size).toBe(3)
      for (const [i, result] of results.entries()) {
        const saved = JSON.parse(await fs.readFile(path.join(dir.path, result.manifestPath), "utf8"))
        expect(saved).toMatchObject({ crop_directory: result.cropDirectory, regions: result.regions })
        expect((await sharp(path.join(dir.path, saved.regions[0].source_reference_artifact)).metadata()).height).toBe(
          80 + i,
        )
      }
    },
  })
})

test("frontend inspection and final snapshot distinguish missing fields and semantic findings", async () => {
  const kit = createFrontendDesignOutputTools({ taskID: "task", mode: "greenfield_original" })
  const call = (id: string, args: object = {}) =>
    (kit.materializeExact(id) as Tool<object, string>).execute!(args, { toolCallId: id, messages: [], context: {} })
  expect((await kit.snapshotCurrent()).status).toBe("incomplete")
  await call("update_frontend_basics", {
    design_system: "base",
    tech_stack: ["web"],
    final_acceptance_mode: "visual_baseline_allowed",
  })
  for (const section of [
    "frontend_template",
    "fillable_modules",
    "visual_consistency_contract",
    "ui_data_contract",
    "completeness_review",
  ])
    await call("update_frontend_text", { section, content: "Panel specification" })
  await call("update_frontend_component_reuse", {
    family_id: "panel",
    name: "Panel",
    observed_surface: "panel",
    implementation_strategy: "existing_project_component",
    reuse_source: "missing/file.ts",
    props_states: "open",
    replacement_boundary: "panel",
    parity_guard: "size",
  })
  await call("update_frontend_material", { title: "Panel", detail: "base" })
  await call("update_frontend_iteration_note", { value: "First draft" })
  const status = await call("inspect_frontend_result_status")
  if (typeof status !== "string") throw new Error("Expected serialized frontend status")
  const snapshot = await kit.snapshotCurrent()
  expect(snapshot.status).toBe("snapshot_validation_findings")
  expect(snapshot.error).toContain("visual_baseline_allowed requires frontend_project.role=visual_baseline_input")
  expect(JSON.parse(status)).toMatchObject({
    status: snapshot.status,
    missing_fields: [],
    issues: [{ code: snapshot.status, path: [], message: snapshot.error }],
  })
})
