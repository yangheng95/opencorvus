import { type PermissionEffectClass, isWorkspaceReadOnlyBuiltin, hasLocalWriteAction, isObservationAction,
  stable, redact, sha256, providerEffect, isReadLocator, buildGrantPattern } from "./invocation-policy"
export { isSpeculativeStreamReadOnlyBuiltin, isWorkspaceReadOnlyBuiltin, isWorkspaceSerializedBuiltin } from "./invocation-policy"
import { AsyncLocalStorage } from "node:async_hooks"
import { AgentProfileRegistry } from "@/agent/profile"
import { permissionProjectGrantEligible } from "./ledger-facts"
import { COMPUTER_PROTOCOL, COMPUTER_TOOL, computerSafetyChecks } from "@/provider/computer-tool"
import { getBuiltinToolManifest } from "@/tool/tool-manifest"
import { Instance } from "@/project/instance"
import { readInputPaths } from "@/session/tool-input-norm"
import { getInProject } from "@/session/ownership-reader"
import { NamedError } from "@opencorvus-ai/util/error"
import { Filesystem } from "@/util/filesystem"
import { realpathSync } from "node:fs"
import path from "node:path"
import z from "zod"
import { Shell } from "@/shell/shell"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import type { Config } from "@/config/config"
import { canonicalShellScope } from "./shell-scope"
import { assertTaskProcessBoundPathInWorkspace } from "@/engine/task-path-boundary"

import { PermissionProviderKind } from "./types"
export const ToolInvocationProviderKind = z.union([z.literal("internal"), PermissionProviderKind])
export type ToolInvocationProviderKind = z.infer<typeof ToolInvocationProviderKind>

export type InvocationPermissionDescriptor = Readonly<{
  providerKind: PermissionProviderKind
  providerID: string
  providerDigest: string
  toolName: string
  effectClass: PermissionEffectClass
  scopeVersion: "3"
  scope: Record<string, unknown>
  fingerprint: string
  summary: string
  projectGrantEligible: boolean
}>

function inputRecord(args: unknown): Record<string, unknown> {
  return args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {}
}

function canonicalPath(candidate: unknown): string | undefined {
  if (typeof candidate !== "string" || candidate.trim().length === 0) return undefined
  const translated = Filesystem.windowsPath(candidate)
  let current = Filesystem.normalizeWindowsPath(
    path.isAbsolute(translated) ? path.resolve(translated) : path.resolve(Instance.directory, translated),
  )
  const missingSegments: string[] = []
  while (true) {
    try {
      return Filesystem.normalizeWindowsPath(path.resolve(realpathSync.native(current), ...missingSegments))
    } catch (error) {
      const code = error instanceof Error && "code" in error ? (error as NodeJS.ErrnoException).code : undefined
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error
      const parent = path.dirname(current)
      if (parent === current) throw error
      missingSegments.unshift(path.basename(current))
      current = parent
    }
  }
}

/** Resolve the current roots once for this decision, including multi-file patches. */
export function workspaceRootForPaths(paths: readonly string[]): string | undefined {
  if (!paths.length) return
  const directory = canonicalPath(Instance.directory)
  const worktree = Instance.worktree === Instance.directory ? directory : canonicalPath(Instance.worktree)
  if (!directory || !worktree) throw new Error("Project filesystem authority could not be canonicalized")
  if (paths.every(file => Filesystem.contains(directory, file) || Filesystem.contains(worktree, file))) return worktree
}

async function resolveSessionOwnedToolOutputDir(input: {
  sessionID?: string
  taskID?: string | null
}): Promise<string | undefined> {
  if (!input.sessionID) return undefined
  try {
    const { sessionToolOutputLocation } = await import("@/project/task-runtime-root")
    const { directory } = sessionToolOutputLocation({
      projectID: Instance.project.id, worktree: Instance.project.worktree,
      sessionID: input.sessionID, taskID: input.taskID,
    })
    return canonicalPath(directory)
  } catch {
    return undefined
  }
}

export async function isSessionOwnedToolOutputCanonicalPath(
  candidateCanonicalPath: string,
  owner: { sessionID?: string; taskID?: string | null },
): Promise<boolean> {
  const ownedDir = await resolveSessionOwnedToolOutputDir(owner)
  if (!ownedDir) return false
  return Filesystem.contains(ownedDir, candidateCanonicalPath)
}

