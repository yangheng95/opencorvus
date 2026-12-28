import {
  isSyntheticPosixPath,
  resolveSandboxConfiguredPath,
  resolveCanonicalConfiguredPath,
  resolveCanonicalPathSync,
  extractPathBasename,
  isProtectedDotenvPath,
} from "./paths"
import { type SandboxMode } from "./mode"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import z from "zod"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { which } from "@/util/which"
import {
  BWRAP_IN_SANDBOX_PROXY_BRIDGE_SCRIPT,
  BWRAP_PROXY_BRIDGE_SENTINEL,
  DEFAULT_BWRAP_CONTAINER_SOCKET_PATH,
  type BwrapProxyBridgeMount,
} from "./bwrap-proxy-bridge"
import { SandboxPolicySchema } from "./policy-schema"

export const DEFAULT_PROTECTED_WORKSPACE_SUBPATHS = [".git", ".opencorvus", ".husky", ".env"] as const

export type SandboxBackendKind = "seatbelt" | "bubblewrap" | "execution-capsule" | "windows-restricted-token" | "none"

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

export class SandboxUnavailableError extends Error {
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

export class SandboxWriteDeniedError extends Error {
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

function collectSensitiveTargets(sensitive: readonly string[], workspaceRoot: string, homeDir?: string): string[] {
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

export function resolvedProtectedWorkspacePaths(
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

export function assertFileWriteAllowed(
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
  if (
    policy.protectedWorkspaceSubpaths === undefined &&
    Filesystem.contains(workspace, resolvedTarget) &&
    isProtectedDotenvPath(resolvedTarget)
  ) {
    throw new SandboxWriteDeniedError(
      policy.mode,
      resolvedTarget,
      `OS sandbox policy '${policy.mode}' denies write to protected dotenv file ${resolvedTarget}`,
    )
  }
  const allowedRoots = policy.replay ? [workspace] : [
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

const DEFAULT_SENSITIVE_HOME_SUBDIRS = [".ssh", ".aws", ".gnupg", ".kube", ".npmrc", ".netrc"]
const DEFAULT_SENSITIVE_HOME_FILES = new Set([".npmrc", ".netrc"])

function escapeSeatbeltString(value: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error("Seatbelt sandbox path cannot contain CR, LF, or NUL control characters")
  }
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
}

export function defaultSensitivePaths(homeDir = Global.Path.home): string[] {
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

export function detectBackend(options?: {
  platform?: NodeJS.Platform
  existsSync?: (p: string) => boolean
  whichFn?: (bin: string) => string | null
  readFileSync?: (p: string, encoding: BufferEncoding) => string
}): SandboxBackendInfo {
  const platform = options?.platform ?? process.platform
  const resolveBin = options?.whichFn ?? which
  const readText = options?.readFileSync ?? ((p: string, encoding: BufferEncoding) => fs.readFileSync(p, encoding))

  if (platform === "darwin") {
    const seatbeltPath = "/usr/bin/sandbox-exec"
    const executable = options?.existsSync ?? canExecute
    if (executable(seatbeltPath)) {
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
      detail: "macOS sandbox-exec missing or not executable at /usr/bin/sandbox-exec",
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

function canExecute(executable: string) {
  try {
    fs.accessSync(executable, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function buildSeatbeltProfile(
  rawPolicy: z.input<typeof SandboxPolicySchema>,
  options?: { homeDir?: string; tmpDir?: string; proxyPort?: number },
): string {
  const policy = SandboxPolicySchema.parse(rawPolicy)
  const workspace = resolveCanonicalConfiguredPath(policy.workspaceRoot, policy.workspaceRoot, options?.homeDir)
  const sensitive = policy.deniedSensitiveSubpaths ?? defaultSensitivePaths(options?.homeDir)

  const lines: string[] = [
    "(version 1)",
    "(allow default)",
    ...(policy.replay ? [
      "(deny file-read*)",
      `(allow file-read* (subpath "${escapeSeatbeltString(workspace)}") (subpath "/System") (subpath "/usr") (subpath "/bin") (subpath "/sbin") (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))`,
    ] : []),
    "(deny file-write*)",
    policy.replay
      ? '(allow file-write* (literal "/dev/null"))'
      : '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/zero"))',
  ]

  if (policy.mode === "workspace-write") {
    const uniqueProtected = resolvedProtectedWorkspacePaths(
      workspace,
      policy.protectedWorkspaceSubpaths,
      options?.homeDir,
    )
    if (uniqueProtected.length > 0) {
      const exclusions = uniqueProtected.map((p) => `(require-not (subpath "${escapeSeatbeltString(p)}"))`).join(" ")
      lines.push(`(allow file-write* (require-all (subpath "${escapeSeatbeltString(workspace)}") ${exclusions}))`)
      for (const protectedTarget of uniqueProtected) {
        lines.push(`(deny file-write* (subpath "${escapeSeatbeltString(protectedTarget)}"))`)
      }
    } else {
      lines.push(`(allow file-write* (subpath "${escapeSeatbeltString(workspace)}"))`)
    }
    // Host temporary directories may contain both this workspace and its
    // siblings. A later subpath grant would reopen the protected files too.
    const extraWritable = policy.replay ? [] : [
      resolveCanonicalConfiguredPath(options?.tmpDir ?? os.tmpdir(), workspace, options?.homeDir),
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

  if (policy.replay || !policy.allowNetwork) {
    lines.push("(deny network*)")
    if (!policy.replay && typeof options?.proxyPort === "number" && Number.isInteger(options.proxyPort) && options.proxyPort > 0) {
      lines.push(`(allow network-outbound (remote ip "localhost:${options.proxyPort}"))`)
    } else if (!policy.replay && policy.allowedDomains.length > 0) {
      lines.push('(allow network-outbound (remote ip "localhost:*"))')
    }
  }

  return lines.join("\n")
}

export function buildBubblewrapArgs(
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
    ...(policy.replay
      ? [
          "--unshare-all",
          "--clearenv",
          "--setenv",
          "PATH",
          "/usr/bin:/bin",
          ...["/usr", "/lib", "/lib64", "/bin"].filter(exists).flatMap((p) => ["--ro-bind", p, p]),
        ]
      : ["--ro-bind", "/", "/"]),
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
    for (const protectedTarget of resolvedProtectedWorkspacePaths(
      workspace,
      policy.protectedWorkspaceSubpaths,
      options?.homeDir,
    )) {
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
  if (!policy.replay && !policy.allowNetwork && options?.proxyBridge) {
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
