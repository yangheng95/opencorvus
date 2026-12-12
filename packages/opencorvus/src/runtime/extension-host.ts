import z from "zod"

export const RuntimeProfileIDSchema = z.enum(["cli-minimal", "studio-full"])
export type RuntimeProfileID = z.infer<typeof RuntimeProfileIDSchema>

export interface RuntimeProfileFeatures {
  readonly agentLoop: boolean
  readonly coreTools: boolean
  readonly eventLog: boolean
  readonly declarativeHooks: boolean
  readonly authPlugins: boolean
  readonly jsPlugins: boolean
  readonly mcp: boolean
  readonly skills: boolean
  readonly fileWatcher: boolean
  readonly vcs: boolean
  readonly backgroundGC: boolean
  readonly schedulers: boolean
  readonly taskControlPlane: boolean
  readonly channelSupervisor: boolean
  readonly terminalProfile: boolean
  readonly continuousGoals: boolean
  readonly memoryOrganizer: boolean
}

export interface RuntimeProfile {
  readonly id: RuntimeProfileID
  readonly description: string
  readonly features: Readonly<RuntimeProfileFeatures>
}

export const RUNTIME_PROFILES: Readonly<Record<RuntimeProfileID, RuntimeProfile>> = Object.freeze({
  "cli-minimal": Object.freeze({
    id: "cli-minimal",
    description:
      "Minimal single-agent CLI profile mounting AgentLoop, core file/shell tools, append-only SessionEventLog, plugins/hooks, and on-demand MCP/Skills without Studio background daemons.",
    features: Object.freeze({
      agentLoop: true,
      coreTools: true,
      eventLog: true,
      declarativeHooks: true,
      authPlugins: true,
      jsPlugins: true,
      mcp: true,
      skills: true,
      fileWatcher: false,
      vcs: false,
      backgroundGC: false,
      schedulers: false,
      taskControlPlane: false,
      channelSupervisor: false,
      terminalProfile: false,
      continuousGoals: false,
      memoryOrganizer: false,
    }),
  }),
  "studio-full": Object.freeze({
    id: "studio-full",
    description:
      "Complete OpenCorvus Studio runtime mounting all interactive, Task/Mission control-plane, FileWatcher, VCS, scheduler, channel, and background GC subsystems.",
    features: Object.freeze({
      agentLoop: true,
      coreTools: true,
      eventLog: true,
      declarativeHooks: true,
      authPlugins: true,
      jsPlugins: true,
      mcp: true,
      skills: true,
      fileWatcher: true,
      vcs: true,
      backgroundGC: true,
      schedulers: true,
      taskControlPlane: true,
      channelSupervisor: true,
      terminalProfile: true,
      continuousGoals: true,
      memoryOrganizer: true,
    }),
  }),
})

export class UnknownRuntimeProfileError extends Error {
  override readonly name = "UnknownRuntimeProfileError"
  constructor(readonly rawProfile: string) {
    super(
      `Unknown OpenCorvus runtime profile ${JSON.stringify(rawProfile)}. Valid profiles: ${Object.keys(RUNTIME_PROFILES).join(", ")}`,
    )
  }
}

export function resolveRuntimeProfile(raw?: string): RuntimeProfile {
  const candidate = (raw ?? process.env.OPENCORVUS_RUNTIME_PROFILE ?? "studio-full").trim()
  if (!candidate) return RUNTIME_PROFILES["studio-full"]
  const parsed = RuntimeProfileIDSchema.safeParse(candidate)
  if (!parsed.success) {
    throw new UnknownRuntimeProfileError(candidate)
  }
  return RUNTIME_PROFILES[parsed.data]
}

export type ExtensionKind =
  | "auth-plugin"
  | "js-plugin"
  | "declarative-hooks"
  | "mcp-connector"
  | "skill-source"
  | "tool-group"
  | "subsystem"

export type ExtensionDisposer = () => void | Promise<void>

export type ExtensionHookHandler = (
  eventName: string,
  input: unknown,
  output: unknown,
) => void | Promise<void>

export interface ExtensionToolProviderDescriptor<ToolDef = unknown> {
  readonly id: string
  readonly listToolIDs?: () => readonly string[]
  readonly resolveTools?: () => readonly ToolDef[] | Promise<readonly ToolDef[]>
}

export function isExtensionToolProviderWithDynamicTools<ToolDef = unknown>(
  value: unknown,
): value is Required<Pick<ExtensionToolProviderDescriptor<ToolDef>, "resolveTools">> &
  ExtensionToolProviderDescriptor<ToolDef> {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof (value as { resolveTools?: unknown }).resolveTools === "function"
  )
}

