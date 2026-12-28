import { resolveCanonicalConfiguredPath, resolveCanonicalPathSync, isProtectedDotenvPath } from "./paths"
import { SandboxModeSchema, type SandboxMode } from "./mode"
import { ProjectReplayContext } from "@/project/instance-context"
import { createHash } from "node:crypto"
import z from "zod"
import {
  isDomainAllowed,
  isLoopbackHost,
  isPrivateOrLoopbackHost,
  normalizeHostname,
  startSandboxNetworkProxy,
  type SandboxNetworkProxy,
} from "./network-proxy"
import {
  BWRAP_IN_SANDBOX_PROXY_BRIDGE_SCRIPT,
  BWRAP_PROXY_BRIDGE_SENTINEL,
  DEFAULT_BWRAP_CONTAINER_SOCKET_PATH,
  startBwrapProxyBridge,
  type BwrapProxyBridge,
  type BwrapProxyBridgeMount,
} from "./bwrap-proxy-bridge"
import { SandboxPolicySchema, type SandboxPolicy } from "./policy-schema"
import { SandboxNetworkDeniedError, assertNetworkUrlAllowed, assertNetworkHostResolvedAllowed, fetchWithRedirectGuard } from "./network-egress"
import {
  DEFAULT_PROTECTED_WORKSPACE_SUBPATHS,
  type SandboxBackendKind,
  type WindowsSandboxProfile,
  type SandboxBackendInfo,
  SandboxUnavailableError,
  SandboxWriteDeniedError,
  resolvedProtectedWorkspacePaths,
  assertFileWriteAllowed,
  defaultSensitivePaths,
  detectBackend,
  buildSeatbeltProfile,
  buildBubblewrapArgs,
} from "./backend"

export { type SandboxBackendInfo } from "./backend"

export { resolveCanonicalPathSync } from "./paths"
export { type SandboxNetworkProxy, type BwrapProxyBridge }

export type { SandboxMode }

interface SandboxConfigInput {
  mode?: SandboxMode
  require_kernel_isolation?: boolean
  allow_network?: boolean
  allowed_domains?: string[]
  extra_writable_paths?: string[]
  protected_workspace_subpaths?: string[]
  denied_sensitive_subpaths?: string[]
}

export type SandboxEnforcementReport = Readonly<{
  requestedMode: SandboxMode
  modeSource: "explicit" | "default"
  requireKernelIsolation: boolean
  backend: SandboxBackendKind
  fileWriteEnforcement: "read-only" | "workspace-write" | "unconfined"
  shellFilesystemEnforcement: "kernel-read-only" | "kernel-workspace-write" | "unconfined"
  networkEnforcement: "kernel-isolated" | "proxy-enforced" | "unconfined"
  degradedShellOnHost: boolean
  summary: string
  warning?: string
}>

function describeEnforcement(
  rawPolicy: z.input<typeof SandboxPolicySchema>,
  backendInfo?: SandboxBackendInfo,
): SandboxEnforcementReport {
  const policy = SandboxPolicySchema.parse(rawPolicy)
  const backend = backendInfo ?? detectBackend()
  const fileWriteEnforcement: SandboxEnforcementReport["fileWriteEnforcement"] =
    policy.mode === "full-access" ? "unconfined" : policy.mode

  let shellFilesystemEnforcement: SandboxEnforcementReport["shellFilesystemEnforcement"]
  let degradedShellOnHost = false
  if (policy.mode === "full-access") {
    shellFilesystemEnforcement = "unconfined"
  } else if (backend.kernelFilesystemIsolation) {
    shellFilesystemEnforcement = policy.mode === "read-only" ? "kernel-read-only" : "kernel-workspace-write"
  } else if (policy.mode === "read-only" && backend.kernelReadOnlyIsolation) {
    shellFilesystemEnforcement = "kernel-read-only"
  } else {
    shellFilesystemEnforcement = "unconfined"
    degradedShellOnHost = true
  }

  let networkEnforcement: SandboxEnforcementReport["networkEnforcement"]
  if (policy.allowNetwork) {
    networkEnforcement = "unconfined"
  } else if (policy.mode !== "full-access" && backend.networkIsolation) {
    networkEnforcement = "kernel-isolated"
  } else {
    networkEnforcement = "proxy-enforced"
  }

  let warning: string | undefined
  if (backend.backend === "none" && policy.modeSource === "default" && policy.mode === "full-access") {
    warning = "No local OS sandbox backend detected. Running in full-access mode without operating system isolation."
  } else if (degradedShellOnHost && backend.backend === "windows-restricted-token") {
    warning = policy.requireKernelIsolation
      ? `'${policy.mode}' with require_kernel_isolation=true requires kernel workspace-write filesystem isolation, which is unavailable on native Windows (${backend.backend}); shell invocations fail closed with SANDBOX_UNAVAILABLE.`
      : `Native Windows runs '${policy.mode}' with Restricted Token (DISABLE_MAX_PRIVILEGE) + Job Object UI restrictions and enforces '${policy.mode}' on file tools (edit/write/apply_patch) and static shell write redirections; bash shell filesystem writes are NOT kernel-isolated without WSL2 + bubblewrap.`
  } else if (degradedShellOnHost) {
    warning = `Host backend '${backend.backend}' does not provide kernel filesystem isolation for '${policy.mode}' shell commands.`
  }

  const summary =
    policy.mode === "full-access"
      ? policy.allowNetwork
        ? "full-access (file writes, shell filesystem, and network unconfined)"
        : `full-access (file writes and shell filesystem unconfined; network: ${networkEnforcement})`
      : degradedShellOnHost
        ? `${policy.mode} (file tools: ${fileWriteEnforcement}; shell FS: unconfined on ${backend.backend}; network: ${networkEnforcement})`
        : `${policy.mode} (file tools: ${fileWriteEnforcement}; shell FS: ${shellFilesystemEnforcement}; network: ${networkEnforcement})`

  return {
    requestedMode: policy.mode,
    modeSource: policy.modeSource,
    requireKernelIsolation: policy.requireKernelIsolation,
    backend: backend.backend,
    fileWriteEnforcement,
    shellFilesystemEnforcement,
    networkEnforcement,
    degradedShellOnHost,
    summary,
    ...(warning ? { warning } : {}),
  }
}

