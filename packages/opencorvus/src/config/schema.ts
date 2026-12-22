import { SandboxModeSchema as SandboxMode } from "@/sandbox/mode"
import { PermissionMode } from "@/permission/mode"
import { Log } from "../util/log"
import path from "path"
import z from "zod"
import { ModelsDev } from "../provider/models"
import { isConversationMcpRef } from "@opencorvus-ai/util/conversation-mcp-ref"
import { DeclarativeHookMapSchema } from "@/hooks/matcher"
import { ConfigPaths } from "./paths"
import { ChannelCatalog, buildChannelSchema } from "@/channel/catalog"
import { AgentRoleContract } from "@/agent/role-contract"
import { PromptProfileConfigSchema, PromptProfileOverlaySchema } from "@/agent/prompt-profile"
import { isModelReference } from "@/provider/model-ref"
import { BrowserUseConfigSchema } from "@/browser-use/protocol"
import { ComputerUseConfigSchema } from "@/computer-use/protocol"
import { McpConfigSchema } from "./mcp-schema"
import { SkillMountOverlaySchema, SkillMountProjectConfigSchema } from "@/skill/mount-config"
import {
  ExpertSquadRuntimeOverridesSchema,
  ExpertSquadRuntimeOverlaysSchema,
  RuntimeTemplateOverridesSchema,
  RuntimeTemplateOverlaysSchema,
} from "@/agent/runtime-override"

export const ModelId = z
  .string()
  .refine(isModelReference, {
    message: 'Model must be in the format "provider/model".',
  })
  .meta({ $ref: "https://models.dev/model-schema.json#/$defs/Model" })

export const DEFAULT_MODEL = "openai/gpt-5.5"

export type ConfigLoadOptions = {
  persistMigrations?: boolean
  projectOwnedSource?: "project" | "non-project"
  base?: Info
}

export const CONFIG_SCHEMA_URL = "https://opencorvus.ai/config.json"

const NonProjectOwnedConfigBoundary = z
  .object({
    skill_mounts: z.never().optional(),
    primary_assistant_capabilities: z.never().optional(),
    local_environment: z.never().optional(),
  })
  .passthrough()

const ProjectWritableConfigBoundary = z
  .object({
    execution_capacity: z.never().optional(),
    trusted_hook_projects: z.never().optional(),
  })
  .passthrough()

export function assertProjectOwnedConfigSource(data: unknown, source: string, loadOptions?: ConfigLoadOptions) {
  const parsed =
    loadOptions?.projectOwnedSource === "project"
      ? ProjectWritableConfigBoundary.safeParse(data)
      : NonProjectOwnedConfigBoundary.safeParse(data)
  if (parsed.success) return
  throw new InvalidError({ path: source, issues: parsed.error.issues })
}

// Managed settings directory for enterprise deployments (highest priority, admin-controlled)
// These settings override all user and project settings
function systemManagedConfigDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  switch (platform) {
    case "darwin":
      return "/Library/Application Support/opencorvus"
    case "win32":
      return path.win32.join(env.ProgramData || env.PROGRAMDATA || "C:\\ProgramData", "opencorvus")
    default:
      return "/etc/opencorvus"
  }
}

export function managedConfigDir(options?: {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
}): string {
  const env = options?.env ?? process.env
  return env.OPENCORVUS_TEST_MANAGED_CONFIG_DIR || systemManagedConfigDir(options?.platform ?? process.platform, env)
}

const SecurityPresetSchema = z.enum(["read-only", "auto", "full-access"])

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

