import z from "zod"
import { isConversationMcpRef } from "@opencorvus-ai/util/conversation-mcp-ref"
import { isModelReference } from "@/provider/model-ref"
import { McpConfigSchema } from "./mcp-schema"

export const ModelId = z
  .string()
  .refine(isModelReference, {
    message: 'Model must be in the format "provider/model".',
  })
  .meta({ $ref: "https://models.dev/model-schema.json#/$defs/Model" })

export const SecurityPresetSchema = z.enum(["read-only", "auto", "full-access"])

export type SecurityPreset = z.infer<typeof SecurityPresetSchema>

export const McpLocal = McpConfigSchema.McpLocal

export const McpStaticCredential = McpConfigSchema.McpStaticCredential

export type McpStaticCredential = McpConfigSchema.McpStaticCredential

export const Mcp = McpConfigSchema.Mcp

export type Mcp = McpConfigSchema.Mcp

export const PermissionAction = z.enum(["allow", "deny"]).meta({
  ref: "PermissionActionConfig",
})

export type PermissionAction = z.infer<typeof PermissionAction>

export const PermissionObject = z.record(z.string(), PermissionAction).meta({
  ref: "PermissionObjectConfig",
})

export type PermissionObject = z.infer<typeof PermissionObject>

export const PermissionRule = z.union([PermissionAction, PermissionObject]).meta({
  ref: "PermissionRuleConfig",
})

export type PermissionRule = z.infer<typeof PermissionRule>

export const Permission = z
  .union([
    // Last matching rule wins. Start with the authored map so named fields
    // and wildcard fields retain their relative positions during validation.
    z.record(z.string(), PermissionRule).and(
      z.looseObject({
        todo: PermissionAction.optional(),
        question: PermissionAction.optional(),
        webfetch: PermissionAction.optional(),
        websearch: PermissionAction.optional(),
        external_code_search: PermissionAction.optional(),
        doom_loop: PermissionAction.optional(),
      }),
    ),
    PermissionAction,
  ])
  .meta({
    ref: "PermissionConfig",
  })

export type Permission = z.infer<typeof Permission>

export const PrimaryAssistantID = z.enum(["coding", "chat", "control", "mission"])

export const SELECTABLE_DEFAULT_AGENT_IDS = ["coding"] as const

export const SelectableDefaultAgentID = z.enum(SELECTABLE_DEFAULT_AGENT_IDS, {
  error: `default_agent must be a selectable non-hidden primary assistant (${SELECTABLE_DEFAULT_AGENT_IDS.join(", ")}).`,
})

export const Command = z.strictObject({
  template: z.string(),
  description: z.string().optional(),
  agent: PrimaryAssistantID.optional(),
  model: ModelId.optional(),
})

export type Command = z.infer<typeof Command>

export const Skills = z.strictObject({
  paths: z.array(z.string()).optional().describe("Additional paths to skill folders"),
  urls: z
    .array(z.string())
    .optional()
    .describe("URLs to fetch skills from (e.g., https://example.com/.well-known/skills/)"),
})

export type Skills = z.infer<typeof Skills>

export const PackageUpdates = z
  .object({
    server_url: z
      .string()
      .url()
      .refine(
        (value) => {
          if (!URL.canParse(value)) return false
          const parsed = new URL(value)
          return ["http:", "https:"].includes(parsed.protocol) && !parsed.search && !parsed.hash
        },
        {
          message: "package_updates.server_url must use http:// or https:// without query parameters or fragments.",
        },
      )
      .describe("Base URL for the OpenCorvus Expert Squad and Skill update service"),
  })
  .strict()

export type PackageUpdates = z.infer<typeof PackageUpdates>

export const NativeAgentOverride = z
  .object({
    model: ModelId.optional(),
    variant: z
      .string()
      .optional()
      .describe("Default model variant for this agent (applies only when using the agent's configured model)."),
    temperature: z.number().optional(),
    top_p: z.number().optional(),
    prompt: z.string().optional(),
    prompt_append: z
      .string()
      .optional()
      .describe("Additional instructions appended after a code-owned stage-agent core prompt."),
    description: z.string().optional().describe("Description of when to use the agent"),
    options: z.record(z.string(), z.unknown()).optional(),
    color: z
      .union([
        z.string().regex(/^#[0-9a-fA-F]{6}$/, "Invalid hex color format"),
        z.enum(["primary", "secondary", "accent", "success", "warning", "error", "info"]),
      ])
      .optional()
      .describe("Hex color code (e.g., #FF5733) or theme color (e.g., primary)"),
    steps: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Maximum number of agentic iterations before forcing text-only response"),
    permission: Permission.optional(),
  })
  .strict()
  .meta({
    ref: "NativeAgentOverride",
  })

export type NativeAgentOverride = z.infer<typeof NativeAgentOverride>

export const MemoryAgentOverride = NativeAgentOverride.omit({ model: true }).meta({ ref: "MemoryAgentOverride" })

export type MemoryAgentOverride = z.infer<typeof MemoryAgentOverride>

export const ConversationCapabilityDomainPolicy = z.enum(["auto", "explicit"])

export type ConversationCapabilityDomainPolicy = z.output<typeof ConversationCapabilityDomainPolicy>

export const ConversationMcpRef = z.string().min(1, { abort: true }).refine(isConversationMcpRef, {
  message: "An MCP assignment requires a connection name without leading or trailing whitespace.",
})

function capabilityDomain(ref: z.ZodString) {
  return z
    .object({
      policy: ConversationCapabilityDomainPolicy.optional(),
      enabled: z.array(ref).optional(),
      disabled: z.array(ref).optional(),
    })
    .strict()
}

export const ConversationCapabilityDomainConfig = capabilityDomain(z.string().trim().min(1))

export type ConversationCapabilityDomainConfig = z.output<typeof ConversationCapabilityDomainConfig>

export const PrimaryAssistantAgentCapabilities = z
  .object({
    skills: ConversationCapabilityDomainConfig.optional(),
    mcp_servers: capabilityDomain(ConversationMcpRef).optional(),
  })
  .strict()

export type PrimaryAssistantAgentCapabilities = z.output<typeof PrimaryAssistantAgentCapabilities>

export const PrimaryAssistantCapabilities = z
  .object({
    chat: PrimaryAssistantAgentCapabilities.optional(),
    work: PrimaryAssistantAgentCapabilities.optional(),
  })
  .strict()

export type PrimaryAssistantCapabilities = z.output<typeof PrimaryAssistantCapabilities>

export const GlobalMemoryTokenLimit = z.number().int().min(100).max(4_000).default(1_500)

const HabitGuardModeSchema = z.enum(["intercept", "advisory", "off"]).meta({ ref: "HabitGuardMode" })
export type HabitGuardMode = z.infer<typeof HabitGuardModeSchema>

export const HabitGuardConfigSchema = z
  .object({
    mode: HabitGuardModeSchema.default("intercept").describe(
      "Habit-grounded delivery quality review mode: 'intercept' requests automatic repair before delivery, 'advisory' attaches a visible warning without auto-rework, 'off' disables review.",
    ),
    max_interceptions: z
      .number()
      .int()
      .min(1)
      .max(3)
      .default(2)
      .describe(
        "Maximum automatic rework interceptions per user turn before delivering honestly with remaining notes.",
      ),
    model: z
      .string()
      .min(1)
      .refine(isModelReference, {
        message: 'Model must be in the format "provider/model".',
      })
      .optional()
      .describe("Optional provider/model override ('provider/model') for the streaming Habit Delivery Guard reviewer."),
  })
  .strict()
  .meta({ ref: "HabitGuardConfig" })
