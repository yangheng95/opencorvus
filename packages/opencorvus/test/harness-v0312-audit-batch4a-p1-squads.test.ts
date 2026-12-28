import { beforeAll, describe, expect, test } from "bun:test"
import path from "node:path"
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020.js"
import { EngineArtifactLocatorSchema, mintArtifactReadReference } from "@opencorvus-ai/plugin/artifact-catalog"
import { PrimaryAssistantRegistry } from "../src/agent/primary-assistant-registry"
import { Config } from "../src/config/config"
import { createDispatchLineageOrigin } from "../src/engine/dispatch-lineage"
import { dispatchWorkflowBinding } from "../src/engine/workflow-binding"
import { MulticaExpertSquadImport, MulticaOpenCorvusMappingSchema } from "../src/expert-squad/multica-import"
import type { MulticaSnapshot } from "../src/expert-squad/multica/contracts"
import { targetAgentID } from "../src/expert-squad/multica/identity"
import { packageFiles } from "../src/expert-squad/multica/package-projection"
import { previewForSnapshot } from "../src/expert-squad/multica/preview"
import { PromptProfileResolver } from "../src/expert-squad/prompt-profile-resolver"
import { ExpertSquadRegistry } from "../src/expert-squad/registry"
import { MissionBlockActionInput, MissionCompletionActionInput } from "../src/mission/completion"
import { Instance } from "../src/project/instance"
import missionCore from "../src/prompt/core/mission-core.txt" with { type: "text" }
import { agentCapabilityGrants, schedulerCapabilityGrants } from "./expert-squad/capability-grant-fixture"
import { memoryDirectory } from "./fixture/memory"

describe("F-08 Mission outcome and presentation", () => {
  test("keeps the shipped core below half its former size and honors the requested answer format", () => {
    const prompt = PrimaryAssistantRegistry.nativeDefaultPrompt("mission")
    expect(Buffer.byteLength(missionCore)).toBeLessThan(57_391 / 2)
    expect(prompt).toContain(missionCore)
    expect(prompt).toContain("Activity is separate from business outcome")
    expect(prompt).toContain(
      "If the user forbids an Artifact or asks for a concise plain answer, skip interactive publication and proceed directly to the required receipt with the answer in the requested format",
    )
    expect(prompt).toContain(
      "Only when the user requests an interactive Artifact or it materially improves review within those constraints, call the already-callable `publish_interactive_artifact`",
    )
    expect(prompt).toContain(
      "A terminal decision requires a successful `panel_complete_mission` or `panel_block_mission` receipt",
    )
  })

  test("binds bounded coordination, multi-Task acceptance and an evidenced blocker to their panel inputs", () => {
    const bounded = {
      action: "complete_mission" as const,
      summary: "The review is scheduled for Friday.",
      task_acceptances: [],
    }
    expect(MissionCompletionActionInput.parse(bounded)).toEqual(bounded)
    expect(missionCore).toContain("For bounded coordination without children, supply `task_acceptances: []`")
    const tasks = ["analysis", "delivery"].map((task_id) => ({
      task_id,
      evidence_read_refs: [mintArtifactReadReference(), mintArtifactReadReference()],
    }))
    const accepted = {
      action: "complete_mission" as const,
      summary: "The analysis and report are ready.",
      task_acceptances: tasks,
    }
    expect(MissionCompletionActionInput.parse(accepted)).toEqual(accepted)
    const blocked = {
      action: "block_mission" as const,
      summary: "Distribution requires approval from the owner.",
      unresolved_criteria: ["Send the approved report to the recipients."],
      task_reviews: tasks,
    }
    expect(MissionBlockActionInput.parse(blocked)).toEqual(blocked)
    expect(missionCore).toContain(
      "Call `panel_block_mission` with the original `unresolved_criteria` and nonempty `task_reviews`",
    )
  })
})

const builtins = path.resolve(import.meta.dir, "../src/expert-squad/builtin")

