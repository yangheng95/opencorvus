import { createStageToolMaterializerBinding } from "@/agent/stage-tool-materializer"
import { createSingleSessionIntegrityToolKit, emptyConsensusCollector } from "@/integrity/team-agent"
import { createRecoveredDispatchStageToolFactory } from "@/agent/dispatch-stage-tool-factory"
import { deriveDispatchStageOccurrenceBindingsFromPayload } from "@/capability/catalog-binding"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { ExpertSquadRegistry } from "@/expert-squad/registry"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { materializeTestDispatchCreatorOccurrence } from "./fixture/dispatch-lineage"
import {
  claimDispatchLineage,
  commitDispatchLineageSession,
  createDispatchLineageOrigin,
  holdDispatchAdmission,
  releaseDispatchAdmissionOnError,
} from "@/engine/dispatch-lineage"
import { joinProcessLiveness } from "@/engine/process-liveness"
import { currentRuntimeOccurrenceID } from "@/runtime/process-occurrence"
import { defer } from "@/util/defer"
import { selectedWorkflowBinding } from "@/engine/workflow-binding"
import { taskRequestSHA256 } from "@/orchestrator/dispatch-turn-projection"
import { afterAll, expect, test } from "bun:test"
import path from "node:path"
import fs from "node:fs/promises"
import { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { ExpertSquadPackageManager } from "@/expert-squad/manager"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionRuntimeContractStore } from "@/session/runtime-contract"
import { DispatchCollectionTeamMemberSchema } from "@/engine/dispatch-collection-contract"
import { runMessageWorker } from "@/agent/message-worker"
import { IntentAnalysisAgent } from "@/intent-analysis/agent"
import { GoalWorkloadAnalystAgent } from "@/goal-workload-analyst/agent"
import { createFrontendDesignOutputTools } from "@/frontend-design/output-tools"
import { FrontendDesignAgent } from "@/frontend-design/agent"
import { FrontendResearchAgent } from "@/research/agent"
import { DispatchAdapterInputSchemas, resolveFrontendResearchPrimarySource } from "@/agent/dispatch-adapter-input"
import { createResearchOutputTools, ResearchPartialDraftSchema } from "@/research/output-tools"
import { AuthorOfficeDocumentInput, documentNativeBlocks } from "@/work-artifact/office-document"
import { artifactContentRange } from "@/artifact-catalog"
import { createVisualQaOutputTools } from "@/visual-qa/output-tools"
import { controlledProviderDefinition, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { persistEstablishedTask } from "./fixture/engine-task"
import { prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

const primary = "https://example.org/product"
const supporting = "https://example.org/evidence"

test("each shipped squad resolves its projected specialists through the shared adapter registry", async () => {
  const roots = [
    path.resolve(import.meta.dir, "../../../expert-squads/builtin"),
    path.resolve(import.meta.dir, "../src/expert-squad/builtin"),
  ]
  const squads = new Set<string>()
  const adapters = new Set<string>()
  let agents = 0
  for (const root of roots) {
    for (const dir of await fs.readdir(root, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue
      const source = path.join(root, dir.name, "expert-squad.jsonc")
      const manifest = ExpertSquadRegistry.parseManifestText(await fs.readFile(source, "utf8"), source)
      squads.add(manifest.id)
      for (const { baseRole } of ExpertSquadRegistry.agentProjectionEntries(manifest)) {
        const { dispatchAdapterID } = RuntimeTemplateRegistry.identity(baseRole)
        const contract = DispatchAdapterContractRegistry.get(dispatchAdapterID)
        expect(contract.sessionKind).toBe(baseRole)
        adapters.add(dispatchAdapterID)
        agents++
      }
    }
  }
  console.info({ squads: squads.size, agents, adapters: adapters.size })
  expect([...adapters].sort()).toEqual([...DispatchAdapterContractRegistry.ids].sort())
}, 60_000)

test("five frontend-replica specialists send member-scoped streaming requests and persist their charters", async () => {
  await using project = await memoryDirectory()
  const service = startControlledStreamingProvider({ autoRelease: true })
  try {
    await ExpertSquadPackageManager.importDirectory({
      projectDirectory: project.path,
      sourceDirectory: path.resolve(import.meta.dir, "../../../expert-squads/builtin/frontend-replica"),
      installationScope: "project",
    })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          model: "local-wave/default",
          provider: {
            "local-wave": {
              ...controlledProviderDefinition("member", service.apiURL),
              models: {
                ...controlledProviderDefinition("member", service.apiURL).models,
                ...controlledProviderDefinition("default", service.apiURL).models,
              },
            },
          },
          enabled_providers: ["local-wave"],
          browser: { enabled: false },
          computer: { enabled: false },
        })
      },
    })
    await Instance.disposeAll()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const overlay = { prompt_profile: { active: "frontend-replica" } }
        const config = Config.mergeOverlay(await EffectiveConfig.snapshotCurrent(), overlay)
        const packageRevision = await PromptProfileResolver.resolveActivePackageRevision({
          projectDirectory: project.path,
          config,
        })
        const taskID = Identifier.ascending("task")
        const title = "Review exact specialist responsibilities"
        const root = Session.prepareRootNext({
          kind: "root",
          title,
          directory: project.path,
          metadata: { configOverlay: overlay },
        })
        const now = Date.now()
        persistEstablishedTask({
          taskID,
          now,
          title,
          request: title,
          rootSession: root,
          productPillar: "code",
          source: "test",
          metadata: {},
          projectID: Instance.project.id,
          packageRevision,
          executionCapsuleBinding: await prepareDirectoryTaskBinding({
            mode: "native",
            taskID,
            projectID: Instance.project.id,
            rootDirectory: project.path,
            packageRevisionSHA256: packageRevision.packageDigest,
            timeCreated: now,
          }),
        })
        const names = ["explorer", "intent-analyst", "source-researcher", "interface-modeler", "workload-analyst"]
        const roster = names.map((name, index) =>
          DispatchCollectionTeamMemberSchema.parse({
            name,
            target: `frontend-replica-${name}`,
            responsibility: `Inspect partition ${index}`,
            boundary: "Read assigned files only",
            expected_result: "Visible observations",
            depends_on: [],
            owned_paths: [`src/partition-${index}`],
            max_steps: index + 2,
            model: "local-wave/member",
          }),
        )
        const workflowBinding = selectedWorkflowBinding({
          projection: { packageRevision, virtualWorkflows: {} },
          workflowID: null,
        })
        const occurrence = {
          taskID,
          orchestratorSessionID: root.id,
          orchestratorMessageID: Identifier.ascending("message"),
          toolPartID: Identifier.ascending("part"),
          toolCallID: Identifier.ascending("call"),
          toolName: "dispatch_agents" as const,
          collectionMemberCount: roster.length,
        }
        const dispatches = roster.map((member) => ({
          dispatch: {
            target: member.target,
            work_scope: { kind: "task" },
            turn: {
              kind: "initial",
              use_worktree: false,
              input: {
                reason: title,
                ...(member.name === "source-researcher" && {
                  source_urls: [supporting, primary],
                  primary_source_url: primary,
                }),
                ...(member.name === "interface-modeler" && { mode: "greenfield_original" }),
                ...(member.name === "explorer" && { question: title }),
              },
            },
          },
        }))
        const owner = joinProcessLiveness(currentRuntimeOccurrenceID())
        using _owner = defer(() => owner.release())
        for (const [index, member] of roster.entries()) {
          const newSessionID = Identifier.ascending("session")
          const worker = await PromptProfileResolver.resolveWorkerCapability({
            agentID: member.target,
            projectDirectory: project.path,
            config,
            packageRevision,
          })
          const adapterInput = dispatches[index].dispatch.turn.input
          const origin = createDispatchLineageOrigin({
            ...occurrence,
            collectionMemberIndex: index,
            targetAgentID: member.target,
            projectedWorkerIdentity: worker.identity,
            workScope: { kind: "task" },
            workflowBinding,
            workflowNodeID: null,
            adapterInput,
          })
          const child = { origin, childSessionID: newSessionID }
          if (index === 0) {
            materializeTestDispatchCreatorOccurrence(child, {
              toolInput: { team: roster, dispatches, join_mode: "all" },
            })
          }
          // Recovery can settle an unclaimed lineage before the worker publishes its descriptor.
          const { lineage, admission } = claimDispatchLineage(child)
          if (!admission) throw new Error(`Expected fresh admission for ${member.name}`)
          using hold = holdDispatchAdmission(admission)
          let accepted = false
          using _release = defer(() => {
            if (!accepted) releaseDispatchAdmissionOnError(admission)
          })
          let steps: number | undefined
          const shared = {
            taskID,
            packageRevision,
            agentID: member.target,
            parentSessionID: root.id,
            newSessionID,
            workScope: { kind: "task" as const },
            instruction: title,
            dispatchTurn: {
              kind: "initial" as const,
              current_dispatch_id: origin.dispatchID,
              workflow_binding: workflowBinding,
              workflow_node_id: null,
              workflow_occurrence_id: origin.dispatchID,
              delivery_slice_revision_ids: [],
              evidence_locators: [],
              task_authority: {
                task_id: taskID,
                root_session_id: root.id,
                request_sha256: taskRequestSHA256(title),
                initial_control_text_parts: [],
              },
            },
            teamCharter: { member, roster, joinMode: "all" as const, ownershipOverlaps: [] },
            signal: hold.signal,
            onDispatchAuthorityCommit(id: string, descriptor: WorkerTurnDescriptor.Info) {
              expect([id, descriptor.payload.dispatchTurn?.current_dispatch_id]).toEqual([newSessionID, origin.dispatchID])
              commitDispatchLineageSession(lineage, admission)
              accepted = true
              hold[Symbol.dispose]()
            },
            onSessionCreated(id: string) {
              const contract = SessionRuntimeContractStore.get(id)
              if (!contract || !("runtime" in contract)) throw new Error(`Expected worker runtime for ${id}`)
              steps = contract.runtime.steps
            },
          }
          switch (member.name) {
            case "explorer":
              await runMessageWorker({ ...shared, sessionSubject: title, prompt: title })
              break
            case "intent-analyst":
              await IntentAnalysisAgent.analyze({ ...shared, attachmentRefs: [] })
              break
            case "source-researcher":
              await FrontendResearchAgent.run({
                ...shared,
                title,
                request: title,
                sourceUrls: [supporting, primary],
                primarySourceUrl: primary,
              })
              break
            case "interface-modeler":
              await FrontendDesignAgent.analyze({ ...shared, mode: "greenfield_original", attachments: [] })
              break
            case "workload-analyst":
              await GoalWorkloadAnalystAgent.analyze({ ...shared, goalIDs: [] })
              break
          }
          const request = service.promptRequests().at(-1)?.body
          expect(request).toMatchObject({ model: "member", stream: true })
          expect(JSON.stringify(request)).toContain(`Responsibility: ${member.responsibility}`)
          if (member.name === "source-researcher") {
            expect(JSON.stringify(request)).toContain(`Primary webpage contract source\\n\\n${primary}`)
            const payload = WorkerTurnDescriptor.latestForSession(newSessionID)!.payload
            const recovered = createRecoveredDispatchStageToolFactory({
              continuationRequestID: "research-source",
              sessionID: newSessionID,
              payload,
              occurrenceBinding: deriveDispatchStageOccurrenceBindingsFromPayload(payload)[0]!,
              historyParts: [],
            })
            const source = await recovered.materializeCollectorExact("update_webpage_contract_source")
            expect(
              await source.execute!({ source_url: primary }, { toolCallId: "source", messages: [], context: {} }),
            ).toBe("OK: webpage contract source set")
            expect(
              await source.execute!({ source_url: supporting }, { toolCallId: "support", messages: [], context: {} }),
            ).toBe(
              `Error: webpage_contract.source_url must match the primary frontend_research source URL ${primary}; received ${supporting}.`,
            )
          }
          expect(steps).toBe(member.max_steps)
          expect(WorkerTurnDescriptor.latestForSession(newSessionID)?.payload.dispatchTurn).toMatchObject({
            current_dispatch_id: origin.dispatchID,
          })
        }
      },
    })
  } finally {
    service.server.stop(true)
  }
}, 240_000)

