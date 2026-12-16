import { readFile, rm } from "node:fs/promises"
import path from "node:path"
import { ConfigPaths } from "@/config/paths"
import { Global } from "@/global"
import { SkillManager } from "@/skill/manager"
import { Filesystem } from "@/util/filesystem"

// A configuration patch cannot restore absent keys or the original author text.
export async function snapshotSkillConfig() {
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  const file = path.join(Global.Path.config, ConfigPaths.CANONICAL_FILE_NAME)
  if (!root || !Filesystem.contains(root, file)) throw new Error("Expected an isolated Skill test configuration")
  const before = await readFile(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  return async () => {
    if (before === undefined) await rm(file, { force: true })
    else await Filesystem.writeAtomic(file, before)
    await SkillManager.refreshDiscoveryState()
  }
}
