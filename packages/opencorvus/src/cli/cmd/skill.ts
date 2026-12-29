import { EOL } from "os"
import type { Argv } from "yargs"
import { commands } from "../command-info"
import { coerceSingleChoice } from "./attach-options"
import { local } from "../interactive/i18n"
import { targetOptions } from "../run-options"
import { cmd } from "./cmd"
import { targetDirectory } from "./session-history"

type ListedSkill = {
  name: string
  description?: string
  location?: string
  source?: string
}

export const SkillCommand = cmd({
  ...commands.skill,
  builder: (yargs: Argv) => yargs.command(SkillListCommand).demandCommand(),
  async handler() {},
})

const SkillListCommand = cmd({
  command: "list",
  aliases: ["ls"],
  describe: local("list available skills for a workspace", "列出工作区可用的技能"),
  builder: (yargs: Argv) =>
    yargs
      .option("url", {
        type: "string",
        requiresArg: true,
        describe: local("running OpenCorvus server URL to query", "要查询的运行中 OpenCorvus 服务地址"),
      })
      .option("dir", targetOptions.dir)
      .option("format", {
        type: "string",
        choices: ["text", "json"] as const,
        default: "text",
        requiresArg: true,
        coerce: coerceSingleChoice(["text", "json"] as const, "--format"),
        describe: local("output format (text or json)", "输出格式（text 或 json）"),
      })
      .option("json", {
        type: "boolean",
        default: false,
        describe: local("output skills as JSON", "以 JSON 格式输出技能列表"),
      }),
  handler: async (args) => {
    const asJson = args.json === true || args.format === "json"
    let skills: readonly ListedSkill[]
    if (args.url !== undefined) {
      const { attach } = await import("./attach")
      const server = attach({ url: args.url, dir: args.dir })
      skills = await server.result("skill list", server.client.app.skills({}))
    } else {
      const { bootstrap } = await import("../bootstrap")
      const { Skill } = await import("../../skill")
      skills = await bootstrap(
        targetDirectory(args.dir),
        async () => Skill.all(),
        "runtime",
        { persistRegistration: false },
      )
    }

    if (asJson) {
      process.stdout.write(JSON.stringify(skills, null, 2) + EOL)
      return
    }
    if (skills.length === 0) {
      process.stdout.write(local("No skills found", "未找到可用技能") + EOL)
      return
    }
    for (const skill of skills) {
      const description = skill.description?.trim()
      process.stdout.write(description ? `${skill.name} - ${description}${EOL}` : `${skill.name}${EOL}`)
    }
  },
})
