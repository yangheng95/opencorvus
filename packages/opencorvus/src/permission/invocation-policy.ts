import { getBuiltinToolManifest, type BuiltinToolManifestEntry } from "@/tool/tool-manifest"
import { resolveCanonicalPathSync } from "@/sandbox"
import { readInputPaths } from "@/session/tool-input-norm"
import { Filesystem } from "@/util/filesystem"
import { createHash } from "node:crypto"
import path from "node:path"
import z from "zod"

import { PermissionProviderKind } from "./types"
const PermissionEffectClass = z.enum([
  "read_local",
  "write_local",
  "process",
  "network_read",
  "external_effect",
  "credential_release",
  "destructive",
])
export type PermissionEffectClass = z.infer<typeof PermissionEffectClass>

export function isObservationAction(entry: BuiltinToolManifestEntry | undefined, action: unknown) {
  return typeof action === "string" && entry?.observationOnlyActions?.includes(action) === true
}

function isAttachmentLocator(value: string) {
  return /^attachment:/i.test(value) || value.startsWith("/attachment/")
}

function pathsInsideWorkspace(workspaceRoot: string, paths: readonly unknown[]): boolean {
  let root: string | undefined
  try {
    for (const raw of paths) {
      if (typeof raw !== "string") return false
      const trimmed = raw.trim()
      if (!trimmed || isAttachmentLocator(trimmed)) return false
      // File names keep their literal spaces. Only locator recognition trims.
      const resolved = path.resolve(workspaceRoot, Filesystem.windowsPath(raw))
      if (!Filesystem.contains(workspaceRoot, resolved)) return false
      root ??= resolveCanonicalPathSync(workspaceRoot)
      if (!Filesystem.contains(root, resolveCanonicalPathSync(resolved))) return false
    }
    return paths.length > 0
  } catch {
    return false
  }
}

/**
 * Closed allowlist of side-effect-free, prompt-free built-in workspace readers
 * safe for speculative Phase-1 streaming overlap execution before the LLM stream
 * closes. Any external-path read, attachment materialization, network call,
 * shell/script call, write tool, or custom/MCP tool returns false and stays in
 * Phase 2.
 */
export function isSpeculativeStreamReadOnlyBuiltin(
  toolName: string,
  args: unknown,
  workspaceRoot: string,
): boolean {
  if (!workspaceRoot) return false
  const record = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : undefined
  switch (toolName) {
    case "read": {
      if (!record || record.asAttachment === true) return false
      if (typeof record.filePath === "string") return pathsInsideWorkspace(workspaceRoot, [record.filePath])
      if (!Array.isArray(record.files) || record.files.some(entry => entry?.asAttachment === true)) return false
      return pathsInsideWorkspace(workspaceRoot, readInputPaths(record))
    }
    case "glob":
    case "list":
    case "search_code": {
      if (!record || record.path === undefined) return true
      return pathsInsideWorkspace(workspaceRoot, [record.path])
    }
    case "code_intel": {
      if (!record || record.filePath === undefined) return true
      return pathsInsideWorkspace(workspaceRoot, [record.filePath])
    }
    case "todo":
      return record?.action === "read"
    case "memory":
      return isObservationAction(getBuiltinToolManifest(toolName), record?.action)
    case "skill":
    case "mission_skill":
      return true
    default:
      return false
  }
}

/** Actions that add a local write to a tool whose default effect is different.
 * A mixed action can need both serialized execution and a stronger permission. */
export function hasLocalWriteAction(toolName: string, args: unknown): boolean {
  if (!args || typeof args !== "object" || Array.isArray(args)) return false
  const input = args as Record<string, unknown>
  if (toolName === "delegate_agent") return input.action === "apply"
  if (toolName === "skill_market") return !isWorkspaceReadOnlyBuiltin(toolName, args)
  return toolName === "browser_act" && Array.isArray(input.actions) &&
    input.actions.some(item => item?.kind === "download")
}

/**
 * Single source of truth for whether a built-in Tool invocation is guaranteed
 * not to mutate the project workspace (used to skip unnecessary Git snapshots
 * and session diff summaries on read-only steps). Any unknown, external, MCP,
 * plugin, write, or shell Tool conservatively returns false.
 */
export function isWorkspaceReadOnlyBuiltin(toolName: string, args: unknown): boolean {
  if (toolName === "run_script") {
    return !(
      args &&
      typeof args === "object" &&
      !Array.isArray(args) &&
      (args as Record<string, unknown>).allow_mutations === true
    )
  }
  const manifest = getBuiltinToolManifest(toolName)
  if (manifest?.workspaceReadOnly) return true
  const action =
    args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>).action : undefined
  if (isObservationAction(manifest, action)) return true
  return toolName === "skill_market" && (action === "search" || action === "inspect")
}

