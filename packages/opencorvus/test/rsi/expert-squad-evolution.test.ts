import { evidenceProjection } from "../../src/rsi/evidence-projection"
import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { Message } from "../../src/session/message"
import { Identifier } from "../../src/id/id"
import { Database, sql } from "../../src/storage/db"
import { PromptProfileResolver } from "../../src/expert-squad/prompt-profile-resolver"
import { ExpertSquadRegistry } from "../../src/expert-squad/registry"
import { ExpertSquadConfigurationStore } from "../../src/expert-squad/configuration"
import { ExpertSquadPackageManager } from "../../src/expert-squad/manager"
import { EffectiveGenome } from "../../src/rsi/effective-genome"
import { GatewayRsiDaemon } from "../../src/rsi/gateway-daemon"
import { verifyGenomeExpertSquadRuntimeLoad } from "../../src/rsi/expert-squad-bridge"
import { RsiActivationTable, RsiFrictionEventTable, RsiOperationTable } from "../../src/rsi/rsi.sql"
import { GenomeRepository, createGitCommitPlumbing } from "../../src/rsi/genome-repo"
import { RsiOperationStore } from "../../src/rsi/operation-store"
import { prepareCandidate, type Proposal } from "../../src/rsi/generation-basis"
import { occurrenceID, settleOccurrence } from "../../src/rsi/occurrence"
import { RsiPublicationAuthority } from "../../src/rsi/publication-authority"
import type { RsiEvolveRequest } from "../../src/rsi/types"
import { RsiEvolutionEngine } from "../../src/rsi/evolution-engine"
import { evolutionPolicy } from "../../src/rsi/operator-policy"
import { resetMemoryDatabase } from "../fixture/memory"
import { rsiProject } from "./project"