test("the same exact primary governs fresh and persisted dispatch inputs regardless of auxiliary order", () => {
  const schema = DispatchAdapterInputSchemas.frontend_research
  const input = schema.parse({
    reason: "Inspect product",
    source_urls: [supporting, primary],
    primary_source_url: primary,
  })
  expect(resolveFrontendResearchPrimarySource(input)).toBe(primary)
  expect(resolveFrontendResearchPrimarySource(schema.parse(JSON.parse(JSON.stringify(input))))).toBe(primary)
  expect(resolveFrontendResearchPrimarySource({ source_urls: [primary] })).toBe(primary)
  expect(schema.safeParse({ reason: "Inspect", source_urls: [primary, supporting] })).toMatchObject({
    success: false,
    error: { issues: [{ path: ["primary_source_url"], code: "custom" }] },
  })
})

test("partial webpage evidence survives both before and after source registration", async () => {
  const kit = createResearchOutputTools({ expectedWebpageSourceUrl: primary })
  const run = (name: string, input: unknown) => kit.materializeExact(name)!.execute!(input as never, {} as never)
  await run("update_research_evidence", {
    id: "e1",
    kind: "user",
    pointer: "request",
    title: "Product",
    retrieved_at: "today",
    reliability: "primary",
    excerpt: "Product",
  })
  const style = { id: "style", token_or_selector: "heading", requirement: "Use title case", evidence_ids: ["e1"] }
  await run("update_webpage_style_requirement", style)
  expect(kit.snapshotDraft().draft.webpage_contract?.style_requirements).toEqual([style])
  await run("update_webpage_contract_source", { source_url: primary, reference_image_evidence_ids: ["e1"] })
  const snapshot = kit.snapshotDraft()
  if (snapshot.ok) throw new Error("Expected incomplete webpage")
  expect(ResearchPartialDraftSchema.parse(snapshot.draft).webpage_contract).toMatchObject({
    source_url: primary,
    reference_image_evidence_ids: ["e1"],
    style_requirements: [style],
  })
  expect(snapshot.missing).toContain("webpage_visual_layout")
})

