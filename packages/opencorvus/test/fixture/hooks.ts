import { Config } from "@/config/config"
import { resetMemoryDatabase } from "./memory"

export async function trustProjectHooks(projectDir: string) {
  await Config.updateGlobalPatch({ trusted_hook_projects: [projectDir] })
}

export async function resetHookProjects() {
  // Retire registrations for disposed fixture directories before global validation.
  await resetMemoryDatabase()
  await Config.updateGlobalPatch({ trusted_hook_projects: null, hooks: null })
}
