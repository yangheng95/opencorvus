import type {
  Event,
  Project,
  Model,
  Provider,
  VisibleMessage,
  Part,
  Auth,
  Config,
  ProcessFacade,
} from "@opencorvus-ai/sdk"
import type { ZodType } from "zod"
import type { Hono } from "hono"

export * from "./tool.js"
export * from "./artifact-evidence.js"
export * from "./png-evidence.js"
export * from "./webpage-evidence.js"

type OAuthCredential = Extract<Auth, { type: "oauth" }>

export type PluginCredentials = {
  /**
   * Run a remote OAuth refresh through the engine-owned durable exchange
   * occurrence and credential commit. The closure must perform exactly one
   * token-endpoint exchange and return the resulting credential.
   */
  refresh(input: {
    providerID: string
    current: OAuthCredential
    exchange(): Promise<OAuthCredential>
  }): Promise<OAuthCredential>
  /** Update non-secret API or OAuth credential metadata without exposing auth.set. */
  updateApiMetadata(input: {
    providerID: string
    generation: string
    patch: Record<string, string>
  }): Promise<"updated" | "generation_conflict">
}

/**
 * Read-only session facts needed by Provider request decorators. Plugins do
 * not receive the engine SDK client: that client also exposes credential and
 * other mutation routes that are outside a Provider plugin's authority.
 */
export type PluginSessions = {
  message(input: { sessionID: string; messageID: string }): Promise<{ parts: Part[] }>
  get(input: { sessionID: string }): Promise<{ parentID?: string }>
}

export type ProviderContext = {
  source: "env" | "config" | "custom" | "api"
  info: Provider
  options: Record<string, unknown>
}

type UserMessage = Extract<VisibleMessage, { role: "user" }>

export type PluginInput = {
  /** Valid only while the factory initializes this plugin. */
  readonly initialization?: PluginHookContext
  credentials: PluginCredentials
  sessions: PluginSessions
  project: Project
  directory: string
  worktree: string
  serverUrl: URL
  process: ProcessFacade
  resources: PluginResources
}

/** The host revokes the signal on return, timeout, caller cancellation or retirement. */
export type PluginHookContext = {
  readonly signal: AbortSignal
  /** Absolute deadline in milliseconds since the Unix epoch. */
  readonly deadline: number
}

export type Plugin = (input: PluginInput) => Promise<Hooks>

export type PluginResourceOS = "win32" | "linux" | "darwin"

export type PluginResourceKind = "worker" | "asset" | "runtime"

export type PluginResourceManifestEntry = {
  id: string
  kind: PluginResourceKind
  path?: string
  paths?: Partial<Record<PluginResourceOS, string>>
}

export type PluginResource = {
  id: string
  kind: PluginResourceKind
  path: string
  absolutePath: string
}

export type PluginResources = {
  all(): PluginResource[]
  get(id: string): PluginResource
}

export type PluginServiceRegistration = {
  id: string
  app: Hono
}

export type OpenCorvusPluginManifest = {
  packageSpecifier: string
  // ID = identifier. The serviceID owns the dynamic /plugin/:id namespace.
  serviceID: string
  backendExport: string
  overlayExport?: string
  resources: PluginResourceManifestEntry[]
}

export type AuthPromptRule = {
  key: string
  op: "eq" | "neq"
  value: string
}

export type AuthPromptDescriptor =
  | {
      type: "text"
      key: string
      message: string
      placeholder?: string
      validate?: (value: string) => string | undefined
      when?: AuthPromptRule
    }
  | {
      type: "select"
      key: string
      message: string
      selectValue: string
      options: Array<{
        label: string
        value: string
        hint?: string
      }>
      when?: AuthPromptRule
    }

export type AuthHook = {
  provider: string
  loader?: (auth: () => Promise<Auth>, provider: Provider) => Promise<Record<string, unknown>>
  /** Best-effort remote token revocation invoked on disconnect/logout. */
  revoke?: (auth: Auth) => Promise<void>
  methods: (
    | {
        id?: string
        type: "oauth"
        label: string
        preferred?: boolean
        /** Canonical credential key when it differs from auth.provider. */
        credentialProvider?: string
        prompts?: AuthPromptDescriptor[]
        authorize(inputs?: Record<string, string>): Promise<AuthOAuthResult>
      }
    | {
        id?: string
        type: "api"
        label: string
        preferred?: boolean
        prompts?: AuthPromptDescriptor[]
        authorize?(inputs?: Record<string, string>): Promise<
          | {
              type: "success"
              key: string
              provider?: string
              metadata?: Record<string, string>
            }
          | {
              type: "failed"
            }
        >
      }
    | {
        id: string
        type: "external"
        label: string
        preferred?: boolean
        prompts?: AuthPromptDescriptor[]
        authorize?(inputs?: Record<string, string>): Promise<
          | {
              type: "success"
              methodID?: string
              provider?: string
              metadata?: Record<string, string>
            }
          | {
              type: "failed"
            }
        >
      }
  )[]
}

