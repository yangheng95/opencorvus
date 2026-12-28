import { afterEach, describe, expect, spyOn, test } from "bun:test"
import * as jsc from "bun:jsc"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { compareWorkspaceTreePaths, WorkspaceTreeSnapshotSchema } from "@opencorvus-ai/plugin"
import { AttachmentDownloadFilenameSchema, attachmentDownloadUrl } from "@opencorvus-ai/transport-protocol"
import { DurablePublicationStore, stablePublicationValue } from "@opencorvus-ai/util/durable-publication"
import { FactCheckReviewSchema, validateFactCheckReviewSemantics } from "@/fact-check/schema"
import { recordFactCheckReview } from "@/fact-check/persist"
import { createDecisionLog } from "@/decision-log"
import { createRequirementsOutputToolFactory } from "@/requirements/output-tools"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { bindRuntimeToolFactories, createRuntimeToolOwner } from "@/session/runtime-tool-owner"
import { RequirementSetArtifactPayloadSchema, RequirementSetSchema } from "@/requirements/types"
import { RESEARCH_BUNDLE_LIMITS, ResearchBundleInputSchema } from "@/research/schema"
import { createResearchOutputTools } from "@/research/output-tools"
import { Question } from "@/question"
import { IntentClarificationInputSchema } from "@/intent-analysis/output-tools"
import { mapDomBoxToImage } from "@/visual-qa/annotated-screenshot"
import { createArchitectOutputTools } from "@/architect/output-tools"
import { VisionInspectParamsSchema } from "@/vision-toolkit/protocol"
import { FrontendComparisonManifest } from "@/frontend-design/schema"
import { insertOrReuseExactEngineArtifact } from "@/engine/persist-research"
import { EngineArtifactTable } from "@/engine/engine.sql"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { canonicalPathOrder } from "@/execution-capsule/filesystem-tree"
import { ensureGitProjectMetadata } from "@/engine/git"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Workspace } from "@/workspace/workspace"
import { WorkspaceLifecycle } from "@/workspace/lifecycle"
import { WorkspaceLifecycleIdentityConflictError } from "@/workspace/physical-ownership"
import { WorkspaceTable } from "@/workspace/workspace.sql"
import { Bus } from "@/bus"
import { GlobalBus } from "@/bus/global"
import { ExtensionHost, ExtensionHostError } from "@/runtime/extension-host"
import { ServeRuntimeMemoryMetrics } from "@/runtime/memory-metrics"
import { Server } from "@/server/server"
import { AttachmentStore } from "@/storage/attachment-store"
import { DefaultLLMActivityPolicy, LLMActivityError, parseRetryAfterMs, withLLMActivity } from "@/llm/activity"
import { Database, eq } from "@/storage/db"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

const packageRevision = {
  scope: "built_in" as const,
  projectID: null,
  namespace: "builtin",
  id: "research-studio",
  version: "2026.08.13.1",
  packageDigest: "f".repeat(64),
}

async function invoke(tool: import("ai").Tool, input: unknown, opts: { toolCallId: string; messages: [] }): Promise<unknown> {
  if (!tool.execute || !(tool.inputSchema instanceof z.ZodType)) {
    throw new Error(`Expected an executable tool with a Zod schema for ${opts.toolCallId}`)
  }
  return tool.execute(tool.inputSchema.parse(input), { ...opts, context: {} })
}

async function seedEstablishedTask(title: string) {
  const taskID = Identifier.ascending("task")
  const now = Date.now()
  const root = Session.prepareRootNext({ kind: "root", directory: Instance.directory, title })
  persistEstablishedTask({
    taskID,
    rootSession: root,
    now,
    title,
    request: `Round 12 contract test task: ${title}`,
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
      rootDirectory: Instance.directory,
      packageRevisionSHA256: packageRevision.packageDigest,
      timeCreated: now,
    }),
  })
  return { taskID, root }
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
}, 30_000)

