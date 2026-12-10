import type { Argv } from "yargs"
import { EOL } from "node:os"
import path from "node:path"
import { cmd } from "./cmd"
import { Sandbox, type SandboxMode } from "../../sandbox"

export const SandboxCheckCommand = cmd({
  command: "check",
  describe: "inspect local OS sandbox backend and preview generated isolation policy",
  builder: (yargs: Argv) =>
    yargs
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
    const envPolicy = Sandbox.resolvePolicy(workspaceRoot)
    const mode: SandboxMode = (args.mode as SandboxMode | undefined) ?? envPolicy.mode
    const policy = Sandbox.SandboxPolicySchema.parse({
      mode,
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
    const report: Record<string, unknown> = {
      platform: backend.platform,
      backend: backend.backend,
      executable: backend.executable ?? null,
      kernelFilesystemIsolation: backend.kernelFilesystemIsolation,
      networkIsolation: backend.networkIsolation,
      ...(backend.landlockSupported !== undefined ? { landlockSupported: backend.landlockSupported } : {}),
      detail: backend.detail,
      ...(backend.hint ? { hint: backend.hint } : {}),
      policy,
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
    process.stdout.write(`OS Sandbox Backend: ${backend.backend} (${backend.platform})${EOL}`)
    process.stdout.write(`Kernel FS Isolation: ${backend.kernelFilesystemIsolation ? "yes" : "no"}${EOL}`)
    process.stdout.write(`Network Isolation:   ${backend.networkIsolation ? "yes" : "no"}${EOL}`)
    process.stdout.write(`Policy Mode:         ${policy.mode} (network=${policy.allowNetwork ? "allow" : "deny"})${EOL}`)
    process.stdout.write(`Workspace Root:      ${policy.workspaceRoot}${EOL}`)
    process.stdout.write(`Detail:              ${backend.detail}${EOL}`)
    if (backend.hint) process.stdout.write(`Hint:                ${backend.hint}${EOL}`)
  },
})

export const SandboxCommand = cmd({
  command: "sandbox",
  describe: "inspect and validate OS sandbox isolation",
  builder: (yargs: Argv) => yargs.command(SandboxCheckCommand).demandCommand(),
  async handler() {},
})