export interface ExtensionContext {
  readonly extensionID: string
  readonly profile: RuntimeProfile
  onDispose(disposer: ExtensionDisposer): void
  registerHook(eventName: string, handler: ExtensionHookHandler): ExtensionDisposer
  registerService<T = unknown>(serviceID: string, service: T): ExtensionDisposer
  registerToolProvider<T = unknown>(providerID: string, provider: T): ExtensionDisposer
}

export interface ExtensionDescriptor {
  readonly id: string
  readonly kind: ExtensionKind
  /** Profiles eligible to load this extension; omit to load on all profiles. */
  readonly profiles?: readonly RuntimeProfileID[]
  register(ctx: ExtensionContext): ExtensionDisposer | void | Promise<ExtensionDisposer | void>
}

export interface ExtensionRegistrationSummary {
  readonly id: string
  readonly kind: ExtensionKind
  readonly status: "registered" | "skipped"
}

export class ExtensionHostError extends Error {
  override readonly name = "ExtensionHostError"
  constructor(
    readonly code:
      | "EXTENSION_ALREADY_REGISTERED"
      | "EXTENSION_HOST_DISPOSED"
      | "DUPLICATE_SERVICE_ID"
      | "DUPLICATE_TOOL_PROVIDER_ID",
    message: string,
  ) {
    super(message)
  }
}

interface ActiveExtensionRecord {
  readonly id: string
  readonly kind: ExtensionKind
  readonly disposers: ExtensionDisposer[]
}

interface RegisteredHookEntry {
  readonly extensionID: string
  readonly eventName: string
  readonly handler: ExtensionHookHandler
}

export interface ExtensionHostInstance {
  readonly profile: RuntimeProfile
  readonly disposed: boolean
  register(descriptor: ExtensionDescriptor): Promise<ExtensionRegistrationSummary>
  unregister(id: string): Promise<boolean>
  reload(descriptor: ExtensionDescriptor): Promise<ExtensionRegistrationSummary>
  dispose(): Promise<void>
  triggerHook<Output = unknown>(eventName: string, input: unknown, output: Output): Promise<Output>
  listExtensions(): readonly ExtensionRegistrationSummary[]
  hasExtension(id: string): boolean
  getService<T = unknown>(serviceID: string): T | undefined
  listServices(): ReadonlyMap<string, unknown>
  listToolProviders(): ReadonlyMap<string, unknown>
  resolveDynamicTools<ToolDef = unknown>(): Promise<readonly ToolDef[]>
}

async function runDisposersLIFO(disposers: readonly ExtensionDisposer[]): Promise<unknown[]> {
  const errors: unknown[] = []
  for (let index = disposers.length - 1; index >= 0; index--) {
    try {
      await disposers[index]!()
    } catch (error) {
      errors.push(error)
    }
  }
  return errors
}

