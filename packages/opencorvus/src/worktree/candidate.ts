import { randomName } from "./names"
import path from "path"
import { exists, runGit, errorText } from "./git-operations"
import { Instance } from "../project/instance"
import { CreateFailedError, Info, NameGenerationFailedError } from "./contracts"

export async function candidate(root: string, signal?: AbortSignal) {
  // Non-deterministic path: caller didn't name the workspace. Try a random
  // name; retry on conflict (collisions here are rare and non-deterministic,
  // so iterating is a genuine retry, not a fallback that masks a lifecycle
  // bug the way the old base-name-plus-suffix branch did).
  for (let attempt = 0; attempt < 26; attempt++) {
    const name = randomName()
    const branch = `opencorvus/${name}`
    const directory = path.join(root, name)

    if (await exists(directory)) continue

    const ref = `refs/heads/${branch}`
    const branchCheck = await runGit(["show-ref", "--verify", "--quiet", ref], {
      cwd: Instance.worktree,
      abort: signal,
      timeoutProfile: "fast",
    })
    if (branchCheck.exitCode === 0) continue
    if (branchCheck.exitCode !== 1)
      throw new CreateFailedError({ message: errorText(branchCheck) || "Branch probe failed" })

    return Info.parse({ name, branch, directory })
  }

  throw new NameGenerationFailedError({ message: "Failed to generate a unique worktree name" })
}
