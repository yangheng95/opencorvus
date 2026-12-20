import {
  PLATFORM_ARTIFACT_DISCOVERY_TOOL_IDS,
  PLATFORM_ARTIFACT_PUBLISH_TOOL_IDS,
  PLATFORM_ARTIFACT_TOOL_IDS,
} from "../platform-artifact-tool-ids.js"
import { type ExpertSquadManifestV2, ExpertSquadManifestV2Schema } from "../expert-squad-manifest-v2.js"
import { default as z } from "zod"

export const EXPERT_SQUAD_MANIFEST_PATH = "expert-squad.jsonc"

export const EXPERT_SQUAD_ASSETS_DIRECTORY = "assets"

export const EXPERT_SQUAD_PLATFORM_ARTIFACT_DISCOVERY_TOOL_IDS = PLATFORM_ARTIFACT_DISCOVERY_TOOL_IDS

export const EXPERT_SQUAD_PLATFORM_ARTIFACT_PUBLISH_TOOL_IDS = PLATFORM_ARTIFACT_PUBLISH_TOOL_IDS

export const EXPERT_SQUAD_PLATFORM_ARTIFACT_TOOL_IDS = PLATFORM_ARTIFACT_TOOL_IDS

export type ExpertSquadPackageFile = string | Uint8Array

/**
 * Package prompts extend the platform Agent-fact and physical-Turn protocol
 * selected by each base role. This authoring definition does not own a
 * terminal report/finalizer schema, Host observations, execution liveness, or
 * Task acceptance state.
 */
export interface ExpertSquadPackageDefinition {
  manifest: ExpertSquadManifestV2
  files: Readonly<Record<string, ExpertSquadPackageFile>>
}

export const ExpertSquadTextPackageDefinitionSchema = z
  .object({
    manifest: ExpertSquadManifestV2Schema,
    files: z.record(z.string(), z.string()),
  })
  .strict()

export type ExpertSquadTextPackageDefinition = z.output<typeof ExpertSquadTextPackageDefinitionSchema>

export interface WriteExpertSquadPackageInput {
  directory: string
  definition: ExpertSquadPackageDefinition
}

export interface WriteExpertSquadPackageResult {
  directory: string
  files: string[]
}

/**
 * ID means Identifier. Evidence keys name visible semantic evidence classes
 * and dependency topology, not concrete inventories, locators, payload
 * transport, hidden workflow state, or tool IDs. Each receiving stage is one
 * fixed-profile Mission Task. Mission imports exact predecessor locators while
 * creating that Task; Agents then discover and read the target-owned imported
 * Engine Artifacts through the platform Artifact tools above.
 */
export interface ExpertSquadCollaborationStage {
  id: string
  squad_id: string
  workflow_id?: string
  depends_on: readonly string[]
  consumes: readonly string[]
  produces: readonly string[]
}

export interface ExpertSquadCollaborationDefinition {
  schema_version: 1
  stage_execution: "mission_task"
  id: string
  label: string
  inputs: readonly string[]
  outputs: readonly string[]
  stages: readonly ExpertSquadCollaborationStage[]
}

export interface ValidateExpertSquadCollaborationInput {
  definition: ExpertSquadCollaborationDefinition
  manifests: readonly ExpertSquadManifestV2[]
}

export interface ExpertSquadSourceImportedClosure {
  id: string
  source: string
  target: string
  file_count: number
  source_sha256: string
  target_sha256: string
  normalization?: string
}

export interface ExpertSquadSourceAgentOwner {
  squad_id: string
  agent_id: string
}

export interface ExpertSquadSourceNativeReplacement {
  id: string
  source: string
  owners: readonly ExpertSquadSourceAgentOwner[]
  surfaces: readonly string[]
}

export interface ExpertSquadSourceRoleCapability {
  id: string
  source: string
  owner: ExpertSquadSourceAgentOwner
  target_skill: string
}

export type ExpertSquadSourcePipelineOwner =
  | { kind: "squad"; squad_id: string }
  | { kind: "collaboration"; collaboration_id: string }
  | { kind: "platform"; surface_id: string }

export interface ExpertSquadSourcePipelineAsset {
  id: string
  source: string
  file_count: number
  sha256: string
  owners: readonly ExpertSquadSourcePipelineOwner[]
  excluded_globs?: readonly string[]
  disposition?: string
}

export interface ExpertSquadSourcePipelineGroup {
  id: string
  source_steps: readonly string[]
  stage_bindings: ReadonlyArray<{ collaboration_id: string; stage_id: string }>
  platform_surfaces: readonly string[]
  unavailable_ids: readonly string[]
}

export interface ExpertSquadSourceCapabilityContract {
  schema_version: 1
  source_root_hint: string
  source_pipeline: {
    path: string
    version: string
  }
  excluded_sources: readonly string[]
  platform_surface_definitions: ReadonlyArray<{ id: string; description: string }>
  imported_closures: readonly ExpertSquadSourceImportedClosure[]
  native_replacements: readonly ExpertSquadSourceNativeReplacement[]
  role_capabilities: readonly ExpertSquadSourceRoleCapability[]
  pipeline_assets: readonly ExpertSquadSourcePipelineAsset[]
  collaborations: ReadonlyArray<{ id: string; definition: string }>
  pipeline_groups: readonly ExpertSquadSourcePipelineGroup[]
  unavailable: ReadonlyArray<{ id: string; reason: string }>
}

export interface ValidateExpertSquadSourceCapabilitiesInput {
  definition: ExpertSquadSourceCapabilityContract
  collaborations: readonly ExpertSquadCollaborationDefinition[]
  manifests: readonly ExpertSquadManifestV2[]
}
