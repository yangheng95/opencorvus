import { EOL } from "os"
import { local } from "../../interactive/i18n"
import { cmd } from "../cmd"

export const ConfigCommand = cmd({
  command: "config",
  describe: local("show resolved configuration", "显示已解析的配置"),
  builder: (yargs) => yargs,
  async handler() {
    const { Config } = await import("../../../config/config")
    const { configForDisplay } = await import("../../config-display")
    const { bootstrap } = await import("../../bootstrap")
    await bootstrap(
      process.cwd(),
      async () => {
        const config = await Config.get()
        process.stdout.write(JSON.stringify(configForDisplay(config), null, 2) + EOL)
      },
      "identity",
      { persistRegistration: false },
    )
  },
})
