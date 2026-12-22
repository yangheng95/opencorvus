import { SandboxModeSchema, type SandboxMode } from "./mode"
import {ProjectReplayContext} from "@/project/instance-context"
import { createHash } from "node:crypto"
import { lookup as dnsLookup } from "node:dns/promises"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import z from "zod"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { disposeHttpResponseBody, fetchHttpResponseOwner, type HttpResponseOwner } from "@/util/http-response-body"
import { isHttpWebpageUrl } from "@/util/web-url"
import { which } from "@/util/which"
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

export { type SandboxNetworkProxy, type BwrapProxyBridge, type BwrapProxyBridgeMount }

export type { SandboxMode }

const DEFAULT_PROTECTED_WORKSPACE_SUBPATHS = [".git", ".opencorvus", ".husky", ".env"] as const

const SandboxPolicySchema = z
  .object({
    mode: SandboxModeSchema,
    modeSource: z.enum(["explicit", "default"]).default("explicit"),
    networkSource: z.enum(["explicit", "default"]).default("default"),
    requireKernelIsolation: z.boolean().default(false),
    workspaceRoot: z.string().min(1),
    cwd: z.string().min(1).optional(),
    allowNetwork: z.boolean().default(false),
    allowedDomains: z.array(z.string().min(1)).default([]),
    extraWritablePaths: z.array(z.string().min(1)).default([]),
    protectedWorkspaceSubpaths: z.array(z.string().min(1)).optional(),
    deniedSensitiveSubpaths: z.array(z.string().min(1)).optional(),
  })
  .strict()

type SandboxPolicy = z.infer<typeof SandboxPolicySchema>

interface SandboxConfigInput {
  mode?: SandboxMode
  require_kernel_isolation?: boolean
  allow_network?: boolean
  allowed_domains?: string[]
  extra_writable_paths?: string[]
  protected_workspace_subpaths?: string[]
  denied_sensitive_subpaths?: string[]
}

type SandboxBackendKind = "seatbelt" | "bubblewrap" | "execution-capsule" | "windows-restricted-token" | "none"

export type WindowsSandboxProfile = "restricted_token" | "low_integrity_read_only"

export type SandboxBackendInfo = Readonly<{
  platform: NodeJS.Platform
  backend: SandboxBackendKind
  executable?: string
  kernelFilesystemIsolation: boolean
  kernelReadOnlyIsolation?: boolean
  networkIsolation: boolean
  landlockSupported?: boolean
  detail: string
  hint?: string
}>

class SandboxUnavailableError extends Error {
  readonly code = "SANDBOX_UNAVAILABLE" as const
  constructor(
    public readonly mode: SandboxMode,
    public readonly backend: SandboxBackendInfo,
    detail?: string,
  ) {
    super(
      detail ??
        `OS sandbox mode '${mode}' requires kernel filesystem isolation, but host backend is '${backend.backend}' (${backend.detail}). ${backend.hint ?? ""}`.trim(),
    )
    this.name = "SandboxUnavailableError"
  }
}

class SandboxWriteDeniedError extends Error {
  readonly code = "SANDBOX_WRITE_DENIED" as const
  constructor(
    public readonly mode: SandboxMode,
    public readonly targetPath: string,
    detail: string,
  ) {
    super(detail)
    this.name = "SandboxWriteDeniedError"
  }
}

class SandboxNetworkDeniedError extends Error {
  readonly code = "SANDBOX_NETWORK_DENIED" as const
  constructor(
    public readonly mode: SandboxMode,
    public readonly targetUrl: string,
    public readonly hostname: string,
    detail: string,
  ) {
    super(detail)
    this.name = "SandboxNetworkDeniedError"
  }
}

function isSyntheticPosixPath(value: string): boolean {
  return process.platform === "win32" && value.startsWith("/") && !value.startsWith("//")
}

