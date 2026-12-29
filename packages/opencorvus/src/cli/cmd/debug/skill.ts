import { EOL } from "os"
import { cmd } from "../cmd"

export const SkillCommand = cmd({
  command: "skill",
  describe: "list all available skills",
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
