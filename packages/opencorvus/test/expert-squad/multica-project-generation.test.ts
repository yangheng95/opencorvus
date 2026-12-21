import { agentCapabilityGrants, schedulerCapabilityGrants } from "./capability-grant-fixture"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { RUNTIME_TEMPLATE_IDS } from "../../src/agent/runtime-template-id"
import { loadSnapshot, RetrievalBudget, MulticaResourceLimitError } from "../../src/expert-squad/multica/source-reader"
import { packageFiles } from "../../src/expert-squad/multica/package-projection"
import { previewForSnapshot } from "../../src/expert-squad/multica/preview"
import { targetAgentID } from "../../src/expert-squad/multica/identity"
import { ExpertSquadCleanup } from "../../src/expert-squad/cleanup"
import { ExpertSquadRegistry } from "../../src/expert-squad/registry"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"
import { describe, expect, test } from "bun:test"
import { ExpertSquadGenerationMetadataSchema } from "../../src/expert-squad/installation-metadata"
import { MulticaExpertSquadImport } from "../../src/expert-squad/multica-import"

describe("Multica project generation provenance", () => {
  test("binds the accepted source and mapping digests to the current Task and scheduler Session", () => {
    const sourceDigest = "a".repeat(64)
    const mappingDigest = "b".repeat(64)
    const generation = ExpertSquadGenerationMetadataSchema.parse(
      MulticaExpertSquadImport.generationMetadata({
        generationTrace: { taskID: "task_multica_import", sessionID: "session_multica_scheduler" },
        sourceDigest,
        mappingDigest,
      }),
    )

    expect(generation).toMatchObject({
      generator_expert_squad_id: "squad-sdk",
      method: "heterogeneous_import",
      task_id: "task_multica_import",
      session_id: "session_multica_scheduler",
      source_digest: sourceDigest,
      mapping_digest: mappingDigest,
    })
    expect(Date.parse(generation.generated_at)).toBeGreaterThan(0)
  })
})