function joinSandboxPath(base: string, relativePart: string, forcePosixSeparators = false): string {
  if (isSyntheticPosixPath(base)) {
    return path.posix.resolve(base, relativePart.replaceAll("\\", "/"))
  }
  const normalizedRelative =
    forcePosixSeparators && process.platform !== "win32" ? relativePart.replaceAll("\\", "/") : relativePart
  return Filesystem.normalizeWindowsPath(path.resolve(base, normalizedRelative))
}

function resolveSandboxConfiguredPath(rawPath: string, workspaceRoot: string, homeDir?: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed) return ""
  const effectiveHome = Filesystem.windowsPath(homeDir ?? Global.Path.home)
  if (trimmed === "~") return effectiveHome
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    const forcePosixSeparators = trimmed.startsWith("~\\")
    const relativePart = trimmed.slice(2).replace(/^[\\/]+/, "")
    if (!relativePart) return effectiveHome
    return joinSandboxPath(effectiveHome, relativePart, forcePosixSeparators)
  }
  const translated = Filesystem.windowsPath(trimmed)
  if (isSyntheticPosixPath(translated)) {
    return path.posix.normalize(translated)
  }
  if (path.isAbsolute(translated)) {
    return Filesystem.normalizeWindowsPath(path.resolve(translated))
  }
  const anchor = Filesystem.windowsPath(workspaceRoot)
  return joinSandboxPath(anchor, translated, false)
}

function resolveCanonicalConfiguredPath(rawPath: string, workspaceRoot: string, homeDir?: string): string {
  const resolved = resolveSandboxConfiguredPath(rawPath, workspaceRoot, homeDir)
  if (!resolved || isSyntheticPosixPath(resolved)) return resolved
  return resolveCanonicalPathSync(resolved)
}

/**
 * Resolve a filesystem path through its nearest existing ancestor using native
 * realpath so symlinks inside the workspace cannot escape sandbox boundaries.
 */
export function resolveCanonicalPathSync(targetPath: string): string {
  const translated = Filesystem.windowsPath(targetPath)
  let current = Filesystem.normalizeWindowsPath(path.resolve(translated))
  const missingSegments: string[] = []
  while (true) {
    try {
      const real = fs.realpathSync.native(current)
      return Filesystem.normalizeWindowsPath(path.resolve(real, ...missingSegments))
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? (error as { code?: unknown }).code : undefined
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw error
      }
      const parent = path.dirname(current)
      if (parent === current) return Filesystem.normalizeWindowsPath(path.resolve(translated))
      missingSegments.unshift(path.basename(current))
      current = parent
    }
  }
}

function extractPathBasename(targetPath: string): string {
  return (targetPath.split(/[\\/]/).filter(Boolean).pop() ?? "").toLowerCase()
}

function isProtectedDotenvPath(targetPath: string): boolean {
  const base = extractPathBasename(targetPath)
  return base === ".env" || (base.startsWith(".env.") && base !== ".env.example" && base !== ".env.sample" && base !== ".env.template")
}

function collectSensitiveTargets(
  sensitive: readonly string[],
  workspaceRoot: string,
  homeDir?: string,
): string[] {
  const targets = new Set<string>()
  for (const rawBlocked of sensitive) {
    const blocked = resolveSandboxConfiguredPath(rawBlocked, workspaceRoot, homeDir)
    if (!blocked) continue
    targets.add(blocked)
    if (isSyntheticPosixPath(blocked)) continue
    try {
      const canonicalBlocked = resolveCanonicalPathSync(blocked)
      if (canonicalBlocked && canonicalBlocked !== blocked) {
        targets.add(canonicalBlocked)
      }
    } catch {
      // Synthetic or non-existent path; preserve the configured path verbatim.
    }
  }
  return [...targets]
}

