import { EOL } from "os"
import type { Argv } from "yargs"
import { commands } from "../command-info"
import { local } from "../interactive/i18n"
import { targetOptions } from "../run-options"
import { cmd } from "./cmd"
import { targetDirectory } from "./session-history"

export const AgentCommand = cmd({
  ...commands.agent,
  builder: (yargs: Argv) => yargs.command(AgentListCommand).demandCommand(),
  async handler() {},
})

const AgentListCommand = cmd({
  command: "list",
  aliases: ["ls"],
  describe: local("list primary assistants available for sessions", "列出可用于会话的主助手"),
  builder: (yargs: Argv) =>
    yargs
      .option("json", {
        type: "boolean",
        default: false,
        describe: local("output primary assistants as JSON", "以 JSON 格式输出主助手列表"),
      })
      .option("dir", targetOptions.dir),
  handler: async (args) => {
    const { bootstrap } = await import("../bootstrap")
    const { PrimaryAssistantRegistry } = await import("../../agent/primary-assistant-registry")
    await bootstrap(
      targetDirectory(args.dir),
      async () => {
        const agents = await PrimaryAssistantRegistry.list()
        if (args.json) {
          process.stdout.write(JSON.stringify(agents, null, 2) + EOL)
          return
        }
        const defaultID = await PrimaryAssistantRegistry.defaultID()
        for (const agent of agents) {
          const tags: string[] = []
          if (agent.name === defaultID) tags.push(local("default", "默认"))
          if (agent.hidden) tags.push(local("hidden", "隐藏"))
          const suffix = tags.length > 0 ? ` (${tags.join(", ")})` : ""
          const description = agent.description?.trim()
          process.stdout.write(description ? `${agent.name}${suffix} - ${description}${EOL}` : `${agent.name}${suffix}${EOL}`)
        }
      },
      "identity",
      { persistRegistration: false },
    )
  },
})