async function git(directory: string, args: string[]): Promise<string> {
  const child = Bun.spawn(["git", ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" })
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  if (exitCode !== 0) throw new Error(stderr.trim() || stdout.trim() || `git ${args.join(" ")} failed`)
  return stdout.trim()
}

async function freezeMetadata(directory: string): Promise<void> {
  await git(directory, ["config", "core.autocrlf", "true"])
  await ensureGitProjectMetadata(directory)
  await fs.writeFile(path.join(directory, "tracked.txt"), "round12 workspace fixture\n")
  await git(directory, ["add", "tracked.txt"])
  await git(directory, ["commit", "-m", "freeze round12 fixture"])
}

describe("Round 12 Phase 1 — Slice AO remediation contracts", () => {
  test("AO-01: FactCheckReview rejects blank claim/evidence fields and duplicate normalized claims across buckets in both schema and persistence", async () => {
    const scope = {
      target_session_id: "ses_1",
      target_agent: "coding",
      target_message_id: "msg_1",
      target_message_content_hash: "h".repeat(64),
      items_total: 1,
      items_inspected: 1,
    }
    const blankClaim = FactCheckReviewSchema.safeParse({
      scope,
      verified: [{ claim: "   ", evidence: [{ kind: "code", pointer: "p", excerpt: "e" }] }],
      corrected: [],
      unresolved: [],
      overall_verdict: "clean",
    })
    expect(blankClaim.error?.issues).toMatchObject([
      { code: "too_small", path: ["verified", 0, "claim"], minimum: 1 },
    ])

    const duplicateClaimReview = FactCheckReviewSchema.parse({
      scope: { ...scope, items_total: 2, items_inspected: 2 },
      verified: [{ claim: "Revenue grew 10%", evidence: [{ kind: "code", pointer: "p1", excerpt: "10%" }] }],
      corrected: [
        {
          claim: "  Revenue   grew 10% ",
          correction: "Revenue grew 12%",
          severity: "material",
          impact: "Changes reported revenue growth",
          evidence: [{ kind: "code", pointer: "p2", excerpt: "12%" }],
        },
      ],
      unresolved: [],
      overall_verdict: "needs_orchestrator_action",
    })
    const duplicateClaimError =
      'duplicate claim "Revenue grew 10%" cannot be classified more than once across verified/corrected/unresolved.'
    expect(validateFactCheckReviewSemantics(duplicateClaimReview)).toBe(duplicateClaimError)

    await using project = await memoryProject("ao01")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { taskID, root } = await seedEstablishedTask("ao01")
        expect(() =>
          recordFactCheckReview({
            taskID,
            targetSessionID: root.id,
            targetAgent: "coding",
            targetMessageID: "msg-1",
            targetMessageContentHash: "h".repeat(64),
            invokedByOrchestratorSessionID: root.id,
            factCheckSessionID: root.id,
            observedArtifactLocators: [],
            sourceArtifactLocators: [],
            review: {
              ...duplicateClaimReview,
              scope: {
                ...duplicateClaimReview.scope,
                target_session_id: root.id,
                target_message_id: "msg-1",
              },
            },
          }),
        ).toThrow(`FactCheckReview failed semantic validation: ${duplicateClaimError}`)
      },
    })
  }, 30_000)

  test("AO-02: insertOrReuseExactEngineArtifact deduplicates exact occurrence replays and rejects payload drift", async () => {
    await using project = await memoryProject("ao02")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { taskID, root } = await seedEstablishedTask("ao02")

        const reqArtifactID = Identifier.ascending("artifact")
        const firstReq = Database.use((db) =>
          insertOrReuseExactEngineArtifact(db, {
            id: reqArtifactID,
            taskID,
            kind: "requirement_set",
            label: "requirements",
            payload: { requirements: [{ id: "REQ-1", type: "explicit", description: "Build API" }], decisions: [] },
            timeCreated: 1_700_000_000_000,
          }),
        )
        const replayReq = Database.use((db) =>
          insertOrReuseExactEngineArtifact(db, {
            id: reqArtifactID,
            taskID,
            kind: "requirement_set",
            label: "requirements",
            payload: { requirements: [{ id: "REQ-1", type: "explicit", description: "Build API" }], decisions: [] },
            timeCreated: 1_700_000_000_005,
          }),
        )
        expect(firstReq).toEqual({ id: reqArtifactID, inserted: true })
        expect(replayReq).toEqual({ id: reqArtifactID, inserted: false })

        expect(() =>
          Database.use((db) =>
            insertOrReuseExactEngineArtifact(db, {
              id: reqArtifactID,
              taskID,
              kind: "requirement_set",
              label: "requirements",
              payload: { requirements: [{ id: "REQ-1", type: "explicit", description: "Drifted" }], decisions: [] },
              timeCreated: 1_700_000_000_010,
            }),
          ),
        ).toThrow("exact publication identity drift")

        const briefArtifactID = Identifier.ascending("artifact")
        const firstBrief = Database.use((db) =>
          insertOrReuseExactEngineArtifact(db, {
            id: briefArtifactID,
            taskID,
            kind: "research_brief",
            label: "research-brief",
            payload: { summary: "Same research brief", facts: [] },
            timeCreated: 1_700_000_000_000,
          }),
        )
        const replayBrief = Database.use((db) =>
          insertOrReuseExactEngineArtifact(db, {
            id: briefArtifactID,
            taskID,
            kind: "research_brief",
            label: "research-brief",
            payload: { summary: "Same research brief", facts: [] },
            timeCreated: 1_700_000_000_010,
          }),
        )
        expect(firstBrief).toEqual({ id: briefArtifactID, inserted: true })
        expect(replayBrief).toEqual({ id: briefArtifactID, inserted: false })

        const rows = Database.use((db) =>
          db.select().from(EngineArtifactTable).where(eq(EngineArtifactTable.task_id, taskID)).all(),
        )
        expect(rows.filter((r) => r.kind === "requirement_set")).toHaveLength(1)
        expect(rows.filter((r) => r.kind === "research_brief")).toHaveLength(1)
      },
    })
  }, 30_000)

  test("AO-03 & AO-04: DecisionLog.append occurrenceKey deduplicates replays and finalize_requirements freezes further mutations", async () => {
    await using project = await memoryProject("ao0304")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { taskID } = await seedEstablishedTask("ao0304")

        const log = createDecisionLog(taskID)
        const d1 = log.append({
          phase: "requirements",
          key: "runtime",
          value: "bun",
          reason: "Fast TypeScript runtime",
          occurrenceKey: "call-1",
        })
        const d1Replay = log.append({
          phase: "requirements",
          key: "runtime",
          value: "bun",
          reason: "Fast TypeScript runtime",
          occurrenceKey: "call-1",
        })
        expect(d1Replay.id).toBe(d1.id)
        expect(() =>
          log.append({
            phase: "requirements",
            key: "runtime",
            value: "node",
            reason: "Conflicting replay",
            occurrenceKey: "call-1",
          }),
        ).toThrow("conflict")

        const factory = createRequirementsOutputToolFactory({ taskID })
        const owner = createRuntimeToolOwner({
          leaves: bindRuntimeToolFactories({
            kind: "stage",
            toolIDs: DispatchAdapterContractRegistry.privateStageToolIDs("requirements"),
            factoryInput: toolID => ({ taskID, toolID }),
            materialize: async toolID => factory.materializeExact(toolID)!,
          }),
        })
        const stage = DispatchAdapterContractRegistry.stageDiagnostics("requirements", owner)
        expect(stage.tools).toEqual([
          { tool_id: "register_requirement", permission_bearing: false, binding: "bound" },
          { tool_id: "register_decision", permission_bearing: true, binding: "bound" },
          { tool_id: "finalize_requirements", permission_bearing: false, binding: "bound" },
        ])
        const registerReq = (await owner.exact("register_requirement"))!
        const registerDec = (await owner.exact("register_decision"))!
        const finalizeReq = (await owner.exact("finalize_requirements"))!

        expect(
          await invoke(
            registerReq,
            {
              id: "REQ-1",
              type: "explicit",
              description: "Serve HTTP API",
              acceptance: "GET /health returns HTTP 200",
              non_goals: "WebSocket support",
            },
            { toolCallId: "tc-req-1", messages: [] },
          ),
        ).toContain("OK:")
        expect(
          await invoke(
            registerDec,
            { key: "db", value: "sqlite", reason: "Embedded storage" },
            { toolCallId: "tc-dec-1", messages: [] },
          ),
        ).toContain("OK:")
        expect(
          await invoke(
            registerDec,
            { key: "db", value: "sqlite", reason: "Embedded storage" },
            { toolCallId: "tc-dec-1", messages: [] },
          ),
        ).toContain("OK:")
        expect(factory.getCollector().decisions).toHaveLength(1)

        expect(
          await invoke(
            finalizeReq,
            {
              status: "complete",
              request_sha256: "a".repeat(64),
              requirement_ids: ["REQ-1"],
              source_artifact_locators: [],
              unresolved: [],
            },
            { toolCallId: "tc-fin-1", messages: [] },
          ),
        ).toContain("OK:")

        const postReq = await invoke(
          registerReq,
          {
            id: "REQ-2",
            type: "implicit",
            description: "Late requirement",
            acceptance: "GET /version returns the server version",
            non_goals: "Version history",
          },
          { toolCallId: "tc-req-2", messages: [] },
        )
        expect(postReq).toContain("Error:")
        const postDec = await invoke(
          registerDec,
          { key: "late", value: "nope", reason: "After finalize" },
          { toolCallId: "tc-dec-2", messages: [] },
        )
        expect(postDec).toContain("Error:")
        expect(factory.getCollector().requirements).toHaveLength(1)
        expect(factory.getCollector().decisions).toHaveLength(1)
      },
    })
  }, 30_000)

  test("AO-05, AO-06, AO-09, AO-10, AO-11, AO-12: shared bounds, unique option values, unique req IDs, derived acceptance spec, diff comparePath, and pixel bounds", async () => {
    // AO-05: research bundle evidence_notes limits enforced at insertion while allowing in-place overwrite
    const research = createResearchOutputTools()
    const addEvidence = research.materializeExact("update_research_evidence")!
    const updateNote = research.materializeExact("update_research_evidence_note")!
    for (let i = 0; i < RESEARCH_BUNDLE_LIMITS.evidenceNotes + 1; i++) {
      await invoke(
        addEvidence,
        {
          id: `EV-${i + 1}`,
          kind: "code",
          pointer: `src/file-${i + 1}.ts`,
          title: `Source ${i + 1}`,
          retrieved_at: "2026-12-27T00:00:00Z",
          reliability: "primary",
          excerpt: "verified line",
        },
        { toolCallId: `add-ev-${i}`, messages: [] },
      )
    }
    for (let i = 0; i < RESEARCH_BUNDLE_LIMITS.evidenceNotes; i++) {
      const res = await invoke(
        updateNote,
        { evidence_id: `EV-${i + 1}`, observations: [`Observation ${i + 1}`], artifact_refs: [] },
        { toolCallId: `note-${i}`, messages: [] },
      )
      expect(res).toContain("OK:")
    }
    const overwriteNote = await invoke(
      updateNote,
      { evidence_id: "EV-1", observations: ["Updated observation 1"], artifact_refs: [] },
      { toolCallId: "note-overwrite", messages: [] },
    )
    expect(overwriteNote).toContain("OK:")
    const overflowNote = await invoke(
      updateNote,
      {
        evidence_id: `EV-${RESEARCH_BUNDLE_LIMITS.evidenceNotes + 1}`,
        observations: ["Overflow observation"],
        artifact_refs: [],
      },
      { toolCallId: "note-overflow", messages: [] },
    )
    expect(overflowNote).toContain("Error:")
    expect(
      ResearchBundleInputSchema.safeParse({
        full_markdown_sections: [{ title: "Overview", evidence_ids: [], points: ["Point"] }],
        evidence_notes: Array.from({ length: RESEARCH_BUNDLE_LIMITS.evidenceNotes + 1 }, (_, i) => ({
          evidence_id: `EV-${i + 1}`,
          observations: ["obs"],
          artifact_refs: [],
        })),
        citation_map: [],
      }).success,
    ).toBe(false)

    // AO-06: both question schemas identify the second occurrence of the duplicate value.
    const fast = { value: "fast", label: "Fast", description: "Option 1" }
    const faster = { value: "faster", label: "Faster", description: "Option 2" }
    const question = { header: "Speed", question: "Which mode?", multiple: false, custom: false }
    for (const [schema, fields] of [
      [Question.AskInfo, question],
      [IntentClarificationInputSchema, { ...question, why_needed: "Choose preset", priority: "blocker" }],
    ] as const) {
      expect(schema.parse({ ...fields, options: [fast, faster] }).options.map(option => option.value)).toEqual([
        "fast",
        "faster",
      ])
      const duplicate = schema.safeParse({ ...fields, options: [fast, { ...faster, value: "fast" }] })
      expect(duplicate.error?.issues).toEqual([
        { code: "custom", path: ["options", 1, "value"], message: 'Duplicate option value "fast" is not allowed.' },
      ])
    }

    // AO-09: change only the second requirement identity in an otherwise valid set and artifact.
    const first = {
      id: "REQ-1",
      type: "explicit",
      description: "List projects",
      acceptance: "Return the project names",
      non_goals: "Creating projects",
      evidence_refs: [],
    }
    const second = {
      ...first,
      id: "REQ-2",
      type: "implicit",
      description: "Sort projects",
      acceptance: "Order names alphabetically",
    }
    const requirementSet = { requirements: [first, second], decisions: [] }
    const declaration = {
      status: "complete",
      request_sha256: "a".repeat(64),
      requirement_ids: ["REQ-1", "REQ-2"],
      source_artifact_locators: [],
      unresolved: [],
    }
    const artifact = {
      ...requirementSet,
      schema_version: 2,
      producer: { session_id: Identifier.ascending("session"), final_message_id: Identifier.ascending("message") },
      observed_artifact_locators: [],
      source_artifact_locators: [],
      coverage_receipt: { ...declaration, issues: [], declaration },
    }
    for (const [schema, payload] of [
      [RequirementSetSchema, requirementSet],
      [RequirementSetArtifactPayloadSchema, artifact],
    ] as const) {
      expect(schema.parse(payload).requirements.map(row => row.id)).toEqual(["REQ-1", "REQ-2"])
      const duplicate = schema.safeParse({ ...payload, requirements: [first, { ...second, id: first.id }] })
      expect(duplicate.error?.issues).toEqual([
        { code: "custom", path: ["requirements", 1, "id"], message: "RequirementSet contains duplicate identity REQ-1" },
      ])
    }

    // AO-10: Architect register_acceptance_spec inherits trimmed non-empty validation from AcceptanceSpecSchema
    await using project = await memoryProject("ao10")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const architect = createArchitectOutputTools({ workDir: project.path })
        const manageGoal = architect.materializeExact("manage_goal")!
        const schema = manageGoal.inputSchema as z.ZodTypeAny
        expect(
          schema.safeParse({
            action: "register_goal",
            id: "goal-1",
            title: "Goal 1",
            description: "Build API",
            requirement_ids: ["REQ-1"],
            acceptance_specs: [
              {
                id: "ACC-1",
                requirement_id: "REQ-1",
                title: "   ",
                description: "desc",
                source: "requirement",
                scorers: [],
              },
            ],
          }).success,
        ).toBe(false)
      },
    })

    // AO-11: VisionInspectParamsSchema requires comparePath for diff
    expect(VisionInspectParamsSchema.safeParse({ action: "diff", filePath: "/tmp/a.png" }).success).toBe(false)
    expect(
      VisionInspectParamsSchema.safeParse({ action: "diff", filePath: "/tmp/a.png", comparePath: "/tmp/b.png" })
        .success,
    ).toBe(true)

    // AO-12: FrontendComparisonManifest enforces bounded pixel/SSIM ranges
    const baseManifest = {
      viewportID: "desktop",
      referencePath: "ref.png",
      candidatePath: "cand.png",
      diffPath: "diff.png",
      width: 100,
      height: 100,
      totalPixels: 10_000,
      mismatchedPixels: 10_001,
      pixelDiffPercent: 5,
      ssimScore: 0.9,
      passed: false,
    }
    expect(FrontendComparisonManifest.safeParse(baseManifest).success).toBe(false)
    expect(
      FrontendComparisonManifest.safeParse({ ...baseManifest, mismatchedPixels: 100, pixelDiffPercent: 101 }).success,
    ).toBe(false)
    expect(
      FrontendComparisonManifest.safeParse({ ...baseManifest, mismatchedPixels: 100, ssimScore: 1.5 }).success,
    ).toBe(false)
  }, 30_000)

  test("AO-07: mapDomBoxToImage applies explicit viewport/DPR scaling even when unscaled coords fit inside image and rejects offscreen boxes", () => {
    const scaled = mapDomBoxToImage({
      bbox: { x: 100, y: 50, width: 200, height: 100 },
      viewport: { width: 1280, height: 720, device_scale_factor: 2 },
      imageWidth: 2560,
      imageHeight: 1440,
    })
    expect("error" in scaled).toBe(false)
    if (!("error" in scaled)) {
      expect(scaled.box).toEqual({ x: 200, y: 100, width: 400, height: 200 })
      expect(scaled.mode).toBe("viewport-scaled")
    }

    const offscreen = mapDomBoxToImage({
      bbox: { x: 2000, y: 2000, width: 100, height: 100 },
      viewport: { width: 1280, height: 720, device_scale_factor: 1 },
      imageWidth: 1280,
      imageHeight: 720,
    })
    expect("error" in offscreen).toBe(true)
  })
})