function replayPolicy(root: string) {
  return SandboxPolicySchema.parse({
    replay: true,
    mode: "workspace-write",
    requireKernelIsolation: true,
    allowNetwork: false,
    workspaceRoot: root,
    extraWritablePaths: [],
  })
}

function describeReplayIsolation(root: string, backend = detectBackend()) {
  const policy = replayPolicy(root)
  const report = describeEnforcement(policy, backend)
  // Compile the actual launch plan. Kernel flags alone cannot establish that
  // this backend can represent the workspace and its protected paths.
  try {
    const launch = wrapShellCommand({ policy, backend, shell: "/bin/sh", command: ":" })
    return { available: launch.sandboxed, report }
  } catch {
    return { available: false, report }
  }
}

function resolvePolicy(
  workspaceRoot: string,
  options?: {
    config?: SandboxConfigInput
    env?: NodeJS.ProcessEnv
    cwd?: string
    backend?: SandboxBackendInfo
    securityPreset?: "read-only" | "auto" | "full-access"
  },
): SandboxPolicy {
  const isolated = ProjectReplayContext.current()?.directory
  if (isolated) return replayPolicy(isolated)
  const env = options?.env ?? process.env
  const cfg = options?.config
  const rawEnvMode = env.OPENCORVUS_SANDBOX_MODE?.trim().toLowerCase()
  const envMode = SandboxModeSchema.safeParse(rawEnvMode).data
  const explicitMode = envMode ?? cfg?.mode
  let mode: SandboxMode
  let modeSource: "explicit" | "default"
  if (explicitMode) {
    mode = explicitMode
    modeSource = "explicit"
  } else if (options?.securityPreset === "full-access") {
    mode = "full-access"
    modeSource = "explicit"
  } else if (options?.securityPreset === "read-only") {
    mode = "read-only"
    modeSource = "explicit"
  } else if (options?.securityPreset === "auto") {
    mode = "workspace-write"
    modeSource = "default"
  } else {
    modeSource = "default"
    const backend = options?.backend ?? detectBackend()
    mode =
      backend.backend === "seatbelt" ||
      backend.backend === "bubblewrap" ||
      backend.backend === "windows-restricted-token"
        ? "workspace-write"
        : "full-access"
  }

  const envDomains = env.OPENCORVUS_SANDBOX_ALLOWED_DOMAINS?.split(",")
    .map((item) => item.trim())
    .filter(Boolean)
  const allowedDomains = envDomains && envDomains.length > 0 ? envDomains : (cfg?.allowed_domains ?? [])

  const rawEnvNet = env.OPENCORVUS_SANDBOX_NETWORK?.trim().toLowerCase()
  const envNet =
    rawEnvNet === "1" || rawEnvNet === "true" || rawEnvNet === "yes"
      ? true
      : rawEnvNet === "0" || rawEnvNet === "false" || rawEnvNet === "no"
        ? false
        : undefined
  const presetDefaultNetwork =
    options?.securityPreset === "full-access"
      ? true
      : options?.securityPreset === "auto" || options?.securityPreset === "read-only"
        ? false
        : undefined
  const defaultAllowNetwork =
    allowedDomains.length > 0
      ? false
      : presetDefaultNetwork !== undefined
        ? presetDefaultNetwork
        : mode === "full-access"
  const allowNetwork = envNet ?? cfg?.allow_network ?? defaultAllowNetwork
  const networkSource: "explicit" | "default" =
    envNet !== undefined ||
    cfg?.allow_network !== undefined ||
    allowedDomains.length > 0 ||
    options?.securityPreset !== undefined ||
    explicitMode !== undefined
      ? "explicit"
      : "default"

  const rawEnvRequireKernel = env.OPENCORVUS_SANDBOX_REQUIRE_KERNEL?.trim().toLowerCase()
  const envRequireKernel =
    rawEnvRequireKernel === "1" || rawEnvRequireKernel === "true" || rawEnvRequireKernel === "yes"
      ? true
      : rawEnvRequireKernel === "0" || rawEnvRequireKernel === "false" || rawEnvRequireKernel === "no"
        ? false
        : undefined
  const requireKernelIsolation = envRequireKernel ?? cfg?.require_kernel_isolation ?? false

  return SandboxPolicySchema.parse({
    mode,
    modeSource,
    networkSource,
    requireKernelIsolation,
    workspaceRoot,
    ...(options?.cwd ? { cwd: options.cwd } : {}),
    allowNetwork,
    allowedDomains,
    extraWritablePaths: cfg?.extra_writable_paths ?? [],
    ...(cfg?.protected_workspace_subpaths !== undefined
      ? { protectedWorkspaceSubpaths: cfg.protected_workspace_subpaths }
      : {}),
    ...(cfg?.denied_sensitive_subpaths !== undefined ? { deniedSensitiveSubpaths: cfg.denied_sensitive_subpaths } : {}),
  })
}