function resolvedProtectedWorkspacePaths(
  workspaceRoot: string,
  configured?: readonly string[],
  homeDir?: string,
): string[] {
  const translatedWorkspace = Filesystem.windowsPath(workspaceRoot)
  const workspace = isSyntheticPosixPath(translatedWorkspace)
    ? path.posix.normalize(translatedWorkspace)
    : resolveCanonicalPathSync(workspaceRoot)
  const list = configured ?? DEFAULT_PROTECTED_WORKSPACE_SUBPATHS
  const unique = new Set<string>()
  for (const entry of list) {
    const trimmed = entry.trim()
    if (!trimmed) continue
    const candidate = resolveCanonicalConfiguredPath(trimmed, workspace, homeDir)
    if (candidate) unique.add(candidate)
  }
  return [...unique]
}

function assertFileWriteAllowed(
  rawPolicy: z.input<typeof SandboxPolicySchema>,
  targetPath: string,
  options?: { homeDir?: string; tmpDir?: string },
): void {
  const policy = SandboxPolicySchema.parse(rawPolicy)
  if (policy.mode === "full-access") return
  const translatedTarget = Filesystem.windowsPath(targetPath)
  const anchoredTarget = path.isAbsolute(translatedTarget)
    ? translatedTarget
    : path.resolve(Filesystem.windowsPath(policy.cwd ?? policy.workspaceRoot), translatedTarget)
  let resolvedTarget: string
  try {
    resolvedTarget = resolveCanonicalPathSync(anchoredTarget)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new SandboxWriteDeniedError(
      policy.mode,
      Filesystem.normalizeWindowsPath(path.resolve(anchoredTarget)),
      `OS sandbox policy '${policy.mode}' denies write to unresolvable path ${anchoredTarget}: ${detail}`,
    )
  }
  if (policy.mode === "read-only") {
    throw new SandboxWriteDeniedError(
      policy.mode,
      resolvedTarget,
      `OS sandbox policy 'read-only' denies file write to ${resolvedTarget}`,
    )
  }
  const sensitive = policy.deniedSensitiveSubpaths ?? defaultSensitivePaths(options?.homeDir)
  for (const blocked of sensitive) {
    const resolvedBlocked = resolveCanonicalConfiguredPath(blocked, policy.workspaceRoot, options?.homeDir)
    if (!resolvedBlocked) continue
    if (Filesystem.contains(resolvedBlocked, resolvedTarget)) {
      throw new SandboxWriteDeniedError(
        policy.mode,
        resolvedTarget,
        `OS sandbox policy '${policy.mode}' denies write to sensitive path ${resolvedTarget}`,
      )
    }
  }
  const workspace = resolveCanonicalPathSync(policy.workspaceRoot)
  const protectedPaths = resolvedProtectedWorkspacePaths(workspace, policy.protectedWorkspaceSubpaths, options?.homeDir)
  for (const protectedPath of protectedPaths) {
    if (Filesystem.contains(protectedPath, resolvedTarget)) {
      throw new SandboxWriteDeniedError(
        policy.mode,
        resolvedTarget,
        `OS sandbox policy '${policy.mode}' denies write to protected workspace path ${resolvedTarget}`,
      )
    }
  }
  if (policy.protectedWorkspaceSubpaths === undefined && Filesystem.contains(workspace, resolvedTarget) && isProtectedDotenvPath(resolvedTarget)) {
    throw new SandboxWriteDeniedError(
      policy.mode,
      resolvedTarget,
      `OS sandbox policy '${policy.mode}' denies write to protected dotenv file ${resolvedTarget}`,
    )
  }
  const allowedRoots = [
    workspace,
    resolveCanonicalPathSync(options?.tmpDir ?? os.tmpdir()),
    ...policy.extraWritablePaths
      .map((p) => resolveCanonicalConfiguredPath(p, policy.workspaceRoot, options?.homeDir))
      .filter(Boolean),
  ]
  if (allowedRoots.some((root) => Filesystem.contains(root, resolvedTarget))) return
  throw new SandboxWriteDeniedError(
    policy.mode,
    resolvedTarget,
    `OS sandbox policy '${policy.mode}' denies file write outside workspace root ${workspace}: ${resolvedTarget}`,
  )
}

