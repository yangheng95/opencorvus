import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Auth } from "../../auth"
import { Config } from "../../config/config"
import { Log } from "../../util/log"
import { ModelsDev } from "../models"
import { Provider } from "../provider"

export const log = Log.create({ service: "provider.discovery" })

export const MAX_STATIC_ENV_FILE_BYTES = 256 * 1024

export const MAX_CODEX_MODELS_CACHE_BYTES = 4 * 1024 * 1024

export const REGISTRY_QUERY_TIMEOUT_MS = 1_500
export const FILESYSTEM_PROBE_TIMEOUT_MS = 1_500

export const LOCAL_RUNTIME_HTTP_TIMEOUT_MS = 1_200

export const MAX_OLLAMA_INSPECT_MODELS = 24

export const OLLAMA_SHOW_CONCURRENCY = 6

export const MAX_PERSISTED_DISMISSED_FINGERPRINTS = 512

export const MULTI_PARAM_CUSTOM_LOADER_PROVIDERS = new Set([
  "amazon-bedrock",
  "azure",
  "azure-cognitive-services",
  "cloudflare-ai-gateway",
  "cloudflare-workers-ai",
  "google-vertex",
  "google-vertex-anthropic",
  "sap-ai-core",
  "snowflake-cortex",
])

export const PROVIDER_DISPLAY_PRIORITY = [
  "openai",
  "anthropic",
  "google",
  "ollama",
  "lmstudio",
  "github-copilot",
  "alibaba-cn",
  "deepseek",
  "openrouter",
  "xai",
  "amazon-bedrock",
  "google-vertex",
  "azure",
  "gitlab",
]

export const PLACEHOLDER_SECRET_PATTERNS = [
  /^(?:your[_-]?|my[_-]?|enter[_-]?|insert[_-]?|replace[_-]?|paste[_-]?|put[_-]?)/i,
  /^(?:todo|changeme|change[_-]?me|placeholder|example|dummy|sample|none|null|undefined|false|true|test[_-]?key)$/i,
  /^(?:<[^>]+>|\[[^\]]+\]|\{[^}]+\})$/,
  /^(?:x{3,}|sk-x{3,}|sk-ant-x{3,}|sk-\.{3,}|ai-x{3,})$/i,
  /(?:your[_-]?api[_-]?key|api[_-]?key[_-]?here|replace[_-]?me|insert[_-]?key|<api[_-]?key>|\*{3,})/i,
]

export const EMBEDDING_MODEL_NAME_PATTERN =
  /(?:^|[-_/:])(?:embed|embedding|embeddings|bge|nomic-embed|mxbai-embed|all-minilm|snowflake-arctic-embed|paraphrase|text-embedding|e5)(?:$|[-_/:0-9])/i

export const Scope = z.enum(["project", "global"]).meta({ ref: "ProviderDiscoveryScope" })

export type Scope = z.infer<typeof Scope>

export const Status = z
  .enum(["ready", "activatable", "auth_required", "installed_inactive"])
  .meta({ ref: "ProviderDiscoveryStatus" })

export type Status = z.infer<typeof Status>

export const SourceKind = z
  .enum([
    "process_env",
    "saved_auth",
    "provider_config",
    "provider_loader",
    "embedded",
    "shell_env",
    "windows_registry_env",
    "external_cli",
    "local_runtime",
  ])
  .meta({ ref: "ProviderDiscoverySourceKind" })

export type SourceKind = z.infer<typeof SourceKind>

export const UseModelAction = z
  .object({
    kind: z.literal("use_model"),
    defaultModelID: z.string(),
    defaultModelName: z.string(),
    modelCount: z.number().int().nonnegative(),
    sampleModels: z.array(z.string()),
  })
  .strict()

export const ActivateAction = z
  .object({
    kind: z.literal("activate"),
    targetID: z.string(),
    credentialKind: z.enum(["api_key", "oauth", "external", "local"]),
    modelCount: z.number().int().nonnegative().optional(),
    sampleModels: z.array(z.string()).optional(),
    hasCustomBaseURL: z.boolean().optional(),
  })
  .strict()

export const ProviderAuthAction = z
  .object({
    kind: z.literal("provider_auth"),
    methodIndex: z.number().int().nonnegative().optional(),
    methodType: z.enum(["oauth", "api", "external"]),
    methodLabel: z.string(),
  })
  .strict()

