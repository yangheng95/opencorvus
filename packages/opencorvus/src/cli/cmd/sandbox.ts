import type { Argv } from "yargs"
import { EOL } from "node:os"
import path from "node:path"
import { cmd } from "./cmd"
import { Config } from "../../config/config"
import { Sandbox, type SandboxMode } from "../../sandbox"

const SandboxCheckCommand = cmd({
  command: "check",
  describe: "inspect local OS sandbox backend and preview generated isolation policy",
  builder: (yargs: Argv) =>
    yargs
      .option("preset", {
        type: "string",
        choices: ["read-only", "auto", "full-access"] as const,
        describe: "unified security preset to inspect (read-only, auto, or full-access)",
      })
      .option("mode", {
        type: "string",
        choices: ["read-only", "workspace-write", "full-access"] as const,
        describe: "sandbox policy mode to inspect",
      })
      .option("workspace", {
        type: "string",
        describe: "workspace root path (defaults to current working directory)",
      })
      .option("network", {
        type: "boolean",
        describe: "allow outbound network access in the inspected policy",
        default: false,
      })
      .option("json", {
        type: "boolean",
        describe: "output report as JSON",
        default: false,
      }),
  handler: async (args) => {
    const workspaceRoot = path.resolve(args.workspace ?? process.cwd())
    const securityPreset = args.preset as "read-only" | "auto" | "full-access" | undefined
    const resolvedPreset = securityPreset ? Config.resolveSecurityPreset(securityPreset) : undefined
    const envPolicy = Sandbox.resolvePolicy(workspaceRoot, { securityPreset })
    const mode: SandboxMode = (args.mode as SandboxMode | undefined) ?? envPolicy.mode
    const modeSource = args.mode ? "explicit" : envPolicy.modeSource
    const policy = Sandbox.SandboxPolicySchema.parse({
      mode,
      modeSource,
      requireKernelIsolation: envPolicy.requireKernelIsolation,
      workspaceRoot,
      cwd: workspaceRoot,
      allowNetwork: Boolean(args.network || envPolicy.allowNetwork),
      allowedDomains: envPolicy.allowedDomains,
      extraWritablePaths: envPolicy.extraWritablePaths,
      ...(envPolicy.protectedWorkspaceSubpaths !== undefined
        ? { protectedWorkspaceSubpaths: envPolicy.protectedWorkspaceSubpaths }
        : {}),
      ...(envPolicy.deniedSensitiveSubpaths !== undefined
        ? { deniedSensitiveSubpaths: envPolicy.deniedSensitiveSubpaths }
        : {}),
    })
    const backend = Sandbox.detectBackend()
    const enforcement = Sandbox.describeEnforcement(policy, backend)
    const report: Record<string, unknown> = {
      platform: backend.platform,
      backend: backend.backend,
      executable: backend.executable ?? null,
      kernelFilesystemIsolation: backend.kernelFilesystemIsolation,
      ...(backend.kernelReadOnlyIsolation !== undefined
        ? { kernelReadOnlyIsolation: backend.kernelReadOnlyIsolation }
        : {}),
      networkIsolation: backend.networkIsolation,
      ...(backend.landlockSupported !== undefined ? { landlockSupported: backend.landlockSupported } : {}),
      detail: backend.detail,
      ...(backend.hint ? { hint: backend.hint } : {}),
      ...(securityPreset ? { securityPreset, presetPermissionMode: resolvedPreset?.permission_mode } : {}),
      policy,
      enforcement,
    }
    if (backend.backend === "seatbelt") {
      report.seatbeltProfile = Sandbox.buildSeatbeltProfile(policy)
    } else if (backend.backend === "bubblewrap") {
      report.bubblewrapArgs = Sandbox.buildBubblewrapArgs(policy, ["/bin/sh", "-c", "true"])
    }
    if (args.json) {
      process.stdout.write(JSON.stringify(report, null, 2) + EOL)
      return
    }
    process.stdout.write(`OS Sandbox Backend:     ${backend.backend} (${backend.platform})${EOL}`)
    process.stdout.write(`Kernel FS Isolation:    ${backend.kernelFilesystemIsolation ? "yes" : backend.kernelReadOnlyIsolation ? "read-only" : "no"}${EOL}`)
    process.stdout.write(`Network Isolation:      ${backend.networkIsolation ? "yes" : "no"}${EOL}`)
    if (resolvedPreset) {
      process.stdout.write(`Preset Permission Mode: ${resolvedPreset.permission_mode}${EOL}`)
    }
    process.stdout.write(`Requested Policy Mode:  ${policy.mode} (${policy.modeSource}, network=${policy.allowNetwork ? "allow" : "deny"})${EOL}`)
    process.stdout.write(`File-Write Enforcement: ${enforcement.fileWriteEnforcement}${EOL}`)
    process.stdout.write(`Shell FS Enforcement:   ${enforcement.shellFilesystemEnforcement}${EOL}`)
    process.stdout.write(`Network Enforcement:    ${enforcement.networkEnforcement}${EOL}`)
    process.stdout.write(`Summary:                ${enforcement.summary}${EOL}`)
    if (enforcement.warning) process.stdout.write(`Warning:                ${enforcement.warning}${EOL}`)
    process.stdout.write(`Workspace Root:         ${policy.workspaceRoot}${EOL}`)
    process.stdout.write(`Detail:                 ${backend.detail}${EOL}`)
    if (backend.hint) process.stdout.write(`Hint:                   ${backend.hint}${EOL}`)
  },
})

export const SandboxCommand = cmd({
  command: "sandbox",
  describe: "inspect and validate OS sandbox isolation",
  builder: (yargs: Argv) => yargs.command(SandboxCheckCommand).demandCommand(),
  async handler() {},
})
