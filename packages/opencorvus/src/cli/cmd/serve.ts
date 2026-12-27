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
      describe: "path a framed machine startup receipt is published to",
    })
    .option("startup-occurrence", {
      type: "string",
      describe: "identity of the launch occurrence the startup receipt settles",
    })
    .option("parent-pid", {
      type: "number",
      describe: "managed host process identifier",
    })
    .option("parent-process-instance-id", {
      type: "string",
      describe: "managed host operating-system process-instance fingerprint",
    })
    .option("watchdog-interval-ms", {
      type: "number",
      describe: "managed parent watchdog interval in milliseconds",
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
