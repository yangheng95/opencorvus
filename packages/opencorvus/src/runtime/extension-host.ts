import z from "zod"
import type { PluginHookContext } from "@opencorvus-ai/plugin"
import { PluginHookLifetime, publishHookOutput } from "../plugin/host/hook-lifetime"

const BuiltinRuntimeProfileIDSchema = z.enum(["cli-minimal", "studio-full"])
type BuiltinRuntimeProfileID = z.infer<typeof BuiltinRuntimeProfileIDSchema>
const RuntimeProfileIDSchema = z.string().trim().min(1)
type RuntimeProfileID = BuiltinRuntimeProfileID | (string & {})

export interface RuntimeProfileFeatures {
  readonly agentLoop: boolean
  readonly coreTools: boolean
  /** Expose the log service. Durable Session facts are mandatory under every profile. */
  readonly eventLog: boolean
  readonly declarativeHooks: boolean
  readonly authPlugins: boolean
  readonly jsPlugins: boolean
  readonly mcp: boolean
  readonly skills: boolean
  readonly browserUse: boolean
  readonly computerUse: boolean
  readonly fileWatcher: boolean
  readonly vcs: boolean
  readonly backgroundGC: boolean
  readonly schedulers: boolean
  /** Mount business subscribers. A disabled profile leaves their outbox phases pending. */
  readonly taskControlPlane: boolean
  readonly channelSupervisor: boolean
  readonly terminalProfile: boolean
  readonly continuousGoals: boolean
  readonly memoryOrganizer: boolean
}

type RuntimeToolSurfaceMode = "role-default" | "core-minimal" | "allowlist"

export interface RuntimeProfileToolSurface {
  readonly mode: RuntimeToolSurfaceMode
  readonly allowlist?: readonly string[]
  readonly includeTools?: readonly string[]
  readonly excludeTools?: readonly string[]
}

export interface RuntimeProfile {
  readonly id: RuntimeProfileID
  readonly description: string
  readonly features: Readonly<RuntimeProfileFeatures>
  readonly toolSurface: Readonly<RuntimeProfileToolSurface>
}