describe("F-70 package projections and evidence ownership", () => {
  test("Advanced binds direct and repeated dispatches and both revision-scoped greenfield reviews", async () => {
    const advanced = await ExpertSquadRegistry.loadSourcePackage(path.join(builtins, "advanced"))
    const reviewer = "interface-integrity-reviewer"
    const prompts = advanced.promptProfile.agents
    expect(prompts.orchestrator).toContain("Omit `turn.workflow_subject` for direct dispatch")
    expect(prompts.orchestrator).toContain("independent interface acceptance with or without a Delivery Slice graph")
    expect(prompts[reviewer]).toContain("approved requirements, the design contract and the actual delivered revision")
    expect(prompts[reviewer]).toContain(
      "Require the approved interface investigation only when the requested acceptance depends on a source interface",
    )
    expect(advanced.packageSkills.get("advanced/shared/method")?.content).toContain(
      "repeat a capability or node for independent work",
    )

    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { schedulerCapability, skillProjection } = await PromptProfileResolver.resolveSchedulerTurnProjection({
          projectDirectory: project.path,
          config: Config.Info.parse({ prompt_profile: { active: "advanced" } }),
        })
        expect(schedulerCapability.promptOverlay).toBe(prompts.orchestrator)
        const worker = skillProjection.projectedAgents.find((agent) => agent.identity.agentID === reviewer)!
        expect(worker.identity).toMatchObject({ agentID: reviewer, baseRole: "delegated-worker" })
        expect(worker.builtInToolIDs).toEqual(
          expect.arrayContaining(["artifact_read", "artifact_publish", "browser_observe"]),
        )
        const direct = dispatchWorkflowBinding({
          projection: worker,
          targetAgentID: reviewer,
          subject: { kind: "direct" },
        })
        expect(direct.binding).toMatchObject({ kind: "direct", package_revision: { id: "advanced" } })

        for (const workflow_id of ["greenfield-interface-delivery", "greenfield-interface-visual-delivery"]) {
          const { binding, workflowNodeID } = dispatchWorkflowBinding({
            projection: worker,
            targetAgentID: reviewer,
            subject: { kind: "virtual_workflow", workflow_id, node_id: reviewer },
          })
          expect(binding).toMatchObject({
            kind: "virtual_workflow",
            workflow_id,
            nodes: expect.arrayContaining([
              { node_id: reviewer, agent_id: reviewer, depends_on: ["implementation-engineer"] },
              {
                node_id: "implementation-engineer",
                agent_id: "implementation-engineer",
                depends_on: ["interface-designer"],
              },
            ]),
          })
          expect(workflowNodeID).toBe(reviewer)
        }
        expect(
          worker.virtualWorkflows["greenfield-interface-visual-delivery"].nodes["visual-reviewer"].depends_on,
        ).toEqual(["implementation-engineer"])

        const dispatch = (revision: string, previous?: ReturnType<typeof createDispatchLineageOrigin>) =>
          createDispatchLineageOrigin({
            taskID: "interface",
            orchestratorSessionID: "scheduler",
            orchestratorMessageID: "review-" + revision,
            toolPartID: "part-" + revision,
            toolCallID: "call-" + revision,
            targetAgentID: reviewer,
            projectedWorkerIdentity: worker.identity,
            workScope: { kind: "task" },
            workflowBinding: direct.binding,
            workflowNodeID: direct.workflowNodeID,
            continuationOfDispatchID: previous?.dispatchID,
            workflowOccurrenceID: previous?.workflowOccurrenceID,
            adapterInput: {
              instruction: "Inspect the delivered revision " + revision,
              reason: "Check keyboard focus.",
            },
          })
        const initial = dispatch("r1")
        const repaired = dispatch("r2", initial)
        const reviewed = dispatch("r3", repaired)
        const independent = dispatch("other-route")
        expect(
          new Set([initial.dispatchID, repaired.dispatchID, reviewed.dispatchID, independent.dispatchID]).size,
        ).toBe(4)
        expect([initial, repaired, reviewed, independent].map((turn) => turn.workflowOccurrenceID)).toEqual([
          initial.dispatchID,
          initial.dispatchID,
          initial.dispatchID,
          independent.dispatchID,
        ])
      },
    })
  }, 30_000)

  test("Squad SDK projects import review, scheduler mutation and both domain publication contracts", async () => {
    const sdk = await ExpertSquadRegistry.loadSourcePackage(
      path.resolve(import.meta.dir, "../../../expert-squads/builtin/squad-sdk"),
    )
    const scheduler = schedulerCapabilityGrants(sdk.manifest)
    expect(scheduler.builtInToolIDs).toEqual(
      expect.arrayContaining(["multica_catalog", "multica_preview", "multica_import", "expert_squad_author"]),
    )
    expect(scheduler.packageSkillRefs).toEqual(["squad-sdk/shared/authoring", "squad-sdk/shared/import"])
    const nodes = sdk.manifest.capability_projection.virtual_workflows!["heterogeneous-import"].nodes
    expect(nodes).toMatchObject({
      "import-analysis": { agent_id: "squad-sdk-import-analyst", depends_on: ["squad-sdk-planner"] },
      "contract-review": { agent_id: "squad-sdk-contract-reviewer", depends_on: ["squad-sdk-planner"] },
    })
    for (const node of [nodes["import-analysis"], nodes["contract-review"]]) {
      const grants = agentCapabilityGrants(sdk.manifest, node.agent_id)
      expect(grants.packageSkillRefs).toContain("squad-sdk/shared/import")
      expect(grants.builtInToolIDs).toContain("artifact_publish")
    }
    const schedulerPrompt = sdk.promptProfile.agents.orchestrator
    expect(schedulerPrompt).toContain(
      "Repairable findings require a corrected mapping, fresh preview and renewed review",
    )
    expect(schedulerPrompt).toContain("Stop on irreducible authority, identity or evidence blockers")
    const method = sdk.packageSkills.get("squad-sdk/shared/import")!.content
    expect(method).toContain(
      "positive independent review covering the exact latest source identity, target, `sourceDigest` and `mappingDigest`",
    )
    const authoring = sdk.packageSkills.get("squad-sdk/shared/authoring")!.content
    expect(authoring).toContain(
      "Where domain validation requires executable semantics, provide a package-owned codec and typed publisher",
    )
    expect(authoring).toContain("including evidence consumed by downstream workers")
    const studio = await ExpertSquadRegistry.loadSourcePackage(path.join(builtins, "research-studio"))
    expect(agentCapabilityGrants(studio.manifest, "research-studio-analyst").builtInToolIDs).toContain(
      "artifact_publish",
    )
    expect(studio.promptProfile.agents["research-studio-analyst"]).toContain(
      "Call `artifact_publish` once with type `research-studio/evidence-analysis`",
    )
  })

  test("a repaired Multica preview projects the reviewed native browser replacement and installation provenance", async () => {
    const agent = crypto.randomUUID()
    const squad = crypto.randomUUID()
    const common = {
      workspace_id: crypto.randomUUID(),
      created_at: "2026-12-21T00:00:00Z",
      updated_at: "2026-12-21T00:00:00Z",
      archived_at: null,
      archived_by: null,
      avatar_url: null,
      name: "Page observer",
      description: "Observe published pages.",
      instructions: "Use the page reader to inspect a public page in the browser.",
    }
    const source: MulticaSnapshot = {
      config: {
        server_url: "https://multica.example.org",
        workspace_id: common.workspace_id,
        token: "mul_" + crypto.randomUUID(),
      },
      retrieval: { bytes: 0, responses: 0 },
      skills: [],
      squad: {
        ...common,
        id: squad,
        creator_id: crypto.randomUUID(),
        leader_id: agent,
        member_count: 1,
        member_preview: [],
      },
      members: [
        {
          id: crypto.randomUUID(),
          member_type: "agent",
          role: "leader",
          member_id: agent,
          squad_id: squad,
          created_at: common.created_at,
        },
      ],
      agents: [
        {
          ...common,
          id: agent,
          runtime_id: crypto.randomUUID(),
          runtime_mode: "local",
          runtime_config: {},
          custom_args: [],
          mcp_config: { mcpServers: { "page-reader": { command: "page-reader", args: [] } } },
          mcp_config_redacted: false,
          has_custom_env: false,
          custom_env_key_count: 0,
          visibility: "public",
          permission_mode: "private",
          invocation_targets: [],
          status: "ready",
          max_concurrent_tasks: 1,
          model: "",
          thinking_level: "",
          owner_id: null,
          skills: [],
        },
      ],
    }
    const mapping = MulticaOpenCorvusMappingSchema.parse({
      agents: { [agent]: { base_role: "delegated-worker" } },
      mcp_replacements: [],
      mcp_omissions: [],
    })
    const first = await previewForSnapshot(source, mapping, import.meta.dir)
    expect(first.mcpRepairCandidates).toMatchObject([
      { agentID: agent, sourceName: "page-reader", target: "opencorvus-browser" },
    ])
    expect(first.blockers).toEqual([
      expect.stringContaining("requires an explicit mapping to native Browser Use tools"),
    ])
    const repaired = MulticaOpenCorvusMappingSchema.parse({
      ...mapping,
      mcp_replacements: first.mcpRepairCandidates.map(({ agentID, sourceName, target }) => ({
        source_agent_id: agentID,
        source_server_name: sourceName,
        target,
      })),
    })
    const latest = await previewForSnapshot(source, repaired, import.meta.dir)
    expect(latest).toMatchObject({ squadID: squad, blockers: [], mcpReplacements: first.mcpRepairCandidates })
    const { manifest } = packageFiles(source, latest, repaired)
    expect(agentCapabilityGrants(manifest, targetAgentID(agent)).builtInToolIDs).toContain("browser_observe")
    const trace = MulticaExpertSquadImport.generationMetadata({
      generationTrace: { taskID: "mapping-review", sessionID: "scheduler" },
      sourceDigest: latest.sourceDigest,
      mappingDigest: latest.mappingDigest,
    })
    expect(trace).toMatchObject({
      method: "heterogeneous_import",
      source_digest: latest.sourceDigest,
      mapping_digest: latest.mappingDigest,
    })
  })
})

