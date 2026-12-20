import z from "zod"
import { ExpertSquadIDSchema } from "../id"
import { RUNTIME_TEMPLATE_IDS } from "../../agent/runtime-template-id"
import { ExpertSquadVersionSchema } from "../version"

// UUID means Universally Unique Identifier; Multica uses UUIDs as stable source identities.
export const UUID = z.string().uuid()
const Timestamp = z.string().min(1)
const NullableUUID = UUID.nullable()
const NullableTimestamp = Timestamp.nullable()

const MulticaBackendOverrides = z
  .object({
    openclaw: z
      .object({
        binary_path: z.string().optional(),
        state_dir: z.string().optional(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict()

const MulticaWatchedWorkspaceSchema = z
  .object({
    id: UUID,
    name: z.string(),
  })
  .strict()

export const MulticaConfigSchema = z
  .object({
    server_url: z.string().url(),
    app_url: z.string().url().optional(),
    workspace_id: UUID,
    token: z.string().startsWith("mul_").min(8),
    watched_workspaces: z.array(MulticaWatchedWorkspaceSchema).optional(),
    backends: MulticaBackendOverrides.nullable().optional(),
    profile_command_overrides: z.record(z.string(), z.string()).nullable().optional(),
  })
  .strict()

const MulticaSquadMemberReferenceSchema = z
  .object({
    member_type: z.enum(["agent", "member"]),
    member_id: UUID,
    role: z.string(),
  })
  .strict()

export const MulticaSquadSchema = z
  .object({
    id: UUID,
    workspace_id: UUID,
    name: z.string(),
    description: z.string(),
    instructions: z.string(),
    avatar_url: z.string().nullable(),
    leader_id: UUID,
    creator_id: UUID,
    created_at: Timestamp,
    updated_at: Timestamp,
    archived_at: NullableTimestamp,
    archived_by: NullableUUID,
    member_count: z.number().int().nonnegative(),
    member_preview: z.array(MulticaSquadMemberReferenceSchema),
  })
  .strict()

export const MulticaSquadMemberSchema = z
  .object({
    id: UUID,
    squad_id: UUID,
    member_type: z.enum(["agent", "member"]),
    member_id: UUID,
    role: z.string(),
    created_at: Timestamp,
  })
  .strict()

const MulticaAgentSkillSummarySchema = z
  .object({
    id: UUID,
    name: z.string(),
    description: z.string(),
    enabled: z.boolean(),
  })
  .strict()

export const MulticaAgentSchema = z
  .object({
    id: UUID,
    workspace_id: UUID,
    runtime_id: UUID,
    name: z.string(),
    description: z.string(),
    instructions: z.string(),
    avatar_url: z.string().nullable(),
    runtime_mode: z.enum(["local", "cloud"]),
    runtime_config: z.unknown(),
    custom_args: z.array(z.string()),
    mcp_config: z.unknown(),
    has_custom_env: z.boolean(),
    custom_env_key_count: z.number().int().nonnegative(),
    mcp_config_redacted: z.boolean(),
    visibility: z.string(),
    permission_mode: z.enum(["private", "public_to"]),
    invocation_targets: z.array(z.unknown()),
    status: z.string(),
    max_concurrent_tasks: z.number().int().nonnegative(),
    model: z.string(),
    thinking_level: z.string(),
    composio_toolkit_allowlist: z.array(z.string()).nullable().optional(),
    composio_toolkit_allowlist_redacted: z.boolean().optional(),
    owner_id: NullableUUID,
    skills: z.array(MulticaAgentSkillSummarySchema),
    created_at: Timestamp,
    updated_at: Timestamp,
    archived_at: NullableTimestamp,
    archived_by: NullableUUID,
  })
  .strict()

const MulticaSkillFileSchema = z
  .object({
    id: UUID,
    skill_id: UUID,
    path: z.string(),
    content: z.string(),
    created_at: Timestamp,
    updated_at: Timestamp,
  })
  .strict()

export const MulticaSkillSchema = z
  .object({
    id: UUID,
    workspace_id: UUID,
    name: z.string(),
    description: z.string(),
    content: z.string(),
    config: z.unknown(),
    created_by: NullableUUID,
    created_at: Timestamp,
    updated_at: Timestamp,
    files: z.array(MulticaSkillFileSchema),
  })
  .strict()

export const MulticaSourceSquadCatalogSchema = z.array(MulticaSquadSchema)

const MulticaSquadCatalogEntrySchema = MulticaSquadSchema.omit({ member_preview: true })
  .extend({
    installed: z.boolean().describe("Whether the exact canonical target manifest ID already exists in the catalog"),
    members: z.array(MulticaSquadMemberReferenceSchema),
  })
  .strict()

export const MulticaSquadCatalogSchema = z.array(MulticaSquadCatalogEntrySchema)

const MulticaPreviewMemberSchema = z
  .object({
    id: UUID,
    type: z.enum(["agent", "member"]),
    role: z.string(),
    name: z.string().nullable(),
    leader: z.boolean(),
    targetAgentID: z.string().nullable(),
  })
  .strict()

const MulticaPreviewSkillSchema = z
  .object({
    id: UUID,
    name: z.string(),
    enabledAgentIDs: z.array(UUID),
    supportingFiles: z.array(z.string()),
    targetSkillID: z.string(),
  })
  .strict()

const MulticaPreviewMcpCapabilitiesSchema = z
  .object({
    tools: z.array(z.string()),
    prompts: z.array(z.string()),
    resources: z.array(z.string()),
  })
  .strict()

export const MulticaPreviewMcpServerSchema = z
  .object({
    agentID: UUID,
    sourceName: z.string().min(1),
    targetServerID: ExpertSquadIDSchema,
    url: z.string().url(),
    transport: z.enum(["streamable-http", "sse"]),
    capabilities: MulticaPreviewMcpCapabilitiesSchema,
  })
  .strict()

const MulticaMcpReplacementTargetSchema = z.literal("opencorvus-browser")
const MulticaRuntimeTemplateSchema = z.enum(RUNTIME_TEMPLATE_IDS)

export function compareMcpReplacementIdentity(
  leftAgentID: string,
  leftSourceName: string,
  rightAgentID: string,
  rightSourceName: string,
): number {
  if (leftAgentID !== rightAgentID) return leftAgentID < rightAgentID ? -1 : 1
  if (leftSourceName !== rightSourceName) return leftSourceName < rightSourceName ? -1 : 1
  return 0
}

const MulticaOpenCorvusMcpReplacementSchema = z
  .object({
    source_agent_id: UUID,
    source_server_name: z.string().min(1),
    target: MulticaMcpReplacementTargetSchema,
  })
  .strict()

const MulticaOpenCorvusMcpReplacementListSchema = z
  .array(MulticaOpenCorvusMcpReplacementSchema)
  .superRefine((values, ctx) => {
    for (const [index, value] of values.entries()) {
      const previous = values[index - 1]
      if (
        previous &&
        compareMcpReplacementIdentity(
          previous.source_agent_id,
          previous.source_server_name,
          value.source_agent_id,
          value.source_server_name,
        ) >= 0
      ) {
        ctx.addIssue({
          code: "custom",
          path: [index],
          message: "mcp_replacements must be canonically sorted and unique by source agent and server",
        })
      }
    }
  })

const MulticaOpenCorvusMcpOmissionSchema = z
  .object({
    source_agent_id: UUID,
    source_server_name: z.string().refine((value) => value.trim().length > 0, "source_server_name must not be blank"),
    reason: z.string().trim().min(1),
  })
  .strict()

const MulticaOpenCorvusMcpOmissionListSchema = z
  .array(MulticaOpenCorvusMcpOmissionSchema)
  .superRefine((values, ctx) => {
    for (const [index, value] of values.entries()) {
      const previous = values[index - 1]
      if (
        previous &&
        compareMcpReplacementIdentity(
          previous.source_agent_id,
          previous.source_server_name,
          value.source_agent_id,
          value.source_server_name,
        ) >= 0
      ) {
        ctx.addIssue({
          code: "custom",
          path: [index],
          message: "mcp_omissions must be canonically sorted and unique by source agent and server",
        })
      }
    }
  })

const MulticaOpenCorvusAgentMappingSchema = z
  .object({
    base_role: MulticaRuntimeTemplateSchema,
  })
  .strict()

export const MulticaPreviewMcpReplacementSchema = z
  .object({
    agentID: UUID,
    sourceName: z.string().min(1),
    target: MulticaMcpReplacementTargetSchema,
    targetToolRefs: z.array(z.string().regex(/^browser_[a-z0-9_]+$/)),
  })
  .strict()

export const MulticaPreviewMcpOmissionSchema = z
  .object({
    agentID: UUID,
    sourceName: z.string().min(1),
    reason: z.string().min(1),
  })
  .strict()

const MulticaWorkflowDependencyListSchema = z.array(ExpertSquadIDSchema).superRefine((values, ctx) => {
  for (const [index, value] of values.entries()) {
    if (index > 0 && values[index - 1]! >= value) {
      ctx.addIssue({ code: "custom", path: [index], message: "depends_on must be canonically sorted and unique" })
    }
  }
})

const MulticaOpenCorvusWorkflowNodeSchema = z
  .object({
    source_agent_id: UUID,
    description: z.string().trim().min(1),
    depends_on: MulticaWorkflowDependencyListSchema,
    when: z.string().trim().min(1).optional(),
    repeat_until: z.string().trim().min(1).optional(),
  })
  .strict()

const MulticaOpenCorvusWorkflowSchema = z
  .object({
    label: z.string().trim().min(1),
    description: z.string().trim().min(1),
    strategy: z.enum(["adaptive", "dag", "loop", "choice"]).optional(),
    guidance: z.string().trim().min(1).optional(),
    nodes: z.record(ExpertSquadIDSchema, MulticaOpenCorvusWorkflowNodeSchema).default({}),
  })
  .strict()

export const MulticaOpenCorvusMappingSchema = z
  .object({
    mcp_replacements: MulticaOpenCorvusMcpReplacementListSchema,
    mcp_omissions: MulticaOpenCorvusMcpOmissionListSchema,
    agents: z.record(UUID, MulticaOpenCorvusAgentMappingSchema),
    virtual_workflows: z.record(ExpertSquadIDSchema, MulticaOpenCorvusWorkflowSchema).default({}),
  })
  .strict()

export const MulticaImportPreviewSchema = z
  .object({
    sourceContract: z.literal("multica-api/v0.4"),
    sourceServer: z.string().url(),
    workspaceID: UUID,
    squadID: UUID,
    squadName: z.string(),
    squadDescription: z.string(),
    targetNamespace: z.literal("multica"),
    targetID: z.string(),
    sourceDigest: z.string().regex(/^[a-f0-9]{64}$/),
    mappingDigest: z.string().regex(/^[a-f0-9]{64}$/),
    members: z.array(MulticaPreviewMemberSchema),
    skills: z.array(MulticaPreviewSkillSchema),
    mcpServers: z.array(MulticaPreviewMcpServerSchema),
    mcpRepairCandidates: z.array(MulticaPreviewMcpReplacementSchema),
    mcpReplacements: z.array(MulticaPreviewMcpReplacementSchema),
    mcpOmissions: z.array(MulticaPreviewMcpOmissionSchema),
    blockers: z.array(z.string()),
    nonPortable: z.array(z.string()),
  })
  .strict()

export const MulticaImportResultSchema = z
  .object({
    namespace: z.literal("multica"),
    id: z.string(),
    version: ExpertSquadVersionSchema,
    packageDigest: z.string().regex(/^[a-f0-9]{64}$/),
    targetRoot: z.string(),
    mutationOperation: z.enum(["installed", "unchanged"]),
    sourceDigest: z.string().regex(/^[a-f0-9]{64}$/),
    mappingDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()

export type MulticaConfig = z.infer<typeof MulticaConfigSchema>
type MulticaSquad = z.infer<typeof MulticaSquadSchema>
export type MulticaSquadMember = z.infer<typeof MulticaSquadMemberSchema>
type MulticaAgent = z.infer<typeof MulticaAgentSchema>
type MulticaSkill = z.infer<typeof MulticaSkillSchema>
export type MulticaOpenCorvusMapping = z.infer<typeof MulticaOpenCorvusMappingSchema>
export type MulticaImportPreview = z.infer<typeof MulticaImportPreviewSchema>
export type MulticaImportResult = z.infer<typeof MulticaImportResultSchema>

export type MulticaSnapshot = {
  retrieval: { bytes: number; responses: number }
  config: MulticaConfig
  squad: MulticaSquad
  members: MulticaSquadMember[]
  agents: MulticaAgent[]
  skills: MulticaSkill[]
}