function freezeToolList(values?: readonly string[]): readonly string[] | undefined {
  if (!values) return undefined
  const unique = [...new Set(values.map((item) => item.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b))
  return Object.freeze(unique)
}

function freezeToolSurface(surface: RuntimeProfileToolSurface): Readonly<RuntimeProfileToolSurface> {
  const allowlist = freezeToolList(surface.allowlist)
  const includeTools = freezeToolList(surface.includeTools)
  const excludeTools = freezeToolList(surface.excludeTools)
  return Object.freeze({
    mode: surface.mode,
    ...(allowlist !== undefined ? { allowlist } : {}),
    ...(includeTools !== undefined ? { includeTools } : {}),
    ...(excludeTools !== undefined ? { excludeTools } : {}),
  })
}

export const RUNTIME_PROFILES: Readonly<Record<BuiltinRuntimeProfileID, RuntimeProfile>> = Object.freeze({
  "cli-minimal": Object.freeze({
    id: "cli-minimal",
    description:
      "Single-agent CLI with core file and shell tools, the session event log and hooks.",
    features: Object.freeze({
      agentLoop: true,
      coreTools: true,
      eventLog: true,
      declarativeHooks: true,
      authPlugins: true,
      jsPlugins: true,
      mcp: true,
      skills: true,
      browserUse: false,
      computerUse: false,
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
    toolSurface: Object.freeze({ mode: "core-minimal" }),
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
      browserUse: true,
      computerUse: true,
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
    toolSurface: Object.freeze({ mode: "role-default" }),
  }),
})

const customRuntimeProfiles = new Map<string, RuntimeProfile>()

export function listRuntimeProfiles(): readonly RuntimeProfile[] {
  return [...Object.values(RUNTIME_PROFILES), ...customRuntimeProfiles.values()]
}

export class UnknownRuntimeProfileError extends Error {
  override readonly name = "UnknownRuntimeProfileError"
  constructor(readonly rawProfile: string) {
    const valid = [...Object.keys(RUNTIME_PROFILES), ...customRuntimeProfiles.keys()].join(", ")
    super(`Unknown OpenCorvus runtime profile ${JSON.stringify(rawProfile)}. Valid profiles: ${valid}`)
  }
}

export function composeRuntimeProfile(input: {
  id: string
  base?: RuntimeProfile | RuntimeProfileID
  description?: string
  features?: Partial<RuntimeProfileFeatures>
  toolSurface?: Partial<RuntimeProfileToolSurface>
}): RuntimeProfile {
  const id = RuntimeProfileIDSchema.parse(input.id)
  const baseProfile =
    typeof input.base === "string"
      ? resolveRuntimeProfile(input.base)
      : (input.base ?? RUNTIME_PROFILES["cli-minimal"])
  const mergedFeatures: RuntimeProfileFeatures = Object.freeze({
    ...baseProfile.features,
    ...(input.features ?? {}),
  })
  const mergedToolSurface = freezeToolSurface({
    mode: input.toolSurface?.mode ?? baseProfile.toolSurface.mode,
    allowlist:
      input.toolSurface?.allowlist !== undefined ? input.toolSurface.allowlist : baseProfile.toolSurface.allowlist,
    includeTools:
      input.toolSurface?.includeTools !== undefined
        ? input.toolSurface.includeTools
        : baseProfile.toolSurface.includeTools,
    excludeTools:
      input.toolSurface?.excludeTools !== undefined
        ? input.toolSurface.excludeTools
        : baseProfile.toolSurface.excludeTools,
  })
  return Object.freeze({
    id,
    description:
      input.description?.trim() ||
      `Composed runtime profile '${id}' derived from '${baseProfile.id}'.`,
    features: mergedFeatures,
    toolSurface: mergedToolSurface,
  })
}

export function registerRuntimeProfile(profile: RuntimeProfile): RuntimeProfile {
  const id = RuntimeProfileIDSchema.parse(profile.id)
  if (Object.hasOwn(RUNTIME_PROFILES, id)) {
    throw new Error(`Cannot overwrite built-in OpenCorvus runtime profile '${id}'.`)
  }
  const frozen: RuntimeProfile = Object.freeze({
    id,
    description: profile.description,
    features: Object.freeze({ ...profile.features }),
    toolSurface: freezeToolSurface(profile.toolSurface),
  })
  customRuntimeProfiles.set(id, frozen)
  return frozen
}

export function unregisterRuntimeProfile(id: string): boolean {
  if (Object.hasOwn(RUNTIME_PROFILES, id)) {
    throw new Error(`Cannot unregister built-in OpenCorvus runtime profile '${id}'.`)
  }
  return customRuntimeProfiles.delete(id)
}

export function resolveRuntimeProfile(raw?: string): RuntimeProfile {
  const candidate = (raw ?? process.env.OPENCORVUS_RUNTIME_PROFILE ?? "studio-full").trim()
  if (!candidate) return RUNTIME_PROFILES["studio-full"]
  if (Object.hasOwn(RUNTIME_PROFILES, candidate)) {
    return RUNTIME_PROFILES[candidate as BuiltinRuntimeProfileID]
  }
  const custom = customRuntimeProfiles.get(candidate)
  if (custom) return custom
  throw new UnknownRuntimeProfileError(candidate)
}

type ExtensionKind =
  | "auth-plugin"
  | "js-plugin"
  | "declarative-hooks"
  | "mcp-connector"
  | "skill-source"
  | "tool-group"
  | "subsystem"

type ExtensionDisposer = () => void | Promise<void>

export type ExtensionHookHandler = (
  eventName: string,
  input: unknown,
  output: unknown,
  context?: PluginHookContext,
) => void | Promise<void>

interface ExtensionToolProviderDescriptor<ToolDef = unknown> {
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

interface ExtensionContext {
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
  /** Capability feature flags required on `profile.features` to mount this extension. */
  readonly requiredFeatures?: readonly (keyof RuntimeProfileFeatures)[]
  register(ctx: ExtensionContext): ExtensionDisposer | void | Promise<ExtensionDisposer | void>
}

interface ExtensionRegistrationSummary {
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
      | "EXTENSION_RETIRED"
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
  readonly controller: AbortController
}

interface RegisteredHookEntry {
  readonly order: number
  readonly record: ActiveExtensionRecord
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
  hasHook(eventName: string, options?: { excludeExtensionIDs?: readonly string[] }): boolean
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
  export function create(options?: {
    plugins?: () => { host: ExtensionHostInstance }
    lifetime?: PluginHookLifetime
    profile?: RuntimeProfile | RuntimeProfileID
    featureOverrides?: Partial<RuntimeProfileFeatures>
  }): ExtensionHostInstance {
    const resolvedBase =
      typeof options?.profile === "string"
        ? resolveRuntimeProfile(options.profile)
        : (options?.profile ?? resolveRuntimeProfile())
    const profile = options?.featureOverrides
      ? composeRuntimeProfile({
          id: resolvedBase.id,
          base: resolvedBase,
          description: resolvedBase.description,
          features: options.featureOverrides,
        })
      : resolvedBase

    const lifetime = options?.lifetime ?? new PluginHookLifetime()
    const extensions: ActiveExtensionRecord[] = []
    const skipped = new Map<string, ExtensionRegistrationSummary>()
    const hooksByEvent = new Map<string, RegisteredHookEntry[]>()
    let hookSequence = 0
    const services = new Map<string, { record: ActiveExtensionRecord; extensionID: string; value: unknown }>()
    const toolProviders = new Map<string, { record: ActiveExtensionRecord; extensionID: string; value: unknown }>()
    let isDisposed = false
    let disposal: Promise<void> | undefined
    const registering = new Map<string, Promise<ExtensionRegistrationSummary>>()
    const retiringByID = new Map<string, Promise<void>>()
    const retiringAll = new Set<Promise<void>>()

    const assertLive = () => {
      if (isDisposed) {
        throw new ExtensionHostError("EXTENSION_HOST_DISPOSED", "Cannot mutate a disposed ExtensionHost")
      }
    }

    const assertRegistrationActive = (record: ActiveExtensionRecord) => {
      assertLive()
      if (record.controller.signal.aborted) {
        throw new ExtensionHostError(
          "EXTENSION_RETIRED",
          `Cannot mutate retired extension registration ${JSON.stringify(record.id)}`,
        )
      }
    }

    const addHookEntry = (entry: RegisteredHookEntry) => {
      let bucket = hooksByEvent.get(entry.eventName)
      if (!bucket) {
        bucket = []
        hooksByEvent.set(entry.eventName, bucket)
      }
      bucket.push(entry)
    }

    const removeHookEntry = (target: RegisteredHookEntry) => {
      const bucket = hooksByEvent.get(target.eventName)
      if (!bucket) return
      const idx = bucket.indexOf(target)
      if (idx >= 0) {
        bucket.splice(idx, 1)
        if (bucket.length === 0) hooksByEvent.delete(target.eventName)
      }
    }

    const createContext = (record: ActiveExtensionRecord): ExtensionContext => {
      const { id: extensionID, disposers } = record
      return {
        extensionID,
        profile,
        onDispose(disposer) {
          assertRegistrationActive(record)
          disposers.push(disposer)
        },
        registerHook(eventName, handler) {
          assertRegistrationActive(record)
          const entry: RegisteredHookEntry = { order: hookSequence++, record, eventName, handler }
          addHookEntry(entry)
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
          assertRegistrationActive(record)
          if (options?.plugins?.().host.listServices().has(serviceID)) {
            throw new ExtensionHostError("DUPLICATE_SERVICE_ID", "Service already provided by plugin: " + serviceID)
          }
          if (services.has(serviceID)) {
            throw new ExtensionHostError(
              "DUPLICATE_SERVICE_ID",
              `Service ${JSON.stringify(serviceID)} is already registered by ${services.get(serviceID)!.extensionID}`,
            )
          }
          services.set(serviceID, { record, extensionID, value })
          let active = true
          const dispose = () => {
            if (!active) return
            active = false
            if (services.get(serviceID)?.record === record) {
              services.delete(serviceID)
            }
          }
          disposers.push(dispose)
          return dispose
        },
        registerToolProvider(providerID, value) {
          assertRegistrationActive(record)
          if (toolProviders.has(providerID)) {
            throw new ExtensionHostError(
              "DUPLICATE_TOOL_PROVIDER_ID",
              `Tool provider ${JSON.stringify(providerID)} is already registered by ${toolProviders.get(providerID)!.extensionID}`,
            )
          }
          toolProviders.set(providerID, { record, extensionID, value })
          let active = true
          const dispose = () => {
            if (!active) return
            active = false
            if (toolProviders.get(providerID)?.record === record) {
              toolProviders.delete(providerID)
            }
          }
          disposers.push(dispose)
          return dispose
        },
      }
    }

    const retireRecord = (record: ActiveExtensionRecord): Promise<void> => {
      record.controller.abort()
      const retirement = Promise.resolve().then(async () => {
        const errors = await runDisposersLIFO(record.disposers)
        if (errors.length === 1) throw errors[0]
        if (errors.length > 1) {
          throw new AggregateError(errors, `Multiple disposers failed while unregistering extension ${record.id}`)
        }
      })
      retiringByID.set(record.id, retirement)
      retiringAll.add(retirement)
      const cleanup = () => {
        if (retiringByID.get(record.id) === retirement) retiringByID.delete(record.id)
        retiringAll.delete(retirement)
      }
      void retirement.then(cleanup, cleanup)
      return retirement
    }

    const register = async (descriptor: ExtensionDescriptor): Promise<ExtensionRegistrationSummary> => {
      assertLive()
      if (
        registering.has(descriptor.id) ||
        retiringByID.has(descriptor.id) ||
        extensions.some((entry) => entry.id === descriptor.id)
      ) {
        throw new ExtensionHostError(
          "EXTENSION_ALREADY_REGISTERED",
          `Extension ${JSON.stringify(descriptor.id)} is already registered`,
        )
      }
      const missingFeature =
        descriptor.requiredFeatures?.some((featureKey) => !profile.features[featureKey]) ?? false
      if ((descriptor.profiles && !descriptor.profiles.includes(profile.id)) || missingFeature) {
        const summary: ExtensionRegistrationSummary = {
          id: descriptor.id,
          kind: descriptor.kind,
          status: "skipped",
        }
        skipped.set(descriptor.id, summary)
        return summary
      }
      skipped.delete(descriptor.id)
      const record: ActiveExtensionRecord = {
        id: descriptor.id,
        kind: descriptor.kind,
        disposers: [],
        controller: new AbortController(),
      }
      const ctx = createContext(record)
      // Reserve the identity before invoking user code, including reentrant register().
      const registration = Promise.withResolvers<ExtensionRegistrationSummary>()
      registering.set(descriptor.id, registration.promise)
      const mount = async (): Promise<ExtensionRegistrationSummary> => {
        try {
          const returned = await descriptor.register(ctx)
          if (typeof returned === "function") record.disposers.push(returned)
          assertRegistrationActive(record)
          extensions.push(record)
          return { id: descriptor.id, kind: descriptor.kind, status: "registered" }
        } catch (error) {
          record.controller.abort()
          const rollback = await runDisposersLIFO(record.disposers)
          if (rollback.length) throw new AggregateError([error, ...rollback], `Extension ${descriptor.id} registration failed`, { cause: error })
          throw error
        } finally {
          registering.delete(descriptor.id)
        }
      }
      void mount().then(registration.resolve, registration.reject)
      return registration.promise
    }

    const unregister = async (id: string): Promise<boolean> => {
      assertLive()
      const inFlightRetirement = retiringByID.get(id)
      if (inFlightRetirement) {
        await inFlightRetirement
        return true
      }
      if (registering.has(id)) await registering.get(id)
      assertLive()
      const postRegisterRetirement = retiringByID.get(id)
      if (postRegisterRetirement) {
        await postRegisterRetirement
        return true
      }
      const idx = extensions.findIndex((entry) => entry.id === id)
      if (idx < 0) {
        return skipped.delete(id)
      }
      const [record] = extensions.splice(idx, 1)
      await retireRecord(record!)
      return true
    }

    const reload = async (descriptor: ExtensionDescriptor): Promise<ExtensionRegistrationSummary> => {
      assertLive()
      await unregister(descriptor.id)
      return register(descriptor)
    }

    const dispose = (): Promise<void> => {
      if (disposal) return disposal
      isDisposed = true
      // Publish the drain before revocation can re-enter dispose via an abort listener.
      const completion = Promise.withResolvers<void>()
      const pending = completion.promise
      disposal = pending
      void drain().then(completion.resolve, (error) => {
        if (disposal === pending) disposal = undefined
        completion.reject(error)
      })
      return pending
    }

    async function drain() {
      const errors: unknown[] = []
      const failedRecords: ActiveExtensionRecord[] = []
      await lifetime.retire()
      const collectRejection = (reason: unknown, ignoreDisposed = false) => {
        // Only registration rollback may combine an expected disposal signal
        // with real failures. Preserve a retiring owner's original error otherwise.
        const failures = ignoreDisposed && reason instanceof AggregateError ? reason.errors : [reason]
        for (const error of failures) {
          if (ignoreDisposed && error instanceof ExtensionHostError && error.code === "EXTENSION_HOST_DISPOSED") continue
          errors.push(error)
        }
      }
      while (registering.size > 0 || extensions.length > 0 || retiringAll.size > 0) {
        if (registering.size > 0) {
          for (const result of await Promise.allSettled([...registering.values()])) {
            if (result.status === "rejected") collectRejection(result.reason, true)
          }
        }
        while (extensions.length > 0) {
          const record = extensions.pop()!
          try {
            await retireRecord(record)
          } catch (error) {
            failedRecords.push(record)
            collectRejection(error)
          }
        }
        if (retiringAll.size > 0) {
          for (const result of await Promise.allSettled([...retiringAll])) {
            if (result.status === "rejected") collectRejection(result.reason)
          }
        }
      }
      if (failedRecords.length > 0) {
        extensions.push(...failedRecords.reverse())
      }
      const plugins = options?.plugins?.()
      if (plugins) await plugins.host.dispose().catch(collectRejection)
      if (errors.length === 0) {
        skipped.clear()
        hooksByEvent.clear()
        services.clear()
        toolProviders.clear()
      }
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
      assertLive()
      if (!eventName) return output
      const plugins = options?.plugins?.()
      if (plugins) await plugins.host.triggerHook(eventName, input, output)
      const exact = hooksByEvent.get(eventName)
      const wildcard = eventName === "*" ? undefined : hooksByEvent.get("*")
      if ((!exact || exact.length === 0) && (!wildcard || wildcard.length === 0)) return output
      let candidates: RegisteredHookEntry[]
      if (exact && exact.length > 0 && wildcard && wildcard.length > 0) {
        // Two-pointer merge preserves strict registration order across exact and wildcard buckets in O(|exact|+|wildcard|).
        candidates = []
        let i = 0
        let j = 0
        while (i < exact.length && j < wildcard.length) {
          if (exact[i]!.order < wildcard[j]!.order) candidates.push(exact[i++]!)
          else candidates.push(wildcard[j++]!)
        }
        while (i < exact.length) candidates.push(exact[i++]!)
        while (j < wildcard.length) candidates.push(wildcard[j++]!)
      } else {
        candidates = exact && exact.length > 0 ? [...exact] : [...wildcard!]
      }
      let staged = output
      for (const { record, handler } of candidates) {
        if (record.kind === "js-plugin" || record.kind === "auth-plugin") {
          staged = await lifetime.transform(
            `${eventName} (${record.id})`, input, staged,
            (request, draft, context) => handler(eventName, request, draft, context),
            record.controller.signal,
          )
        } else {
          await handler(eventName, input, staged)
        }
      }
      return publishHookOutput(output, staged)
    }

    const mountedPlugins = options?.plugins
    const hasHook = (eventName: string, options?: { excludeExtensionIDs?: readonly string[] }): boolean => {
      if (!eventName) return false
      if (mountedPlugins?.().host.hasHook(eventName, options)) return true
      const exact = hooksByEvent.get(eventName)
      const wildcard = eventName === "*" ? undefined : hooksByEvent.get("*")
      if ((!exact || exact.length === 0) && (!wildcard || wildcard.length === 0)) return false
      const excluded =
        options?.excludeExtensionIDs && options.excludeExtensionIDs.length > 0
          ? new Set(options.excludeExtensionIDs)
          : undefined
      if (!excluded) return true
      if (exact?.some((entry) => !excluded.has(entry.record.id))) return true
      if (wildcard?.some((entry) => !excluded.has(entry.record.id))) return true
      return false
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
      hasHook,
      listExtensions() {
        return [
          ...(mountedPlugins?.().host.listExtensions() ?? []),
          ...extensions.map((entry) => ({ id: entry.id, kind: entry.kind, status: "registered" as const })),
          ...skipped.values(),
        ]
      },
      hasExtension(id) {
        return Boolean(mountedPlugins?.().host.hasExtension(id)) || extensions.some((entry) => entry.id === id)
      },
      getService<T = unknown>(serviceID: string): T | undefined {
        if (services.has(serviceID)) return services.get(serviceID)!.value as T
        return mountedPlugins?.().host.getService<T>(serviceID)
      },
      listServices() {
        const entries = new Map(mountedPlugins?.().host.listServices())
        for (const [key, entry] of services) entries.set(key, entry.value)
        return entries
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
