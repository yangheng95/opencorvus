import { commands } from "../command-info"
import { cmd } from "./cmd"

export const GithubCommand = cmd({
  ...commands.github,
  builder: (yargs) => yargs.command(GithubInstallCommand).command(GithubRunCommand).demandCommand(),
  async handler() {},
})

const GithubInstallCommand = cmd({
  command: "install",
  describe: "install the GitHub agent",
  async handler() {
    const { installGithubAgent } = await import("./github-impl")
    await installGithubAgent()
  },
})

const GithubRunCommand = cmd({
  command: "run",
  describe: "run the GitHub agent",
  builder: (yargs) =>
    yargs.option("event", {
      type: "string",
      describe: "GitHub mock event to run the agent for",
    }),
  async handler(args) {
    const { runGithubAgent } = await import("./github-impl")
    await runGithubAgent(args)
  },
})