/**
 * Single source of truth for whether a built-in Tool invocation mutates the
 * workspace or drives a host process and should therefore serialize through
 * ToolTurnExecutionCoordinator instead of racing sibling calls in one turn.
 */
export function isWorkspaceSerializedBuiltin(toolName: string, args: unknown): boolean {
  if (isWorkspaceReadOnlyBuiltin(toolName, args)) return false
  const manifest = getBuiltinToolManifest(toolName)
  if (manifest?.workspaceSerialized !== undefined) return manifest.workspaceSerialized
  const effect = manifest?.effectClass
  return effect === "write_local" || effect === "process" || hasLocalWriteAction(toolName, args)
}

export function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stable(item)]),
  )
}

const SECRET_FIELD =
  /(authorization|cookie|password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|oauth|code|state)/i

function redactString(value: string): string {
  try {
    const url = new URL(value)
    if (url.search || url.hash) {
      const hadSearch = Boolean(url.search)
      const hadHash = Boolean(url.hash)
      url.search = ""
      url.hash = ""
      return `${url.toString()}${hadSearch ? "?<redacted>" : ""}${hadHash ? "#<redacted>" : ""}`
    }
  } catch {}
  return value
}

export function redact(value: unknown): unknown {
  if (typeof value === "string") return redactString(value)
  if (Array.isArray(value)) return value.map(redact)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      SECRET_FIELD.test(key) ? "<redacted>" : redact(item),
    ]),
  )
}

export function sha256(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(stable(value)))
    .digest("hex")
}

export function providerEffect(kind: PermissionProviderKind): PermissionEffectClass {
  if (kind === "browser") return "external_effect"
  if (kind === "computer") return "external_effect"
  if (kind === "mcp" || kind === "mcp_app" || kind === "plugin" || kind === "skill") return "external_effect"
  if (kind === "schedule" || kind === "external" || kind === "projected") return "external_effect"
  throw new Error(`Provider ${kind} requires an explicit built-in effect classification`)
}

export function isReadLocator(candidate: unknown): candidate is string {
  return typeof candidate === "string" && isAttachmentLocator(candidate.trim())
}