test("unverified review claims enter both domain collectors and the structured review", async () => {
  const kit = createVisualQaOutputTools()
  const claim = {
    claim: "The requested library supports high contrast mode.",
    confidence: "low",
    source: "assumed",
    category: "library",
  } as const
  await kit.materializeExact("register_visual_qa_fact_check_item")!.execute!(claim as never, {} as never)
  expect((await kit.snapshotReview()).review.fact_check_items).toEqual([claim])
  const integrity = await createSingleSessionIntegrityToolKit({
    agentID: "reviewer",
    collector: emptyConsensusCollector(),
  })
  const register = await integrity.materializeExact("register_integrity_fact_check_item")
  await register!.execute!(claim as never, {} as never)
  expect(integrity.getCollector().fact_check_items).toEqual([claim])
})

test("native title, heading and paragraph preserve shared formatting and footnotes", () => {
  const paragraphs = ["title", "heading", "paragraph"].map((kind, i) => ({
    kind,
    text: kind,
    first_line_indent_pt: 12 + i,
    footnote: `Source ${i}`,
    ...(kind === "heading" && { level: 3 }),
  }))
  const plan = AuthorOfficeDocumentInput.parse({ profile: "office.document@1", filename: "report.docx", paragraphs })
  expect(documentNativeBlocks(plan)).toMatchObject(
    paragraphs.map((item, i) => ({
      kind: "paragraph",
      semantic: ["title", "heading3", "paragraph"][i],
      first_line_indent_pt: item.first_line_indent_pt,
      footnote: item.footnote,
    })),
  )
})

