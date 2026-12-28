import { permissionRequestIdentity as requestIdentity } from "./ledger-facts"
import { COMPUTER_TOOL, computerSafetyChecks } from "@/provider/computer-tool"
import type { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { createHash } from "node:crypto"
import { Identifier } from "@/id/id"
import { workspaceRootForPaths, type InvocationPermissionDescriptor } from "./invocation"
import { Sandbox, type SandboxBackendInfo } from "@/sandbox"
import { PermissionPolicyRules } from "./policy-rules"
import { type InvocationIdentity, Mode, Request } from "./authority-contracts"


function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}



export function requestID(input: InvocationIdentity, descriptor: InvocationPermissionDescriptor): string {
  return requestIdentity({ ...input, fingerprint: descriptor.fingerprint })
}



export function ledgerEventID(): string {
  return Identifier.ascending("permission")
}

export function policyRevision(projectID: string, sessionID: string, mode: Mode): string {
  return digest({ projectID, sessionID, mode, schema: 1 })
}

function isSandboxEscalationDescriptor(descriptor: Pick<InvocationPermissionDescriptor, "providerKind" | "toolName" | "scope">): boolean {
  if (descriptor.providerKind !== "builtin" || descriptor.toolName !== "bash") return false
  const resource = descriptor.scope.resource as Record<string, unknown> | undefined
  return resource?.sandbox_permissions === "require_escalated"
}

export function requiresExplicitSandboxEscalationApproval(
  descriptor: Pick<InvocationPermissionDescriptor, "providerKind" | "toolName" | "scope">,
  sessionMode: Mode,
  currentConfig: Config.Info,
  rule: InvocationPolicy["rule"],
): boolean {
  if (!isSandboxEscalationDescriptor(descriptor)) return false
  if (sessionMode === "ask" || rule.decision === "ask") return true
  const sandbox = Sandbox.resolvePolicy(Instance.directory, {
    config: currentConfig.sandbox,
    securityPreset: currentConfig.security_preset,
  })
  // A single host command also lifts network and path restrictions. A default
  // mode alone does not imply that all of those limits came from defaults.
  if (
    (sandbox.networkSource === "explicit" && !sandbox.allowNetwork) ||
    sandbox.allowedDomains.length ||
    sandbox.requireKernelIsolation ||
    sandbox.protectedWorkspaceSubpaths?.length ||
    sandbox.deniedSensitiveSubpaths?.length
  ) return true
  if (sandbox.mode === "full-access") return false
  return sessionMode !== "full_access" || sandbox.modeSource === "explicit" || currentConfig.security_preset === "auto"
}

