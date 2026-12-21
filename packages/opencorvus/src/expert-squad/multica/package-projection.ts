import { type CapabilityRef, CapabilityRefCodec, capabilityRef } from "@opencorvus-ai/util/capability-ref"
import {
  type MulticaSnapshot,
  type MulticaImportPreview,
  type MulticaOpenCorvusMapping,
  MulticaImportPreviewSchema,
} from "./contracts"
import { ExpertSquadRegistry } from "../registry"
import { SOURCE_CONTRACT, configServerURL, targetAgentID, targetSkillID, TARGET_NAMESPACE } from "./identity"
import { PlatformCapabilitySetRegistry } from "../../agent/platform-capability-sets"
import { expertSquadVersionForTimestamp } from "../version"
import { Global } from "../../global"
import path from "node:path"
import { rm } from "node:fs/promises"

function markdownSection(title: string, content: string): string {
  return `## ${title}\n\n${content.trim()}\n`
}

function encodedCapabilityRefs(refs: readonly CapabilityRef[]) {
  return [...new Set(refs.map(CapabilityRefCodec.encode))].sort()
}

export function packageFiles(
  snapshot: MulticaSnapshot,
  preview: MulticaImportPreview,
  mapping: MulticaOpenCorvusMapping,
): { manifest: ExpertSquadRegistry.Manifest; files: Record<string, string> } {
  if (preview.blockers.length) {
    throw new Error(`Multica squad ${snapshot.squad.id} is not importable:\n- ${preview.blockers.join("\n- ")}`)
  }
  const agentByID = new Map(snapshot.agents.map((agent) => [agent.id, agent]))
  const memberByAgentID = new Map(
    snapshot.members.filter((member) => member.member_type === "agent").map((member) => [member.member_id, member]),
  )
  const files = new Map<string, string>()
  const roster = snapshot.members
    .map((member) => {
      const agent = member.member_type === "agent" ? agentByID.get(member.member_id) : undefined
      return `- \`${member.member_id}\` — ${agent?.name ?? "Human member"}; role: ${member.role || "(empty)"}${member.member_id === snapshot.squad.leader_id ? "; Multica leader" : ""}`
    })
    .join("\n")
  const approvedMcpReplacements = preview.mcpReplacements
    .map((replacement) => {
      const agent = agentByID.get(replacement.agentID)
      return `- Agent \`${replacement.agentID}\` (${agent?.name ?? "unknown"}), source server \`${replacement.sourceName}\` \u2192 OpenCorvus Native Browser Use (${replacement.targetToolRefs.length} projected tools)`
    })
    .join("\n")
  const approvedMcpOmissions = preview.mcpOmissions
    .map((omission) => {
      const agent = agentByID.get(omission.agentID)
      return `- Agent \`${omission.agentID}\` (${agent?.name ?? "unknown"}), source server \`${omission.sourceName}\` is not projected: ${omission.reason}`
    })
    .join("\n")
  const readme = [
    `# ${snapshot.squad.name}`,
    "",
    snapshot.squad.description.trim(),
    "",
    markdownSection(
      "Multica source",
      `Contract: \`${SOURCE_CONTRACT}\`\n\nServer: \`${configServerURL(snapshot.config.server_url).origin}\`\n\nWorkspace: \`${snapshot.config.workspace_id}\`\n\nSquad: \`${snapshot.squad.id}\`\n\nSnapshot: \`${preview.sourceDigest}\`\n\nMapping: \`${preview.mappingDigest}\``,
    ),
    markdownSection("Squad instructions", snapshot.squad.instructions),
    markdownSection("Roster", roster),
    ...(approvedMcpReplacements ? [markdownSection("Approved MCP replacements", approvedMcpReplacements)] : []),
    ...(approvedMcpOmissions ? [markdownSection("Explicit MCP omissions", approvedMcpOmissions)] : []),
    markdownSection(
      "Portability boundary",
      "This package preserves the import-time team declaration, exact source Agent instructions, complete Skill directories, every validated public remote MCP capability, and each approved mapping to native Browser Use tools. These source bytes are an immutable snapshot, not a synchronization loop. OpenCorvus Orchestrator remains the scheduler. The scheduler explicitly requests scheduler-transport. Workers receive worker-transport automatically. Read actual Task Artifacts through these platform grants. Multica issue routing, runtime, model, environment, credentials, original local-process commands, Composio, task, and autopilot state are not imported.",
    ),
  ].join("\n")
  files.set("README.md", `${readme.trim()}\n`)
  files.set(
    "selector.md",
    `# ${snapshot.squad.name} selector\n\nSelect \`${preview.targetID}\` when the request matches this imported Multica squad description:\n\n${snapshot.squad.description.trim()}\n\nSelection exposes only the declared OpenCorvus agent, complete Skill directory, and validated public remote MCP projections. It does not recreate Multica runtime or issue-routing semantics.\n`,
  )
  files.set(
    "agents/orchestrator/system.md",
    `# Imported Multica squad guidance\n\nSource squad: \`${snapshot.squad.id}\`\nSource leader: \`${snapshot.squad.leader_id}\`\n\n${snapshot.squad.instructions.trim()}\n\nUse current evidence to choose an exact projected agent ID. The source leader is provenance, not a second scheduler; do not emulate a fixed workflow or claim Multica runtime parity.\n`,
  )

  const projections: Record<string, ExpertSquadRegistry.AgentProjection> = {}
  for (const agent of snapshot.agents) {
    const agentID = targetAgentID(agent.id)
    const member = memberByAgentID.get(agent.id)
    const skillRefs = agent.skills
      .filter((summary) => summary.enabled)
      .map((summary) => `${preview.targetID}/shared/${targetSkillID(summary.id)}`)
      .sort()
    const mcpServerRefs = preview.mcpServers
      .filter((server) => server.agentID === agent.id)
      .map((server) => `${preview.targetID}/${agentID}/${server.targetServerID}`)
      .sort()
    const nativeBrowserToolIDs = [
      ...new Set(
        preview.mcpReplacements
          .filter((replacement) => replacement.agentID === agent.id)
          .flatMap((replacement) => replacement.targetToolRefs),
      ),
    ]
    projections[agentID] = {
      label: agent.name,
      ...(agent.description.trim() ? { description: agent.description } : {}),
      base_role: mapping.agents[agent.id]!.base_role,
      ...(mapping.agents[agent.id]!.base_role === "integrity"
        ? { execution_contract: "platform_integrity_review" as const }
        : {}),
      prompt: `agents/${agentID}/system.md`,
      capability_refs: encodedCapabilityRefs([
        PlatformCapabilitySetRegistry.baseRef({
          kind: "worker",
          baseRole: mapping.agents[agent.id]!.base_role,
        }),
        ...skillRefs.map((localRef) =>
          capabilityRef({ kind: "skill", source: "package", owner_ref: preview.targetID, local_ref: localRef }),
        ),
        ...mcpServerRefs.map((localRef) =>
          capabilityRef({ kind: "mcp_server", source: "package", owner_ref: preview.targetID, local_ref: localRef }),
        ),
        ...nativeBrowserToolIDs.map((toolID) =>
          capabilityRef({
            kind: "tool",
            source: "platform",
            owner_ref: "tool-registry",
            local_ref: toolID,
          }),
        ),
      ]),
    }
    files.set(
      `agents/${agentID}/system.md`,
      `# ${agent.name}\n\nMultica source agent: \`${agent.id}\`\nSquad role: ${member?.role || "(empty)"}\nMultica leader: ${agent.id === snapshot.squad.leader_id ? "yes" : "no"}\n\n${agent.instructions.trim()}\n`,
    )
    for (const server of preview.mcpServers.filter((entry) => entry.agentID === agent.id)) {
      files.set(
        `agents/${agentID}/mcp/${server.targetServerID}.jsonc`,
        `${JSON.stringify(
          {
            type: "remote",
            url: server.url,
            transport: server.transport,
            oauth: false,
            capabilities: server.capabilities,
          },
          null,
          2,
        )}\n`,
      )
    }
  }
  for (const skill of snapshot.skills) {
    const skillRoot = `skills/${targetSkillID(skill.id)}`
    files.set(`${skillRoot}/SKILL.md`, skill.content)
    for (const file of skill.files) files.set(`${skillRoot}/${file.path}`, file.content)
  }
  const manifest: ExpertSquadRegistry.Manifest = {
    schema_version: 2,
    namespace: TARGET_NAMESPACE,
    id: preview.targetID,
    name: snapshot.squad.name,
    label: snapshot.squad.name,
    description: snapshot.squad.description,
    version: expertSquadVersionForTimestamp(snapshot.squad.updated_at, 1),
    product_pillars: ["code"],
    readme: "README.md",
    selector: {
      summary: snapshot.squad.description,
      selection_guidance: `Select ${preview.targetID} only when the request matches the imported Multica squad ${snapshot.squad.name}.`,
      instructions: "selector.md",
    },
    capability_sets: {},
    capability_projection: {
      scheduler: {
        capability_refs: [
          CapabilityRefCodec.encode(PlatformCapabilitySetRegistry.baseRef({ kind: "scheduler" })),
          CapabilityRefCodec.encode(PlatformCapabilitySetRegistry.transportRef("scheduler")),
        ],
        base_role: "orchestrator",
        prompt: "agents/orchestrator/system.md",
      },
      agents: projections,
      virtual_workflows: Object.fromEntries(
        Object.entries(mapping.virtual_workflows).map(([workflowID, workflow]) => [
          workflowID,
          {
            label: workflow.label,
            description: workflow.description,
            ...(workflow.strategy ? { strategy: workflow.strategy } : {}),
            ...(workflow.guidance ? { guidance: workflow.guidance } : {}),
            nodes: Object.fromEntries(
              Object.entries(workflow.nodes).map(([nodeID, node]) => [
                nodeID,
                {
                  agent_id: targetAgentID(node.source_agent_id),
                  description: node.description,
                  depends_on: [...node.depends_on],
                  ...(node.when ? { when: node.when } : {}),
                  ...(node.repeat_until ? { repeat_until: node.repeat_until } : {}),
                },
              ]),
            ),
          },
        ]),
      ),
    },
  }
  return { manifest, files: Object.fromEntries(files) }
}

export async function writeSourcePackage(
  directory: string,
  definition: { manifest: ExpertSquadRegistry.Manifest; files: Record<string, string> },
): Promise<void> {
  const { writeExpertSquadPackage } = await import("@opencorvus-ai/sdk/expert-squad-authoring")
  await writeExpertSquadPackage({ directory, definition })
}

export async function validateCanonicalPreview(
  snapshot: MulticaSnapshot,
  preview: MulticaImportPreview,
  mapping: MulticaOpenCorvusMapping,
): Promise<MulticaImportPreview> {
  if (preview.blockers.length) return preview
  const temporaryRoot = await Global.createTemporaryDirectory("multica-preview-")
  const sourceRoot = path.join(temporaryRoot, "package")
  try {
    await writeSourcePackage(sourceRoot, packageFiles(snapshot, preview, mapping))
    await ExpertSquadRegistry.loadSourcePackage(sourceRoot)
    return preview
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return MulticaImportPreviewSchema.parse({
      ...preview,
      blockers: [`Generated OpenCorvus expert-squad package is invalid: ${message}`],
    })
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
}
