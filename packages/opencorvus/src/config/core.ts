import { ProviderError } from "@/provider/error"
import { ChannelCatalog } from "@opencorvus-ai/channel-config"
import { ConfigCandidateValidationError } from "./candidate-error"
import { type SandboxMode as SandboxModeType } from "@/sandbox/mode"
import { PermissionMode } from "@/permission/mode"
import { Log } from "../util/log"
import {
  findRedactedCommandArgIndices,
  isEnvReferenceTemplate,
  redactCommandArgs,
} from "@/util/inline-credential"
import path from "path"
import z from "zod"
import { mergeDeep } from "remeda"
import { Global } from "../global"
import { NamedError } from "@opencorvus-ai/util/error"
import { Installation } from "@/installation"
import { ConfigPaths } from "./paths"
import { type Source, Info, type SecurityPreset, isRecord } from "./schema"

/** The one dependency a config tree is installed for. */
export const PLUGIN_DEPENDENCY = "@opencorvus-ai/plugin"

/** The version spec this channel installs and reads back. One spelling, so
 *  the receipt key and the manifest entry cannot drift apart. */
export const installTargetVersion = () => (Installation.isLocal() ? "*" : Installation.VERSION)

export const log = Log.create({ service: "config" })

export type LoadStateOptions = {
  readOnly?: boolean
  inspectProjectSource?: boolean
  directory?: string
  worktree?: string
  projectFileOverride?: {
    filepath: string
    config: Source
  }
  globalFileOverride?: {
    filepath: string
    config: Source
  }
}

export namespace TestHooks {
  export let beforeGlobalPersist: (() => Promise<void>) | undefined
  export let afterSourceSnapshotRead: ((input: { path: string }) => Promise<void>) | undefined
  export let afterSourceSnapshotParsed: ((input: { path: string }) => Promise<void>) | undefined
  export let afterProjectConfigAdmission: ((input: { directory: string }) => Promise<void>) | undefined
  export let beforeProjectRuntimeSettlement: ((input: { directory: string; config: Info }) => Promise<void>) | undefined
  export let beforePeerRuntimeSettlement: ((input: { directory: string; config: Info }) => Promise<void>) | undefined
  export let beforePeerRuntimePreparation: ((input: { directory: string; config: Info }) => Promise<void>) | undefined
  export let beforeGlobalRuntimeSettlement:
    | ((input: { transitions: readonly RuntimeTransition[] }) => Promise<void>)
    | undefined
}

// Preserve declared administrative limits alongside each cached project snapshot.
// They must never become writable, serializable configuration fields.
export const managedSecurity = new WeakMap<Info, Pick<Source, "security_preset" | "permission_mode" | "sandbox">>()

export type ConfigLayer =
  | "default" | "remote" | "global" | "custom" | "project" | "extra" | "inline" | "managed" | "flag" | "session"
export type ConfigOrigins = { readonly [key: string]: ConfigLayer | ConfigOrigins }
const origins = new WeakMap<Info, ConfigOrigins>()

/** Metadata belongs to this snapshot only. Never infer a writer from value equality. */
export function configOrigins(config: Info) {
  return origins.get(config)
}

export function recordConfigLayer(result: Info, base: Info, source: Record<string, unknown>, layer: ConfigLayer) {
  // A preset writes permission_mode even when it matches the inherited value.
  const declarations = source.security_preset != null ? { ...source, permission_mode: result.permission_mode } : source
  function project(values: Record<string, unknown>, declared: Record<string, unknown>, prior?: ConfigOrigins): ConfigOrigins {
    const tree: Record<string, ConfigOrigins | ConfigLayer> = Object.create(null)
    for (const [key, value] of Object.entries(values)) {
      const inherited = prior?.[key]
      const entry = Object.hasOwn(declared, key) ? declared[key] : undefined
      if (isRecord(value)) {
        // A sparse session patch can share untouched immutable origin subtrees.
        const untouched = layer === "session" && entry === undefined && !(key === "sandbox" && source.security_preset)
        tree[key] = untouched && typeof inherited === "object"
          ? inherited
          : project(value, isRecord(entry) ? entry : {}, typeof inherited === "object" ? inherited : undefined)
      } else {
        // An array is one leaf, owned by the last layer declaring it.
        tree[key] = entry !== undefined ? layer : typeof inherited === "string" ? inherited : "default"
      }
    }
    return Object.freeze(tree)
  }
  origins.set(result, project(result, declarations, origins.get(base)))
  return result
}