export type AuthOAuthSuccess =
  | {
      type: "success"
      refresh: string
      access: string
      expires: number
      methodID?: string
      accountId?: string
      enterpriseUrl?: string
      metadata?: Record<string, unknown>
    }
  | {
      type: "success"
      key: string
      metadata?: Record<string, string>
    }

export type AuthOAuthResult = {
  url: string
  instructions: string
  notice?: string
  dispose?: () => Promise<void>
} & (
  | {
      method: "auto"
      /** Optional redirect URL paste handler for remote/headless sessions when browser cannot reach localhost. */
      submit?: (redirectInput: string) => void | Promise<void>
      callback(): Promise<AuthOAuthSuccess | { type: "failed" }>
    }
  | {
      method: "code"
      callback(code: string): Promise<AuthOAuthSuccess | { type: "failed" }>
    }
)

export type ProviderHookContext = {
  sourceModels?: Record<string, Model>
  auth?: Auth
  credentialGeneration?: string
}

export type ProviderHook = {
  /** Catalog input for a derived provider. */
  sourceProvider?: string
  /** Remote model projections are excluded from local credential scans. */
  remoteModels?: boolean
  id: string
  /** Optional base Provider declaration when the provider is not present in the bundled catalog snapshot. */
  register?: () => Omit<Provider, "models"> & { models?: Record<string, Model> }
  models?: (provider: Provider, context: ProviderHookContext) => Promise<Record<string, Model>>
}

export interface Hooks {
  event?: (input: { event: Event; signal?: AbortSignal }, context?: PluginHookContext) => Promise<void>
  service?: (context?: PluginHookContext) => Promise<PluginServiceRegistration | PluginServiceRegistration[] | void>
  config?: (input: Config, context?: PluginHookContext) => Promise<void>
  auth?: AuthHook
  provider?: ProviderHook
  /**
   * Called when a new message is received
   */
  "chat.message"?: (
    input: {
      sessionID: string
      abortSignal?: AbortSignal
      agent?: string
      model?: { providerID: string; modelID: string }
      messageID?: string
      variant?: string
    },
    output: { message: UserMessage; parts: Part[] },
    context?: PluginHookContext,
  ) => Promise<void>
  /**
   * Modify parameters sent to LLM
   */
  "chat.params"?: (
    input: { sessionID: string; agent: string; model: Model; provider: ProviderContext; message: UserMessage },
    output: {
      temperature: number | undefined
      topP: number | undefined
      topK: number | undefined
      maxOutputTokens: number | undefined
      options: Record<string, unknown>
    },
    context?: PluginHookContext,
  ) => Promise<void>
  "chat.headers"?: (
    input: { sessionID: string; agent: string; model: Model; provider: ProviderContext; message: UserMessage },
    output: { headers: Record<string, string> },
    context?: PluginHookContext,
  ) => Promise<void>
  "command.execute.before"?: (
    input: { command: string; sessionID: string; arguments: string },
    output: { parts: Part[] },
    context?: PluginHookContext,
  ) => Promise<void>
  "tool.execute.before"?: (
    input: { tool: string; sessionID: string; callID: string; abortSignal?: AbortSignal },
    output: { args: unknown },
    context?: PluginHookContext,
  ) => Promise<void>
  "shell.env"?: (
    input: { cwd: string; sessionID?: string; callID?: string },
    output: { env: Record<string, string> },
    context?: PluginHookContext,
  ) => Promise<void>
  "tool.execute.after"?: (
    input: { tool: string; sessionID: string; callID: string; args: unknown; abortSignal?: AbortSignal },
    output: {
      title: string
      output: string
      metadata: Record<string, unknown>
    },
    context?: PluginHookContext,
  ) => Promise<void>
  "experimental.chat.messages.transform"?: (
    input: {},
    output: {
      messages: {
        info: VisibleMessage
        parts: Part[]
      }[]
    },
    context?: PluginHookContext,
  ) => Promise<void>
  "experimental.chat.system.transform"?: (
    input: { sessionID?: string; model: Model },
    output: {
      system: string[]
    },
    context?: PluginHookContext,
  ) => Promise<void>
  /**
   * Called before session compaction starts. Allows plugins to append
   * evidence context to the host-owned compaction prompt.
   *
   * - `context`: Additional context strings appended to the default prompt
   */
  "experimental.session.compacting"?: (
    input: { sessionID: string; abortSignal?: AbortSignal },
    output: { context: string[] },
    context?: PluginHookContext,
  ) => Promise<void>
  "experimental.text.complete"?: (
    input: { sessionID: string; messageID: string; partID: string },
    output: { text: string },
    context?: PluginHookContext,
  ) => Promise<void>
  /**
   * Modify tool definitions (description and parameters) sent to LLM
   */
  "tool.definition"?: (
    input: { toolID: string },
    output: { description: string; parameters: ZodType },
    context?: PluginHookContext,
  ) => Promise<void>
}