function buildFullAttributeSquadFiles(input: {
  id?: string
  namespace?: string
  version?: string
  declarativeOnly?: boolean
  extraNote?: string
} = {}): Record<string, string> {
  const id = input.id ?? "release-ops-squad"
  const namespace = input.namespace ?? "evolved"
  const version = input.version ?? "2026.12.19.1"
  const declarativeOnly = input.declarativeOnly ?? false

  const sharedSkillRef = `capability:skill:package:${id}:${encodeURIComponent(`${id}/shared/release-checklist`)}`
  const auditorSkillRef = `capability:skill:package:${id}:${encodeURIComponent(`${id}/release-auditor/audit-notes`)}`
  const sharedToolRef = `capability:tool:package:${id}:${encodeURIComponent(`${id}/shared/publish-release-gate`)}`
  const sharedMcpToolRef = `capability:mcp_tool:package:${id}:${encodeURIComponent(`${id}/shared/release-tracker/tool/list_milestones`)}`
  const sharedMcpPromptRef = `capability:mcp_prompt:package:${id}:${encodeURIComponent(`${id}/shared/release-tracker/prompt/release_notes_template`)}`
  const sharedMcpResourceRef = `capability:mcp_resource:package:${id}:${encodeURIComponent(`${id}/shared/release-tracker/resource/gate_policy`)}`

  const sharedMemberRefs = [
    sharedSkillRef,
    ...(declarativeOnly ? [] : [sharedToolRef, sharedMcpToolRef, sharedMcpPromptRef, sharedMcpResourceRef]),
  ].sort()

  const manifest = {
    schema_version: 2,
    namespace,
    id,
    name: "Release Ops Expert Squad",
    label: "Release Ops",
    description:
      input.extraNote ??
      "Distilled from recurring daily release-readiness workflows to coordinate auditing, packaging, and final gate verification.",
    version,
    product_pillars: ["code", "work"],
    readme: "README.md",
    selector: {
      summary: "Use for multi-stage release readiness audits, changelog verification, and gated publication workflows.",
      selection_guidance:
        "Select when coordinating release checks across code verification, changelog validation, and structured sign-off reports.",
      instructions: "selector.md",
    },
    configuration: {
      fields: [
        {
          key: "strict_changelog_gate",
          label: "Strict changelog gate",
          description: "Require every release candidate to verify CHANGELOG.md headings before approval.",
          type: "boolean",
          required: false,
        },
        {
          key: "release_channel",
          label: "Release channel",
          description: "Target release channel tag (e.g. beta, stable).",
          type: "text",
          required: true,
          placeholder: "stable",
        },
        {
          key: "tracker_api_token",
          label: "Release tracker token",
          description: "Write-only credential used by release tracking integrations.",
          type: "secret",
          required: false,
        },
      ],
    },
    ...(declarativeOnly
      ? {}
      : {
          artifact_publishers: {
            [`${id}/gate-report`]: sharedToolRef,
          },
        }),
    capability_sets: {
      "release-shared-kit": {
        description: "Shared release readiness checklist skill and release gate verification capabilities.",
        member_refs: sharedMemberRefs,
      },
    },
    capability_projection: {
      scheduler: {
        base_role: "orchestrator",
        prompt: "agents/orchestrator/system.md",
        capability_refs: [
          "capability:capability_set:platform:tool-registry:orchestrator-base",
          "capability:capability_set:platform:tool-registry:scheduler-transport",
          sharedSkillRef,
          "capability:tool:platform:tool-registry:dispatch_agents",
          "capability:tool:platform:tool-registry:manage_task",
          "capability:tool:platform:tool-registry:read",
        ].sort(),
      },
      agents: {
        "release-auditor": {
          label: "Release Auditor",
          description: "Inspects diffs, test matrices, and version alignment across packages.",
          base_role: "explore",
          prompt: "agents/release-auditor/system.md",
          capability_refs: [
            `capability:capability_set:package:${id}:release-shared-kit`,
            "capability:capability_set:platform:tool-registry:explore-base",
            auditorSkillRef,
          ].sort(),
        },
        "release-packager": {
          label: "Release Packager",
          description: "Applies release preparation fixes, builds artifacts, and reconciles release notes.",
          base_role: "build",
          prompt: "agents/release-packager/system.md",
          capability_refs: [
            `capability:capability_set:package:${id}:release-shared-kit`,
            "capability:capability_set:platform:tool-registry:build-base",
          ].sort(),
        },
        "release-verifier": {
          label: "Release Verifier",
          description: "Independently audits claims, checklist evidence, and final sign-off criteria.",
          base_role: "fact-check",
          prompt: "agents/release-verifier/system.md",
          capability_refs: [
            `capability:capability_set:package:${id}:release-shared-kit`,
            "capability:capability_set:platform:tool-registry:fact-check-base",
          ].sort(),
        },
      },
      virtual_workflows: {
        "release-gate-pipeline": {
          label: "Release Gate Pipeline",
          description: "Audit workspace state, prepare release artifacts, and verify sign-off evidence.",
          strategy: "dag",
          guidance: "Run release-auditor first, hand findings to release-packager, then gate via release-verifier.",
          nodes: {
            audit: {
              agent_id: "release-auditor",
              description: "Audit repository diff, version alignment, and test coverage.",
              depends_on: [],
            },
            package: {
              agent_id: "release-packager",
              description: "Prepare build outputs and reconcile CHANGELOG entries.",
              depends_on: ["audit"],
              when: "audit found pending release packaging or changelog updates",
            },
            verify: {
              agent_id: "release-verifier",
              description: "Verify all release claims and publish final gate verdict.",
              depends_on: ["package"],
            },
          },
        },
        "hotfix-recheck-loop": {
          label: "Hotfix Recheck Loop",
          description: "Iterative verification loop for urgent release blockers.",
          strategy: "loop",
          nodes: {
            remediate: {
              agent_id: "release-packager",
              description: "Apply targeted hotfix remediation for the identified release blocker.",
              depends_on: [],
            },
            recheck: {
              agent_id: "release-verifier",
              description: "Re-verify the hotfix until all release checks pass.",
              depends_on: ["remediate"],
              repeat_until: "all release gate checks pass without regression",
            },
          },
        },
      },
    },
  }

  const files: Record<string, string> = {
    "expert-squad.jsonc": `${JSON.stringify(manifest, null, 2)}\n`,
    "README.md": `# Release Ops Expert Squad\n\nCoordinates recurring release-readiness checks distilled from daily repository operations.\n`,
    "selector.md": `Select Release Ops Expert Squad whenever preparing, auditing, or verifying a software release.\n`,
    "agents/orchestrator/system.md": `You coordinate the Release Ops squad. Sequence auditing, packaging, and independent verification clearly.\n`,
    "agents/release-auditor/system.md": `You are the Release Auditor. Inspect version consistency, diffs, and verification gaps objectively.\n`,
    "agents/release-packager/system.md": `You are the Release Packager. Prepare release builds and keep CHANGELOG entries faithful to verified facts.\n`,
    "agents/release-verifier/system.md": `You are the Release Verifier. Check every claim against concrete workspace evidence before signing off.\n`,
    "agents/release-auditor/skills/audit-notes/SKILL.md": [
      "---",
      "name: audit-notes",
      "description: Audit release notes and version tags for factual accuracy.",
      "required_tools:",
      "  - read",
      "---",
      "## Procedure",
      "Inspect package version declarations and verify each changelog item maps to a concrete change.",
    ].join("\n"),
    "skills/release-checklist/SKILL.md": [
      "---",
      "name: release-checklist",
      "description: Standard release readiness verification checklist distilled from daily workflows.",
      "required_tools:",
      "  - read",
      "---",
      "## Trigger Signature",
      "Release preparation, changelog audit, or version readiness sign-off.",
      "",
      "## Verification Check",
      "Confirm version alignment, passing checks, and clean release notes.",
    ].join("\n"),
    "skills/release-checklist/references/gate-criteria.md":
      "# Release Gate Criteria\n\n1. Version alignment\n2. Passing targeted checks\n3. Verified changelog\n",
  }

  if (!declarativeOnly) {
    files["lib/release-gate/schema.ts"] = [
      'import template from "../../assets/gate-template.json"',
      "export interface GatePayload {",
      "  releaseVersion: string",
      "  passed: boolean",
      "  notes: string",
      "}",
      "export function formatGateReport(input: GatePayload): string {",
      "  return JSON.stringify({",
      "    templateVersion: template.templateVersion,",
      "    requiredChecks: template.requiredChecks,",
      "    ...input,",
      "  })",
      "}",
    ].join("\n")
    files["assets/gate-template.json"] = JSON.stringify(
      { templateVersion: 1, requiredChecks: ["version_alignment", "tests", "changelog"] },
      null,
      2,
    )
    files["tools/publish-release-gate.ts"] = [
      'import { tool } from "@opencorvus-ai/plugin"',
      'import { formatGateReport } from "../lib/release-gate/schema"',
      "export default tool({",
      '  description: "Format and return a structured release-readiness gate report.",',
      "  args: {",
      "    releaseVersion: tool.schema.string().min(1),",
      "    passed: tool.schema.boolean(),",
      "    notes: tool.schema.string().min(1),",
      "  },",
      "  async execute(input) {",
      "    return formatGateReport(input)",
      "  },",
      "})",
    ].join("\n")
    files["mcp/release-tracker.jsonc"] = JSON.stringify(
      {
        type: "remote",
        transport: "streamable-http",
        url: "https://release-tracker.example.com/mcp",
        capabilities: {
          tools: ["list_milestones"],
          prompts: ["release_notes_template"],
          resources: ["gate_policy"],
        },
      },
      null,
      2,
    )
  }

  return files
}

