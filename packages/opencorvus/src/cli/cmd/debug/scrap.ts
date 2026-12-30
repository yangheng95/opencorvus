import { EOL } from "os"
import { local } from "../../interactive/i18n"
import { cmd } from "../cmd"

export const ScrapCommand = cmd({
  command: "scrap",
  describe: local("list all known projects", "列出所有已知项目"),
  builder: (yargs) => yargs,
  async handler() {
    const { Project } = await import("../../../project/project")
    const { Log } = await import("../../../util/log")
    const timer = Log.Default.time("scrap")
    const list = await Project.list()
    process.stdout.write(JSON.stringify(list, null, 2) + EOL)
    timer.stop()
  },
})