/** Schema parsing and snapshot cloning create new object identities. */
export function copyConfigMetadata(base: Info, result: Info) {
  const limits = managedSecurity.get(base)
  if (limits) managedSecurity.set(result, limits)
  const previous = origins.get(base)
  if (previous) origins.set(result, previous)
  return result
}

export function resolveSecurityPreset(preset: SecurityPreset): Readonly<{
  permission_mode: PermissionMode
  sandbox: Readonly<{
    mode: SandboxModeType
    allow_network: boolean
  }>
}> {
  switch (preset) {
    case "read-only":
      return { permission_mode: "ask", sandbox: { mode: "read-only", allow_network: false } }
    case "auto":
      return { permission_mode: "workspace_auto", sandbox: { mode: "workspace-write", allow_network: false } }
    case "full-access":
      return { permission_mode: "full_access", sandbox: { mode: "full-access", allow_network: true } }
  }
}

export function applySecurityPresetOverlay(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
): Record<string, unknown> {
  const preset = source.security_preset
  if (preset !== "read-only" && preset !== "auto" && preset !== "full-access") return target
  const resolved = resolveSecurityPreset(preset)
  const next = { ...target }
  if (source.permission_mode === undefined) {
    next.permission_mode = resolved.permission_mode
  }
  const sourceSandbox = isRecord(source.sandbox) ? source.sandbox : undefined
  const targetSandbox = isRecord(next.sandbox) ? { ...next.sandbox } : undefined
  if (targetSandbox) {
    if (sourceSandbox?.mode === undefined) delete targetSandbox.mode
    if (sourceSandbox?.allow_network === undefined) delete targetSandbox.allow_network
    if (Object.keys(targetSandbox).length === 0) {
      delete next.sandbox
    } else {
      next.sandbox = targetSandbox
    }
  }
  return next
}

export function mergeLayerValues(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
): Record<string, unknown> {
  const merged = mergeDeep(target, source) as Record<string, unknown>
  if (isRecord(source.mcp)) {
    const mergedMcp = isRecord(merged.mcp) ? { ...merged.mcp } : {}
    for (const [name, entry] of Object.entries(source.mcp)) {
      if (isRecord(entry) && typeof entry.type === "string") {
        // A higher-precedence layer defining a full MCP connection (local or remote)
        // replaces any lower-layer definition wholesale so credentials, headers,
        // environment variables, and enabled flags never bleed across scopes.
        mergedMcp[name] = structuredClone(entry)
      }
    }
    merged.mcp = mergedMcp
  }
  return merged
}

export function mergeConfigConcatArrays(target: Info, source: Source, layer?: ConfigLayer): Info {
  const sourceRecord = isRecord(source) ? (source as Record<string, unknown>) : {}
  const merged = applySecurityPresetOverlay(
    mergeLayerValues(target as Record<string, unknown>, sourceRecord),
    sourceRecord,
  ) as Info
  if (target.plugin && source.plugin) {
    merged.plugin = Array.from(new Set([...target.plugin, ...source.plugin]))
  }
  if (target.instructions && source.instructions) {
    merged.instructions = Array.from(new Set([...target.instructions, ...source.instructions]))
  }
  if (target.skills?.paths && source.skills?.paths) {
    merged.skills = merged.skills || {}
    merged.skills.paths = Array.from(new Set([...target.skills.paths, ...source.skills.paths]))
  }
  if (target.skills?.urls && source.skills?.urls) {
    merged.skills = merged.skills || {}
    merged.skills.urls = Array.from(new Set([...target.skills.urls, ...source.skills.urls]))
  }
  return layer ? recordConfigLayer(merged, target, sourceRecord, layer) : merged
}