/** Reject network or read-only write targets already forbidden by Sandbox before offering impossible approval prompts. */
export function assertSandboxAllowsPermissionDescriptor(
  descriptor: Pick<InvocationPermissionDescriptor, "providerKind" | "toolName"> & {
    scope?: InvocationPermissionDescriptor["scope"]
  },
  args: unknown,
  currentConfig: Config.Info,
): void {
  if (descriptor.providerKind !== "builtin") return
  if (descriptor.toolName === "webfetch") {
    if (!args || typeof args !== "object" || Array.isArray(args)) return
    const targetUrl = (args as { url?: unknown }).url
    if (typeof targetUrl !== "string" || !/^https?:\/\//i.test(targetUrl)) return
    const sandboxPolicy = Sandbox.resolvePolicy(Instance.directory, {
      config: currentConfig.sandbox,
      securityPreset: currentConfig.security_preset,
    })
    Sandbox.assertNetworkUrlAllowed(sandboxPolicy, targetUrl)
    return
  }
  if (descriptor.toolName === "write" || descriptor.toolName === "edit" || descriptor.toolName === "apply_patch") {
    const sandboxPolicy = Sandbox.resolvePolicy(Instance.directory, {
      config: currentConfig.sandbox,
      securityPreset: currentConfig.security_preset,
    })
    if (sandboxPolicy.mode !== "read-only") return
    const resource = descriptor.scope?.resource
    const scopePaths =
      resource && typeof resource === "object" && !Array.isArray(resource) && Array.isArray((resource as { paths?: unknown }).paths)
        ? ((resource as { paths: unknown[] }).paths.filter((item): item is string => typeof item === "string" && item.length > 0))
        : []
    const argPath =
      args && typeof args === "object" && !Array.isArray(args)
        ? (args as { filePath?: unknown; path?: unknown }).filePath ?? (args as { path?: unknown }).path
        : undefined
    const targets = scopePaths.length > 0
      ? scopePaths
      : typeof argPath === "string" && argPath.trim().length > 0
        ? [argPath]
        : [Instance.directory]
    for (const target of targets) {
      Sandbox.assertFileWriteAllowed(sandboxPolicy, target)
    }
  }
}

/**
 * Evaluate whether a permission-bearing invocation qualifies for automatic
 * admission under `permission_mode: "workspace_auto"` (Codex `on-request`
 * semantics). Never auto-admits destructive, credential-release, external,
 * network, out-of-workspace, raw/unparsed shell, or escalated requests; and
 * whenever OS kernel shell filesystem isolation is inactive (e.g. Windows
 * `windows-restricted-token` in `workspace-write`, Linux without `bubblewrap`,
 * or explicit `sandbox.mode: "full-access"`), keeps non-read-only shell commands
 * under explicit operator approval.
 */
export function isWorkspaceAutoAdmitted(
  request: Pick<Request, "mode" | "providerKind" | "toolName" | "effectClass" | "scope">,
  options?: {
    config?: Config.Info
    escalationRequiresApproval?: boolean
    backend?: SandboxBackendInfo
  },
): boolean {
  if (request.mode !== "workspace_auto") return false
  if (options?.escalationRequiresApproval) return false
  if (request.providerKind !== "builtin") return false
  if (
    request.effectClass === "destructive" ||
    request.effectClass === "credential_release" ||
    request.effectClass === "network_read" ||
    request.effectClass === "external_effect"
  ) {
    return false
  }
  const resource = request.scope.resource
  if (!resource || typeof resource !== "object" || Array.isArray(resource)) return false
  const record = resource as Record<string, unknown>

  if (request.toolName === "delegate_agent" && request.effectClass === "write_local") {
    return true
  }

  if (
    (request.toolName === "edit" || request.toolName === "write" || request.toolName === "apply_patch") &&
    record.scope_type === "filesystem"
  ) {
    const paths = Array.isArray(record.paths)
      ? record.paths.filter((item): item is string => typeof item === "string" && item.length > 0)
      : []
    return workspaceRootForPaths(paths) !== undefined
  }

  if (request.toolName === "bash" && record.scope_type === "shell") {
    if (record.parse_mode !== "ast") return false
    if (record.sandbox_permissions === "require_escalated") return false
    const workingDirectory = typeof record.working_directory === "string" ? record.working_directory : ""
    if (!workingDirectory) return false
    const workspaceRoot = workspaceRootForPaths([workingDirectory])
    if (!workspaceRoot) return false
    if (record.safety_tier === "read_only_safe") {
      return Array.isArray(record.commands) && record.commands.length > 0 &&
        Array.isArray(record.redirects) && record.redirects.length === 0 &&
        Array.isArray(record.environment_names) && record.environment_names.length === 0
    }
    if (record.safety_tier === "standard") {
      const effectiveSandbox = Sandbox.resolvePolicy(workspaceRoot, {
        config: options?.config?.sandbox,
        securityPreset: options?.config?.security_preset,
        backend: options?.backend,
      })
      const enforcement = Sandbox.describeEnforcement(effectiveSandbox, options?.backend)
      return enforcement.shellFilesystemEnforcement !== "unconfined"
    }
    return false
  }

  return false
}

export function pendingComputerChecks(input: Pick<Request, "providerKind" | "toolName" | "scope">) {
  if (input.providerKind !== "builtin" || input.toolName !== COMPUTER_TOOL) return []
  const resource = input.scope.resource as Record<string, unknown>
  return computerSafetyChecks.parse(resource.pendingSafetyChecks ?? [])
}

export type InvocationPolicy = {
  computerApproval?: boolean
  rule: Awaited<ReturnType<typeof PermissionPolicyRules.evaluatePermissionRules>>
  escalationRequiresApproval: boolean
  workspaceAutoAdmitted: boolean
}

// Execution durability does not affect which policy authorized the call.
export function automaticDecision(mode: Mode, policy: InvocationPolicy) {
  const { rule } = policy
  if (rule.decision === "deny") return {
    event_type: "denied", actor_id: "permission-rule-policy", decision_scope: "invocation", reason: rule.reason,
  } as const
  if (policy.computerApproval) return
  if (policy.escalationRequiresApproval) {
    if (Sandbox.replayRoot()) return {
      event_type: "denied", actor_id: "replay-sandbox-policy", decision_scope: "invocation",
      reason: "Host execution is unavailable in an isolated replay. Workspace files remain writable and Git metadata is read-only.",
    } as const
    return
  }
  if (mode === "full_access") return { event_type: "allowed_once", actor_id: "full-access-policy" } as const
  if (rule.decision === "allow") return {
    event_type: "allowed_once", actor_id: "permission-rule-policy", decision_scope: "invocation", reason: rule.reason,
  } as const
  if (policy.workspaceAutoAdmitted) return {
    event_type: "allowed_once", actor_id: "workspace-auto-policy", decision_scope: "invocation",
    reason: "Workspace-auto policy admitted non-destructive workspace operation",
  } as const
}