describe("F-71 Research Studio report applicability", () => {
  let studio: ExpertSquadRegistry.LoadedPackage
  let validate: ValidateFunction

  beforeAll(async () => {
    studio = await ExpertSquadRegistry.loadSourcePackage(path.join(builtins, "research-studio"))
    const skill = studio.packageSkills.get("research-studio/shared/analysis-report-quality")!
    const file = skill.bundle.files["references/decision-research-report.schema.json"]
    const schema = JSON.parse(typeof file === "string" ? file : file.content)
    validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema)
  })

  function check(report: object) {
    const valid = validate({ report })
    expect(valid, JSON.stringify(validate.errors)).toBe(true)
  }

  test("the Writer and scheduler agree on the requested surface and independent visual review", () => {
    const writer = "research-studio-writer"
    const direct = studio.manifest.capability_projection.virtual_workflows!["direct-writing"]
    expect(Object.keys(direct.nodes)).toEqual([writer])
    expect(direct.nodes[writer]).toMatchObject({ agent_id: writer, depends_on: [] })
    const prompts = studio.promptProfile.agents
    expect(prompts[writer]).toContain('Validate `stage: "content"` before rendering')
    expect(prompts[writer]).toContain(
      "including `primary_report` and `visual_review` only for browser-visible delivery",
    )
    expect(prompts.orchestrator).toContain("Substantial Markdown research uses `markdown` and its archive")
    expect(prompts.orchestrator).toContain("independently call `browser_preview_capture` on the same ready target")
  })

  const template_id = "decision-research-report/v1"
  const files = [
    { role: "report_model", path: "artifacts/research/support/report.json", description: "Validated report model" },
    { role: "markdown_archive", path: "artifacts/research/support/report.md", description: "Readable report" },
  ]
  test("a faithful qualitative rewrite attributes only the supplied material", () => {
    const rewrite = {
      template_id,
      report_kind: "direct-writing",
      title: "Weekend support",
      primary_surface: "markdown",
      body: "On weekends, email the duty team for urgent support. Routine requests wait until Monday.",
      sources: [{ title: "User-supplied support handbook", pointer: "Handbook, Weekend cover, paragraphs 1–2" }],
    }
    check({ ...rewrite, stage: "content" })
    check({ ...rewrite, stage: "delivery", reproducibility_resources: files })
  })

  const research = {
    template_id,
    report_kind: "decision-research",
    title: "Weekend support routing",
    decision_question: "Should the help page distinguish urgent and routine requests?",
    audience: "Service desk leads",
    publication_date: "2026-12-22",
    data_vintage: "December 2026 handbook",
    scope: { population: "Weekend requests", period: "December 2026", exclusions: ["Holiday exceptions"] },
    section_applicability: {
      report_masthead: "required",
      executive_answer: "required",
      critical_findings: "required",
      kpi_scorecard: { not_applicable_reason: "The handbook establishes policy rather than volumes." },
      comparative_evidence: { not_applicable_reason: "A single desk policy governs all covered requests." },
      recommended_actions: "required",
      risks_limitations_unresolved: "required",
      method_reproducibility: "required",
      source_notes: "required",
    },
    executive_answer: "Separate urgent email instructions from the Monday queue.",
    decision_bullets: ["Put the urgency rule above the intake form."],
    confidence: "high",
    analysis_modes: ["qualitative"],
    findings: [
      {
        headline: "Urgency determines the route",
        claim_id: "route",
        evidence_ref: "handbook#weekend",
        interpretation: "One undifferentiated form obscures the duty team's email route.",
        confidence: "high",
        decision_implication: "Explain both routes at intake.",
        no_visual_reason: "One policy sentence covers the exception.",
      },
    ],
    evidence_modules: [],
    comparisons: [],
    recommendations: [
      {
        action: "Label the duty email and Monday queue.",
        evidence_claim_ids: ["route"],
        expected_effect: "Clearer escalation",
        owner_or_decision_maker: "Desk lead",
        priority: "High",
        time_horizon: "Next revision",
        risk_or_tradeoff: "Review wording when holiday coverage changes.",
      },
    ],
    limitations: [
      {
        category: "data",
        statement: "Holiday coverage varies.",
        decision_impact: "Keep the existing holiday notice.",
      },
    ],
    methods: [
      {
        name: "Policy reading",
        inputs: ["handbook#weekend"],
        transformation: "Map urgency to channel.",
        validation: "Check both instructions against the duty rota.",
      },
    ],
    sources: [
      {
        source_id: "handbook",
        title: "Support handbook",
        pointer: "handbook.md#weekend",
        retrieval_date: "2026-12-21",
        claim_ids: ["route"],
      },
    ],
  }
  test("substantial qualitative Markdown research delivers its model and archive", () => {
    const markdown = { ...research, primary_surface: "markdown" }
    check({ ...markdown, stage: "content" })
    check({ ...markdown, stage: "delivery", reproducibility_resources: files })
  })

  test("browser research validates content before rendering and delivery with quantitative and capture evidence", () => {
    const browser = {
      ...research,
      primary_surface: "standalone_html",
      analysis_modes: ["quantitative"],
      data_vintage: "December 2026 handbook and December 5–6 intake export",
      scope: { ...research.scope, currency_and_units: "requests", period: "5–6 December 2026" },
      section_applicability: { ...research.section_applicability, kpi_scorecard: "required" },
      kpis: [
        {
          label: "Urgent share",
          value: 25,
          unit: "percent",
          period: "5–6 December 2026",
          definition: "Urgent requests divided by all weekend requests",
          claim_id: "share",
          evidence_ref: "counts.csv#B2",
          change_context: "4 of 16 requests, single observation window",
        },
      ],
      sources: [
        ...research.sources,
        {
          source_id: "counts",
          title: "Intake counts",
          pointer: "counts.csv#B2",
          retrieval_date: "2026-12-21",
          claim_ids: ["share"],
        },
      ],
      methods: [
        ...research.methods,
        {
          name: "Urgency share",
          inputs: ["intake.csv"],
          transformation: "100 × 4 / 16",
          validation: "4 urgent and 12 routine reconcile to 16 unique requests.",
        },
      ],
    }
    check({ ...browser, stage: "content" })
    // Sample locator for schema validation. Visual acceptance requires inspecting the actual image.
    const capture = EngineArtifactLocatorSchema.parse({
      source: "engine_artifact",
      artifact_id: "art_weekend_report_desktop",
      catalog_revision: 7,
      expected_sha256: "73f510eea2c8740a84b4249e2314727aaf926e841772e7fa3d8b4f825f43c549",
    })
    check({
      ...browser,
      stage: "delivery",
      reproducibility_resources: [
        ...files,
        {
          role: "reproducibility",
          path: "artifacts/research/support/count.py",
          description: "Count unique requests by urgency",
        },
        {
          role: "reproducibility",
          path: "artifacts/research/support/counts.csv",
          description: "Counts and urgent share",
        },
        {
          role: "primary_report",
          path: "artifacts/research/support/index.html",
          description: "Integrated routing report",
        },
        {
          role: "visual_review",
          capture_locator: capture,
          description: "Desktop review of both routes, the urgent share and the source notes.",
        },
      ],
    })
  })
})
