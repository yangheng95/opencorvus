import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import z from "zod"
import { Filesystem } from "@/util/filesystem"
import { which } from "@/util/which"

export const SandboxModeSchema = z.enum(["read-only", "workspace-write", "full-access"])
export type SandboxMode = z.infer<typeof SandboxModeSchema>

export const SandboxPolicySchema = z
  .object({
    mode: SandboxModeSchema,
    workspaceRoot: z.string().min(1),
    cwd: z.string().min(1).optional(),
    allowNetwork: z.boolean().default(false),
    extraWritablePaths: z.array(z.string().min(1)).default([]),
    deniedSensitiveSubpaths: z.array(z.string().min(1)).optional(),
  })
  .strict()

export type SandboxPolicy = z.infer<typeof SandboxPolicySchema>

export type SandboxBackendKind = "seatbelt" | "bubblewrap" | "execution-capsule" | "windows-process-tree-only" | "none"

export type SandboxBackendInfo = Readonly<{
  platform: NodeJS.Platform
  backend: SandboxBackendKind
  executable?: string
  kernelFilesystemIsolation: boolean
  networkIsolation: boolean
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

export function assertFileWriteAllowed(
  rawPolicy: z.input<typeof SandboxPolicySchema>,
  targetPath: string,
  options?: { homeDir?: string; tmpDir?: string },
): void {
  const policy = SandboxPolicySchema.parse(rawPolicy)
  if (policy.mode === "full-access") return
  const resolvedTarget = path.resolve(targetPath)
  if (policy.mode === "read-only") {
    throw new SandboxWriteDeniedError(
      policy.mode,
      resolvedTarget,
      `OS sandbox policy 'read-only' denies file write to ${resolvedTarget}`,
    )
  }
  const sensitive = policy.deniedSensitiveSubpaths ?? defaultSensitivePaths(options?.homeDir)
  for (const blocked of sensitive) {
    const resolvedBlocked = path.resolve(blocked)
    if (Filesystem.contains(resolvedBlocked, resolvedTarget)) {
      throw new SandboxWriteDeniedError(
        policy.mode,
        resolvedTarget,
        `OS sandbox policy '${policy.mode}' denies write to sensitive path ${resolvedTarget}`,
      )
    }
  }
  const allowedRoots = [
    path.resolve(policy.workspaceRoot),
    path.resolve(options?.tmpDir ?? os.tmpdir()),
    ...policy.extraWritablePaths.map((p) => path.resolve(p)),
  ]
  if (allowedRoots.some((root) => Filesystem.contains(root, resolvedTarget))) return
  throw new SandboxWriteDeniedError(
    policy.mode,
    resolvedTarget,
    `OS sandbox policy '${policy.mode}' denies file write outside workspace root ${path.resolve(policy.workspaceRoot)}: ${resolvedTarget}`,
  )
}

const DEFAULT_SENSITIVE_HOME_SUBDIRS = [".ssh", ".aws", ".gnupg", ".kube", ".npmrc", ".netrc"]

function escapeSeatbeltString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
}

export function defaultSensitivePaths(homeDir = os.homedir()): string[] {
  if (!homeDir) return []
  return DEFAULT_SENSITIVE_HOME_SUBDIRS.map((sub) => path.join(homeDir, sub))
}