function canonicalURL(candidate: unknown): Record<string, unknown> | undefined {
  if (typeof candidate !== "string") return undefined
  try {
    const url = new URL(candidate)
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
    return {
      scheme: url.protocol.slice(0, -1),
      hostname: url.hostname.toLowerCase(),
      port: url.port || (url.protocol === "https:" ? "443" : "80"),
      pathname: url.pathname,
      query_sha256: url.search ? sha256(url.search) : undefined,
      fragment_present: Boolean(url.hash),
    }
  } catch {
    return undefined
  }
}

function patchPaths(patchText: unknown): string[] {
  if (typeof patchText !== "string") return []
  const result = new Set<string>()
  for (const match of patchText.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) {
    const resolved = canonicalPath(match[1]?.trim())
    if (resolved) result.add(resolved)
  }
  for (const match of patchText.matchAll(/^\*\*\* Move to: (.+)$/gm)) {
    const resolved = canonicalPath(match[1]?.trim())
    if (resolved) result.add(resolved)
  }
  return [...result].sort()
}

function filesystemScope(toolName: string, args: unknown, readTarget?: string): Record<string, unknown> | undefined {
  const input = inputRecord(args)
  const single = readTarget ?? canonicalPath(input.filePath ?? input.path)
  const paths = toolName === "apply_patch" ? patchPaths(input.patchText) : single ? [single] : []
  if (paths.length === 0) return undefined
  return {
    scope_type: "filesystem",
    operation: toolName,
    paths,
    working_directory: canonicalPath(Instance.directory),
    payload_sha256: sha256(args),
  }
}

// Propagate the approved scope through inline and durable execution alike.
export const authorizedShell = new AsyncLocalStorage<{
  id: string
  sessionID: string
  scope: Record<string, unknown>
}>()

async function shellScope(args: unknown, config?: Config.Info, sessionID?: string): Promise<Record<string, unknown>> {
  const input = inputRecord(args)
  const shellID = typeof input.shell_id === "string" ? input.shell_id.trim() : undefined
  const { cwd, existing } = PersistentShellRegistry.planWorkdir(Instance.directory, {
    workdir: typeof input.workdir === "string" ? input.workdir : undefined,
    shell_id: shellID,
  }, sessionID)
  const workingDirectory = canonicalPath(cwd)
  if (!workingDirectory) throw new Error("Permission shell working directory is required")
  const { shell } = Shell.forTool(Instance.directory, config)
  const escalated = input.sandbox_permissions === "require_escalated"
  const justification = typeof input.justification === "string" ? input.justification.trim() : ""
  if (escalated) {
    if (!justification) {
      throw new Error("bash parameter 'justification' is required when sandbox_permissions is 'require_escalated'.")
    }
    if (typeof input.shell_id === "string" && input.shell_id.trim().length > 0) {
      throw new Error("bash parameter 'sandbox_permissions: require_escalated' cannot be combined with persistent 'shell_id'.")
    }
  }
  return {
    ...(await canonicalShellScope({
      command: typeof input.command === "string" ? input.command : "",
      shell,
      workingDirectory,
    })),
    ...(shellID ? {
      shell_id: shellID,
      shell_occurrence: existing?.occurrence ?? null,
      shell_cwd: existing ? canonicalPath(existing.cwd) : null,
      reset_shell: input.reset_shell === true,
      explicit_workdir: Boolean(input.workdir),
    } : {}),
    background: input.background === true,
    timeout: typeof input.timeout === "number" ? input.timeout : undefined,
    ...(escalated ? { sandbox_permissions: "require_escalated" as const, justification } : {}),
  }
}

function networkScope(toolName: string, args: unknown): Record<string, unknown> {
  const input = inputRecord(args)
  return {
    scope_type: "network",
    operation: toolName,
    endpoint: canonicalURL(input.url),
    request_sha256: sha256(args),
  }
}

function skillMarketScope(args: unknown): Record<string, unknown> {
  const input = inputRecord(args)
  return {
    scope_type: "skill_market",
    operation: typeof input.action === "string" ? input.action : "unknown",
    endpoint: canonicalURL("https://skills.sh"),
    query_sha256: typeof input.query === "string" ? sha256(input.query) : undefined,
    candidate_id: typeof input.id === "string" ? input.id : undefined,
    expected_hash: typeof input.expected_hash === "string" ? input.expected_hash : undefined,
    policy: input.policy === "allow" || input.policy === "deny" ? input.policy : undefined,
    request_sha256: sha256(args),
  }
}