export const ConfigDirectoryTypoError = NamedError.create(
  "ConfigDirectoryTypoError",
  z.object({
    path: z.string(),
    dir: z.string(),
    suggestion: z.string(),
  }),
)

const SECRET_CHANNEL_FIELDS = new Map<string, ReadonlySet<string>>(
  ChannelCatalog.map((item) => [
    item.id,
    new Set(item.fields.filter((field) => field.type === "secret").map((field) => field.key)),
  ]),
)

const REDACTED_CONFIG_SENTINEL = "<redacted>"

const URL_FIELD_NAME_PATTERN = /(?:^|[-_ ])(?:url|uri|webhook|endpoint)$/i

function isUrlFieldName(name: string): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
  return URL_FIELD_NAME_PATTERN.test(words)
}

function redactConfigString(value: string): string {
  return /^[a-z][\w+.-]*:\/\//i.test(value)
    ? ProviderError.redactSensitiveProviderURL(value)
    : ProviderError.redactSensitiveProviderText(value)
}

function redactConfigValue(value: unknown, container?: string, secretKeys?: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) {
    if (container === "command" && value.every((item): item is string => typeof item === "string")) {
      return redactCommandArgs(value, {
        sentinel: REDACTED_CONFIG_SENTINEL,
        redactFallbackValue: redactConfigString,
      })
    }
    return value.map((item) => redactConfigValue(item, container, secretKeys))
  }
  if (typeof value === "string") {
    return redactConfigString(value)
  }
  if (!isRecord(value)) return value
  const commandText = typeof value.command === "string" ? value.command : undefined
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
    // Map keys identify entries, even when a provider or profile is called "token".
    if (container === "channel") return [key, redactConfigValue(entry, undefined, SECRET_CHANNEL_FIELDS.get(key))]
    if (
      key === "args" &&
      commandText !== undefined &&
      Array.isArray(entry) &&
      entry.every((item): item is string => typeof item === "string")
    ) {
      return [
        key,
        redactCommandArgs([commandText, ...entry], {
          sentinel: REDACTED_CONFIG_SENTINEL,
          redactFallbackValue: redactConfigString,
        }).slice(1),
      ]
    }
    if (container === "environment") {
      if (typeof entry === "string" && entry && !isEnvReferenceTemplate(entry)) {
        return [key, REDACTED_CONFIG_SENTINEL]
      }
      return [key, entry]
    }
    if (container === "headers" || secretKeys?.has(key) || ProviderError.isCredentialKey(key)) {
      if (typeof entry === "string" && entry) return [key, REDACTED_CONFIG_SENTINEL]
    }
    return [key, redactConfigValue(entry, key.toLowerCase())]
  }))
}