export function detectBackend(options?: {
  platform?: NodeJS.Platform
  existsSync?: (p: string) => boolean
  whichFn?: (bin: string) => string | null
}): SandboxBackendInfo {
  const platform = options?.platform ?? process.platform
  const exists = options?.existsSync ?? fs.existsSync
  const resolveBin = options?.whichFn ?? which

  if (platform === "darwin") {
    const seatbeltPath = "/usr/bin/sandbox-exec"
    if (exists(seatbeltPath)) {
      return {
        platform,
        backend: "seatbelt",
        executable: seatbeltPath,
        kernelFilesystemIsolation: true,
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
    const bwrapPath = resolveBin("bwrap")
    if (bwrapPath) {
      return {
        platform,
        backend: "bubblewrap",
        executable: bwrapPath,
        kernelFilesystemIsolation: true,
        networkIsolation: true,
        detail: `Linux Bubblewrap (${bwrapPath})`,
      }
    }
    return {
      platform,
      backend: "none",
      kernelFilesystemIsolation: false,
      networkIsolation: false,
      detail: "Linux bubblewrap (bwrap) not found in PATH",
      hint: "Install bubblewrap (e.g. `sudo apt install bubblewrap` or `pacman -S bubblewrap`) to enable kernel sandbox modes.",
    }
  }

  if (platform === "win32") {
    return {
      platform,
      backend: "windows-process-tree-only",
      kernelFilesystemIsolation: false,
      networkIsolation: false,
      detail: "Windows ProcessSupervisor Job-Object process-tree cleanup active; kernel FS/network confinement requires WSL2 + bwrap or Linux Execution Capsule",
      hint: "Use WSL2 with bubblewrap (bwrap) for strict read-only/workspace-write kernel sandboxing.",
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

export function buildSeatbeltProfile(
  rawPolicy: z.input<typeof SandboxPolicySchema>,
  options?: { homeDir?: string; tmpDir?: string },
): string {
  const policy = SandboxPolicySchema.parse(rawPolicy)
  const workspace = path.resolve(policy.workspaceRoot)
  const tmpDir = path.resolve(options?.tmpDir ?? os.tmpdir())
  const sensitive = policy.deniedSensitiveSubpaths ?? defaultSensitivePaths(options?.homeDir)

  const lines: string[] = [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    "(allow file-write* (literal \"/dev/null\") (literal \"/dev/tty\") (literal \"/dev/zero\"))",
  ]

  if (policy.mode === "workspace-write") {
    const writable = [workspace, tmpDir, "/private/tmp", ...policy.extraWritablePaths.map((p) => path.resolve(p))]
    for (const target of new Set(writable)) {
      lines.push(`(allow file-write* (subpath "${escapeSeatbeltString(target)}"))`)
    }
  }

  for (const blocked of sensitive) {
    lines.push(`(deny file-read* (subpath "${escapeSeatbeltString(blocked)}"))`)
    lines.push(`(deny file-write* (subpath "${escapeSeatbeltString(blocked)}"))`)
  }

  if (!policy.allowNetwork) {
    lines.push("(deny network*)")
    lines.push("(allow network* (local ip \"localhost:*\"))")
  }

  return lines.join("\n")
}

export function buildBubblewrapArgs(
  rawPolicy: z.input<typeof SandboxPolicySchema>,
  command: readonly string[],
  options?: { homeDir?: string; existsSync?: (p: string) => boolean },
): string[] {
  const policy = SandboxPolicySchema.parse(rawPolicy)
  const workspace = path.resolve(policy.workspaceRoot)
  const cwd = path.resolve(policy.cwd ?? workspace)
  const exists = options?.existsSync ?? fs.existsSync
  const sensitive = policy.deniedSensitiveSubpaths ?? defaultSensitivePaths(options?.homeDir)

  const args: string[] = [
    "--die-with-parent",
    "--ro-bind",
    "/",
    "/",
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
      const resolved = path.resolve(extra)
      args.push("--bind", resolved, resolved)
    }
  }

  for (const blocked of sensitive) {
    if (exists(blocked)) {
      args.push("--tmpfs", blocked)
    }
  }

  args.push("--chdir", cwd, "--", ...command)
  return args
}

export function resolveEnvPolicy(
  workspaceRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  cwd?: string,
): SandboxPolicy {
  const rawMode = env.OPENCORVUS_SANDBOX_MODE?.trim().toLowerCase()
  const mode: SandboxMode =
    rawMode === "read-only" || rawMode === "workspace-write" || rawMode === "full-access"
      ? rawMode
      : "full-access"
  const rawNet = env.OPENCORVUS_SANDBOX_NETWORK?.trim().toLowerCase()
  const allowNetwork = rawNet === "1" || rawNet === "true" || rawNet === "yes"
  return SandboxPolicySchema.parse({
    mode,
    workspaceRoot,
    ...(cwd ? { cwd } : {}),
    allowNetwork,
  })
}

export type WrappedShellCommand = Readonly<{
  executable: string
  args: readonly string[]
  sandboxed: boolean
  backend: SandboxBackendKind
}>

export function wrapShellCommand(input: {
  shell: string
  command: string
  policy: SandboxPolicy
  backend?: SandboxBackendInfo
  executionCapsuleActive?: boolean
  homeDir?: string
  tmpDir?: string
  existsSync?: (p: string) => boolean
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
    const profile = buildSeatbeltProfile(policy, { homeDir: input.homeDir, tmpDir: input.tmpDir })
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
    })
    return {
      executable: backend.executable,
      args: bwrapArgs,
      sandboxed: true,
      backend: "bubblewrap",
    }
  }

  throw new SandboxUnavailableError(policy.mode, backend)
}

export function posixQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`
}

export function toPosixShellCommand(wrapped: WrappedShellCommand): string {
  return `exec ${[wrapped.executable, ...wrapped.args].map(posixQuote).join(" ")}`
}

export const Sandbox = {
  SandboxModeSchema,
  SandboxPolicySchema,
  SandboxUnavailableError,
  SandboxWriteDeniedError,
  assertFileWriteAllowed,
  defaultSensitivePaths,
  detectBackend,
  buildSeatbeltProfile,
  buildBubblewrapArgs,
  resolveEnvPolicy,
  wrapShellCommand,
  posixQuote,
  toPosixShellCommand,
}