function resolveEnvPolicy(workspaceRoot: string, env: NodeJS.ProcessEnv = process.env, cwd?: string): SandboxPolicy {
  return resolvePolicy(workspaceRoot, { env, cwd })
}

type WrappedShellCommand = Readonly<{
  executable: string
  args: readonly string[]
  sandboxed: boolean
  backend: SandboxBackendKind
  windowsSandboxProfile?: WindowsSandboxProfile
}>

function wrapShellCommand(input: {
  shell: string
  command: string
  policy: SandboxPolicy
  backend?: SandboxBackendInfo
  executionCapsuleActive?: boolean
  homeDir?: string
  tmpDir?: string
  proxyPort?: number
  proxyBridge?: BwrapProxyBridgeMount
  existsSync?: (p: string) => boolean
  isDirectory?: (p: string) => boolean
}): WrappedShellCommand {
  const replayRoot = ProjectReplayContext.current()?.directory ?? (input.policy.replay && input.policy.workspaceRoot)
  const policy = replayRoot ? replayPolicy(replayRoot) : SandboxPolicySchema.parse(input.policy)
  if (policy.mode === "full-access") {
    return {
      executable: input.shell,
      args: ["-c", input.command],
      sandboxed: false,
      backend: "none",
    }
  }

  if (!policy.replay && input.executionCapsuleActive) {
    return {
      executable: input.shell,
      args: ["-c", input.command],
      sandboxed: true,
      backend: "execution-capsule",
    }
  }

  const backend = input.backend ?? detectBackend({ existsSync: input.existsSync })
  if (policy.replay) {
    const report = describeEnforcement(policy, backend)
    if (
      report.shellFilesystemEnforcement !== "kernel-workspace-write" ||
      report.networkEnforcement !== "kernel-isolated"
    ) throw new SandboxUnavailableError(policy.mode, backend)
  }
  if (backend.backend === "seatbelt" && backend.platform === "darwin" && backend.executable) {
    const profile = buildSeatbeltProfile(policy, {
      homeDir: input.homeDir,
      tmpDir: input.tmpDir,
      proxyPort: input.proxyPort,
    })
    return {
      executable: backend.executable,
      args: [
        "-p", profile,
        ...(policy.replay ? ["/usr/bin/env", "-i", "PATH=/usr/bin:/bin"] : []),
        input.shell, "-c", input.command,
      ],
      sandboxed: true,
      backend: "seatbelt",
    }
  }
  if (backend.backend === "bubblewrap" && backend.platform === "linux" && backend.executable) {
    const bwrapArgs = buildBubblewrapArgs(policy, [input.shell, "-c", input.command], {
      homeDir: input.homeDir,
      existsSync: input.existsSync,
      isDirectory: input.isDirectory,
      proxyBridge: input.proxyBridge,
    })
    return {
      executable: backend.executable,
      args: bwrapArgs,
      sandboxed: true,
      backend: "bubblewrap",
    }
  }

  if (backend.backend === "windows-restricted-token") {
    if (policy.mode === "read-only") {
      return {
        executable: input.shell,
        args: ["-c", input.command],
        sandboxed: true,
        backend: "windows-restricted-token",
        windowsSandboxProfile: "low_integrity_read_only",
      }
    }
    if (!policy.requireKernelIsolation) {
      // Native Windows workspace-write (both default and explicit) runs child shells under
      // Restricted Token (DISABLE_MAX_PRIVILEGE) + Job Object UI restrictions while enforcing
      // file-tool and static-AST write boundaries in-process; opt-in requireKernelIsolation=true
      // fails closed with SANDBOX_UNAVAILABLE when strict kernel shell FS isolation is required.
      return {
        executable: input.shell,
        args: ["-c", input.command],
        sandboxed: false,
        backend: "windows-restricted-token",
        windowsSandboxProfile: "restricted_token",
      }
    }
  }

  throw new SandboxUnavailableError(policy.mode, backend)
}

function posixQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`
}

function toPosixShellCommand(wrapped: WrappedShellCommand): string {
  return `exec ${[wrapped.executable, ...wrapped.args].map(posixQuote).join(" ")}`
}

/**
 * Deterministic SHA-256 fingerprint of a sandbox security boundary (excluding
 * transient `cwd`) used by persistent shell reuse to detect mid-session policy
 * changes and prevent stale permissive shells from outliving stricter rules.
 */
function policyFingerprint(
  rawPolicy: z.input<typeof SandboxPolicySchema>,
  options?: { executionCapsuleActive?: boolean; homeDir?: string },
): string {
  const policy = SandboxPolicySchema.parse(rawPolicy)
  const workspaceRoot = resolveCanonicalConfiguredPath(policy.workspaceRoot, policy.workspaceRoot, options?.homeDir)
  const allowedDomains = [...new Set(policy.allowedDomains.map((d) => normalizeHostname(d)).filter(Boolean))].sort()
  const extraWritablePaths = [
    ...new Set(
      policy.extraWritablePaths
        .map((p) => resolveCanonicalConfiguredPath(p, workspaceRoot, options?.homeDir))
        .filter(Boolean),
    ),
  ].sort()
  const protectedWorkspacePaths = [
    ...new Set(resolvedProtectedWorkspacePaths(workspaceRoot, policy.protectedWorkspaceSubpaths, options?.homeDir)),
  ].sort()
  const deniedSensitivePaths = [
    ...new Set(
      (policy.deniedSensitiveSubpaths ?? defaultSensitivePaths(options?.homeDir))
        .map((p) => resolveCanonicalConfiguredPath(p, workspaceRoot, options?.homeDir))
        .filter(Boolean),
    ),
  ].sort()
  const canonical = {
    v: 1,
    mode: policy.mode,
    modeSource: policy.modeSource,
    requireKernelIsolation: policy.requireKernelIsolation,
    replay: policy.replay,
    workspaceRoot,
    allowNetwork: policy.allowNetwork,
    allowedDomains,
    extraWritablePaths,
    explicitProtectedWorkspaceSubpaths: policy.protectedWorkspaceSubpaths !== undefined,
    protectedWorkspacePaths,
    deniedSensitivePaths,
    executionCapsuleActive: options?.executionCapsuleActive === true,
  }
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex")
}

export const Sandbox = {
  replayPolicy,
  describeReplayIsolation,
  replayRoot: () => ProjectReplayContext.current()?.directory,
  withReplayIsolation<T>(root: string, runID: string, fn: () => T): T {
    const backend = detectBackend()
    if (!describeReplayIsolation(root, backend).available) throw new SandboxUnavailableError("workspace-write", backend)
    return ProjectReplayContext.provide(resolveCanonicalPathSync(root), runID, fn)
  },
  DEFAULT_PROTECTED_WORKSPACE_SUBPATHS,
  SandboxModeSchema,
  SandboxPolicySchema,
  SandboxUnavailableError,
  SandboxWriteDeniedError,
  SandboxNetworkDeniedError,
  resolveCanonicalPathSync,
  isProtectedDotenvPath,
  resolvedProtectedWorkspacePaths,
  assertFileWriteAllowed,
  assertNetworkUrlAllowed,
  assertNetworkHostResolvedAllowed,
  fetchWithRedirectGuard,
  defaultSensitivePaths,
  detectBackend,
  describeEnforcement,
  buildSeatbeltProfile,
  buildBubblewrapArgs,
  resolvePolicy,
  resolveEnvPolicy,
  policyFingerprint,
  wrapShellCommand,
  posixQuote,
  toPosixShellCommand,
  isDomainAllowed,
  isLoopbackHost,
  isPrivateOrLoopbackHost,
  normalizeHostname,
  startSandboxNetworkProxy,
  startBwrapProxyBridge,
  BWRAP_IN_SANDBOX_PROXY_BRIDGE_SCRIPT,
  BWRAP_PROXY_BRIDGE_SENTINEL,
  DEFAULT_BWRAP_CONTAINER_SOCKET_PATH,
}