function scheduleScope(args: unknown): Record<string, unknown> {
  const input = inputRecord(args)
  return {
    scope_type: "schedule",
    action: typeof input.action === "string" ? input.action : "unknown",
    target_scope: typeof input.scope === "string" ? input.scope : undefined,
    project_ids: Array.isArray(input.projectIds)
      ? input.projectIds.filter((value): value is string => typeof value === "string").sort()
      : undefined,
    automation_id_sha256: typeof input.automationId === "string" ? sha256(input.automationId) : undefined,
    event_job_id_sha256: typeof input.jobId === "string" ? sha256(input.jobId) : undefined,
    recurrence_sha256: typeof input.recurrence === "string" ? sha256(input.recurrence) : undefined,
    payload_sha256: sha256(args),
  }
}

async function canonicalResourceScope(
  providerKind: PermissionProviderKind,
  toolName: string,
  effectClass: PermissionEffectClass,
  args: unknown,
  config?: Config.Info,
  sessionID?: string,
): Promise<Record<string, unknown>> {
  if (providerKind === "builtin" && toolName === "bash") return shellScope(args, config, sessionID)
  if (providerKind === "builtin" && toolName === "schedule") return scheduleScope(args)
  if (providerKind === "builtin" && toolName === "skill_market") return skillMarketScope(args)
  if (providerKind === "builtin" && toolName === "browser_session" && inputRecord(args).action === "open") {
    const input = inputRecord(args)
    args = { ...input, mode: input.mode ?? config?.browser?.mode ?? "isolated" }
  }
  if (providerKind === "builtin" && (effectClass === "read_local" || effectClass === "write_local")) {
    const resource = filesystemScope(toolName, args)
    if (resource) return resource
  }
  if (providerKind === "builtin" && effectClass === "network_read") return networkScope(toolName, args)
  return {
    scope_type: "provider",
    operation: toolName,
    arguments: stable(redact(args)),
    arguments_sha256: sha256(args),
  }
}

async function readLocator(candidate: unknown) {
  if (!isReadLocator(candidate)) return undefined
  const { AttachmentStore } = await import("@/storage/attachment-store")
  return AttachmentStore.resolveReadLocator(candidate, Instance.project.id)
}

/** Keep explicit deny rules effective for both the submitted locator and the stored file. */
export async function readAttachmentRuleScope(args: unknown) {
  const paths: string[] = []
  const record = inputRecord(args)
  const candidates = [
    ...readInputPaths(args),
    ...(typeof record.comparePath === "string" ? [record.comparePath] : []),
  ]
  const locators = [...new Set(candidates)].filter(isReadLocator)
  if (locators.length) {
    const { AttachmentStore } = await import("@/storage/attachment-store")
    for (const resolved of AttachmentStore.resolveReadLocators(locators, Instance.project.id)) {
      if ("error" in resolved) throw resolved.error
      if (resolved.location) paths.push(resolved.location.path)
    }
  }
  return { resource: { paths } }
}

async function externalReadScope(
  toolName: string,
  args: unknown,
  owner?: { sessionID?: string; taskID?: string | null; projectID?: string },
): Promise<Record<string, unknown> | undefined> {
  if (!["read", "glob", "search_code", "list", "vision_inspect"].includes(toolName)) return undefined
  if (!args || typeof args !== "object" || Array.isArray(args)) return undefined
  const input = args as Record<string, unknown>
  const assertTaskReadable = async (resolved: string) => {
    if (!owner?.taskID) return
    await assertTaskProcessBoundPathInWorkspace({
      taskID: owner.taskID,
      candidate: resolved,
      activeProjectID: owner.projectID ?? Instance.project.id,
      allowTaskReadMaterialization: toolName === "read" || toolName === "vision_inspect",
    })
  }
  if (toolName === "vision_inspect") {
    const externalPaths: string[] = []
    for (const raw of [input.filePath, input.comparePath]) {
      if (typeof raw !== "string" || raw.trim().length === 0) continue
      const attachment = await readLocator(raw)
      const resolved = canonicalPath(attachment?.path ?? raw)
      if (!resolved) continue
      if (!attachment || attachment.projectID === Instance.project.id) {
        if (workspaceRootForPaths([resolved])) continue
        if (owner && (await isSessionOwnedToolOutputCanonicalPath(resolved, owner))) continue
      }
      if (!attachment) await assertTaskReadable(resolved)
      externalPaths.push(resolved)
    }
    if (externalPaths.length === 0) return undefined
    return {
      scope_type: "filesystem",
      operation: toolName,
      paths: [...new Set(externalPaths)].sort(),
      working_directory: canonicalPath(Instance.directory),
      payload_sha256: sha256(args),
    }
  }
  const candidate = toolName === "read" ? input.filePath : input.path
  if (typeof candidate !== "string" || candidate.trim().length === 0) return undefined
  const attachment = toolName === "read" ? await readLocator(candidate) : undefined
  const resolved = canonicalPath(attachment?.path ?? candidate)
  if (!resolved) return undefined
  if (!attachment || attachment.projectID === Instance.project.id) {
    if (workspaceRootForPaths([resolved])) return undefined
    if (owner && (await isSessionOwnedToolOutputCanonicalPath(resolved, owner))) return undefined
  }
  if (!attachment) await assertTaskReadable(resolved)
  return filesystemScope(toolName, args, resolved)
}