export function buildGrantPattern(workspaceRootForPaths: (paths: readonly string[]) => string | undefined, input: {
  providerKind: PermissionProviderKind
  providerID: string
  providerDigest: string
  toolName: string
  effectClass: PermissionEffectClass
  resource: Record<string, unknown>
}): Record<string, unknown> | null {
  if (input.effectClass === "destructive" || input.effectClass === "credential_release") {
    return null
  }
  if (input.providerKind === "builtin") {
    if (input.resource.scope_type === "filesystem") {
      const paths = Array.isArray(input.resource.paths)
        ? input.resource.paths.filter((p): p is string => typeof p === "string")
        : []
      if (paths.length === 0) return null
      if (input.toolName === "edit" || input.toolName === "write" || input.toolName === "apply_patch") {
        const root = workspaceRootForPaths(paths)
        if (root) return { kind: "filesystem_workspace", operation: input.toolName, workspace_root: root }
      }
      return { kind: "filesystem_path", operation: input.toolName, paths }
    }
    if (input.toolName === "bash" && input.resource.scope_type === "shell") {
      if (input.resource.parse_mode !== "ast") return null
      const rawCommands = Array.isArray(input.resource.commands)
        ? (input.resource.commands as Array<{ executable?: unknown; subcommand?: unknown }>)
        : []
      if (rawCommands.length === 0) return null
      const prefixes = rawCommands
        .map((cmd) => {
          const exe = typeof cmd.executable === "string" ? cmd.executable : ""
          const sub = Array.isArray(cmd.subcommand)
            ? cmd.subcommand.filter((s): s is string => typeof s === "string")
            : []
          return [exe, ...sub].filter(Boolean).join(" ")
        })
        .filter(Boolean)
      if (prefixes.length === 0) return null
      const workingDirectory = typeof input.resource.working_directory === "string" ? input.resource.working_directory : ""
      const hasRedirects = Array.isArray(input.resource.redirects) && input.resource.redirects.length > 0
      return {
        kind: "shell_prefix",
        working_directory: workingDirectory,
        prefixes: [...new Set(prefixes)].sort(),
        has_redirects: hasRedirects,
        ...(input.resource.sandbox_permissions === "require_escalated" ? { sandbox_escalated: true } : {}),
      }
    }
    if (input.toolName === "webfetch" && input.resource.scope_type === "network") {
      const ep = input.resource.endpoint as { scheme?: string; hostname?: string; port?: string } | undefined
      if (!ep?.scheme || !ep?.hostname) return null
      return {
        kind: "network_origin",
        operation: "webfetch",
        origin: `${ep.scheme}://${ep.hostname}:${ep.port ?? (ep.scheme === "https" ? "443" : "80")}`,
      }
    }
    if (input.toolName === "browser_observe") {
      return { kind: "tool_operation", tool_name: "browser_observe", effect_class: "network_read" }
    }
    if (input.toolName === "browser_session") {
      const rawArgs = input.resource.arguments as Record<string, unknown> | undefined
      const action =
        typeof input.resource.action === "string"
          ? input.resource.action
          : typeof rawArgs?.action === "string"
            ? rawArgs.action
            : undefined
      const mode = typeof rawArgs?.mode === "string" ? rawArgs.mode : undefined
      if (action === "open") return { kind: "tool_action", tool_name: "browser_session", action, mode }
      // Borrowing an existing real browser tab carries tab-specific identity;
      // require invocation-specific approval so approving tab A cannot grant tab B.
      if (action === "attach_tab") return null
      // Later requests target the existing session. Its identity is fixed at
      // open time and cannot be changed by supplying a different mode.
      return action && typeof rawArgs?.session_id === "string"
        ? { kind: "tool_action", tool_name: "browser_session", action, session_id: rawArgs.session_id }
        : null
    }
    if (input.toolName === "browser_act") {
      if (input.effectClass === "network_read") {
        return { kind: "tool_operation", tool_name: "browser_act", effect_class: "network_read" }
      }
      const sessionId =
        typeof (input.resource.arguments as Record<string, unknown> | undefined)?.session_id === "string"
          ? String((input.resource.arguments as Record<string, unknown>).session_id)
          : undefined
      return sessionId ? { kind: "browser_session_interact", session_id: sessionId } : null
    }
    if (input.toolName === "browser_eval") {
      return null
    }
    if (input.toolName === "computer_session") {
      const rawArgs = input.resource.arguments as Record<string, unknown> | undefined
      const action =
        typeof input.resource.action === "string"
          ? input.resource.action
          : typeof rawArgs?.action === "string"
            ? rawArgs.action
            : undefined
      if (action === "escalate_desktop") return null
      return action ? { kind: "tool_action", tool_name: "computer_session", action } : null
    }
    if (input.toolName === "computer_observe") {
      return input.effectClass === "read_local"
        ? { kind: "tool_operation", tool_name: "computer_observe", effect_class: "read_local" }
        : null
    }
    if (input.toolName === "computer_act") {
      if (Array.isArray(input.resource.pendingSafetyChecks) && input.resource.pendingSafetyChecks.length) return null
      const rawArgs = input.resource.arguments as Record<string, unknown> | undefined
      const actions = Array.isArray(rawArgs?.actions) ? (rawArgs.actions as Array<Record<string, unknown>>) : []
      const hasEscalated = actions.some(
        (item) =>
          item?.scope === "desktop" ||
          item?.delivery_mode === "foreground" ||
          item?.kind === "bring_to_front" ||
          item?.kind === "launch_app" ||
          item?.kind === "set_window_frame" ||
          item?.kind === "clipboard_read" ||
          item?.kind === "clipboard_write",
      )
      if (hasEscalated) return null
      const sessionId = typeof rawArgs?.session_id === "string" ? rawArgs.session_id : undefined
      return sessionId ? { kind: "computer_window_session", session_id: sessionId } : null
    }
    if (input.toolName === "websearch" || input.toolName === "external_code_search") {
      return { kind: "tool_operation", tool_name: input.toolName }
    }
    if (input.toolName === "schedule" || input.toolName === "skill_market") {
      const action =
        typeof input.resource.action === "string"
          ? input.resource.action
          : typeof input.resource.operation === "string"
            ? input.resource.operation
            : undefined
      return action ? { kind: "tool_action", tool_name: input.toolName, action } : null
    }
    return {
      kind: "tool_operation",
      tool_name: input.toolName,
      effect_class: input.effectClass,
    }
  }
  return {
    kind: "provider_tool",
    provider_kind: input.providerKind,
    provider_id: input.providerID,
    provider_digest: input.providerDigest,
    tool_name: input.toolName,
  }
}
