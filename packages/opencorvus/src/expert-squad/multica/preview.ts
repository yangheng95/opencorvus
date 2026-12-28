import {
  type MulticaSnapshot,
  type MulticaOpenCorvusMapping,
  type MulticaImportPreview,
  MulticaImportPreviewSchema,
} from "./contracts"
import { validateMapping } from "./mapping"
import { analyzePortableMcp } from "./mcp-analysis"
import { safeSupportingFilePath } from "./source-reader"
import { installationExistingPackage } from "../manager/identity-and-recovery"
import { ExpertSquadPackageLocations } from "../locations"
import { targetRootForLocation } from "../package-journal"
import {
  SOURCE_CONTRACT,
  configServerURL,
  TARGET_NAMESPACE,
  targetSquadID,
  sourceDigest,
  mappingDigest,
  targetAgentID,
  targetSkillID,
} from "./identity"

export async function previewForSnapshot(
  snapshot: MulticaSnapshot,
  mapping: MulticaOpenCorvusMapping,
  projectDirectory: string,
): Promise<MulticaImportPreview> {
  validateMapping(snapshot, mapping)
  const targetID = targetSquadID(snapshot.squad.id)
  const mcp = await analyzePortableMcp(snapshot, projectDirectory, mapping)
  const blockers: string[] = [...mcp.blockers]
  // Use the publisher's scope and namespace checks. Imports carry no replacement authority.
  const targetLocation = ExpertSquadPackageLocations.project(projectDirectory)
  try {
    const existing = await installationExistingPackage({
      projectDirectory,
      targetLocation,
      id: targetID,
      target: targetRootForLocation(targetLocation, TARGET_NAMESPACE, targetID),
    })
    if (existing) blockers.push(`Expert squad ${existing.namespace}/${targetID} is already installed in this project.`)
  } catch (error) {
    blockers.push(`Cannot verify installation of ${targetID}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const nonPortable = [
    "Multica squad leader issue-routing is source-runtime behavior; OpenCorvus keeps Orchestrator as the scheduler.",
  ]
  const agents = new Map(snapshot.agents.map((agent) => [agent.id, agent]))
  const skills = new Map(snapshot.skills.map((skill) => [skill.id, skill]))

  for (const replacement of mcp.replacements) {
    const agent = agents.get(replacement.agentID)
    nonPortable.push(
      `Agent ${agent?.name ?? replacement.agentID} local MCP server ${JSON.stringify(replacement.sourceName)} maps to native Browser Use tools. The source command and arguments stay on the source system.`,
    )
  }
  for (const omission of mcp.omissions) {
    const agent = agents.get(omission.agentID)
    nonPortable.push(
      `Agent ${agent?.name ?? omission.agentID} MCP server ${JSON.stringify(omission.sourceName)} is explicitly not projected: ${omission.reason}`,
    )
  }

  if (snapshot.squad.workspace_id !== snapshot.config.workspace_id) {
    blockers.push(
      `Squad workspace ${snapshot.squad.workspace_id} does not match configured workspace ${snapshot.config.workspace_id}.`,
    )
  }
  if (!snapshot.squad.name.trim()) blockers.push("Squad name is empty.")
  if (!snapshot.squad.description.trim())
    blockers.push("Squad description is empty and cannot define selector guidance.")
  if (!snapshot.squad.instructions.trim())
    blockers.push("Squad instructions are empty and cannot define scheduler guidance.")
  if (snapshot.squad.archived_at) {
    nonPortable.push(`Squad source is archived at ${snapshot.squad.archived_at}; the imported package is a snapshot.`)
  }
  if (snapshot.squad.member_count !== snapshot.members.length) {
    blockers.push(
      `Squad reports ${snapshot.squad.member_count} members but the member endpoint returned ${snapshot.members.length}.`,
    )
  }

  const memberAgentIDs = new Set(
    snapshot.members.filter((member) => member.member_type === "agent").map((member) => member.member_id),
  )
  if (!memberAgentIDs.has(snapshot.squad.leader_id)) {
    blockers.push(`Squad leader ${snapshot.squad.leader_id} is not an agent member of the squad.`)
  }
  const uniqueMemberIDs = new Set<string>()
  for (const member of snapshot.members) {
    if (uniqueMemberIDs.has(member.member_id)) {
      blockers.push(`Squad repeats member identity ${member.member_id}; multiple roles cannot be preserved losslessly.`)
    }
    uniqueMemberIDs.add(member.member_id)
    if (member.squad_id !== snapshot.squad.id) {
      blockers.push(`Member ${member.id} belongs to squad ${member.squad_id}, not ${snapshot.squad.id}.`)
    }
    if (member.member_type === "member") {
      nonPortable.push(
        `Human member ${member.member_id}${member.role ? ` (${member.role})` : ""} is preserved as roster provenance and is not projected as an OpenCorvus agent.`,
      )
      continue
    }
    if (!agents.has(member.member_id))
      blockers.push(`Agent member ${member.member_id} is missing from the source graph.`)
  }

  for (const agent of snapshot.agents) {
    if (agent.workspace_id !== snapshot.config.workspace_id) {
      blockers.push(`Agent ${agent.id} belongs to workspace ${agent.workspace_id}.`)
    }
    if (!agent.name.trim()) blockers.push(`Agent ${agent.id} has an empty name.`)
    if (!agent.instructions.trim()) blockers.push(`Agent ${agent.id} has empty instructions.`)
    if (agent.archived_at) {
      nonPortable.push(
        `Agent ${agent.id} source is archived at ${agent.archived_at}; its imported instructions remain a snapshot.`,
      )
    }
    const disabledSkills = agent.skills.filter((skill) => !skill.enabled)
    if (disabledSkills.length) {
      nonPortable.push(
        `Agent ${agent.name} has disabled skills that are not projected: ${disabledSkills.map((skill) => skill.name).join(", ")}.`,
      )
    }
    const runtimeFacts = [
      `runtime_mode=${agent.runtime_mode}`,
      agent.model ? `model=${agent.model}` : "",
      agent.thinking_level ? `thinking_level=${agent.thinking_level}` : "",
      agent.custom_args.length ? `custom_args=${agent.custom_args.length}` : "",
      agent.custom_env_key_count ? `custom_env_keys=${agent.custom_env_key_count}` : "",
      agent.composio_toolkit_allowlist_redacted || (agent.composio_toolkit_allowlist?.length ?? 0) > 0
        ? "composio=present"
        : "",
    ].filter(Boolean)
    if (runtimeFacts.length)
      nonPortable.push(`Agent ${agent.name} source runtime is not imported: ${runtimeFacts.join(", ")}.`)
    for (const summary of agent.skills.filter((skill) => skill.enabled)) {
      if (!skills.has(summary.id))
        blockers.push(`Enabled skill ${summary.id} for agent ${agent.id} is missing from the source graph.`)
    }
  }

  for (const skill of snapshot.skills) {
    if (skill.workspace_id !== snapshot.config.workspace_id) {
      blockers.push(`Skill ${skill.id} belongs to workspace ${skill.workspace_id}.`)
    }
    if (!skill.content.trim()) blockers.push(`Skill ${skill.id} has empty SKILL.md content.`)
    for (const file of skill.files) {
      if (file.skill_id !== skill.id)
        blockers.push(`Skill file ${file.id} points to skill ${file.skill_id}, not ${skill.id}.`)
      if (!safeSupportingFilePath(file.path))
        blockers.push(`Skill ${skill.id} has unsafe supporting file path ${JSON.stringify(file.path)}.`)
    }
  }

  const preview = {
    sourceContract: SOURCE_CONTRACT,
    sourceServer: configServerURL(snapshot.config.server_url).origin,
    workspaceID: snapshot.config.workspace_id,
    squadID: snapshot.squad.id,
    squadName: snapshot.squad.name,
    squadDescription: snapshot.squad.description,
    targetNamespace: TARGET_NAMESPACE,
    targetID,
    sourceDigest: sourceDigest(snapshot, mcp.servers, mcp.replacements, mcp.omissions),
    mappingDigest: mappingDigest(mapping),
    members: snapshot.members.map((member) => {
      const agent = member.member_type === "agent" ? agents.get(member.member_id) : undefined
      return {
        id: member.member_id,
        type: member.member_type,
        role: member.role,
        name: agent?.name ?? null,
        leader: member.member_id === snapshot.squad.leader_id,
        targetAgentID: member.member_type === "agent" ? targetAgentID(member.member_id) : null,
      }
    }),
    skills: snapshot.skills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      enabledAgentIDs: snapshot.agents
        .filter((agent) => agent.skills.some((summary) => summary.enabled && summary.id === skill.id))
        .map((agent) => agent.id),
      supportingFiles: skill.files.map((file) => file.path),
      targetSkillID: targetSkillID(skill.id),
    })),
    mcpServers: mcp.servers,
    mcpRepairCandidates: mcp.repairCandidates,
    mcpReplacements: mcp.replacements,
    mcpOmissions: mcp.omissions,
    blockers: [...new Set(blockers)].sort(),
    nonPortable: [...new Set(nonPortable)].sort(),
  }
  return MulticaImportPreviewSchema.parse(preview)
}