export const NoneAction = z
  .object({
    kind: z.literal("none"),
  })
  .strict()

export const Action = z
  .discriminatedUnion("kind", [UseModelAction, ActivateAction, ProviderAuthAction, NoneAction])
  .meta({ ref: "ProviderDiscoveryAction" })

export type Action = z.infer<typeof Action>

export const Item = z
  .object({
    id: z.string(),
    fingerprint: z.string(),
    providerID: z.string(),
    providerName: z.string(),
    status: Status,
    sourceKind: SourceKind,
    sourceName: z.string(),
    envVarName: z.string().optional(),
    detail: z.string().optional(),
    dismissed: z.boolean(),
    action: Action,
  })
  .strict()
  .meta({ ref: "ProviderDiscoveryItem" })

export type Item = z.infer<typeof Item>

export const ActivationInput = z.strictObject({
  targetID: z.string().trim().min(1),
  expectedFingerprint: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
})

export const StaleSelectionError = NamedError.create(
  "ProviderDiscoveryStaleSelectionError",
  z.strictObject({ targetID: z.string(), message: z.string() }),
)

const ActivationStep = z.enum(["config", "catalog", "credential", "projection"])
export const ActivationReceipt = z
  .strictObject({
    operationID: z.string().uuid(),
    providerID: z.string(),
    fingerprint: z.string(),
    status: z.enum(["pending", "partial", "completed"]),
    committed: ActivationStep.array(),
    attempting: ActivationStep.optional(),
  })
  .meta({ ref: "ProviderDiscoveryActivationReceipt" })
export type ActivationReceipt = z.infer<typeof ActivationReceipt>

export const Report = z
  .object({
    scannedAt: z.number(),
    scope: Scope,
    items: Item.array(),
    interruptedActivations: ActivationReceipt.array(),
    issues: Provider.LoadIssue.array(),
  })
  .strict()
  .meta({ ref: "ProviderDiscoveryReport" })

export type Report = z.infer<typeof Report>

export const ActivationResult = z
  .object({
    ok: z.boolean(),
    receipt: ActivationReceipt,
    providerID: z.string(),
    providerName: z.string(),
    connected: z.boolean(),
    modelCount: z.number().int().nonnegative(),
    defaultModelID: z.string().optional(),
    defaultModelName: z.string().optional(),
    sampleModels: z.array(z.string()),
    issues: Provider.LoadIssue.array(),
  })
  .strict()
  .meta({ ref: "ProviderDiscoveryActivationResult" })

export type ActivationResult = z.infer<typeof ActivationResult>

export const DismissResult = z
  .object({
    ok: z.literal(true),
    dismissedCount: z.number().int().nonnegative(),
  })
  .strict()
  .meta({ ref: "ProviderDiscoveryDismissResult" })

export type DismissResult = z.infer<typeof DismissResult>

export const TargetNotFoundError = NamedError.create(
  "ProviderDiscoveryTargetNotFoundError",
  z
    .object({
      targetID: z.string(),
      message: z.string(),
    })
    .strict(),
)

export type ProbeContext = {
  home?: string
  platform?: NodeJS.Platform
  processEnv?: Record<string, string | undefined>
  projectDirectory?: string
  which?: (command: string) => string | undefined
  fetch?: typeof fetch
  readRegistryEnv?: () => Promise<Record<string, string>>
  ollamaOrigin?: string
  lmstudioOrigin?: string
}

type ActivationCommit = {
  targetID: string
  credentialKind: "api_key" | "oauth" | "external" | "local"
  hasCustomBaseURL?: boolean
  modelCount?: number
  sampleModels?: string[]
  auth?: Auth.Info
  globalProviderPatch?: Config.Provider
  catalogSeedModels?: Record<string, ModelsDev.Model>
}

export type Candidate = {
  providerID: string
  providerName: string
  status: Status
  sourceKind: SourceKind
  sourceName: string
  sourceRank: number
  envVarName?: string
  detail?: string
  materialDigest: string
  action: Action
  activation?: ActivationCommit
}

export type DiscoveredLocalRuntime = {
  providerID: "ollama" | "lmstudio"
  providerName: string
  sourceName: string
  running: boolean
  installed: boolean
  origin: string
  models: NonNullable<Config.Provider["models"]>
  modelIds: string[]
}
