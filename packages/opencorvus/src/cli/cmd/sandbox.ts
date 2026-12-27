import { local } from "../interactive/i18n"
import { SandboxModeSchema } from "@/sandbox/mode"
import type { Argv } from "yargs"
import { EOL } from "node:os"
import path from "node:path"
import { coerceSingleChoice, coerceSingleString } from "./attach-options"
import { cmd } from "./cmd"
import { Config } from "../../config/config"
import { Sandbox } from "../../sandbox"

const SANDBOX_PRESETS = ["read-only", "auto", "full-access"] as const

const SandboxCheckCommand = cmd({
  command: "check",
  describe: local("inspect local OS sandbox backend and preview generated isolation policy", "检查本机系统沙箱后端并预览生成的隔离策略"),
  builder: (yargs: Argv) =>
    yargs
      .option("preset", {
        type: "string",
        choices: SANDBOX_PRESETS,
        coerce: (raw: unknown) =>
          raw === undefined ? undefined : coerceSingleChoice(SANDBOX_PRESETS, "--preset")(raw),
        describe: local("unified security preset to inspect (read-only, auto, or full-access)", "要检查的安全预设（read-only、auto 或 full-access）"),
      })
      .option("mode", {
        type: "string",
        choices: SandboxModeSchema.options,
        coerce: (raw: unknown) =>
          raw === undefined ? undefined : coerceSingleChoice(SandboxModeSchema.options, "--mode")(raw),
        describe: local("sandbox policy mode to inspect", "要检查的沙箱策略模式"),
      })
      .option("workspace", {
        type: "string",
        coerce: coerceSingleString("--workspace"),
        describe: local("workspace root path (defaults to current working directory)", "工作区根路径（默认为当前工作目录）"),
      })
      .option("network", {
        type: "boolean",
        describe: local("allow outbound network access in the inspected policy", "允许被检查的策略访问外部网络"),
      })
      .option("json", {
        type: "boolean",
        describe: local("output report as JSON", "以 JSON 输出报告"),
        default: false,
      }),
  handler: async (args) => {
    const workspaceRoot = path.resolve(args.workspace ?? process.cwd())
    const config = await Config.snapshotForProject(workspaceRoot)
    const securityPreset = args.preset ?? config.security_preset
    const resolvedPreset = securityPreset ? Config.resolveSecurityPreset(securityPreset) : undefined
    const backend = Sandbox.detectBackend()
    const policy = Sandbox.resolvePolicy(workspaceRoot, {
      config: config.sandbox,
      securityPreset,
      backend,
      env: {
        ...process.env,
        ...(args.mode !== undefined && { OPENCORVUS_SANDBOX_MODE: args.mode }),
        ...(args.network !== undefined && { OPENCORVUS_SANDBOX_NETWORK: String(args.network) }),
      },
    })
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
    const line = (en: string, zh: string, value: string) =>
      process.stdout.write(local(en, zh).padEnd(24) + value + EOL)
    const yes = local("yes", "是")
    const no = local("no", "否")
    line("OS Sandbox Backend", "系统沙箱后端", `${backend.backend} (${backend.platform})`)
    line("Kernel FS Isolation", "内核文件系统隔离", backend.kernelFilesystemIsolation ? yes : backend.kernelReadOnlyIsolation ? local("read-only", "只读") : no)
    line("Network Isolation", "网络隔离", backend.networkIsolation ? yes : no)
    if (resolvedPreset) line("Preset Permission Mode", "预设权限模式", resolvedPreset.permission_mode)
    const network = policy.allowNetwork ? local("allow", "允许") : local("deny", "拒绝")
    line("Requested Policy Mode", "请求的策略模式", `${policy.mode} (${policy.modeSource}, ${local("network", "网络")}=${network})`)
    line("File-Write Enforcement", "文件写入限制", enforcement.fileWriteEnforcement)
    line("Shell FS Enforcement", "Shell 文件系统限制", enforcement.shellFilesystemEnforcement)
    line("Network Enforcement", "网络限制", enforcement.networkEnforcement)
    line("Summary", "摘要", enforcement.summary)
    if (enforcement.warning) line("Warning", "警告", enforcement.warning)
    line("Workspace Root", "工作区根目录", policy.workspaceRoot)
    line("Detail", "详情", backend.detail)
    if (backend.hint) line("Hint", "提示", backend.hint)
  },
})

export const SandboxCommand = cmd({
  command: "sandbox",
  describe: local("inspect and validate OS sandbox isolation", "检查并验证系统沙箱隔离"),
  builder: (yargs: Argv) => yargs.command(SandboxCheckCommand).demandCommand(),
  async handler() {},
})