function toGenomeEdits(squadID: string, files: Record<string, string>) {
  return Object.entries(files).map(([rel, content]) => ({
    path: `expert-squads/${squadID}/${rel}`,
    content,
  }))
}

async function activateGenomeTree(input: {
  scope: "project" | "global"
  projectID?: string
  title: string
  mutate: (tree: Map<string, string>) => void
}) {
  const ptr = await GenomeRepository.ensureInitialized(input)
  const draft = new Map(GenomeRepository.readTreeSync({ ...input, commitSha: ptr.activeCommit }))
  input.mutate(draft)
  const sha = createGitCommitPlumbing({
    repoDir: ptr.repoPath,
    tree: draft,
    parentCommits: [ptr.activeCommit],
    message: input.title,
  })
  const id = crypto.randomUUID()
  const now = Date.now()
  Database.immediateTransaction((db) => {
    db.insert(RsiOperationTable)
      .values({
        id,
        scope_key: ptr.scopeKey,
        correlation_id: id,
        idem: id,
        kind: "import",
        request: {},
        state: "activated",
        phase: "import",
        commit_sha: sha,
        due_ms: now,
        created_ms: now,
        updated_ms: now,
      })
      .run()
    db.insert(RsiActivationTable)
      .values({ id, scope_key: ptr.scopeKey, commit_sha: sha, prior_id: ptr.deployment.activationID })
      .run()
  })
  await GatewayRsiDaemon.submit(
    "rollback",
    {
      scope: input.scope,
      projectID: input.projectID ?? null,
      expected: ptr.deployment,
      idempotencyKey: crypto.randomUUID(),
      targetActivationID: id,
      reason: input.title,
    },
    true,
  )
  return { sha, activationID: id }
}

function sseResponse(content: string) {
  const chunk = (delta: Record<string, unknown>, finish: string | null = null, usage?: Record<string, number>) =>
    `data: ${JSON.stringify({
      id: "chatcmpl_squad_e2e",
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: "squad-e2e-model",
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage ? { usage } : {}),
    })}\n\n`
  return (
    chunk({ role: "assistant", content: "" }) +
    chunk({ content }) +
    chunk({}, "stop", { prompt_tokens: 180, completion_tokens: 120, total_tokens: 300 }) +
    "data: [DONE]\n\n"
  )
}