describe("Round 12 Phase 2 — Slice AP remediation contracts", () => {
  test("AP-01: concurrent cross-project Workspace.create with the same workspace ID allows exactly one winner and preserves ownership after recovery", async () => {
    await using projectA = await memoryProject("ap01-a")
    await using projectB = await memoryProject("ap01-b")
    await freezeMetadata(projectA.path)
    await freezeMetadata(projectB.path)
    const sharedID = Identifier.ascending("workspace")

    const [resA, resB] = await Promise.allSettled([
      Instance.provide({
        directory: projectA.path,
        fn: () => Workspace.create({ id: sharedID, projectID: Instance.project.id }),
      }),
      Instance.provide({
        directory: projectB.path,
        fn: () => Workspace.create({ id: sharedID, projectID: Instance.project.id }),
      }),
    ])

    const fulfilled = [resA, resB].filter((r) => r.status === "fulfilled")
    const rejected = [resA, resB].filter((r) => r.status === "rejected")
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(WorkspaceLifecycleIdentityConflictError)

    const winner = (fulfilled[0] as PromiseFulfilledResult<Workspace.Info>).value
    const winnerDir = resA.status === "fulfilled" ? projectA.path : projectB.path
    const loserDir = resA.status === "fulfilled" ? projectB.path : projectA.path

    await Instance.provide({ directory: loserDir, fn: () => Workspace.recoverOpenLifecycles() })
    await Instance.provide({ directory: winnerDir, fn: () => Workspace.recoverOpenLifecycles() })

    const row = Database.use((db) => db.select().from(WorkspaceTable).where(eq(WorkspaceTable.id, sharedID)).get())
    expect(row?.project_id).toBe(winner.projectID)
  }, 120_000)

  test("AP-02 & AP-09: throwing transient Bus filter does not roll back Session.create, healthy siblings receive events, and GlobalBus observes session.created before session.updated", async () => {
    await using project = await memoryProject("ap0209")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const localEvents: string[] = []
        const unsubBad = Bus.subscribeAll(
          () => {
            localEvents.push("bad")
          },
          {
            matches: (type) => {
              throw new Error(`bad transient filter for ${type}`)
            },
          },
        )
        const unsubGood = Bus.subscribeAll((ev) => {
          if (ev.type === "session.created" || ev.type === "session.updated") {
            localEvents.push(ev.type)
          }
        })
        const globalEvents: string[] = []
        const onGlobal = (ev: { payload: { type: string; properties?: { info?: { id?: string } } } }) => {
          if (ev.payload.type === "session.created" || ev.payload.type === "session.updated") {
            globalEvents.push(ev.payload.type)
          }
        }
        GlobalBus.on("event", onGlobal)

        try {
          const created = await Session.create({ kind: "root", title: "AP filter ok" })
          expect(created.title).toBe("AP filter ok")

          const deadline = Date.now() + 3_000
          while (globalEvents.length < 2 && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 15))
          }
          expect(localEvents.slice(0, 2)).toEqual(["session.created", "session.updated"])
          expect(globalEvents.slice(0, 2)).toEqual(["session.created", "session.updated"])
        } finally {
          GlobalBus.off("event", onGlobal)
          unsubBad()
          unsubGood()
        }
      },
    })
  }, 30_000)

  test("AP-03 & AP-04: ExtensionHost serializes concurrent unregister/dispose and revokes retired ExtensionContext handles", async () => {
    const host = ExtensionHost.create({ profile: "studio-full" })
    let capturedCtx!: Parameters<Parameters<typeof host.register>[0]["register"]>[0]
    let releaseDisposer!: () => void
    const disposerGate = new Promise<void>((resolve) => {
      releaseDisposer = resolve
    })

    await host.register({
      id: "ext-retire",
      kind: "tool-group",
      register(ctx) {
        capturedCtx = ctx
        ctx.onDispose(async () => {
          await disposerGate
          throw new Error("disposer failed")
        })
      },
    })

    const unregisterA = host.unregister("ext-retire")
    const unregisterB = host.unregister("ext-retire")

    let retiredCode: string | undefined
    try {
      capturedCtx.registerService("late", {})
    } catch (error) {
      expect(error).toBeInstanceOf(ExtensionHostError)
      retiredCode = (error as ExtensionHostError).code
    }
    expect(retiredCode).toBe("EXTENSION_RETIRED")
    expect(() => capturedCtx.onDispose(() => {})).toThrow("retired")

    const disposeAll = host.dispose()
    releaseDisposer()
    const [rA, rB, rDispose] = await Promise.allSettled([unregisterA, unregisterB, disposeAll])
    expect(rA.status).toBe("rejected")
    expect(rB.status).toBe("rejected")
    expect(rDispose.status).toBe("rejected")
  })

  test("AP-05: AttachmentStore staged repair accepts case-equivalent MIME types consistently with deduplication", async () => {
    await using project = await memoryProject("ap05")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const bytes = Buffer.from("hello round12 mime")
        const first = await AttachmentStore.write(projectID, bytes, "text/plain", "note.txt")
        const { name } = AttachmentStore.nameFromUrl(first.url)!
        const target = AttachmentStore.resolveAbsolute(projectID, name)!
        await fs.rm(target)
        const repaired = await AttachmentStore.write(projectID, bytes, "TEXT/PLAIN", "note-upper.txt")
        expect(repaired.url).toBe(first.url)
        const verified = await AttachmentStore.readVerifiedReference({ projectID, url: repaired.url })
        expect(verified.bytes.toString("utf8")).toBe("hello round12 mime")
      },
    })
  }, 30_000)

  test("AP-06, AP-07, AP-10: withLLMActivity honors explicit totalMs with transport:{}, aborts stuck promises cleanly, and parses Retry-After strictly", async () => {
    expect(parseRetryAfterMs({ "retry-after": "0x20" })).toBeUndefined()
    expect(parseRetryAfterMs({ "retry-after": "1e7" })).toBeUndefined()
    expect(parseRetryAfterMs({ "retry-after": "5" })).toBe(5_000)

    const events: string[] = []
    const started = Date.now()
    const err = await withLLMActivity(
      { sessionID: Identifier.ascending("session"), provider: "test", model: "stuck", transport: {} },
      { ...DefaultLLMActivityPolicy, totalMs: 80, firstByteMs: 50, idleMs: 50, maxRetries: { default: 0 }, backoffMs: () => 0 },
      new AbortController().signal,
      () => new Promise<string>(() => {}),
      (ev) => events.push(ev.type),
    ).catch((e: unknown) => e)
    const elapsed = Date.now() - started
    expect(err).toBeInstanceOf(LLMActivityError)
    expect(elapsed).toBeLessThan(1_000)
    expect(events).toEqual(["started", "terminal"])
  })

  test("runtime memory publishes the exact paired heap sample with process and registered provider data", async () => {
    const heap = { heapUsed: 5_891_803, heapTotal: 6_784_155 }
    const unregister = ServeRuntimeMemoryMetrics.register({ id: "heap-probe", snapshot: () => ({ active: 3 }) })
    const events: unknown[] = []
    const timer = ServeRuntimeMemoryMetrics.start({
      intervalMs: 1_000,
      sampleHeap: () => heap,
      logger: {
        info(message, snapshot) { events.push({ message, snapshot }) },
        warn(message, error) { events.push({ message, error }) },
      },
    })
    try {
      await timer.stop()
      expect(events).toMatchObject([{
        message: "runtime.memory.metrics",
        snapshot: {
          pid: process.pid,
          process: { ...heap, rss: expect.any(Number), external: expect.any(Number), arrayBuffers: expect.any(Number) },
          providers: { "heap-probe": { active: 3 } },
        },
      }])
    } finally {
      unregister()
    }
  })

  test("the server samples one JavaScriptCore heap pair across allocation and garbage collection", async () => {
    using native = spyOn(jsc, "heapStats")
    const retained: { index: number }[][] = []
    for (let step = 0; step < 6; step++) {
      retained.push(Array.from({ length: 16_384 }, (_, index) => ({ index })))
      if (step % 2) Bun.gc(true)
      const snapshot = await ServeRuntimeMemoryMetrics.collect({ sampleHeap: Server.sampleHeap })
      expect(native.mock.results).toHaveLength(step + 1)
      const observation = native.mock.results[step]
      if (observation?.type !== "return") throw new Error("Expected the native heap observation")
      const { heapSize, heapCapacity } = observation.value
      expect(heapSize).toBeGreaterThan(0)
      expect(heapCapacity).toBeGreaterThanOrEqual(heapSize)
      expect(snapshot.process).toMatchObject({ heapUsed: heapSize, heapTotal: heapCapacity })
    }
    expect(retained[5]?.at(-1)?.index).toBe(16_383)
  })

  test("invalid or unavailable heap samples have explicit status alongside usable process metrics", async () => {
    const samples: [ServeRuntimeMemoryMetrics.HeapSampler, string][] = [
      [() => ({ heapUsed: 5_891_803, heapTotal: 4_883_456 }), "invalid"],
      [() => ({ heapUsed: -1, heapTotal: 10 }), "invalid"],
      [() => ({ heapUsed: 1, heapTotal: NaN }), "invalid"],
      [() => undefined, "unavailable"],
      [() => { throw new Error("heap unavailable") }, "unavailable"],
    ]
    for (const [sampleHeap, heapError] of samples) {
      const snapshot = await ServeRuntimeMemoryMetrics.collect({ sampleHeap })
      expect(snapshot.process).toMatchObject({ heapUsed: null, heapTotal: null, heapError, rss: expect.any(Number) })
    }
  })

  test("AP-08, AP-11, AP-12: ServeRuntimeMemoryMetrics validates integer timer bounds, preserves per-registration unbind identity, and handles __proto__ provider IDs", async () => {
    expect(() =>
      ServeRuntimeMemoryMetrics.intervalMsFromEnv({ OPENCORVUS_RUNTIME_MEMORY_METRICS_INTERVAL_MS: "0.5" }),
    ).toThrow(RangeError)
    expect(() =>
      ServeRuntimeMemoryMetrics.intervalMsFromEnv({ OPENCORVUS_RUNTIME_MEMORY_METRICS_INTERVAL_MS: "2592000000" }),
    ).toThrow(RangeError)
    expect(ServeRuntimeMemoryMetrics.intervalMsFromEnv({ OPENCORVUS_RUNTIME_MEMORY_METRICS_INTERVAL_MS: "0" })).toBeUndefined()
    expect(ServeRuntimeMemoryMetrics.intervalMsFromEnv({ OPENCORVUS_RUNTIME_MEMORY_METRICS_INTERVAL_MS: "1000" })).toBe(1000)

    const sharedSnapshot = () => ({ count: 1 })
    const unregFirst = ServeRuntimeMemoryMetrics.register({ id: "r12-dup", snapshot: sharedSnapshot })
    const unregSecond = ServeRuntimeMemoryMetrics.register({ id: "r12-dup", snapshot: sharedSnapshot })
    const unregProto = ServeRuntimeMemoryMetrics.register({ id: "__proto__", snapshot: () => ({ safe: true }) })
    try {
      unregFirst()
      const snap = await ServeRuntimeMemoryMetrics.providerSnapshots()
      expect(Object.prototype.hasOwnProperty.call(snap, "r12-dup")).toBe(true)
      expect(Object.prototype.hasOwnProperty.call(snap, "__proto__")).toBe(true)
      expect(snap["__proto__"]).toEqual({ safe: true })
    } finally {
      unregSecond()
      unregProto()
    }
  })
})

