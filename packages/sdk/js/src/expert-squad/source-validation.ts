import {
  type ValidateExpertSquadSourceCapabilitiesInput,
  type ExpertSquadSourceCapabilityContract,
  type ExpertSquadCollaborationDefinition,
  type ExpertSquadSourceAgentOwner,
  type ValidateExpertSquadCollaborationInput,
} from "./definitions.js"
import { default as path } from "node:path"
import { assertCanonicalRelativePath } from "./files.js"
import { type ExpertSquadManifestV2 } from "../expert-squad-manifest-v2.js"
import {
  validateExpertSquadManifestDispatchTopology,
  assertCanonicalCollaborationID,
  projectionCapabilityLeaves,
  assertDistinctCanonicalIDs,
} from "./topology.js"
import { CapabilityRefCodec } from "@opencorvus-ai/util/capability-ref"

// Slash-separated segments support * and ? within a name and ** across directories.
function assertRelativeGlob(pattern: string): void {
  if (
    typeof pattern !== "string" ||
    /[\\:<>"|\p{Cc}]/u.test(pattern) ||
    pattern.split("/").some((part) => !part || part === "." || part === ".." || part.trim() !== part)
  ) {
    throw new Error(`Invalid relative excluded_globs pattern: ${JSON.stringify(pattern)}`)
  }
}

function assertNonEmptyStrings(values: readonly string[], field: string): void {
  if (values.length === 0) throw new Error(`${field} must not be empty`)
  const seen = new Set<string>()
  for (const value of values) {
    if (!value.trim()) throw new Error(`${field} contains an empty value`)
    if (seen.has(value)) throw new Error(`${field} contains duplicate value: ${value}`)
    seen.add(value)
  }
}

export function validateExpertSquadSourceCapabilities(
  input: ValidateExpertSquadSourceCapabilitiesInput,
): ExpertSquadSourceCapabilityContract {
  const { definition } = input
  if (definition.schema_version !== 1) {
    throw new Error("Expert squad source capability schema_version must equal 1")
  }
  if (!path.isAbsolute(definition.source_root_hint)) {
    throw new Error("Expert squad source capability source_root_hint must be absolute")
  }
  assertCanonicalRelativePath(definition.source_pipeline.path)
  if (!definition.source_pipeline.version.trim()) {
    throw new Error("Expert squad source capability source pipeline version must not be empty")
  }

  const manifests = new Map<string, ExpertSquadManifestV2>()
  for (const manifest of input.manifests) {
    validateExpertSquadManifestDispatchTopology(manifest)
    if (manifests.has(manifest.id)) throw new Error(`Duplicate expert squad manifest id: ${manifest.id}`)
    manifests.set(manifest.id, manifest)
  }
  const collaborations = new Map<string, ExpertSquadCollaborationDefinition>()
  for (const collaboration of input.collaborations) {
    validateExpertSquadCollaboration({ definition: collaboration, manifests: input.manifests })
    if (collaborations.has(collaboration.id)) {
      throw new Error(`Duplicate expert squad collaboration id: ${collaboration.id}`)
    }
    collaborations.set(collaboration.id, collaboration)
  }

  const agentProjection = (owner: ExpertSquadSourceAgentOwner, context: string) => {
    const manifest = manifests.get(owner.squad_id)
    if (!manifest) throw new Error(`${context} references unknown squad: ${owner.squad_id}`)
    const { agents } = manifest.capability_projection
    if (!Object.hasOwn(agents, owner.agent_id)) {
      throw new Error(`${context} references unknown agent ${owner.agent_id} in ${owner.squad_id}`)
    }
    return agents[owner.agent_id]!
  }
  const platformSurfaceIDs = new Set<string>()
  for (const surface of definition.platform_surface_definitions) {
    assertCanonicalCollaborationID(surface.id, "Source platform surface id")
    if (platformSurfaceIDs.has(surface.id)) throw new Error(`Duplicate source platform surface id: ${surface.id}`)
    platformSurfaceIDs.add(surface.id)
    if (!surface.description.trim())
      throw new Error(`Source platform surface ${surface.id} description must not be empty`)
  }
  if (platformSurfaceIDs.size === 0) throw new Error("Source platform surface definitions must not be empty")
  const sourceIDs = new Set<string>()
  const sourcePaths = new Set<string>()
  const claimID = (id: string, kind: string) => {
    if (!id.trim()) throw new Error(`${kind} id must not be empty`)
    if (sourceIDs.has(id)) throw new Error(`Duplicate source capability id: ${id}`)
    sourceIDs.add(id)
  }
  const claimSourcePath = (sourcePath: string, kind: string) => {
    assertCanonicalRelativePath(sourcePath)
    if (sourcePaths.has(sourcePath)) {
      throw new Error(`Source path ${sourcePath} is claimed by more than one active ${kind}`)
    }
    sourcePaths.add(sourcePath)
  }
  const assertDigest = (digest: string, field: string) => {
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error(`${field} must be a lowercase SHA-256 digest`)
  }

  for (const closure of definition.imported_closures) {
    claimID(closure.id, "Imported closure")
    claimSourcePath(closure.source, "imported closure")
    assertCanonicalRelativePath(closure.target)
    if (!Number.isInteger(closure.file_count) || closure.file_count < 1) {
      throw new Error(`Imported closure ${closure.id} file_count must be a positive integer`)
    }
    assertDigest(closure.source_sha256, `Imported closure ${closure.id} source_sha256`)
    assertDigest(closure.target_sha256, `Imported closure ${closure.id} target_sha256`)
  }

  for (const replacement of definition.native_replacements) {
    claimID(replacement.id, "Native replacement")
    claimSourcePath(replacement.source, "native replacement")
    if (replacement.owners.length === 0)
      throw new Error(`Native replacement ${replacement.id} owners must not be empty`)
    assertNonEmptyStrings(replacement.surfaces, `Native replacement ${replacement.id} surfaces`)
    const visibleSurfaces = new Set<string>()
    const ownerIDs = new Set<string>()
    for (const owner of replacement.owners) {
      const ownerID = `${owner.squad_id}/${owner.agent_id}`
      if (ownerIDs.has(ownerID)) throw new Error(`Native replacement ${replacement.id} repeats owner: ${ownerID}`)
      ownerIDs.add(ownerID)
      const projection = agentProjection(owner, `Native replacement ${replacement.id}`)
      const manifest = manifests.get(owner.squad_id)!
      for (const ref of projectionCapabilityLeaves(manifest, projection)) {
        if (ref.kind === "tool" || ref.kind === "mcp_tool") {
          visibleSurfaces.add(ref.local_ref)
          visibleSurfaces.add(CapabilityRefCodec.encode(ref))
        }
      }
    }
    for (const surface of replacement.surfaces) {
      if (!visibleSurfaces.has(surface)) {
        throw new Error(`Native replacement ${replacement.id} surface is not projected to its owners: ${surface}`)
      }
    }
  }

  for (const role of definition.role_capabilities) {
    claimID(role.id, "Role capability")
    claimSourcePath(role.source, "role capability")
    const projection = agentProjection(role.owner, `Role capability ${role.id}`)
    const expectedPrefix = `${role.owner.squad_id}/${role.owner.agent_id}/`
    if (!role.target_skill.startsWith(expectedPrefix)) {
      throw new Error(`Role capability ${role.id} target_skill must be agent-local under ${expectedPrefix}`)
    }
    const manifest = manifests.get(role.owner.squad_id)!
    const projectedPackageSkills = projectionCapabilityLeaves(manifest, projection).filter(
      (ref) => ref.kind === "skill" && ref.source === "package",
    )
    if (!projectedPackageSkills.some((ref) => ref.local_ref === role.target_skill)) {
      throw new Error(`Role capability ${role.id} target_skill is not projected to its owner: ${role.target_skill}`)
    }
  }

  for (const asset of definition.pipeline_assets) {
    claimID(`pipeline.${asset.id}`, "Pipeline asset")
    claimSourcePath(asset.source, "pipeline asset")
    if (!Number.isInteger(asset.file_count) || asset.file_count < 1) {
      throw new Error(`Pipeline asset ${asset.id} file_count must be a positive integer`)
    }
    assertDigest(asset.sha256, `Pipeline asset ${asset.id} sha256`)
    if (asset.owners.length === 0) throw new Error(`Pipeline asset ${asset.id} owners must not be empty`)
    const ownerIDs = new Set<string>()
    for (const owner of asset.owners) {
      const ownerKind = (owner as { kind: string }).kind
      if (!["squad", "collaboration", "platform"].includes(ownerKind)) {
        throw new Error(`Pipeline asset ${asset.id} has invalid owner kind: ${ownerKind}`)
      }
      const ownerID =
        owner.kind === "squad"
          ? `squad/${owner.squad_id}`
          : owner.kind === "collaboration"
            ? `collaboration/${owner.collaboration_id}`
            : `platform/${owner.surface_id}`
      if (ownerIDs.has(ownerID)) throw new Error(`Pipeline asset ${asset.id} repeats owner: ${ownerID}`)
      ownerIDs.add(ownerID)
      if (owner.kind === "squad") {
        if (!manifests.has(owner.squad_id)) {
          throw new Error(`Pipeline asset ${asset.id} references unknown squad: ${owner.squad_id}`)
        }
      } else if (owner.kind === "collaboration") {
        if (!collaborations.has(owner.collaboration_id)) {
          throw new Error(`Pipeline asset ${asset.id} references unknown collaboration: ${owner.collaboration_id}`)
        }
      } else if (!platformSurfaceIDs.has(owner.surface_id)) {
        throw new Error(`Pipeline asset ${asset.id} references unknown platform surface: ${owner.surface_id}`)
      }
    }
    if (asset.excluded_globs !== undefined && !Array.isArray(asset.excluded_globs)) {
      throw new Error(`Pipeline asset ${asset.id} excluded_globs must be an array`)
    }
    for (const glob of asset.excluded_globs ?? []) assertRelativeGlob(glob)
  }

  assertNonEmptyStrings(definition.excluded_sources, "Excluded sources")
  for (const excludedSource of definition.excluded_sources) {
    assertCanonicalRelativePath(excludedSource)
    if (sourcePaths.has(excludedSource)) {
      throw new Error(`Source path is both active and excluded: ${excludedSource}`)
    }
  }

  const declaredCollaborationIDs = new Set<string>()
  for (const declared of definition.collaborations) {
    assertCanonicalCollaborationID(declared.id, "Source collaboration id")
    if (declaredCollaborationIDs.has(declared.id)) {
      throw new Error(`Duplicate source collaboration id: ${declared.id}`)
    }
    declaredCollaborationIDs.add(declared.id)
    assertCanonicalRelativePath(declared.definition)
    if (!collaborations.has(declared.id)) {
      throw new Error(`Source capability contract references unknown collaboration: ${declared.id}`)
    }
  }
  for (const collaborationID of collaborations.keys()) {
    if (!declaredCollaborationIDs.has(collaborationID)) {
      throw new Error(`Validated collaboration is absent from the source capability contract: ${collaborationID}`)
    }
  }

  const unavailableIDs = new Set<string>()
  for (const unavailable of definition.unavailable) {
    if (!unavailable.id.trim()) throw new Error("Unavailable source capability id must not be empty")
    if (unavailableIDs.has(unavailable.id)) {
      throw new Error(`Duplicate unavailable source capability id: ${unavailable.id}`)
    }
    unavailableIDs.add(unavailable.id)
    if (!unavailable.reason.trim()) {
      throw new Error(`Unavailable source capability ${unavailable.id} reason must not be empty`)
    }
  }

  const sourceSteps = new Set<string>()
  for (const group of definition.pipeline_groups) {
    claimID(`pipeline-group.${group.id}`, "Pipeline group")
    assertNonEmptyStrings(group.source_steps, `Pipeline group ${group.id} source_steps`)
    for (const sourceStep of group.source_steps) {
      if (sourceSteps.has(sourceStep)) {
        throw new Error(`Source pipeline step is claimed by more than one group: ${sourceStep}`)
      }
      sourceSteps.add(sourceStep)
    }
    assertNonEmptyStrings(group.platform_surfaces, `Pipeline group ${group.id} platform_surfaces`)
    for (const surfaceID of group.platform_surfaces) {
      if (!platformSurfaceIDs.has(surfaceID)) {
        throw new Error(`Pipeline group ${group.id} references unknown platform surface: ${surfaceID}`)
      }
    }
    const bindingIDs = new Set<string>()
    for (const binding of group.stage_bindings) {
      const bindingID = `${binding.collaboration_id}/${binding.stage_id}`
      if (bindingIDs.has(bindingID)) {
        throw new Error(`Pipeline group ${group.id} contains duplicate stage binding: ${bindingID}`)
      }
      bindingIDs.add(bindingID)
      const collaboration = collaborations.get(binding.collaboration_id)
      if (!collaboration) {
        throw new Error(`Pipeline group ${group.id} references unknown collaboration: ${binding.collaboration_id}`)
      }
      if (!collaboration.stages.some((stage) => stage.id === binding.stage_id)) {
        throw new Error(`Pipeline group ${group.id} references unknown collaboration stage: ${bindingID}`)
      }
    }
    for (const unavailableID of group.unavailable_ids) {
      if (!unavailableIDs.has(unavailableID)) {
        throw new Error(`Pipeline group ${group.id} references unknown unavailable capability: ${unavailableID}`)
      }
    }
  }
  return definition
}

/**
 * Validates cross-package identity and evidence contracts. Each collaboration
 * stage names a fixed Squad and its real inputs/outputs; workflow_id is optional
 * reference provenance. Scheduling strategies and independent dispatch counts
 * remain the runtime Orchestrator's judgment. This function does not create
 * Tasks, select a Squad, dispatch an Agent, or execute a workflow.
 */
export function validateExpertSquadCollaboration(
  input: ValidateExpertSquadCollaborationInput,
): ExpertSquadCollaborationDefinition {
  const { definition } = input
  if (definition.schema_version !== 1) throw new Error("Expert squad collaboration schema_version must equal 1")
  if (definition.stage_execution !== "mission_task") {
    throw new Error('Expert squad collaboration stage_execution must equal "mission_task"')
  }
  assertCanonicalCollaborationID(definition.id, "Collaboration id")
  if (!definition.label.trim()) throw new Error("Expert squad collaboration label must not be empty")
  if (definition.stages.length < 1) throw new Error("Expert squad collaboration requires at least one stage")

  const externalInputs = assertDistinctCanonicalIDs(definition.inputs, "Collaboration inputs")
  const requestedOutputs = assertDistinctCanonicalIDs(definition.outputs, "Collaboration outputs")
  const manifests = new Map<string, ExpertSquadManifestV2>()
  for (const manifest of input.manifests) {
    if (manifests.has(manifest.id)) throw new Error(`Duplicate expert squad manifest id: ${manifest.id}`)
    validateExpertSquadManifestDispatchTopology(manifest)
    manifests.set(manifest.id, manifest)
  }

  const stageIDs = new Set<string>()
  const producedByStage = new Map<string, string>()
  const availableEvidence = new Map<string, Set<string>>()
  for (const stage of definition.stages) {
    assertCanonicalCollaborationID(stage.id, "Collaboration stage id")
    assertCanonicalCollaborationID(stage.squad_id, `Collaboration stage ${stage.id} squad_id`)
    if (stage.workflow_id !== undefined)
      assertCanonicalCollaborationID(stage.workflow_id, `Collaboration stage ${stage.id} workflow_id`)
    if (stageIDs.has(stage.id)) throw new Error(`Duplicate collaboration stage id: ${stage.id}`)
    stageIDs.add(stage.id)

    const dependencies = assertDistinctCanonicalIDs(stage.depends_on, `Collaboration stage ${stage.id} depends_on`)
    for (const dependency of dependencies) {
      if (!availableEvidence.has(dependency)) {
        throw new Error(`Collaboration stage ${stage.id} depends on unknown or later stage: ${dependency}`)
      }
    }

    const manifest = manifests.get(stage.squad_id)
    if (!manifest) throw new Error(`Collaboration stage ${stage.id} references unknown squad: ${stage.squad_id}`)
    const workflows = manifest.capability_projection.virtual_workflows
    if (stage.workflow_id !== undefined && (!workflows || !Object.hasOwn(workflows, stage.workflow_id))) {
      throw new Error(
        `Collaboration stage ${stage.id} references unknown workflow ${stage.workflow_id} in squad ${stage.squad_id}`,
      )
    }
    const inheritedEvidence = new Set(externalInputs)
    for (const dependency of dependencies) {
      for (const evidence of availableEvidence.get(dependency) ?? []) inheritedEvidence.add(evidence)
    }
    const consumed = assertDistinctCanonicalIDs(stage.consumes, `Collaboration stage ${stage.id} consumes`)
    for (const evidence of consumed) {
      if (!inheritedEvidence.has(evidence)) {
        throw new Error(`Collaboration stage ${stage.id} consumes disconnected evidence: ${evidence}`)
      }
    }

    const produced = assertDistinctCanonicalIDs(stage.produces, `Collaboration stage ${stage.id} produces`)
    if (produced.size === 0) throw new Error(`Collaboration stage ${stage.id} must produce visible evidence`)
    for (const evidence of produced) {
      const previousOwner = producedByStage.get(evidence)
      if (previousOwner) {
        throw new Error(`Collaboration evidence ${evidence} is produced by both ${previousOwner} and ${stage.id}`)
      }
      producedByStage.set(evidence, stage.id)
    }
    availableEvidence.set(stage.id, new Set([...inheritedEvidence, ...produced]))
  }

  for (const output of requestedOutputs) {
    if (!producedByStage.has(output)) throw new Error(`Collaboration output is not produced by any stage: ${output}`)
  }
  return definition
}