const DelegationDeniedError = NamedError.create("PermissionDeniedError", z.object({
  message: z.string(),
  sessionID: z.string(),
  toolName: z.string(),
}))

export async function permissionDescriptor(input: {
  projectID?: string
  toolPartID?: string
  toolCallID?: string
  providerKind: ToolInvocationProviderKind
  providerID: string
  providerDigest?: string
  toolName: string
  args: unknown
  sessionID?: string
  taskID?: string | null
}, config?: Config.Info): Promise<InvocationPermissionDescriptor | undefined> {
  if (input.providerKind === "internal") return undefined
  // Check the child itself, not the root that supplies its operator policy. This
  // also covers resumed turns and the post-hook arguments of bridged tools.
  const builtin = input.providerKind === "builtin"
  const changesChecklist = builtin && input.toolName === "todo" && inputRecord(input.args).action !== "read"
  if (input.sessionID && input.projectID &&
      (!builtin || changesChecklist || !isWorkspaceReadOnlyBuiltin(input.toolName, input.args))) {
    const child = await getInProject({ sessionID: input.sessionID, projectID: input.projectID })
    const delegation = inputRecord(child.metadata?.delegation)
    const mixedTool = builtin && (input.toolName === "skill_market" || input.toolName === "run_script")
    if (delegation.readOnly === true || (mixedTool && AgentProfileRegistry.tryGet(child.kind)?.permission.readOnly)) {
      throw new DelegationDeniedError({
        message: `Read-only delegation does not permit this ${input.toolName} invocation.`,
        sessionID: child.id,
        toolName: input.toolName,
      })
    }
  }
  if (input.providerKind !== "builtin" && !input.providerDigest) {
    throw new Error(
      `Permission provider binding is required for ${input.providerKind}:${input.providerID}:${input.toolName}`,
    )
  }
  const manifest = input.providerKind === "builtin" ? getBuiltinToolManifest(input.toolName) : undefined
  const externalRead = input.providerKind === "builtin"
    ? await externalReadScope(input.toolName, input.args, input)
    : undefined
  let effectClass: PermissionEffectClass | undefined
  if (externalRead) effectClass = "read_local"
  else if (input.providerKind !== "builtin") effectClass = providerEffect(input.providerKind)
  else effectClass = manifest ? manifest.effectClass : "external_effect"
  if (input.providerKind === "builtin" && input.args && typeof input.args === "object" && !Array.isArray(input.args)) {
    const action = (input.args as Record<string, unknown>).action
    if (isObservationAction(manifest, action)) return undefined
    if (
      (input.toolName === "memory" && action === "delete") ||
      (input.toolName === "schedule" && action === "cancel_event") ||
      (input.toolName === "delegate_agent" && action === "discard")
    ) {
      effectClass = "destructive"
    }
    if (hasLocalWriteAction(input.toolName, input.args)) effectClass = "write_local"
    if (input.toolName === "browser_session") {
      const storageOp = (input.args as Record<string, unknown>).storage_op
      if (action === "storage" && storageOp === "export") effectClass = "credential_release"
      else if (action === "attach_tab" || (action === "storage" && storageOp === "import")) effectClass = "external_effect"
    }
    if (input.toolName === "browser_act") {
      const actions = Array.isArray((input.args as Record<string, unknown>).actions)
        ? ((input.args as Record<string, unknown>).actions as Array<{ kind?: unknown }>)
        : []
      const kinds = actions.map((item) => String(item?.kind ?? ""))
      if (kinds.includes("upload")) {
        effectClass = "credential_release"
      } else if (
        kinds.length > 0 &&
        kinds.every((k) => k === "navigate" || k === "back" || k === "forward" || k === "reload" || k === "wait" || k === "scroll")
      ) {
        effectClass = "network_read"
      }
    }
    if (input.toolName === "browser_eval") {
      effectClass = "external_effect"
    }
    if (input.toolName === "computer_observe") {
      const mode = (input.args as Record<string, unknown>).mode
      effectClass = mode === "desktop" ? "external_effect" : "read_local"
    }
    if (input.toolName === "computer_act") {
      const actions = Array.isArray((input.args as Record<string, unknown>).actions)
        ? ((input.args as Record<string, unknown>).actions as Array<{ kind?: unknown }>)
        : []
      if (actions.some((item) => item?.kind === "close_app")) {
        effectClass = "destructive"
      } else {
        effectClass = "external_effect"
      }
    }
  }
  if (!effectClass) {
    if (manifest?.observationOnly) return undefined
    throw new Error(`Unclassified built-in Tool provider: ${input.toolName}`)
  }
  const providerDigest = input.providerDigest ?? sha256({ kind: "builtin", id: input.providerID, tool: input.toolName })
  const resource = externalRead ??
    await canonicalResourceScope(input.providerKind, input.toolName, effectClass, input.args, config, input.sessionID)
  if (input.providerKind === "builtin" && input.toolName === COMPUTER_TOOL) {
    const args = inputRecord(input.args)
    const checks = computerSafetyChecks.parse(args.pendingSafetyChecks ?? [])
    if (checks.length && !(input.projectID && input.sessionID && input.toolPartID && input.toolCallID)) {
      throw new Error("Computer safety approval requires an exact tool invocation")
    }
    const actions = Array.isArray(args.actions) ? args.actions.map(action => {
      const value = inputRecord(action)
      return { ...inputRecord(redact(value)), deliveryMode: value.delivery_mode ??
        (value.scope === "desktop" ? "foreground" : "background") }
    }) : []
    Object.assign(resource, {
      scope_type: "computer", projectId: input.projectID, sessionId: input.sessionID,
      ...(args.protocol === COMPUTER_PROTOCOL ? { protocol: COMPUTER_PROTOCOL, itemId: args.itemId } : {}),
      toolRequestId: input.toolPartID, callId: input.toolCallID, desktopSessionId: args.session_id,
      observationId: args.snapshot_id ?? null, actions, pendingSafetyChecks: checks,
    })
  }
  if (input.providerKind === "builtin" && input.toolName === "bash" && resource.safety_tier === "destructive") {
    effectClass = "destructive"
  }
  const grantPattern = buildGrantPattern(workspaceRootForPaths, {
    providerKind: input.providerKind,
    providerID: input.providerID,
    providerDigest,
    toolName: input.toolName,
    effectClass,
    resource,
  })
  const grantKey = grantPattern
    ? sha256({
        provider_kind: input.providerKind,
        provider_id: input.providerID,
        provider_digest: providerDigest,
        tool_name: input.toolName,
        effect_class: effectClass,
        grant_pattern: grantPattern,
      })
    : null
  const scope = {
    provider_kind: input.providerKind,
    provider_id: input.providerID,
    provider_digest: providerDigest,
    tool_name: input.toolName,
    effect_class: effectClass,
    resource,
    grant_pattern: grantPattern,
    grant_key: grantKey,
  }
  return {
    providerKind: input.providerKind,
    providerID: input.providerID,
    providerDigest,
    toolName: input.toolName,
    effectClass,
    scopeVersion: "3",
    scope,
    fingerprint: sha256(scope),
    summary: Array.isArray(resource.pendingSafetyChecks) && resource.pendingSafetyChecks.length
      ? `${input.toolName} (${effectClass}) ${JSON.stringify(resource.pendingSafetyChecks)}`
      : input.toolName === "bash" && resource.sandbox_permissions === "require_escalated"
        ? `${input.toolName} (${effectClass}) [sandbox-escalated: ${String(resource.justification ?? "")}]`
        : `${input.toolName} (${effectClass})`,
    projectGrantEligible: permissionProjectGrantEligible({
      providerKind: input.providerKind,
      toolName: input.toolName,
      effectClass,
      resource,
      scopeVersion: "3",
      grantPattern,
    }),
  }
}