test("the third KPI row counts every column against the 1500 cell budget", () => {
  const input = (count: number) => ({
    profile: "office.document@1",
    filename: "metrics.docx",
    paragraphs: Array.from({ length: count }, () => ({
      kind: "kpi_strip",
      items: ["A", "B", "C", "D"].map((label) => ({ label, value: "42", ...(label === "A" && { note: "Observed" }) })),
    })),
  })
  expect(documentNativeBlocks(AuthorOfficeDocumentInput.parse(input(125)))[0]).toMatchObject({
    columns: ["A", "B", "C", "D"],
    rows: [
      ["42", "42", "42", "42"],
      ["Observed", "", "", ""],
    ],
  })
  expect(AuthorOfficeDocumentInput.safeParse(input(126))).toMatchObject({
    success: false,
    error: { issues: [{ path: ["paragraphs"], message: "document tables exceed 1500 cells including headers" }] },
  })
})

test("a terminal byte window reports the exact complete length", () => {
  expect(artifactContentRange({ byteStart: 27, byteEnd: 27, totalBytes: 27 })).toBe("bytes */27")
  expect(artifactContentRange({ byteStart: 26, byteEnd: 27, totalBytes: 27 })).toBe("bytes 26-26/27")
})

test("capture receipts, version-bound reviews and all evidence rows determine the domain snapshot", async () => {
  await using project = await memoryDirectory()
  const root = project.path
  const dir = path.join(root, "visual-html-skeleton")
  await fs.mkdir(dir)
  await fs.writeFile(path.join(dir, "index.html"), "<title>Contract</title>")
  // This is a backend receipt test. No browser is launched or page output asserted.
  const raster = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF9sAAAAASUVORK5CYII=",
    "base64",
  )
  let bytes = raster
  const options = { mode: "greenfield_original" as const, taskID: "review", artifactRoot: root, workspaceRoot: root }
  const kit = createFrontendDesignOutputTools(options, undefined, async () => bytes)
  const run = (name: string, input: unknown) => kit.materializeExact(name)!.execute!(input as never, {} as never)
  const capture = async (id: string) =>
    String(
      await run("capture_frontend_visual_evidence", {
        id,
        kind: "render_review",
        rendered_entrypoint: "visual-html-skeleton/index.html",
        screenshot_artifact: `visual-html-skeleton/${id}.png`,
        viewport: { width: 1440, height: 900 },
        capture_mode: "viewport",
      }),
    )
  const first = await capture("main")
  const review = {
    id: "main",
    screenshot_sha256: JSON.parse(first).evidence.screenshot_sha256,
    review_status: "reviewed_no_blocking_debt",
    review_summary: "No remaining visual debt.",
  }
  expect(kit.getCollector().draft.visual_validation_evidence).toMatchObject([
    { id: "main", review_status: "unreviewed" },
  ])
  expect((await kit.snapshotCurrent()).missing).toContain("visual_validation_evidence.main.review_status")
  await run("update_frontend_visual_evidence", review)
  bytes = Buffer.concat([raster, Buffer.from("second version")])
  const second = await capture("main")
  expect(await run("update_frontend_visual_evidence", review)).toBe(
    'Error: visual evidence "main" review does not match the current screenshot_sha256.',
  )
  kit.reset()
  kit.restoreCaptureReceipt(second)
  expect(kit.getCollector().draft.visual_validation_evidence).toMatchObject([
    { id: "main", review_status: "unreviewed" },
  ])
  const current = { ...review, screenshot_sha256: JSON.parse(second).evidence.screenshot_sha256 }
  const captureID = "capture_frontend_visual_evidence"
  const reviewID = "update_frontend_visual_evidence"
  const inputID = Identifier.ascending("message")
  const payload: WorkerTurnDescriptor.Payload = {
    identity: {
      dispatchAdapterID: "frontend_design", dispatchAdapterABIVersion: 1, agentID: "designer",
      baseRole: "frontend-design", sessionKind: "frontend-design", runtimeTemplateABIVersion: 1,
      projectionHash: "a".repeat(64),
    },
    expertSquadID: "frontend-innovate",
    packageRevision: {
      scope: "built_in", projectID: null, namespace: "builtin", id: "frontend-innovate",
      version: "1.0.0", packageDigest: "b".repeat(64),
    },
    model: { selection: "explicit", providerID: "local-wave", modelID: "member" },
    prompt: { systemMode: "complete", systemSha256: "c".repeat(64) },
    output: { format: "text", resultMode: "reply" },
    lifecycle: { taskID: options.taskID, workScope: { kind: "task" } },
    messageAuthority: {
      user_message_id: inputID,
      control_text_parts: [{ part_id: Identifier.ascending("part"), text_sha256: taskRequestSHA256("Review capture") }],
    },
    tools: {
      enabled: [captureID, reviewID],
      stageOwned: [captureID, reviewID],
      stageMaterializers: {
        [captureID]: createStageToolMaterializerBinding({
          id: "frontend-design.capture-visual-evidence",
          input: options,
        }),
      },
    },
  }
  const recovered = createRecoveredDispatchStageToolFactory({
    continuationRequestID: "review-capture",
    payload,
    occurrenceBinding: deriveDispatchStageOccurrenceBindingsFromPayload(payload)[0]!,
    historyParts: [
      {
        id: "capture",
        sessionID: "designer",
        messageID: inputID,
        callID: "first-capture",
        type: "tool",
        tool: captureID,
        state: {
          status: "completed",
          input: {},
          output: second,
          metadata: {},
          title: captureID,
          time: { start: 1, end: 2 },
        },
      },
    ],
  })
  const reviewTool = await recovered.materializeCollectorExact(reviewID)
  expect(await reviewTool.execute!(current, { toolCallId: "review", messages: [], context: {} })).toBe(
    `OK: visual evidence "main" reviewed_no_blocking_debt (${current.screenshot_sha256})`,
  )
  await run("update_frontend_visual_evidence", current)
  await run("update_frontend_basics", {
    design_system: "Product",
    tech_stack: ["HTML"],
    final_acceptance_mode: "visual_baseline_allowed",
  })
  await run("update_frontend_project", {
    role: "visual_baseline_input",
    status: "created",
    project_root: "visual-html-skeleton",
    entrypoints: ["index.html"],
  })
  for (const section of [
    "frontend_template",
    "fillable_modules",
    "visual_consistency_contract",
    "ui_data_contract",
    "completeness_review",
  ]) {
    await run("update_frontend_text", {
      section,
      content: "Previously reported blocking visual debt has been resolved.",
    })
  }
  await run("update_frontend_component_reuse", {
    family_id: "heading",
    name: "Heading",
    observed_surface: "Title",
    implementation_strategy: "existing_project_component",
    reuse_source: "index.html",
    props_states: "text",
    replacement_boundary: "Heading",
    parity_guard: "Keep title",
  })
  await run("update_frontend_material", { title: "Tokens", detail: "Heading weight" })
  await run("update_frontend_iteration_note", { value: "Reviewed title." })
  expect((await kit.snapshotCurrent()).status).toBe("complete")

  for (const id of ["detail", "navigation", "panel"]) {
    const receipt = JSON.parse(await capture(id))
    await run("update_frontend_visual_evidence", {
      ...review,
      id,
      screenshot_sha256: receipt.evidence.screenshot_sha256,
      ...(id === "panel" && { review_status: "reviewed_with_blocking_debt", review_summary: "标题重叠" }),
    })
  }
  await fs.writeFile(path.join(dir, "detail.png"), raster)
  await fs.writeFile(path.join(dir, "navigation.png"), Buffer.from("invalid"))
  const result = await kit.snapshotCurrent()
  expect(result.status).toBe("snapshot_validation_findings")
  expect(result.error).toContain("screenshot_sha256_mismatch")
  expect(result.error).toContain("screenshot_artifact_not_raster")
  expect(result.error).toContain("visual_review_blocking_debt: visual_validation_evidence[panel]: 标题重叠")
})
