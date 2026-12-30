import { EOL } from "os"
import { local } from "../../interactive/i18n"
import { cmd } from "../cmd"

export const SkillCommand = cmd({
  command: "skill",
  describe: local("list all available skills", "列出所有可用技能"),
  builder: (yargs) => yargs,
  async handler() {
    const { Skill } = await import("../../../skill")
    const { bootstrap } = await import("../../bootstrap")
    await bootstrap(
      process.cwd(),
      async () => {
        const skills = await Skill.all()
        process.stdout.write(JSON.stringify(skills, null, 2) + EOL)
      },
      "identity",
      { persistRegistration: false },
    )
  },
})