/**
 * Enforce the resolved sandbox network egress policy for host-resident
 * network tools (`webfetch`, `websearch`, `external_code_search`) so they
 * cannot bypass explicit `sandbox.mode`, `sandbox.allow_network`,
 * `sandbox.allowed_domains`, `security_preset`, or `OPENCORVUS_SANDBOX_*`
 * egress rules.
 */
function assertNetworkUrlAllowed(
  rawPolicy: z.input<typeof SandboxPolicySchema>,
  targetUrl: string,
  options?: { enforceDefaultMode?: boolean },
): void {
  const policy = SandboxPolicySchema.parse(rawPolicy)
  if (policy.allowNetwork) return
  if (
    !options?.enforceDefaultMode &&
    policy.modeSource === "default" &&
    policy.networkSource === "default" &&
    policy.allowedDomains.length === 0
  ) {
    return
  }

  let parsed: URL
  try {
    parsed = new URL(targetUrl)
  } catch {
    throw new SandboxNetworkDeniedError(
      policy.mode,
      targetUrl,
      "",
      `Sandbox network policy '${policy.mode}' denies invalid target URL: ${targetUrl}`,
    )
  }
  const hostname = normalizeHostname(parsed.hostname)
  if (!hostname) {
    throw new SandboxNetworkDeniedError(
      policy.mode,
      targetUrl,
      "",
      `Sandbox network policy '${policy.mode}' denies URL without a hostname: ${targetUrl}`,
    )
  }

  if (policy.allowedDomains.length > 0) {
    const exactMatch = policy.allowedDomains.some((entry) => {
      const normalized = normalizeHostname(entry)
      return normalized.length > 0 && !normalized.startsWith("*.") && normalized === hostname
    })
    if (exactMatch || isDomainAllowed(hostname, policy.allowedDomains)) return
    throw new SandboxNetworkDeniedError(
      policy.mode,
      targetUrl,
      hostname,
      `Sandbox network policy '${policy.mode}' denies outbound request to '${hostname}' (not in allowed_domains: ${policy.allowedDomains.join(", ")})`,
    )
  }

  throw new SandboxNetworkDeniedError(
    policy.mode,
    targetUrl,
    hostname,
    `Sandbox network policy '${policy.mode}' denies outbound network request to '${hostname}' (allow_network=false)`,
  )
}

/**
 * Enforce DNS-level private/loopback target protection alongside lexical URL
 * allowlist checks when sandbox domain filtering is active, blocking DNS
 * rebinding to internal/loopback addresses before host fetch connects.
 */