export const Command = z.object({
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
      .refine((value) => URL.canParse(value) && ["http:", "https:"].includes(new URL(value).protocol), {
        message: "package_updates.server_url must use http:// or https://.",
      })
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
    options: z.record(z.string(), z.any()).optional(),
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

// Session overlay: the EXACT subset of config a session may override
// (decision §6-1, widest set). `.strict()` is the pinned-invariant guard
// Role grants, permission rules, provider credentials, MCP and filesystem
// exceptions stay outside this surface. Managed limits also apply on reads.
// Every overlay value is `.nullable()`: a session overlay is an RFC 7396
// merge-patch, so `null` is a first-class, schema-validated "delete this
// override" signal (NOT an out-of-band `as never`). This keeps the gate
// (Overlay) and the merge API (mergeOverlay) in lockstep.
const OverlayAgent = z
  .object({
    // ModelId reused from the single source so model format stays in sync.
    model: ModelId.nullable().optional(),
    // variant selects a model variant for the agent's configured model — it
    // is part of the model-selection family opened by decision §6-1.
    variant: z.string().nullable().optional(),
    temperature: z.number().nullable().optional(),
    top_p: z.number().nullable().optional(),
    prompt: z.string().nullable().optional(),
    prompt_append: z.string().nullable().optional(),
  })
  .strict()

// Exact session-overridable surface (decision §6-1 "widest"; spec §5/§13):
// model + variant + temperature + top_p + agent prompt/prompt_append, plus
// the system-scope prompt record (same shape as Info.prompt by design — a
// session may override any prompt slot; prompts carry no security/cost
// boundary, unlike the .strict()-excluded permission/tools/mcp/provider).
export const Overlay = z
  .object({
    security_preset: SecurityPresetSchema.nullable().optional(),
    permission_mode: PermissionMode.nullable().optional(),
    sandbox: z.object({ mode: SandboxMode.nullable().optional() }).strict().nullable().optional(),
    model: ModelId.nullable().optional(),
    prompt: z.record(z.string(), z.string().nullable()).nullable().optional(),
    prompt_profile: z
      .lazy(() => PromptProfileOverlaySchema)
      .nullable()
      .optional(),
    skill_mounts: SkillMountOverlaySchema.nullable().optional(),
    runtime_templates: RuntimeTemplateOverlaysSchema.nullable().optional(),
    expert_squads: ExpertSquadRuntimeOverlaysSchema.nullable().optional(),
    agent: z
      .object({
        coding: OverlayAgent.nullable().optional(),
        chat: OverlayAgent.nullable().optional(),
        control: OverlayAgent.nullable().optional(),
        mission: OverlayAgent.nullable().optional(),
        title: OverlayAgent.nullable().optional(),
        summary: OverlayAgent.nullable().optional(),
        compaction: OverlayAgent.nullable().optional(),
        orchestrator: OverlayAgent.nullable().optional(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict()
  .superRefine((overlay, ctx) => {
    for (const [agentID, agentConfig] of Object.entries(overlay.agent ?? {})) {
      if (!agentConfig) continue
      const role = AgentRoleContract.get(agentID)
      if (role.promptConfigMode === "append" && agentConfig.prompt !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["agent", agentID, "prompt"],
          message: `configOverlay.agent.${agentID}.prompt is invalid for append-mode agents; use prompt_append.`,
        })
      }
      if (
        role.promptConfigMode === "none" &&
        (agentConfig.prompt !== undefined || agentConfig.prompt_append !== undefined)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["agent", agentID],
          message: `configOverlay.agent.${agentID} prompt configuration is not editable.`,
        })
      }
    }
  })

export type Overlay = z.output<typeof Overlay>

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

export const Server = z
  .object({
    port: z.number().int().positive().optional().describe("Port to listen on"),
    hostname: z.string().optional().describe("Hostname to listen on"),
    publicUrl: z.string().optional().describe("Public base URL used for externally visible attachment links"),
    mdns: z.boolean().optional().describe("Enable mDNS service discovery"),
    mdnsDomain: z.string().optional().describe("Custom domain name for mDNS service"),
    cors: z.array(z.string()).optional().describe("Additional domains to allow for CORS"),
  })
  .strict()
  .meta({
    ref: "ServerConfig",
  })

const ChannelShape = Object.fromEntries(
  ChannelCatalog.map((channel) => [
    channel.id,
    buildChannelSchema(channel.id, `${channel.schemaName}ChannelConfig`).optional(),
  ]),
) as Record<(typeof ChannelCatalog)[number]["id"], z.ZodOptional<ReturnType<typeof buildChannelSchema>>>

export const Channel = z.object(ChannelShape).strict().meta({
  ref: "ChannelConfig",
})

export const MIN_PROVIDER_TIMEOUT_MS = 300_000

export const Provider = ModelsDev.Provider.partial()
  .extend({
    whitelist: z.array(z.string()).optional(),
    blacklist: z.array(z.string()).optional(),
    models: z
      .record(
        z.string(),
        ModelsDev.Model.partial().extend({
          status: z.enum(["alpha", "beta"]).optional(),
          variants: z
            .record(
              z.string(),
              z
                .object({
                  disabled: z.boolean().optional().describe("Disable this variant for the model"),
                })
                .catchall(z.any()),
            )
            .optional()
            .describe("Variant-specific configuration"),
        }),
      )
      .optional(),
    options: z
      .object({
        apiKey: z.string().optional(),
        baseURL: z.string().optional(),
        setCacheKey: z.boolean().optional().describe("Enable promptCacheKey for this provider (default false)"),
        timeout: z
          .union([
            z.number().int().min(MIN_PROVIDER_TIMEOUT_MS),
            z.literal(false).describe("Disable timeout for this provider entirely."),
          ])
          .optional()
          .describe(
            `Provider inactivity timeout in milliseconds. Minimum and default ${MIN_PROVIDER_TIMEOUT_MS} (5 minutes), subject to provider-specific ceilings. Set false to disable.`,
          ),
      })
      .catchall(z.any())
      .optional(),
  })
  .strict()
  .meta({
    ref: "ProviderConfig",
  })

export type Provider = z.infer<typeof Provider>

export const TerminalProfile = z
  .object({
    label: z.string().min(1).describe("Human-readable terminal profile label"),
    command: z.string().min(1).describe("Executable path or command resolved by the configured environment"),
    args: z.array(z.string()).optional().default([]).describe("Executable arguments, not shell-split from a string"),
    env: z
      .record(z.string(), z.string())
      .optional()
      .default({})
      .describe("Profile-owned terminal environment variables"),
    icon: z
      .enum(["terminal", "powershell", "command-prompt", "bash"])
      .optional()
      .describe("Terminal profile icon hint surfaced by Overlay launch controls"),
  })
  .strict()
  .meta({
    ref: "TerminalProfileConfig",
  })

export type TerminalProfile = z.infer<typeof TerminalProfile>

export const Terminal = z
  .object({
    default_profile_id: z.string().min(1).optional().describe("Default terminal profile id used by Overlay"),
    profiles: z.record(z.string(), TerminalProfile).optional().describe("Server-owned terminal profiles"),
  })
  .strict()
  .meta({
    ref: "TerminalConfig",
  })

export type Terminal = z.infer<typeof Terminal>

export const NetworkProxy = z
  .object({
    llmProvider: z
      .boolean()
      .optional()
      .describe("Route LLM provider HTTP requests through the configured HTTP(S) proxy"),
    webResearch: z
      .boolean()
      .optional()
      .describe("Route websearch and webfetch HTTP requests through the configured HTTP(S) proxy"),
    url: z.string().trim().min(1).optional().describe("HTTP(S) proxy URL, e.g. http://127.0.0.1:7890"),
    username: z.string().min(1).optional().describe("Proxy authentication username"),
    password: z.string().min(1).optional().describe("Proxy authentication password"),
  })
  .strict()
  .superRefine((proxy, ctx) => {
    const proxyEnabled = proxy.llmProvider === true || proxy.webResearch === true
    if (proxyEnabled && !proxy.url) {
      ctx.addIssue({
        code: "custom",
        path: ["url"],
        message: "network.proxy.url is required when network.proxy.llmProvider or network.proxy.webResearch is true.",
      })
      return
    }
    if (proxy.password && !proxy.username) {
      ctx.addIssue({
        code: "custom",
        path: ["password"],
        message: "network.proxy.username is required when network.proxy.password is set.",
      })
    }
    if (!proxy.url) return
    let parsed: URL
    try {
      parsed = new URL(proxy.url)
    } catch {
      ctx.addIssue({
        code: "custom",
        path: ["url"],
        message: "network.proxy.url must be a valid URL.",
      })
      return
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      ctx.addIssue({
        code: "custom",
        path: ["url"],
        message: "network.proxy.url must use http:// or https://.",
      })
    }
    if (parsed.username || parsed.password) {
      ctx.addIssue({
        code: "custom",
        path: ["url"],
        message:
          "network.proxy.url must not include credentials; use network.proxy.username and network.proxy.password.",
      })
    }
  })
  .meta({
    ref: "NetworkProxyConfig",
  })

export type NetworkProxy = z.infer<typeof NetworkProxy>

export const Network = z
  .object({
    proxy: NetworkProxy.optional().describe("HTTP proxy configuration for provider and web research traffic"),
  })
  .strict()
  .meta({
    ref: "NetworkConfig",
  })

export type Network = z.infer<typeof Network>

export const ExecutionCapacity = z
  .object({
    scheduler_message: z.number().int().min(1).max(64).optional(),
    automation: z.number().int().min(1).max(64).optional(),
    event: z.number().int().min(1).max(64).optional(),
    provider: z.number().int().min(1).max(64).optional(),
  })
  .strict()
  .meta({ ref: "ExecutionCapacityConfig" })

export type ExecutionCapacity = z.infer<typeof ExecutionCapacity>

export const LocalEnvironment = z
  .object({
    name: z.string().trim().min(1).describe("Display name for this project-local environment"),
    variables: z
      .record(z.string(), z.string())
      .optional()
      .describe("Environment variables for Bash and session shell commands"),
    setup_script: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("Shell source executed before each Bash and session shell command"),
  })
  .strict()
  .meta({ ref: "LocalEnvironmentConfig" })

export type LocalEnvironment = z.infer<typeof LocalEnvironment>

export const GlobalMemoryTokenLimit = z.number().int().min(100).max(4_000).default(1_500)

export const HabitGuardModeSchema = z.enum(["intercept", "advisory", "off"]).meta({ ref: "HabitGuardMode" })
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
      .describe("Maximum automatic rework interceptions per user turn before delivering honestly with remaining notes."),
    model: z
      .string()
      .min(1)
      .optional()
      .describe("Optional provider/model override ('provider/model') for the streaming Habit Delivery Guard reviewer."),
  })
  .strict()
  .meta({ ref: "HabitGuardConfig" })

export const Info = z
  .object({
    $schema: z.string().optional().describe("JSON schema reference for configuration validation"),
    logLevel: Log.Level.optional().describe("Log level"),
    server: Server.optional().describe("Server configuration for opencorvus serve"),
    network: Network.optional().describe("Network transport configuration"),
    execution_capacity: ExecutionCapacity.optional().describe(
      "Global physical execution limits. These bound resource use without owning scheduling, retry, or completion state.",
    ),
    local_environment: LocalEnvironment.optional().describe(
      "Project-owned environment variables and shell setup source applied to OpenCorvus Bash and session shell commands.",
    ),
    channel: Channel.optional().describe("Channel integration configuration"),
    command: z
      .record(z.string(), Command)
      .optional()
      .describe("Command configuration, see https://opencorvus.ai/docs/commands"),
    skills: Skills.optional().describe("Additional skill folder paths"),
    package_updates: PackageUpdates.optional().describe("Expert Squad and Skill update service configuration"),
    watcher: z
      .strictObject({
        ignore: z.array(z.string()).optional(),
      })
      .optional(),
    plugin: z.string().array().optional(),
    snapshot: z
      .boolean()
      .optional()
      .describe(
        "Capture file snapshots for saved session comparisons and patch evidence. Disabled unless set to true.",
      ),
    share: z
      .enum(["manual", "auto", "disabled"])
      .optional()
      .describe(
        "Control sharing behavior:'manual' allows manual sharing via commands, 'auto' enables automatic sharing, 'disabled' disables all sharing",
      ),
    disabled_providers: z.array(z.string()).optional().describe("Disable providers that are loaded automatically"),
    enabled_providers: z
      .array(z.string())
      .optional()
      .describe("When set, ONLY these providers will be enabled. All other providers will be ignored"),
    model: ModelId.describe(`Model to use in the format of provider/model, eg ${DEFAULT_MODEL}`).optional(),
    composer_predictions: z
      .object({
        enabled: z
          .boolean()
          .describe(
            "Suggest an editable next message using the current conversation model after a reply. Off by default.",
          ),
      })
      .strict()
      .optional(),
    small_model: ModelId.describe(
      "Historical provider/model setting retained for compatibility. It does not select a runtime model.",
    ).optional(),
    default_agent: PrimaryAssistantID.optional().describe(
      "Default agent to use when none is specified. Must be a primary agent. When omitted, the built-in default is 'coding'; an invalid configured agent is an error.",
    ),
    username: z.string().optional().describe("Custom username to display in conversations instead of system username"),
    locale: z
      .enum(["en-US", "zh-CN"])
      .optional()
      .describe("Operator-selected system language used for assistant replies and Overlay localization."),
    agent: z
      .object({
        coding: NativeAgentOverride.optional(),
        chat: NativeAgentOverride.optional(),
        work: NativeAgentOverride.pick({ permission: true }).optional(),
        control: NativeAgentOverride.optional(),
        mission: NativeAgentOverride.optional(),
        title: NativeAgentOverride.optional(),
        summary: NativeAgentOverride.optional(),
        compaction: NativeAgentOverride.optional(),
        memory: MemoryAgentOverride.optional(),
        orchestrator: NativeAgentOverride.optional(),
      })
      .strict()
      .optional()
      .describe("Overrides for fixed native Primary, Helper, and Host identities."),
    runtime_templates: RuntimeTemplateOverridesSchema.optional().describe(
      "Execution overrides for code-owned worker runtime templates.",
    ),
    expert_squads: ExpertSquadRuntimeOverridesSchema.optional().describe(
      "Execution overrides keyed by exact expert-squad and projected dynamic-agent identity.",
    ),
    provider: z.record(z.string(), Provider).optional().describe("Custom provider configurations and model overrides"),
    mcp: z
      .record(
        z.string(),
        z.union([
          Mcp,
          z
            .object({
              enabled: z.literal(false),
            })
            .strict(),
        ]),
      )
      .optional()
      .describe("MCP (Model Context Protocol) server configurations"),
    formatter: z
      .union([
        z.literal(false),
        z.record(
          z.string(),
          z.object({
            disabled: z.boolean().optional(),
            command: z.array(z.string()).optional(),
            environment: z.record(z.string(), z.string()).optional(),
            extensions: z.array(z.string()).optional(),
            timeout: z
              .number()
              .int()
              .positive()
              .optional()
              .describe("Maximum formatter probe and execution time in milliseconds."),
          }),
        ),
      ])
      .optional(),
    auto_format_on_write: z
      .boolean()
      .optional()
      .describe(
        "Automatically run matching formatters after agent file-write tools (edit, write, apply_patch). Defaults to true when 'formatter' is explicitly configured with active entries, and false when unconfigured.",
      ),
    prompt: z
      .record(z.string(), z.string())
      .optional()
      .describe("System-scope prompt overrides keyed by prompt identifier (e.g. core_header)"),
    prompt_profile: z
      .lazy(() => PromptProfileConfigSchema)
      .describe("Active package-backed expert-squad prompt profile selection."),
    skill_mounts: SkillMountProjectConfigSchema.optional().describe(
      "Project-owned operator skill overrides qualified by expert squad, projected Skill owner, and default skill ref.",
    ),
    skill_policy: z
      .record(z.string(), PermissionAction)
      .optional()
      .describe(
        "Capability projection for installed Skills. Operator invocation authorization is controlled separately.",
      ),
    primary_assistant_capabilities: PrimaryAssistantCapabilities.optional().describe(
      "Project-owned Skill and MCP server assignments for fixed native primary assistants.",
    ),
    instructions: z.array(z.string()).optional().describe("Additional instruction files or patterns to include"),
    security_preset: SecurityPresetSchema.optional().describe(
      "Unified security preset aligning permission_mode and OS sandbox defaults: 'read-only' (ask + read-only + no network), 'auto' (workspace_auto + workspace-write + no network), or 'full-access' (full_access + unconfined + network). Explicit permission_mode or sandbox fields override the preset. Never alters skill or MCP capability grants.",
    ),
    permission_mode: PermissionMode.default("full_access").describe(
      "Operator authorization mode. 'full_access' skips prompts, 'workspace_auto' auto-admits non-destructive workspace file edits and sandbox-safe workspace shell commands while prompting for everything else, and 'ask' pauses permission-bearing invocations for an operator decision. Never alters sandbox network policy or capability grants.",
    ),
    permission_rules: z
      .object({
        allow: z
          .array(z.string().min(1))
          .optional()
          .describe("Declarative allow rules applied in ask mode (e.g. 'Bash(git status:*)', 'Read(**)')."),
        ask: z
          .array(z.string().min(1))
          .optional()
          .describe("Declarative ask rules that require explicit operator confirmation in ask mode."),
        deny: z
          .array(z.string().min(1))
          .optional()
          .describe("Declarative deny rules enforced across both ask and full_access modes (deny always wins)."),
      })
      .strict()
      .optional()
      .describe("Declarative tool and command permission rules evaluated with deny > ask > allow precedence."),
    sandbox: z
      .object({
        mode: SandboxMode.optional(),
        require_kernel_isolation: z
          .boolean()
          .optional()
          .describe(
            "Require OS kernel filesystem isolation for shell execution (fails closed with SANDBOX_UNAVAILABLE on hosts without kernel workspace-write confinement such as native Windows).",
          ),
        allow_network: z.boolean().optional(),
        allowed_domains: z
          .array(z.string().min(1))
          .optional()
          .describe(
            "Outbound domain allowlist enforced through the local sandbox network proxy when allow_network is false.",
          ),
        extra_writable_paths: z.array(z.string().min(1)).optional(),
        protected_workspace_subpaths: z
          .array(z.string().min(1))
          .optional()
          .describe(
            "Workspace-relative subpaths forced read-only in workspace-write mode (defaults to .git, .opencorvus, .husky, .env).",
          ),
        denied_sensitive_subpaths: z.array(z.string().min(1)).optional(),
      })
      .strict()
      .optional()
      .describe("OS sandbox isolation policy for shell and file-write tools."),
    hooks: DeclarativeHookMapSchema.optional().describe(
      "Declarative lifecycle hooks executed on session, prompt, tool, permission, compaction, and stop events.",
    ),
    habit_guard: HabitGuardConfigSchema.optional(),
    trusted_hook_projects: z
      .array(z.string().min(1))
      .optional()
      .describe(
        "Global-only allowlist of project directories trusted to execute repository-local declarative hooks (.opencorvus/hooks.json and project opencorvus.jsonc hooks).",
      ),
    lsp: z
      .union([
        z.literal(false),
        z
          .object({
            enabled: z.boolean().optional(),
            diagnostics_timeout_ms: z.number().int().min(50).max(5_000).optional(),
            idle_timeout_ms: z.number().int().min(5_000).max(3_600_000).optional(),
            servers: z
              .record(
                z.string(),
                z
                  .object({
                    command: z.array(z.string().min(1)).min(1),
                    extensions: z.array(z.string().min(1)).min(1),
                    env: z.record(z.string(), z.string()).optional(),
                    disabled: z.boolean().optional(),
                    initialization_options: z.record(z.string(), z.unknown()).optional(),
                  })
                  .strict(),
              )
              .optional(),
          })
          .strict(),
      ])
      .optional()
      .describe(
        "On-demand Language Server Protocol (LSP) configuration for code intelligence and post-edit diagnostics.",
      ),
    terminal: Terminal.optional().describe("Server-owned Overlay terminal configuration."),
    compaction: z
      .object({
        auto: z.boolean().optional().describe("Enable automatic compaction when context is full"),
        max_context_tokens: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Optional hard ceiling on prompt-context tokens for streamed requests and automatic compaction. When omitted, uses the selected model's full catalog input/context window (falling back to 256000 only when the model capacity is unknown).",
          ),
        reserved: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            "Optional minimum combined-window output reservation. Defaults to min(model output cap, 32000, 25% of context window); an independent input limit is intersected without subtracting it again.",
          ),
        threshold: z
          .number()
          .min(0.1)
          .max(1)
          .optional()
          .describe(
            "Fraction of usable context (after reserved buffer) that must be consumed before auto-compaction triggers. Defaults to 0.9 — compact late enough to use more of the available prompt window while still preserving reserved reply headroom.",
          ),
        tail_turns: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            "Maximum recent conversation units (user messages or completed assistant steps) considered for verbatim retention. Defaults to 2; tool call/result pairs remain intact.",
          ),
        preserve_recent_tokens: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            "Token budget for verbatim recent-tail retention. Defaults to 25% of usable prompt capacity, bounded by the compaction trigger; explicit zero retains no tail.",
          ),
      })
      .optional(),
    assistant: z
      .object({
        activity: z
          .object({
            session_llm_idle_ms: z
              .number()
              .int()
              .min(1000)
              .optional()
              .describe("Max idle (no stream chunk) window for session LLM streams, ms"),
            session_tool_idle_ms: z
              .number()
              .int()
              .min(1000)
              .optional()
              .describe("Max Tool handoff idle without committed progress or a trusted executor deadline, ms"),
            execution_progress_idle_ms: z
              .number()
              .int()
              .min(1000)
              .optional()
              .describe("Max idle window without durable execution progress, ms"),
          })
          .optional()
          .describe(
            "Inactivity thresholds for session LLM chunks, durable live Tool progress, and provider execution work.",
          ),
        max_executor_groups: z.number().int().min(1).optional().describe("Maximum parallel projected agent sessions"),
      })
      .strict()
      .optional()
      .describe("Shared assistant runtime activity and parallelism configuration"),
    experimental: z
      .object({
        openTelemetry: z
          .boolean()
          .optional()
          .describe("Enable OpenTelemetry spans for AI SDK calls (using the 'telemetry' flag)"),
        auto_question: z
          .boolean()
          .optional()
          .default(true)
          .describe(
            "Expire unanswered question interactions at the five-minute automatic deadline without attributing an operator decision. Independent fine-grained switch. When false, questions wait indefinitely for an operator reply.",
          ),
        mcp_timeout: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Timeout in milliseconds for model context protocol (MCP) requests. Defaults to 30000 (30 seconds).",
          ),
        memory: z
          .object({
            enabled: z.boolean().optional().describe("Enable persistent memory store"),
            auto_inject: z.boolean().optional().describe("Auto-inject relevant memories into system prompt"),
            token_budget: z.number().int().min(100).optional().describe("Max tokens for auto-injected memory context"),
            document_token_limit: z
              .number()
              .int()
              .min(100)
              .max(10_000)
              .optional()
              .default(10_000)
              .describe("Fixed maximum estimated token count of Project MEMORY.MD"),
            organizer_input_token_budget: z
              .number()
              .int()
              .min(12_000)
              .max(100_000)
              .optional()
              .default(32_000)
              .describe("Maximum estimated input tokens for one Memory Organizer run"),
            pending_availability_limit: z
              .number()
              .int()
              .min(10)
              .max(10_000)
              .optional()
              .default(500)
              .describe("Maximum pending occurrences retained while the Memory Organizer is unavailable"),
            global_enabled: z
              .boolean()
              .optional()
              .describe("Enable cross-project Global USER_MEMORY.MD user profile and collaboration preferences"),
            global_token_limit: GlobalMemoryTokenLimit.describe(
              "Maximum estimated token count of Global USER_MEMORY.MD",
            ),
            rollout_extraction: z
              .boolean()
              .optional()
              .describe("Enable asynchronous per-session rollout summary extraction"),
            rollout_idle_ms: z
              .number()
              .int()
              .min(1_000)
              .max(86_400_000)
              .optional()
              .default(15_000)
              .describe("Idle debounce duration in milliseconds before extracting a settled root session"),
            max_rollout_age_days: z
              .number()
              .int()
              .min(1)
              .max(365)
              .optional()
              .default(14)
              .describe("Maximum age in days of settled sessions eligible for background rollout extraction"),
            max_unused_days: z
              .number()
              .int()
              .min(1)
              .max(365)
              .optional()
              .default(30)
              .describe("Maximum days an unused session rollout summary is retained before decay pruning"),
            max_rollouts_for_consolidation: z
              .number()
              .int()
              .min(1)
              .max(512)
              .optional()
              .default(64)
              .describe("Maximum ranked session rollout summaries consolidated into Project MEMORY.MD"),
          })
          .superRefine((memory, ctx) => {
            const documentLimit = memory.document_token_limit ?? 10_000
            const inputBudget = memory.organizer_input_token_budget ?? 32_000
            if (inputBudget <= documentLimit + 2_000) {
              ctx.addIssue({
                code: "custom",
                path: ["organizer_input_token_budget"],
                message:
                  "organizer_input_token_budget must exceed document_token_limit plus the 2000-token Organizer protocol reserve",
              })
            }
          })
          .optional()
          .describe("Persistent memory configuration"),
      })
      .optional(),
    browser: BrowserUseConfigSchema.optional().describe("Built-in native Browser Use configuration"),
    computer: ComputerUseConfigSchema.optional().describe("Built-in native Computer Use configuration"),
  })
  .strict()
  .superRefine((config, ctx) => {
    for (const [agentID, agentConfig] of Object.entries(config.agent ?? {})) {
      if (!agentConfig || !("prompt" in agentConfig || "prompt_append" in agentConfig)) continue
      const role = AgentRoleContract.get(agentID)
      if (role.promptConfigMode === "append" && agentConfig.prompt !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["agent", agentID, "prompt"],
          message: `config.agent.${agentID}.prompt is invalid for append-mode agents; use prompt_append.`,
        })
      }
      if (
        role.promptConfigMode === "none" &&
        (agentConfig.prompt !== undefined || agentConfig.prompt_append !== undefined)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["agent", agentID],
          message: `config.agent.${agentID} prompt configuration is not editable.`,
        })
      }
    }
  })
  .meta({
    ref: "Config",
  })

export type Info = z.output<typeof Info>

type DeclaredFields<T> = unknown extends T
  ? T
  : T extends readonly unknown[]
    ? T
    : T extends object
      ? string extends keyof T
        ? { [K in keyof T]: DeclaredFields<T[K]> }
        : { [K in keyof T]?: DeclaredFields<T[K]> }
      : T

/** A canonical file owns only its declared values, not schema defaults. */
export type Source = DeclaredFields<z.input<typeof Info>>

export const { readFile } = ConfigPaths

export const { JsonError, InvalidError } = ConfigPaths

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}