async function startMockStreamingProvider(replies: string[]) {
  const requests: Array<{ body: string }> = []
  let idx = 0
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)))
    req.on("end", () => {
      requests.push({ body: Buffer.concat(chunks).toString("utf8") })
      const reply = replies[Math.min(idx++, replies.length - 1)]!
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" })
      res.end(sseResponse(reply))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as AddressInfo).port
  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

beforeEach(async () => {
  await GatewayRsiDaemon.stop()
  RsiOperationStore.start()
  GenomeRepository.clearCaches()
  await ExpertSquadRegistry.invalidateAvailable()
  await resetMemoryDatabase()
})

afterAll(async () => {
  await GatewayRsiDaemon.stop()
  await ExpertSquadRegistry.invalidateAvailable()
  await resetMemoryDatabase()
})

describe("RSI Full-Attribute Expert Squad Evolution", () => {
  test("compiles, tiers, budgets, layers, and enforces positive error contracts across all Expert Squad v2 attributes", async () => {
    await using project = await rsiProject("expert-squad-contracts")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const projectPtr = await GenomeRepository.ensureInitialized({ scope: "project", projectID })
        const globalPtr = await GenomeRepository.ensureInitialized({ scope: "global" })

        // 1. Full-attribute Tier 4 squad (tools + lib + assets + mcp + artifact_publishers + config + workflows + agent-local & shared skills)
        const fullFiles = buildFullAttributeSquadFiles({ id: "release-ops-squad", declarativeOnly: false })
        const fullProposal: Proposal = {
          kind: "propose",
          origin: "slow_evolve",
          title: "Distill full-attribute Release Ops Expert Squad",
          hypothesis: "Recurring daily release workflows benefit from a dedicated full-attribute Expert Squad.",
          edits: toGenomeEdits("release-ops-squad", fullFiles),
          searchParent: projectPtr.activeCommit,
          targetModules: ["expert_squad"],
          maxTier: 4,
          evidenceRefs: [],
        }
        const preparedFull = prepareCandidate({
          proposal: fullProposal,
          scope: { scope: "project", projectID },
          deployment: projectPtr.deployment,
          active: new Map(),
          search: new Map(),
          global: new Map(),
          modelFamily: "general",
        })
        expect(preparedFull.changes.effectiveTier).toBe(4)
        expect(preparedFull.changes.effectiveModules).toEqual(["expert_squad"])
        expect(preparedFull.changes.logicalAssetCount).toBe(1)
        expect(preparedFull.manifest.changed_assets.length).toBe(Object.keys(fullFiles).length)
        expect(preparedFull.inspection.expertSquads).toHaveLength(1)
        expect(preparedFull.inspection.expertSquads[0]?.after).toMatchObject({
          id: "release-ops-squad",
          namespace: "evolved",
          tier: 4,
          productPillars: ["code", "work"],
          agents: ["release-auditor", "release-packager", "release-verifier"],
          workflows: ["hotfix-recheck-loop", "release-gate-pipeline"],
          skillCount: 2,
          toolCount: 1,
          mcpCount: 1,
          configurationFields: ["strict_changelog_gate", "release_channel", "tracker_api_token"],
          artifactPublishers: ["release-ops-squad/gate-report"],
        })

        // 2. Pure declarative squad compiles as Tier 2
        const declarativeFiles = buildFullAttributeSquadFiles({ id: "daily-triage-squad", declarativeOnly: true })
        const preparedDeclarative = prepareCandidate({
          proposal: {
            ...fullProposal,
            title: "Distill declarative Daily Triage Squad",
            edits: toGenomeEdits("daily-triage-squad", declarativeFiles),
            maxTier: 2,
          },
          scope: { scope: "project", projectID },
          deployment: projectPtr.deployment,
          active: new Map(),
          search: new Map(),
          global: new Map(),
          modelFamily: "general",
        })
        expect(preparedDeclarative.changes.effectiveTier).toBe(2)
        expect(preparedDeclarative.changes.logicalAssetCount).toBe(1)

        // 3. Project layer atomically replaces Global layer bundle for the same Expert Squad ID
        const globalTree = new Map(
          Object.entries(
            buildFullAttributeSquadFiles({
              id: "shared-triage",
              declarativeOnly: true,
              version: "2026.12.18.1",
              extraNote: "Global baseline squad",
            }),
          ).map(([rel, content]) => [`expert-squads/shared-triage/${rel}`, content]),
        )
        const projectTree = new Map(
          Object.entries(
            buildFullAttributeSquadFiles({
              id: "shared-triage",
              declarativeOnly: true,
              version: "2026.12.19.2",
              extraNote: "Project refined squad",
            }),
          ).map(([rel, content]) => [`expert-squads/shared-triage/${rel}`, content]),
        )
        const compiledLayered = EffectiveGenome.compile(globalTree, projectTree, {
          projectID,
          globalCommit: "factory",
          projectCommit: "factory",
          modelFamily: "general",
          factoryRevision: EffectiveGenome.current({ projectID }).identity.factoryRevision,
        })
        const layeredSquad = compiledLayered.expertSquads.get("shared-triage")
        expect(layeredSquad?.source).toBe("project")
        expect(layeredSquad?.manifest.version).toBe("2026.12.19.2")
        expect(layeredSquad?.manifest.description).toBe("Project refined squad")

        // 4. Positive error contracts
        // 4a. Tier 4 squad proposed under maxTier: 2 -> tier_exceeded
        expect(() =>
          prepareCandidate({
            proposal: { ...fullProposal, maxTier: 2 },
            scope: { scope: "project", projectID },
            deployment: projectPtr.deployment,
            active: new Map(),
            search: new Map(),
            global: new Map(),
            modelFamily: "general",
          }),
        ).toThrow(expect.objectContaining({ code: "tier_exceeded", status: 422 }))

        // 4b. Module scope mismatch -> module_scope_exceeded
        expect(() =>
          prepareCandidate({
            proposal: { ...fullProposal, targetModules: ["skill"] },
            scope: { scope: "project", projectID },
            deployment: projectPtr.deployment,
            active: new Map(),
            search: new Map(),
            global: new Map(),
            modelFamily: "general",
          }),
        ).toThrow(expect.objectContaining({ code: "module_scope_exceeded", status: 422 }))

        // 4c. Built-in ID collision ("dynamic") -> invalid_genome
        const collidingFiles = buildFullAttributeSquadFiles({ id: "dynamic", declarativeOnly: true })
        expect(() =>
          prepareCandidate({
            proposal: { ...fullProposal, edits: toGenomeEdits("dynamic", collidingFiles), maxTier: 4 },
            scope: { scope: "project", projectID },
            deployment: projectPtr.deployment,
            active: new Map(),
            search: new Map(),
            global: new Map(),
            modelFamily: "general",
          }),
        ).toThrow(expect.objectContaining({ code: "invalid_genome", status: 422 }))

        // 4d. Reserved namespace ("builtin") -> invalid_genome
        const builtinNsFiles = buildFullAttributeSquadFiles({
          id: "custom-ops",
          namespace: "builtin",
          declarativeOnly: true,
        })
        expect(() =>
          prepareCandidate({
            proposal: { ...fullProposal, edits: toGenomeEdits("custom-ops", builtinNsFiles), maxTier: 4 },
            scope: { scope: "project", projectID },
            deployment: projectPtr.deployment,
            active: new Map(),
            search: new Map(),
            global: new Map(),
            modelFamily: "general",
          }),
        ).toThrow(expect.objectContaining({ code: "invalid_genome", status: 422 }))

        // 4e. Cyclic DAG workflow -> invalid_genome
        const cyclicFiles = buildFullAttributeSquadFiles({ id: "cyclic-squad", declarativeOnly: true })
        const cyclicManifest = JSON.parse(cyclicFiles["expert-squad.jsonc"]!)
        cyclicManifest.capability_projection.virtual_workflows["release-gate-pipeline"].nodes.audit.depends_on = ["verify"]
        cyclicFiles["expert-squad.jsonc"] = JSON.stringify(cyclicManifest, null, 2)
        expect(() =>
          prepareCandidate({
            proposal: { ...fullProposal, edits: toGenomeEdits("cyclic-squad", cyclicFiles), maxTier: 4 },
            scope: { scope: "project", projectID },
            deployment: projectPtr.deployment,
            active: new Map(),
            search: new Map(),
            global: new Map(),
            modelFamily: "general",
          }),
        ).toThrow(expect.objectContaining({ code: "invalid_genome", status: 422 }))

        // 4f. Unprojected orphan shared skill -> invalid_genome
        const orphanFiles = buildFullAttributeSquadFiles({ id: "orphan-squad", declarativeOnly: true })
        orphanFiles["skills/unreferenced-skill/SKILL.md"] =
          "---\nname: unreferenced-skill\ndescription: Never projected\n---\nOrphan body."
        expect(() =>
          prepareCandidate({
            proposal: { ...fullProposal, edits: toGenomeEdits("orphan-squad", orphanFiles), maxTier: 4 },
            scope: { scope: "project", projectID },
            deployment: projectPtr.deployment,
            active: new Map(),
            search: new Map(),
            global: new Map(),
            modelFamily: "general",
          }),
        ).toThrow(expect.objectContaining({ code: "invalid_genome", status: 422 }))

        // 4g. Global scope squad leaking host path -> invalid_genome
        const leakyGlobalFiles = buildFullAttributeSquadFiles({ id: "leaky-global", declarativeOnly: true })
        leakyGlobalFiles["README.md"] = "Inspect C:\\Users\\alice\\secret-repo\\notes.md directly."
        expect(() =>
          prepareCandidate({
            proposal: {
              ...fullProposal,
              edits: toGenomeEdits("leaky-global", leakyGlobalFiles),
              searchParent: globalPtr.activeCommit,
              maxTier: 4,
            },
            scope: { scope: "global", projectID: null },
            deployment: globalPtr.deployment,
            active: new Map(),
            search: new Map(),
            global: new Map(),
            modelFamily: "general",
          }),
        ).toThrow(expect.objectContaining({ code: "invalid_genome", status: 422 }))
      },
    })
  }, 30000)

  test("materializes full-attribute Expert Squad into live discovery, runtime projection, configuration, archive export, and atomic rollback", async () => {
    await using project = await rsiProject("expert-squad-runtime-bridge")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const searchCatalog = () => PromptProfileResolver.searchCatalog({
          projectDirectory: project.path,
          query: "release-ops-squad",
        })
        const catalogProjection = async () => (await searchCatalog()).entries.map(({ id, source }) => ({ id, source }))
        const factoryCatalog = await catalogProjection()
        const fullFiles = buildFullAttributeSquadFiles({ id: "release-ops-squad", declarativeOnly: false })

        // Verify real esbuild bundling + capsule tool introspection + lib/ & assets/ reachability
        const compiledCheck = EffectiveGenome.compile(
          new Map(),
          new Map(Object.entries(fullFiles).map(([rel, content]) => [`expert-squads/release-ops-squad/${rel}`, content])),
          {
            projectID,
            globalCommit: "factory",
            projectCommit: "factory",
            modelFamily: "general",
            factoryRevision: EffectiveGenome.current({ projectID }).identity.factoryRevision,
          },
        )
        const resolvedBundle = compiledCheck.expertSquads.get("release-ops-squad")!
        await verifyGenomeExpertSquadRuntimeLoad(resolvedBundle)

        // Activate into live Project Genome
        await activateGenomeTree({
          scope: "project",
          projectID,
          title: "Activate distilled Release Ops Expert Squad",
          mutate(draft) {
            for (const [rel, content] of Object.entries(fullFiles)) {
              draft.set(`expert-squads/release-ops-squad/${rel}`, content)
            }
          },
        })

        // 1. RSI Overview reports inventory + structured full-attribute expertSquads
        const overview = await GatewayRsiDaemon.overview({ scope: "project", projectID })
        expect(overview.projectInventory?.expertSquads).toBe(1)
        expect(overview.expertSquads).toHaveLength(1)
        expect(overview.expertSquads[0]).toMatchObject({
          id: "release-ops-squad",
          namespace: "evolved",
          version: "2026.12.19.1",
          productPillars: ["code", "work"],
          agentCount: 3,
          workflowCount: 2,
          capabilitySetCount: 1,
          configurationFieldCount: 3,
          artifactPublisherCount: 1,
          skillCount: 2,
          toolCount: 1,
          mcpCount: 1,
          tier: 4,
        })

        // 2. Expert Squad Catalog Search, Inspection, and Settings Detail surface the evolved squad
        const searchPage = await searchCatalog()
        expect(searchPage.entries.map((e) => e.id)).toContain("release-ops-squad")
        expect(searchPage.entries.find((e) => e.id === "release-ops-squad")?.source).toEqual({
          kind: "installed_package",
          installation_scope: "project",
          namespace: "evolved",
        })

        const inspection = await PromptProfileResolver.catalogInspection({
          projectDirectory: project.path,
          id: "release-ops-squad",
        })
        expect(inspection?.agent_count).toBe(3)
        expect(inspection?.workflow_count).toBe(2)
        expect(inspection?.agents.map((a) => a.agent_id)).toEqual([
          "release-auditor",
          "release-packager",
          "release-verifier",
        ])

        const detail = await PromptProfileResolver.settingsDetail({
          projectDirectory: project.path,
          id: "release-ops-squad",
          installationScope: "project",
          namespace: "evolved",
        })
        expect(detail?.selected.id).toBe("release-ops-squad")
        expect(detail?.selected.configuration?.fields).toHaveLength(3)
        expect(Object.keys(detail?.selected.capability_projection.virtual_workflows ?? {}).sort()).toEqual([
          "hotfix-recheck-loop",
          "release-gate-pipeline",
        ])

        // 3. Configuration Store read/write works seamlessly (with secret write-only redaction)
        const configIdentity = {
          installationScope: "project" as const,
          projectID,
          namespace: "evolved",
          id: "release-ops-squad",
        }
        const updatedConfig = await ExpertSquadConfigurationStore.update({
          identity: configIdentity,
          configuration: detail!.selected.configuration!,
          updates: {
            strict_changelog_gate: true,
            release_channel: "beta",
            tracker_api_token: "tok_test_value_redacted", // secret-scan: ignore
          },
        })
        expect(updatedConfig.fields.find((f) => f.key === "strict_changelog_gate")).toMatchObject({
          configured: true,
          value: true,
        })
        expect(updatedConfig.fields.find((f) => f.key === "release_channel")).toMatchObject({
          configured: true,
          value: "beta",
        })
        expect(updatedConfig.fields.find((f) => f.key === "tracker_api_token")).toMatchObject({
          configured: true,
        })
        expect(updatedConfig.fields.find((f) => f.key === "tracker_api_token")?.value).toBeUndefined()

        // 4. Full Runtime Capability & Prompt Projection (scheduler + dynamic workers + virtual workflows + package tools/skills/MCP)
        const activeConfig = { prompt_profile: { active: "release-ops-squad" } }
        const schedulerCap = await PromptProfileResolver.resolveSchedulerCapability({
          projectDirectory: project.path,
          config: activeConfig,
        })
        expect(schedulerCap.expertSquadID).toBe("release-ops-squad")
        expect(schedulerCap.builtIn).toBe(false)
        expect(Object.keys(schedulerCap.virtualWorkflows).sort()).toEqual([
          "hotfix-recheck-loop",
          "release-gate-pipeline",
        ])
        const composedSchedulerPrompt = await PromptProfileResolver.composeResolvedAgentPrompt({
          taskID: "task_test_1",
          base: "Base scheduler prompt",
          projectDirectory: project.path,
          capability: schedulerCap,
        })
        expect(composedSchedulerPrompt).toContain("<expert_squad_virtual_workflows>")
        expect(composedSchedulerPrompt).toContain("release-gate-pipeline")
        expect(composedSchedulerPrompt).toContain("hotfix-recheck-loop")

        const auditorCap = await PromptProfileResolver.resolveWorkerCapability({
          projectDirectory: project.path,
          config: activeConfig,
          agentID: "release-auditor",
        })
        expect(auditorCap.identity.agentID).toBe("release-auditor")
        expect(auditorCap.identity.baseRole).toBe("explore")
        expect(auditorCap.packageTools).toHaveLength(1)
        expect(auditorCap.packageMcpTools).toHaveLength(1)
        expect(auditorCap.packageMcpPrompts).toHaveLength(1)
        expect(auditorCap.packageMcpResources).toHaveLength(1)
        expect(auditorCap.productionSkills.map((s) => s.ref).sort()).toEqual([
          "release-ops-squad/release-auditor/audit-notes",
          "release-ops-squad/shared/release-checklist",
        ])

        const pinnedRevision = schedulerCap.packageRevision

        // 5. Portable archive export works & filesystem uninstall protects Genome-managed squad
        const exported = await ExpertSquadPackageManager.exportArchive({
          projectDirectory: project.path,
          id: "release-ops-squad",
          installationScope: "project",
        })
        expect(exported.id).toBe("release-ops-squad")
        expect(exported.fileCount).toBe(Object.keys(fullFiles).length)
        await expect(
          ExpertSquadPackageManager.uninstallPackage({
            projectDirectory: project.path,
            id: "release-ops-squad",
            installationScope: "project",
            beforeRemove: async () => undefined,
          }),
        ).rejects.toThrow(/Self-Evolution/i)

        // 6. Atomic Rollback to factory immediately removes squad from discovery, while pinned Task revision stays readable!
        const currentPtr = await GenomeRepository.ensureInitialized({ scope: "project", projectID })
        await GatewayRsiDaemon.submit(
          "rollback",
          {
            scope: "project",
            projectID,
            expected: currentPtr.deployment,
            idempotencyKey: crypto.randomUUID(),
            targetActivationID: "factory",
            reason: "Verify atomic rollback removes evolved Expert Squad",
          },
          true,
        )

        expect(await catalogProjection()).toEqual(factoryCatalog)

        const afterOverview = await GatewayRsiDaemon.overview({ scope: "project", projectID })
        expect(afterOverview.projectInventory?.expertSquads).toBe(0)
        expect(afterOverview.expertSquads).toHaveLength(0)

        // Historical pinned Task revision still loads cleanly from immutable revision storage
        const pinnedScheduler = await PromptProfileResolver.resolveSchedulerCapability({
          projectDirectory: project.path,
          config: activeConfig,
          packageRevision: pinnedRevision,
        })
        expect(pinnedScheduler.expertSquadID).toBe("release-ops-squad")
      },
    })
  }, 60000)

  test("streams Gateway Hub daily workflow curation into Expert Squad distillation end-to-end", async () => {
    await using project = await rsiProject("expert-squad-streaming-curation")
    const distilledFiles = buildFullAttributeSquadFiles({
      id: "daily-release-triage",
      declarativeOnly: true,
      version: "2026.12.19.1",
    })
    const curatorDecision = JSON.stringify({
      action: "request_evolution",
      mode: "evolve",
      summary: "Daily multi-step release verification workflows recurred across sessions.",
      hypothesis: "Distilling a dedicated Release Ops Expert Squad organizes auditing, packaging, and sign-off verification.",
      targetModules: ["expert_squad"],
      recommendedTier: 2,
    })
    const revisionID = crypto.randomUUID()
    const proposerDecision = JSON.stringify({
      action: "propose",
      evidenceRefs: [revisionID],
      title: "Distill Daily Release Triage Expert Squad",
      hypothesis: "Consolidate recurring daily release checks into a full-attribute Expert Squad v2 package.",
      versionNotes: "Added evolved/daily-release-triage with scheduler, 3 specialist agents, 2 virtual workflows, configuration fields, and bundled skills.",
      tier: 2,
      edits: toGenomeEdits("daily-release-triage", distilledFiles),
    })

    const mockServer = await startMockStreamingProvider([curatorDecision, proposerDecision])
    try {
      await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
      await fs.writeFile(
        path.join(project.path, ".opencorvus", "opencorvus.jsonc"),
        JSON.stringify(
          {
            model: "local-rsi/squad-e2e-model",
            provider: {
              "local-rsi": {
                npm: "@ai-sdk/openai-compatible",
                name: "Local RSI Provider",
                options: { baseURL: mockServer.baseURL, apiKey: "local-test-key" },
                models: {
                  "squad-e2e-model": {
                    name: "Squad E2E Model",
                    cost: { input: 1, output: 2, cache_read: 0, cache_write: 0 },
                    limit: { context: 128_000, output: 16_384 },
                  },
                },
              },
            },
          },
          null,
          2,
        ),
      )
      await fs.writeFile(path.join(project.path, "README.md"), "# Daily Release Project\n")

      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const projectID = Instance.project.id
          const ptr = await GenomeRepository.ensureInitialized({ scope: "project", projectID })

          // Lower test thresholds via real policy API
          await GatewayRsiDaemon.submit(
            "policy",
            {
              scope: "project",
              projectID,
              expected: ptr.deployment,
              idempotencyKey: crypto.randomUUID(),
              autoEvolveEnabled: true,
              minTriggerOccurrences: 2,
              minTriggerSignals: 1,
              cooldownHours: 0,
              dailyBudgetUsd: 10,
            },
            true,
          )

          // Simulate two realistic daily workflow sessions settling with recurring verification friction
          const occIDs: string[] = []
          for (const idx of [1, 2]) {
            const session = await Session.create({ kind: "assistant", title: `Daily release run #${idx}` })
            const userID = Identifier.ascending("message")
            const assistantID = Identifier.ascending("message")
            const now = Date.now()
            await Session.updateMessage({
              id: userID,
              sessionID: session.id,
              role: "user",
              author: "user",
              time: { created: now },
              agent: "coding",
              model: { providerID: "local-rsi", modelID: "squad-e2e-model" },
            })
            await Session.updatePart({
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: userID,
              type: "text",
              text: `Run daily release audit #${idx}: check version alignment, run tests, verify CHANGELOG.`,
            })
            await Session.updateMessage({
              id: assistantID,
              sessionID: session.id,
              role: "assistant",
              author: "assistant",
              parentID: userID,
              modelID: "squad-e2e-model",
              providerID: "local-rsi",
              agent: "coding",
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: { total: 100, input: 50, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created: now + 10 },
            })
            await Session.updatePart({
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: assistantID,
              type: "text",
              text: `Completed daily release audit #${idx}.`,
            })
            await Session.updateMessage({
              id: assistantID,
              sessionID: session.id,
              role: "assistant",
              author: "assistant",
              parentID: userID,
              modelID: "squad-e2e-model",
              providerID: "local-rsi",
              agent: "coding",
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: { total: 100, input: 50, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created: now + 10, completed: now + 20 },
              finish: "stop",
            })
            const occurrence = {
              kind: "session" as const,
              projectID,
              sessionID: session.id,
              userMessageID: userID,
              terminalAssistantMessageID: assistantID,
            }
            const occID = occurrenceID(occurrence)
            occIDs.push(occID)
            Database.immediateTransaction((db) => {
              settleOccurrence(db, occurrence)
              db.insert(RsiFrictionEventTable)
                .values({
                  id: crypto.randomUUID(),
                  project_id: projectID,
                  session_id: session.id,
                  occurrence_id: occID,
                  fingerprint: "release-audit-multi-stage-gap",
                  kind: "repeat_execution",
                  severity: "medium",
                  summary: "Repeated multi-stage release audit steps without structured squad workflow",
                  evidence: { parts: [] },
                })
                .run()
            })
          }

          // Seed a hot development capsule so RsiRuntimeCurator & RsiEvolutionEngine have authorized development evidence
          Database.immediateTransaction((db) => {
            db.run(sql`INSERT INTO rsi_family(id, bucket) VALUES('fam-daily-release-audit', 'hot') ON CONFLICT DO NOTHING`)
            db.run(sql`
              INSERT INTO rsi_capsule_revision(id, scope_key, family_id, rev, spec_ref, verifier_ref, state, expires_ms)
              VALUES(
                ${revisionID},
                ${`project:${projectID}`},
                'fam-daily-release-audit',
                1,
                ${JSON.stringify({
                  evidenceProjection,
                  sourceOccurrenceIDs: occIDs,
                  turns: occIDs.map((_, index) => ({
                    text: `Daily release audit #${index + 1}: inspect diffs, verify versions, build and audit CHANGELOG.`,
                  })),
                })},
                '{}',
                'eligible',
                ${Date.now() + 86_400_000}
              )
            `)
          })

          // Run Gateway Hub streaming curation
          const freshPtr = await GenomeRepository.ensureInitialized({ scope: "project", projectID })
          const limits = evolutionPolicy(
            { autoEvolveEnabled: true, revision: freshPtr.deployment.revision },
            10_000_000,
            EffectiveGenome.resolveMetaPolicy({ projectID, ignoreAmbientPin: true }),
          )
          const { op: parent } = RsiOperationStore.enqueue("evolve", {
            scope: "project", projectID, expected: freshPtr.deployment, idempotencyKey: crypto.randomUUID(),
            mode: "curate", maxTier: 2,
          })
          await RsiOperationStore.launch(parent, RsiPublicationAuthority.execute)
          expect(RsiOperationStore.get(parent.id)).toMatchObject({ state: "done", reasonCode: "evolution_requested" })
          const curator = JSON.parse(mockServer.requests[0]!.body)
          expect(curator).toMatchObject({ stream: true, model: "squad-e2e-model" })
          const packed = JSON.parse(curator.messages.at(-1).content.split("\n").at(-1))
          expect(packed.workflowPatterns).toMatchObject([{ toolSequence: "repeat_execution", occurrences: 2 }])
          const child = Database.use((db) => {
            const row = db.get<{ id: string }>(sql`SELECT id FROM rsi_operation WHERE idem=${"curated:" + parent.id}`)!
            return RsiOperationStore.row(db, row.id)
          })
          expect(child.request).toMatchObject({ mode: "evolve", targetModules: ["expert_squad"], maxTier: 2 })
          let proposal: Proposal | null = null
          await RsiOperationStore.launch(child, async (ctx) => {
            proposal = await RsiEvolutionEngine.propose(child.request as RsiEvolveRequest, ctx.signal, "general")
            Database.immediateTransaction((db) => RsiOperationStore.cancel(db, child.id, child.scope_key))
          })
          expect(proposal).toMatchObject({ kind: "propose", targetModules: ["expert_squad"] })
          expect(proposal).toMatchObject({ evidenceRefs: [revisionID] })
          const proposer = JSON.parse(mockServer.requests[1]!.body)
          expect(proposer).toMatchObject({ stream: true, model: "squad-e2e-model" })
          expect(proposer.messages.at(-1).content).toContain(parent.id)
          const turns = Database.use(db => db.all(sql`
            SELECT operation_id AS operationID, participant, status FROM rsi_conversation_message
            WHERE correlation_id=${parent.correlation_id} AND kind='assistant_turn' ORDER BY seq`))
          expect(turns).toEqual([
            { operationID: parent.id, participant: "curator", status: "completed" },
            { operationID: child.id, participant: "proposer", status: "completed" },
          ])

          // Prepare candidate & run real runtime capsule smoke-load
          const prepared = prepareCandidate({
            proposal: proposal!,
            scope: { scope: "project", projectID },
            deployment: freshPtr.deployment,
            active: new Map(),
            search: new Map(),
            global: new Map(),
            modelFamily: "general",
            limits,
          })
          expect(prepared.changes.effectiveModules).toEqual(["expert_squad"])
          expect(prepared.changes.effectiveTier).toBe(2)
          expect(prepared.changes.logicalAssetCount).toBe(1)

          const compiled = EffectiveGenome.compile(new Map(), prepared.tree, {
            projectID,
            globalCommit: "factory",
            projectCommit: "factory",
            modelFamily: "general",
            factoryRevision: EffectiveGenome.current({ projectID }).identity.factoryRevision,
          })
          const squad = compiled.expertSquads.get("daily-release-triage")
          expect(squad).toBeDefined()
          await verifyGenomeExpertSquadRuntimeLoad(squad!)
        },
      })
    } finally {
      await mockServer.close()
    }
  }, 60000)
})