export namespace ExtensionHost {
  /**
   * Creates a reversible, profile-aware extension container.
   *
   * Every registered hook, service, tool provider, and explicit `onDispose`
   * callback is tracked per extension and unwound in strict LIFO reverse order
   * on partial registration failure, `unregister`, `reload`, or `dispose`.
   */
  export function create(options?: { profile?: RuntimeProfile | RuntimeProfileID }): ExtensionHostInstance {
    const profile =
      typeof options?.profile === "string"
        ? resolveRuntimeProfile(options.profile)
        : (options?.profile ?? resolveRuntimeProfile())

    const extensions: ActiveExtensionRecord[] = []
    const skipped = new Map<string, ExtensionRegistrationSummary>()
    const hooks: RegisteredHookEntry[] = []
    const services = new Map<string, { extensionID: string; value: unknown }>()
    const toolProviders = new Map<string, { extensionID: string; value: unknown }>()
    let isDisposed = false

    const assertLive = () => {
      if (isDisposed) {
        throw new ExtensionHostError("EXTENSION_HOST_DISPOSED", "Cannot mutate a disposed ExtensionHost")
      }
    }

    const removeHookEntry = (target: RegisteredHookEntry) => {
      const idx = hooks.indexOf(target)
      if (idx >= 0) hooks.splice(idx, 1)
    }

    const createContext = (extensionID: string, disposers: ExtensionDisposer[]): ExtensionContext => ({
      extensionID,
      profile,
      onDispose(disposer) {
        disposers.push(disposer)
      },
      registerHook(eventName, handler) {
        const entry: RegisteredHookEntry = { extensionID, eventName, handler }
        hooks.push(entry)
        let active = true
        const dispose = () => {
          if (!active) return
          active = false
          removeHookEntry(entry)
        }
        disposers.push(dispose)
        return dispose
      },
      registerService(serviceID, value) {
        if (services.has(serviceID)) {
          throw new ExtensionHostError(
            "DUPLICATE_SERVICE_ID",
            `Service ${JSON.stringify(serviceID)} is already registered by ${services.get(serviceID)!.extensionID}`,
          )
        }
        services.set(serviceID, { extensionID, value })
        let active = true
        const dispose = () => {
          if (!active) return
          active = false
          if (services.get(serviceID)?.extensionID === extensionID) {
            services.delete(serviceID)
          }
        }
        disposers.push(dispose)
        return dispose
      },
      registerToolProvider(providerID, value) {
        if (toolProviders.has(providerID)) {
          throw new ExtensionHostError(
            "DUPLICATE_TOOL_PROVIDER_ID",
            `Tool provider ${JSON.stringify(providerID)} is already registered by ${toolProviders.get(providerID)!.extensionID}`,
          )
        }
        toolProviders.set(providerID, { extensionID, value })
        let active = true
        const dispose = () => {
          if (!active) return
          active = false
          if (toolProviders.get(providerID)?.extensionID === extensionID) {
            toolProviders.delete(providerID)
          }
        }
        disposers.push(dispose)
        return dispose
      },
    })

    const register = async (descriptor: ExtensionDescriptor): Promise<ExtensionRegistrationSummary> => {
      assertLive()
      if (extensions.some((entry) => entry.id === descriptor.id)) {
        throw new ExtensionHostError(
          "EXTENSION_ALREADY_REGISTERED",
          `Extension ${JSON.stringify(descriptor.id)} is already registered`,
        )
      }
      if (descriptor.profiles && !descriptor.profiles.includes(profile.id)) {
        const summary: ExtensionRegistrationSummary = {
          id: descriptor.id,
          kind: descriptor.kind,
          status: "skipped",
        }
        skipped.set(descriptor.id, summary)
        return summary
      }
      skipped.delete(descriptor.id)
      const disposers: ExtensionDisposer[] = []
      const ctx = createContext(descriptor.id, disposers)
      try {
        const returned = await descriptor.register(ctx)
        if (typeof returned === "function") {
          disposers.push(returned)
        }
      } catch (error) {
        await runDisposersLIFO(disposers)
        throw error
      }
      extensions.push({ id: descriptor.id, kind: descriptor.kind, disposers })
      return { id: descriptor.id, kind: descriptor.kind, status: "registered" }
    }

    const unregister = async (id: string): Promise<boolean> => {
      const idx = extensions.findIndex((entry) => entry.id === id)
      if (idx < 0) {
        return skipped.delete(id)
      }
      const [record] = extensions.splice(idx, 1)
      const errors = await runDisposersLIFO(record!.disposers)
      if (errors.length === 1) throw errors[0]
      if (errors.length > 1) {
        throw new AggregateError(errors, `Multiple disposers failed while unregistering extension ${id}`)
      }
      return true
    }

    const reload = async (descriptor: ExtensionDescriptor): Promise<ExtensionRegistrationSummary> => {
      assertLive()
      await unregister(descriptor.id)
      return register(descriptor)
    }

    const dispose = async (): Promise<void> => {
      if (isDisposed) return
      isDisposed = true
      const errors: unknown[] = []
      while (extensions.length > 0) {
        const record = extensions.pop()!
        errors.push(...(await runDisposersLIFO(record.disposers)))
      }
      skipped.clear()
      hooks.length = 0
      services.clear()
      toolProviders.clear()
      if (errors.length === 1) throw errors[0]
      if (errors.length > 1) {
        throw new AggregateError(errors, "Multiple extension disposers failed during ExtensionHost.dispose()")
      }
    }

    const triggerHook = async <Output = unknown>(
      eventName: string,
      input: unknown,
      output: Output,
    ): Promise<Output> => {
      if (!eventName) return output
      for (const entry of [...hooks]) {
        if (entry.eventName !== eventName && entry.eventName !== "*") continue
        await entry.handler(eventName, input, output)
      }
      return output
    }

    return {
      profile,
      get disposed() {
        return isDisposed
      },
      register,
      unregister,
      reload,
      dispose,
      triggerHook,
      listExtensions() {
        return [
          ...extensions.map((entry) => ({ id: entry.id, kind: entry.kind, status: "registered" as const })),
          ...skipped.values(),
        ]
      },
      hasExtension(id) {
        return extensions.some((entry) => entry.id === id)
      },
      getService<T = unknown>(serviceID: string): T | undefined {
        return services.get(serviceID)?.value as T | undefined
      },
      listServices() {
        return new Map([...services.entries()].map(([id, entry]) => [id, entry.value]))
      },
      listToolProviders() {
        return new Map([...toolProviders.entries()].map(([id, entry]) => [id, entry.value]))
      },
      async resolveDynamicTools<ToolDef = unknown>(): Promise<readonly ToolDef[]> {
        if (isDisposed) return []
        const collected: ToolDef[] = []
        for (const { value } of [...toolProviders.values()]) {
          if (!isExtensionToolProviderWithDynamicTools<ToolDef>(value)) continue
          const items = await value.resolveTools()
          collected.push(...items)
        }
        return collected
      },
    }
  }
}