async function assertNetworkHostResolvedAllowed(
  rawPolicy: z.input<typeof SandboxPolicySchema>,
  targetUrl: string,
  options?: {
    enforceDefaultMode?: boolean
    lookup?: (hostname: string) => Promise<readonly { address: string; family: number }[]>
  },
): Promise<void> {
  assertNetworkUrlAllowed(rawPolicy, targetUrl, options)
  const policy = SandboxPolicySchema.parse(rawPolicy)
  if (policy.allowNetwork || policy.allowedDomains.length === 0) return

  const parsed = new URL(targetUrl)
  const hostname = normalizeHostname(parsed.hostname)
  if (!hostname || net.isIP(hostname) !== 0) return

  const explicitPrivateMatch = policy.allowedDomains.some((entry) => {
    const normalized = normalizeHostname(entry)
    return normalized.length > 0 && !normalized.startsWith("*.") && normalized === hostname && isPrivateOrLoopbackHost(normalized)
  })
  if (explicitPrivateMatch) return

  let addresses: readonly { address: string; family: number }[]
  try {
    addresses = options?.lookup
      ? await options.lookup(hostname)
      : await dnsLookup(hostname, { all: true })
  } catch {
    return
  }
  for (const entry of addresses) {
    if (isPrivateOrLoopbackHost(entry.address)) {
      throw new SandboxNetworkDeniedError(
        policy.mode,
        targetUrl,
        hostname,
        `Sandbox network policy '${policy.mode}' denies outbound request to '${hostname}' resolving to private address '${entry.address}'`,
      )
    }
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const DEFAULT_MAX_REDIRECT_HOPS = 10

/**
 * Single authoritative sandbox-guarded HTTP fetch that validates every URL hop
 * (initial URL + every manual redirect Location target) against lexical domain
 * policy and DNS private/loopback SSRF rules before opening the socket.
 */
async function fetchWithRedirectGuard(input: {
  policy: z.input<typeof SandboxPolicySchema>
  url: string
  signal: AbortSignal
  headers?: Record<string, string>
  maxRedirectHops?: number
  skipDnsResolution?: boolean
  enforceDefaultMode?: boolean
  buildInit?: (requestSignal: AbortSignal) => RequestInit
}): Promise<{ owner: HttpResponseOwner; finalUrl: string }> {
  const maxHops = input.maxRedirectHops ?? DEFAULT_MAX_REDIRECT_HOPS
  let currentUrl = input.url
  for (let hop = 0; hop <= maxHops; hop += 1) {
    if (!isHttpWebpageUrl(currentUrl)) {
      throw new Error(
        hop === 0
          ? `URL must start with http:// or https://: ${currentUrl}`
          : `Redirect target must start with http:// or https://: ${currentUrl}`,
      )
    }
    assertNetworkUrlAllowed(input.policy, currentUrl, { enforceDefaultMode: input.enforceDefaultMode })
    if (!input.skipDnsResolution) {
      await assertNetworkHostResolvedAllowed(input.policy, currentUrl, { enforceDefaultMode: input.enforceDefaultMode })
    }
    input.signal.throwIfAborted()
    const owner = await fetchHttpResponseOwner(
      (requestSignal) =>
        fetch(currentUrl, {
          ...(input.buildInit ? input.buildInit(requestSignal) : { signal: requestSignal, headers: input.headers }),
          redirect: "manual",
        }),
      input.signal,
    )
    const { response } = owner
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get("location")?.trim()
      if (!location) {
        return { owner, finalUrl: response.url || currentUrl }
      }
      let nextUrl: string
      try {
        nextUrl = new URL(location, currentUrl).toString()
      } catch {
        const invalid = new Error(`Invalid redirect location header: ${location}`)
        await disposeHttpResponseBody(owner, invalid)
        throw invalid
      }
      await disposeHttpResponseBody(owner)
      if (hop === maxHops) {
        throw new Error(`Too many redirects (exceeded ${maxHops} hops)`)
      }
      currentUrl = nextUrl
      continue
    }
    return { owner, finalUrl: response.url || currentUrl }
  }
  throw new Error(`Too many redirects (exceeded ${maxHops} hops)`)
}

const DEFAULT_SENSITIVE_HOME_SUBDIRS = [".ssh", ".aws", ".gnupg", ".kube", ".npmrc", ".netrc"]
const DEFAULT_SENSITIVE_HOME_FILES = new Set([".npmrc", ".netrc"])

function escapeSeatbeltString(value: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error("Seatbelt sandbox path cannot contain CR, LF, or NUL control characters")
  }
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
}

function defaultSensitivePaths(homeDir = Global.Path.home): string[] {
  if (!homeDir) return []
  const effectiveHome = Filesystem.windowsPath(homeDir)
  return DEFAULT_SENSITIVE_HOME_SUBDIRS.map((sub) =>
    isSyntheticPosixPath(effectiveHome) ? path.posix.join(effectiveHome, sub) : path.join(effectiveHome, sub),
  )
}

function detectLinuxLandlock(readFileSyncFn: (p: string, encoding: BufferEncoding) => string): boolean {
  try {
    const lsm = readFileSyncFn("/sys/kernel/security/lsm", "utf8")
    return lsm
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .includes("landlock")
  } catch {
    return false
  }
}