describe("Round 12 Phase 3 — Cross-package primitive contracts (AQ-06, AQ-09, AQ-10)", () => {
  test("AQ-06: durable publication canonicalization is independent of insertion order for canonically equivalent Unicode keys", async () => {
    const a = { "\u00e9": 1, "e\u0301": 2 }
    const b = { "e\u0301": 2, "\u00e9": 1 }
    expect(stablePublicationValue(a)).toBe(stablePublicationValue(b))

    await using root = await memoryDirectory()
    const store = new DurablePublicationStore(root.path)
    const first = await store.create({
      kind: "tree",
      occurrenceID: "occ-u",
      subject: "sub-1",
      payload: a,
      timeCreated: 1_700_000_000_000,
    })
    const replay = await store.create({
      kind: "tree",
      occurrenceID: "occ-u",
      subject: "sub-1",
      payload: b,
      timeCreated: 1_700_000_000_000,
    })
    expect(replay.intent.occurrenceID).toBe(first.intent.occurrenceID)
    const phase1 = await store.appendPhase("tree", {
      occurrenceID: "occ-u",
      sequence: 1,
      name: "staged",
      payload: a,
      timeCreated: 1_700_000_000_001,
    })
    const phase1Replay = await store.appendPhase("tree", {
      occurrenceID: "occ-u",
      sequence: 1,
      name: "staged",
      payload: b,
      timeCreated: 1_700_000_000_001,
    })
    expect(phase1Replay.phases).toHaveLength(phase1.phases.length)
  })

  test("AQ-09: AttachmentDownloadFilenameSchema rejects lone UTF-16 surrogates while preserving valid Unicode filenames", () => {
    const malformed = AttachmentDownloadFilenameSchema.safeParse("\ud800.txt")
    expect(malformed.error?.issues).toMatchObject([
      { code: "custom", path: [], message: "Attachment download filename must be well-formed Unicode" },
    ])
    const filename = "资料 +&?#%.🪶.txt"
    const url = attachmentDownloadUrl({ url: `/attachment/p/${"a".repeat(64)}.txt`, filename })
    expect(new URL(url, "http://localhost").searchParams.get("download")).toBe(filename)
  })

  test("AQ-10: execution-capsule canonicalPathOrder and plugin compareWorkspaceTreePaths share one UTF-16 code-unit contract", () => {
    expect(canonicalPathOrder).toBe(compareWorkspaceTreePaths)
    const unsorted = WorkspaceTreeSnapshotSchema.safeParse({
      protocol: "opencorvus/workspace-tree@1",
      files: [
        { path: "\ue000", bytes_base64: Buffer.from("a").toString("base64") },
        { path: "🪶", bytes_base64: Buffer.from("a").toString("base64") },
      ],
    })
    expect(unsorted.success).toBe(false)
    if (!unsorted.success) {
      expect(unsorted.error.issues[0]?.message).toContain("UTF-16 code-unit sorted")
    }
  })
})
