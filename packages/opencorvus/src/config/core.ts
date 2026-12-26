import { ProviderError } from "@/provider/error"
import { ChannelCatalog } from "@opencorvus-ai/channel-config"
import { ConfigCandidateValidationError } from "./candidate-error"
import { type SandboxMode as SandboxModeType } from "@/sandbox/mode"
import { PermissionMode } from "@/permission/mode"
import { Log } from "../util/log"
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

export function mergeConfigConcatArrays(target: Info, source: Source): Info {
  const merged = applySecurityPresetOverlay(
    mergeDeep(target, source) as Record<string, unknown>,
    isRecord(source) ? (source as Record<string, unknown>) : {},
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
  return merged as Info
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

export const REDACTED_CONFIG_SENTINEL = "<redacted>"

function redactConfigValue(value: unknown, container?: string, secretKeys?: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((item) => redactConfigValue(item, container, secretKeys))
  if (typeof value === "string") {
    return /^[a-z][\w+.-]*:\/\//i.test(value)
      ? ProviderError.redactSensitiveProviderURL(value)
      : ProviderError.redactSensitiveProviderText(value)
  }
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
    // Map keys identify entries, even when a provider or profile is called "token".
    if (container === "channel") return [key, redactConfigValue(entry, undefined, SECRET_CHANNEL_FIELDS.get(key))]
    if (container === "headers" || secretKeys?.has(key) || ProviderError.isCredentialKey(key)) {
      if (typeof entry === "string" && entry) return [key, REDACTED_CONFIG_SENTINEL]
    }
    return [key, redactConfigValue(entry, key.toLowerCase())]
  }))
}

const REDACTED_CREDENTIAL_KEY_PATTERN =
  /(?:^|[-_ ])(?:key|token|secret|password|passwd|credentials?|bearer|authorization|cookie)$/i

function isRedactedSecretKey(key: string): boolean {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
  return REDACTED_CREDENTIAL_KEY_PATTERN.test(words)
}

function collectRedactedSecretPatchPaths(
  value: unknown,
  prefix: string,
  found: string[],
  container?: string,
  secretKeys?: ReadonlySet<string>,
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      collectRedactedSecretPatchPaths(item, `${prefix}[${index}]`, found, container, secretKeys),
    )
    return
  }
  if (!isRecord(value)) return
  for (const [key, entry] of Object.entries(value)) {
    const fieldPath = prefix ? `${prefix}.${key}` : key
    if (container === "channel") {
      collectRedactedSecretPatchPaths(entry, fieldPath, found, undefined, SECRET_CHANNEL_FIELDS.get(key))
      continue
    }
    if (container === "headers" || secretKeys?.has(key) || isRedactedSecretKey(key)) {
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