function collectRedactedSecretPatchPaths(
  value: unknown,
  prefix: string,
  found: string[],
  container?: string,
  secretKeys?: ReadonlySet<string>,
): void {
  if (Array.isArray(value)) {
    if (container === "command" && value.every((item): item is string => typeof item === "string")) {
      const flagged = new Set(findRedactedCommandArgIndices(value, REDACTED_CONFIG_SENTINEL))
      value.forEach((item, index) => {
        if (flagged.has(index) || ProviderError.urlContainsRedactedSecret(item, REDACTED_CONFIG_SENTINEL)) {
          found.push(`${prefix}[${index}]`)
        }
      })
      return
    }
    value.forEach((item, index) =>
      collectRedactedSecretPatchPaths(item, `${prefix}[${index}]`, found, container, secretKeys),
    )
    return
  }
  if (typeof value === "string") {
    if (prefix && ProviderError.urlContainsRedactedSecret(value, REDACTED_CONFIG_SENTINEL)) {
      found.push(prefix)
    }
    return
  }
  if (!isRecord(value)) return
  const commandText = typeof value.command === "string" ? value.command : undefined
  for (const [key, entry] of Object.entries(value)) {
    const fieldPath = prefix ? `${prefix}.${key}` : key
    if (container === "channel") {
      collectRedactedSecretPatchPaths(entry, fieldPath, found, undefined, SECRET_CHANNEL_FIELDS.get(key))
      continue
    }
    if (
      key === "args" &&
      Array.isArray(entry) &&
      entry.every((item): item is string => typeof item === "string")
    ) {
      const flagged = new Set(findRedactedCommandArgIndices([commandText ?? "command", ...entry], REDACTED_CONFIG_SENTINEL))
      entry.forEach((item, index) => {
        if (flagged.has(index + 1) || ProviderError.urlContainsRedactedSecret(item, REDACTED_CONFIG_SENTINEL)) {
          found.push(`${fieldPath}[${index}]`)
        }
      })
      continue
    }
    if (
      container === "headers" ||
      container === "environment" ||
      secretKeys?.has(key) ||
      ProviderError.isCredentialKey(key) ||
      isUrlFieldName(key)
    ) {
      if (typeof entry === "string" && entry.trim() === REDACTED_CONFIG_SENTINEL) {
        found.push(fieldPath)
        continue
      }
    }
    collectRedactedSecretPatchPaths(entry, fieldPath, found, key.toLowerCase())
  }
}

/** Reject saving display redaction placeholders back into persisted secret fields. */
export function assertNoRedactedSecretsInPatch(patch: unknown): void {
  if (!isRecord(patch)) return
  const offending: string[] = []
  collectRedactedSecretPatchPaths(patch, "", offending)
  if (offending.length > 0) {
    throw new ConfigCandidateValidationError({
      message:
        `Refusing to persist redaction placeholder "${REDACTED_CONFIG_SENTINEL}" for secret field` +
        `${offending.length === 1 ? "" : "s"} ${offending.join(", ")}. ` +
        `Omit unchanged secret fields to preserve stored values, or pass null to clear them.`,
    })
  }
}

/** Project the whole tree before a caller selects a config subsection or leaf. */
export function redactConfigForDiagnostics<T>(config: T): T {
  return redactConfigValue(config) as T
}

export class GlobalConfigCommittedReconcileError extends AggregateError {
  readonly committed = true
  readonly config: Info
  constructor(
    errors: readonly unknown[],
    config: Info,
  ) {
    super(errors, "Global configuration committed, but one or more project runtime projections did not fully settle")
    this.name = "GlobalConfigCommittedReconcileError"
    this.config = redactConfigForDiagnostics(config)
  }
}

export class ProjectConfigCommittedReconcileError extends AggregateError {
  readonly committed = true
  readonly config: Info
  constructor(
    errors: readonly unknown[],
    config: Info,
  ) {
    super(errors, "Project configuration committed, but its runtime projection did not fully settle")
    this.name = "ProjectConfigCommittedReconcileError"
    this.config = redactConfigForDiagnostics(config)
  }
}

export function committedMutationReceipt(
  error: GlobalConfigCommittedReconcileError | ProjectConfigCommittedReconcileError,
) {
  return {
    name: error.name,
    data: {
      committed: true as const,
      message: error.message,
      config: error.config,
      failures: error.errors.map((failure) => (failure instanceof Error ? failure.message : String(failure))),
    },
  }
}

export type RuntimeTransition = Readonly<{
  directory: string
  before: Info
  after: Info
}>

export type ProjectMergePatch = Record<string, unknown>

export class LiteralPatchProjectionError extends Error {
  override readonly name = "LiteralPatchProjectionError"

  constructor(options?: ErrorOptions) {
    super("A configuration reference would change the submitted values.", options)
  }
}

export function globalConfigFile() {
  return path.join(Global.Path.config, ConfigPaths.CANONICAL_FILE_NAME)
}
