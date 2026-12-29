import { commands } from "../command-info"
import { local } from "../interactive/i18n"
import type { ArgumentsCamelCase } from "yargs"
import { cmd } from "./cmd"
import { coerceSingleString } from "./attach-options"
import { withNetworkOptions } from "../network"
import type { ServeOptions } from "./serve-impl"

const serveBuilder = (yargs: Parameters<typeof withNetworkOptions>[0]) =>
  withNetworkOptions(yargs)
    .option("project-dir", {
      type: "string",
      coerce: coerceSingleString("--project-dir"),
      describe: local(
        "initial default workspace for discovery; startup recovery covers all registered projects. Project-scoped HTTP requests require ?directory= or x-opencorvus-directory",
        "指定工作区发现的初始默认工作区；启动恢复覆盖全部已注册项目。项目级 HTTP 请求仍须提供 ?directory= 或 x-opencorvus-directory 请求头",
      ),
    })
    .option("startup-receipt", {
      type: "string",
      requiresArg: true,
      describe: local(
        "publish one terminal startup receipt (listening or failed) with --startup-occurrence. Only the supervisor filename <occurrence>.startup.json also receives starting progress",
        "配合 --startup-occurrence 写入一次启动终态回执（listening 或 failed）。仅监督进程使用的 <occurrence>.startup.json 文件还会收到 starting 进度",
      ),
    })
    .option("startup-occurrence", {
      type: "string",
      requiresArg: true,
      describe: local(
        "launch identity required with --startup-receipt",
        "与 --startup-receipt 成对提供的本次启动标识",
      ),
    })
    .option("parent-pid", {
      type: "number",
      requiresArg: true,
      describe: local(
        "managed parent process ID, requires --parent-process-instance-id",
        "托管父进程编号，须同时提供 --parent-process-instance-id",
      ),
    })
    .option("parent-process-instance-id", {
      type: "string",
      requiresArg: true,
      describe: local(
        "operating-system fingerprint of the parent process instance, requires --parent-pid",
        "操作系统标识父进程实例的指纹，须同时提供 --parent-pid",
      ),
    })
    .option("watchdog-interval-ms", {
      type: "number",
      requiresArg: true,
      describe: local(
        "parent watchdog interval in milliseconds, requires --parent-pid and --parent-process-instance-id",
        "父进程存活检查间隔（毫秒），须提供 --parent-pid 和 --parent-process-instance-id",
      ),
    })

async function serve(args: ArgumentsCamelCase<ServeOptions>) {
  const { handleServeCommand } = await import("./serve-impl")
  return handleServeCommand(args)
}

export const DefaultServeCommand = cmd({
  command: "$0",
  builder: serveBuilder,
  describe: false,
  handler: serve,
})

export const ServeCommand = cmd({
  ...commands.serve,
  builder: serveBuilder,
  handler: serve,
})
