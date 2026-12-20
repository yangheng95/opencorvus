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

export class GlobalConfigCommittedReconcileError extends AggregateError {
  readonly committed = true
  constructor(
    errors: readonly unknown[],
    readonly config: Info,
  ) {
    super(errors, "Global configuration committed, but one or more project runtime projections did not fully settle")
    this.name = "GlobalConfigCommittedReconcileError"
  }
}

export class ProjectConfigCommittedReconcileError extends AggregateError {
  readonly committed = true
  constructor(
    errors: readonly unknown[],
    readonly config: Info,
  ) {
    super(errors, "Project configuration committed, but its runtime projection did not fully settle")
    this.name = "ProjectConfigCommittedReconcileError"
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