function detectBackend(options?: {
  platform?: NodeJS.Platform
  existsSync?: (p: string) => boolean
  whichFn?: (bin: string) => string | null
  readFileSync?: (p: string, encoding: BufferEncoding) => string
}): SandboxBackendInfo {
  const platform = options?.platform ?? process.platform
  const exists = options?.existsSync ?? fs.existsSync
  const resolveBin = options?.whichFn ?? which
  const readText = options?.readFileSync ?? ((p: string, encoding: BufferEncoding) => fs.readFileSync(p, encoding))

  if (platform === "darwin") {
    const seatbeltPath = "/usr/bin/sandbox-exec"
    if (exists(seatbeltPath)) {
      return {
        platform,
        backend: "seatbelt",
        executable: seatbeltPath,
        kernelFilesystemIsolation: true,
        kernelReadOnlyIsolation: true,
        networkIsolation: true,
        detail: `macOS Seatbelt (${seatbeltPath})`,
      }
    }
    return {
      platform,
      backend: "none",
      kernelFilesystemIsolation: false,
      networkIsolation: false,
      detail: "macOS sandbox-exec not found at /usr/bin/sandbox-exec",
      hint: "Verify macOS base system utilities are intact.",
    }
  }

  if (platform === "linux") {
    const landlockSupported = detectLinuxLandlock(readText)
    const bwrapPath = resolveBin("bwrap")
    if (bwrapPath) {
      return {
        platform,
        backend: "bubblewrap",
        executable: bwrapPath,
        kernelFilesystemIsolation: true,
        kernelReadOnlyIsolation: true,
        networkIsolation: true,
        landlockSupported,
        detail: landlockSupported
          ? `Linux Bubblewrap (${bwrapPath}; kernel Landlock LSM also active)`
          : `Linux Bubblewrap (${bwrapPath})`,
      }
    }
    return {
      platform,
      backend: "none",
      kernelFilesystemIsolation: false,
      networkIsolation: false,
      landlockSupported,
      detail: landlockSupported
        ? "Linux bubblewrap (bwrap) not found in PATH (kernel Landlock LSM detected)"
        : "Linux bubblewrap (bwrap) not found in PATH",
      hint: "Install bubblewrap (e.g. `sudo apt install bubblewrap` or `pacman -S bubblewrap`) to enable kernel sandbox modes.",
    }
  }

  if (platform === "win32") {
    return {
      platform,
      backend: "windows-restricted-token",
      kernelFilesystemIsolation: false,
      kernelReadOnlyIsolation: true,
      networkIsolation: false,
      detail:
        "Windows ProcessSupervisor Restricted Token (DISABLE_MAX_PRIVILEGE) + Job-Object UI restrictions active; read-only mode enforces kernel Low-Integrity (S-1-16-4096) NO_WRITE_UP isolation; file-tool write sandbox enforced in-process; kernel workspace-write shell confinement requires WSL2 + bwrap or Linux Execution Capsule",
      hint: "Use read-only mode for native Windows Low-Integrity kernel filesystem isolation, or WSL2 with bubblewrap (bwrap) for strict workspace-write kernel shell sandboxing.",
    }
  }

  return {
    platform,
    backend: "none",
    kernelFilesystemIsolation: false,
    networkIsolation: false,
    detail: `Unsupported host platform for local OS sandbox: ${platform}`,
  }
}

