import path from "node:path"
import { Config } from "@/config/config"
import { resetMemoryDatabase } from "./memory"

export async function trustProjectHooks(projectDir: string) {
  await Config.updateGlobalPatch({ trusted_hook_projects: [projectDir] })
}

export async function recordSubagentStops(directory: string) {
  const command = `${JSON.stringify(process.execPath)} -e "const fs=require('fs'); fs.appendFileSync('stops.jsonl',fs.readFileSync(0,'utf8')+'\\n')"`
  await Bun.write(path.join(directory, ".opencorvus", "hooks.json"), JSON.stringify({
    hooks: { SubagentStop: [{ command }] },
  }))
  return async () => (await Bun.file(path.join(directory, "stops.jsonl")).text())
    .trim().split("\n").map(line => JSON.parse(line))
}

export async function resetHookProjects() {
  // Retire registrations for disposed fixture directories before global validation.
  await resetMemoryDatabase()
  await Config.updateGlobalPatch({ trusted_hook_projects: null, hooks: null })
}