test("Multica bounds a shared snapshot and installs every mapped worker including platform integrity review", async () => {
  await using project = await memoryDirectory()
  const squadID = crypto.randomUUID()
  const workspace_id = crypto.randomUUID()
  const agentIDs = RUNTIME_TEMPLATE_IDS.map(() => crypto.randomUUID())
  const clock = { created_at: "2026-12-20T00:00:00Z", updated_at: "2026-12-20T00:00:00Z" }
  const common = {
    workspace_id,
    ...clock,
    archived_at: null,
    archived_by: null,
    avatar_url: null,
    description: "Review release evidence and prepare a delivery report.",
    instructions: "Inspect the evidence and summarize the review.",
  }
  const members = agentIDs.map((member_id) => ({
    id: crypto.randomUUID(),
    squad_id: squadID,
    member_id,
    member_type: "agent",
    role: "member",
    created_at: clock.created_at,
  }))
  const squad = {
    ...common,
    id: squadID,
    name: "Release review",
    creator_id: crypto.randomUUID(),
    leader_id: agentIDs[0],
    member_count: members.length,
    member_preview: [],
  }
  const skill = { id: crypto.randomUUID(), name: "review", description: "Review evidence", enabled: true }
  const agents = agentIDs.map((id, i) => ({
    ...common,
    id,
    name: "Reviewer " + i,
    runtime_id: crypto.randomUUID(),
    runtime_mode: "local",
    runtime_config: {},
    custom_args: [],
    mcp_config: null,
    has_custom_env: false,
    custom_env_key_count: 0,
    mcp_config_redacted: false,
    visibility: "public",
    permission_mode: "private",
    invocation_targets: [],
    status: "ready",
    max_concurrent_tasks: 1,
    model: "",
    thinking_level: "",
    owner_id: null,
    skills: [skill],
  }))
  const data = new Map<string, string>([
    ["/api/squads/" + squadID, JSON.stringify(squad)],
    ["/api/squads/" + squadID + "/members", JSON.stringify(members)],
    [
      "/api/skills/" + skill.id,
      JSON.stringify({
        ...clock,
        workspace_id,
        id: skill.id,
        name: skill.name,
        description: skill.description,
        config: {},
        created_by: null,
        files: [],
        content:
          "---\nname: multica-skill-" +
          skill.id.replaceAll("-", "") +
          "\ndescription: Review evidence\n---\nReview the evidence.\n",
      }),
    ],
  ])
  for (const agent of agents) data.set("/api/agents/" + agent.id, JSON.stringify(agent))
  let peak = 0,
    active = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      peak = Math.max(peak, ++active)
      await Bun.sleep(12)
      active--
      return new Response(data.get(new URL(request.url).pathname))
    },
  })
  try {
    const config = { server_url: server.url.href, workspace_id, token: "mul_" + crypto.randomUUID() }
    const configPath = path.join(project.path, "multica.json")
    await writeFile(configPath, JSON.stringify(config))
    const snapshot = await loadSnapshot(config, squadID)
    expect(snapshot.retrieval).toEqual({
      bytes: [...data.values()].reduce((n, text) => n + Buffer.byteLength(text), 0),
      responses: data.size,
    })
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(4)
    const over = await loadSnapshot(config, squadID, new RetrievalBudget(snapshot.retrieval.bytes - 1)).catch(
      (error) => error,
    )
    expect(over).toBeInstanceOf(MulticaResourceLimitError)
    expect(over).toMatchObject({ resource: "snapshot", limit: snapshot.retrieval.bytes - 1 })
    const mapping = {
      mcp_omissions: [],
      mcp_replacements: [],
      virtual_workflows: {},
      agents: Object.fromEntries(agentIDs.map((id, i) => [id, { base_role: RUNTIME_TEMPLATE_IDS[i]! }])),
    }
    const input = { projectDirectory: project.path, squadID, mapping, configPath }
    const preview = await previewForSnapshot(snapshot, mapping, project.path)
    const { manifest } = packageFiles(snapshot, preview, mapping)
    const projected = manifest.capability_projection.agents
    expect(schedulerCapabilityGrants(manifest).builtInToolIDs).toEqual(expect.arrayContaining([
      "artifact_search", "artifact_read", "artifact_select", "artifact_snapshot", "publish_interactive_artifact",
    ]))
    expect(agentCapabilityGrants(manifest, targetAgentID(agentIDs[0]!)).builtInToolIDs).toEqual(expect.arrayContaining([
      "artifact_search", "artifact_read", "artifact_select", "artifact_snapshot", "artifact_publish", "read_agent_message",
    ]))
    expect(agentIDs.map((id) => projected[targetAgentID(id)]!.base_role)).toEqual([...RUNTIME_TEMPLATE_IDS])
    expect(projected[targetAgentID(agentIDs[RUNTIME_TEMPLATE_IDS.indexOf("integrity")]!)]).toMatchObject({
      base_role: "integrity",
      execution_contract: "platform_integrity_review",
    })
    const [a, b] = await Promise.all([MulticaExpertSquadImport.preview(input), MulticaExpertSquadImport.preview(input)])
    expect([a.sourceDigest, b.sourceDigest]).toEqual([preview.sourceDigest, preview.sourceDigest])
    const diagnostics: string[] = []
    const result = await ExpertSquadCleanup.run(
      () =>
        MulticaExpertSquadImport.importSquad({
          ...input,
          sourceDigest: a.sourceDigest,
          mappingDigest: a.mappingDigest,
          generationTrace: { taskID: "task_multica_import", sessionID: "session_multica_scheduler" },
        }),
      async () => {
        throw new Error("temporary directory busy")
      },
      "import failed",
      (receipt, error) => diagnostics.push(receipt.id + " " + (error as Error).message),
    )
    const installed = await ExpertSquadRegistry.loadInstalledCatalogPackage({
      projectDirectory: project.path,
      installationScope: "project",
      namespace: "multica",
      id: result.id,
    })
    expect(result).toMatchObject({
      id: preview.targetID,
      mutationOperation: "installed",
      packageDigest: installed!.packageDigest,
    })
    expect(diagnostics).toEqual([preview.targetID + " temporary directory busy"])
  } finally {
    await server.stop(true)
    await resetMemoryDatabase()
  }
}, 120000)