function buildSeatbeltProfile(
  rawPolicy: z.input<typeof SandboxPolicySchema>,
  options?: { homeDir?: string; tmpDir?: string; proxyPort?: number },
): string {
  const policy = SandboxPolicySchema.parse(rawPolicy)
  const workspace = resolveCanonicalConfiguredPath(policy.workspaceRoot, policy.workspaceRoot, options?.homeDir)
  const tmpDir = resolveCanonicalConfiguredPath(options?.tmpDir ?? os.tmpdir(), workspace, options?.homeDir)
  const sensitive = policy.deniedSensitiveSubpaths ?? defaultSensitivePaths(options?.homeDir)

  const lines: string[] = [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/zero"))',
  ]

  if (policy.mode === "workspace-write") {
    const uniqueProtected = resolvedProtectedWorkspacePaths(workspace, policy.protectedWorkspaceSubpaths, options?.homeDir)
    if (uniqueProtected.length > 0) {
      const exclusions = uniqueProtected.map((p) => `(require-not (subpath "${escapeSeatbeltString(p)}"))`).join(" ")
      lines.push(`(allow file-write* (require-all (subpath "${escapeSeatbeltString(workspace)}") ${exclusions}))`)
      for (const protectedTarget of uniqueProtected) {
        lines.push(`(deny file-write* (subpath "${escapeSeatbeltString(protectedTarget)}"))`)
      }
    } else {
      lines.push(`(allow file-write* (subpath "${escapeSeatbeltString(workspace)}"))`)
    }
    const extraWritable = [
      tmpDir,
      "/private/tmp",
      ...policy.extraWritablePaths
        .map((p) => resolveCanonicalConfiguredPath(p, workspace, options?.homeDir))
        .filter(Boolean),
    ]
    for (const target of new Set(extraWritable)) {
      if (target === workspace) continue
      lines.push(`(allow file-write* (subpath "${escapeSeatbeltString(target)}"))`)
    }
  }

  for (const blocked of collectSensitiveTargets(sensitive, workspace, options?.homeDir)) {
    lines.push(`(deny file-read* (subpath "${escapeSeatbeltString(blocked)}"))`)
    lines.push(`(deny file-write* (subpath "${escapeSeatbeltString(blocked)}"))`)
  }

  if (!policy.allowNetwork) {
    lines.push("(deny network*)")
    if (typeof options?.proxyPort === "number" && Number.isInteger(options.proxyPort) && options.proxyPort > 0) {
      lines.push(`(allow network-outbound (remote ip "localhost:${options.proxyPort}"))`)
    } else if (policy.allowedDomains.length > 0) {
      lines.push('(allow network-outbound (remote ip "localhost:*"))')
    }
  }

  return lines.join("\n")
}

