import { commands } from "../../command-info"
import { local } from "../../interactive/i18n"
import { cmd } from "../cmd"
import { ConfigCommand } from "./config"
import { FileCommand } from "./file"
import { RipgrepCommand } from "./ripgrep"
import { ScrapCommand } from "./scrap"
import { SkillCommand } from "./skill"
import { SnapshotCommand } from "./snapshot"
import { GcCommand } from "./gc"
import { WorkArtifactLifecycleCommand } from "./work-artifact"

export const DebugCommand = cmd({
  ...commands.debug,
  builder: (yargs) =>
    yargs
      .command(ConfigCommand)
      .command(RipgrepCommand)
      .command(FileCommand)
      .command(ScrapCommand)
      .command(SkillCommand)
      .command(SnapshotCommand)
      .command(GcCommand)
      .command(WorkArtifactLifecycleCommand)
      .command(PathsCommand)
      .command({
        command: "wait",
        describe: local("wait indefinitely (for debugging)", "无限期等待（用于调试）"),
        async handler() {
          const { bootstrap } = await import("../../bootstrap")
          await bootstrap(
            process.cwd(),
            async () => {
              await new Promise((resolve) => setTimeout(resolve, 1_000 * 60 * 60 * 24))
            },
            "runtime",
            { persistRegistration: false },
          )
        },
      })
      .demandCommand(),
  async handler() {},
})

const PathsCommand = cmd({
  command: "paths",
  describe: local("show global paths (data, config, cache, state)", "显示全局路径（数据、配置、缓存、状态）"),
  async handler() {
    const { Global } = await import("../../../global")
    for (const [key, value] of Object.entries(Global.Path)) {
      console.log(key.padEnd(10), value)
    }
  },
})