function buildBubblewrapArgs(
  rawPolicy: z.input<typeof SandboxPolicySchema>,
  command: readonly string[],
  options?: {
    homeDir?: string
    existsSync?: (p: string) => boolean
    isDirectory?: (p: string) => boolean
    proxyBridge?: BwrapProxyBridgeMount
  },
): string[] {
  const policy = SandboxPolicySchema.parse(rawPolicy)
  const workspace = resolveCanonicalConfiguredPath(policy.workspaceRoot, policy.workspaceRoot, options?.homeDir)
  const cwd = resolveCanonicalConfiguredPath(policy.cwd ?? workspace, workspace, options?.homeDir)
  const exists = options?.existsSync ?? fs.existsSync
  const isDir =
    options?.isDirectory ??
    ((p: string) => {
      try {
        return fs.statSync(p).isDirectory()
      } catch {
        return !DEFAULT_SENSITIVE_HOME_FILES.has(extractPathBasename(p))
      }
    })
  const sensitive = policy.deniedSensitiveSubpaths ?? defaultSensitivePaths(options?.homeDir)

  const args: string[] = [
    "--die-with-parent",
    ...(ProjectReplayContext.current()?.directory?["--unshare-all","--clearenv","--setenv","PATH","/usr/bin:/bin",...["/usr","/lib","/lib64","/bin"].filter(exists).flatMap(p=>["--ro-bind",p,p])]:["--ro-bind","/","/"]),
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
  ]

  if (!policy.allowNetwork) {
    args.push("--unshare-net")
  }

  if (policy.mode === "workspace-write") {
    args.push("--bind", workspace, workspace)
    for (const extra of policy.extraWritablePaths) {
      const resolved = resolveCanonicalConfiguredPath(extra, workspace, options?.homeDir)
      if (!resolved) continue
      args.push("--bind", resolved, resolved)
    }
    for (const protectedTarget of resolvedProtectedWorkspacePaths(workspace, policy.protectedWorkspaceSubpaths, options?.homeDir)) {
      if (exists(protectedTarget)) {
        args.push("--ro-bind", protectedTarget, protectedTarget)
      }
    }
  }

  for (const blocked of collectSensitiveTargets(sensitive, workspace, options?.homeDir)) {
    if (!exists(blocked)) continue
    if (isDir(blocked)) {
      args.push("--tmpfs", blocked)
    } else {
      args.push("--ro-bind", "/dev/null", blocked)
    }
  }

  let effectiveCommand: readonly string[] = command
  if (!policy.allowNetwork && options?.proxyBridge) {
    const containerSocketPath = options.proxyBridge.containerSocketPath ?? DEFAULT_BWRAP_CONTAINER_SOCKET_PATH
    const runtimeExecutable = options.proxyBridge.runtimeExecutable ?? process.execPath
    args.push("--bind", options.proxyBridge.hostSocketPath, containerSocketPath)
    effectiveCommand = [
      runtimeExecutable,
      "-e",
      BWRAP_IN_SANDBOX_PROXY_BRIDGE_SCRIPT,
      "--",
      BWRAP_PROXY_BRIDGE_SENTINEL,
      containerSocketPath,
      ...command,
    ]
  }

  args.push("--chdir", cwd, "--", ...effectiveCommand)
  return args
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
  if (policy.mode === "full-access" || policy.allowNetwork) {
    networkEnforcement = "unconfined"
  } else if (backend.networkIsolation) {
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
      ? "full-access (file writes, shell filesystem, and network unconfined)"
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

function replayPolicy(root:string){
 return SandboxPolicySchema.parse({mode:"workspace-write",requireKernelIsolation:true,allowNetwork:false,workspaceRoot:root,extraWritablePaths:[]})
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
  const isolated=ProjectReplayContext.current()?.directory
  if(isolated)return replayPolicy(isolated)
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
    ...(cfg?.denied_sensitive_subpaths !== undefined
      ? { deniedSensitiveSubpaths: cfg.denied_sensitive_subpaths }
      : {}),
  })
}

function resolveEnvPolicy(
  workspaceRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  cwd?: string,
): SandboxPolicy {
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
  const policy = SandboxPolicySchema.parse(input.policy)
  if (policy.mode === "full-access") {
    return {
      executable: input.shell,
      args: ["-c", input.command],
      sandboxed: false,
      backend: "none",
    }
  }

  if (input.executionCapsuleActive) {
    return {
      executable: input.shell,
      args: ["-c", input.command],
      sandboxed: true,
      backend: "execution-capsule",
    }
  }

  const backend = input.backend ?? detectBackend({ existsSync: input.existsSync })
  if (backend.backend === "seatbelt" && backend.executable) {
    const profile = buildSeatbeltProfile(policy, {
      homeDir: input.homeDir,
      tmpDir: input.tmpDir,
      proxyPort: input.proxyPort,
    })
    return {
      executable: backend.executable,
      args: ["-p", profile, input.shell, "-c", input.command],
      sandboxed: true,
      backend: "seatbelt",
    }
  }
  if (backend.backend === "bubblewrap" && backend.executable) {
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
  replayRoot:()=>ProjectReplayContext.current()?.directory,
  withReplayIsolation<T>(root:string,runID:string,fn:()=>T):T{
    const report=describeEnforcement(replayPolicy(root))
    if(report.backend!=="bubblewrap"||report.shellFilesystemEnforcement!=="kernel-workspace-write"||report.networkEnforcement!=="kernel-isolated")
      throw new SandboxUnavailableError("workspace-write",detectBackend())
    return ProjectReplayContext.provide(resolveCanonicalPathSync(root),runID,fn)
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
