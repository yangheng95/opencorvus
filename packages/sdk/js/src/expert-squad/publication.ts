import { rename, mkdir, lstat, mkdtemp, writeFile, rm } from "node:fs/promises"
import { setTimeout as delay } from "node:timers/promises"
import { type WriteExpertSquadPackageInput, type WriteExpertSquadPackageResult } from "./definitions.js"
import { default as path } from "node:path"
import { renderExpertSquadPackageFiles } from "./files.js"

async function publishStagingDirectory(stagingDirectory: string, directory: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(stagingDirectory, directory)
      return
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined
      if (process.platform !== "win32" || (code !== "EPERM" && code !== "EACCES") || attempt >= 9) throw error
      await delay(Math.min(50 * 2 ** attempt, 500))
    }
  }
}

export async function writeExpertSquadPackage(
  input: WriteExpertSquadPackageInput,
): Promise<WriteExpertSquadPackageResult> {
  const directory = path.resolve(input.directory)
  // Capture the canonical rendered inventory before opening the staging directory.
  const files = Object.entries(renderExpertSquadPackageFiles(input.definition))
  const parentDirectory = path.dirname(directory)
  await mkdir(parentDirectory, { recursive: true })
  try {
    await lstat(directory)
    throw Object.assign(new Error(`Expert squad package destination already exists: ${directory}`), {
      code: "EEXIST",
    })
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error
  }

  let stagingDirectory: string | undefined
  try {
    stagingDirectory = await mkdtemp(path.join(parentDirectory, `.${path.basename(directory)}.staging-`))
    for (const [relativePath, content] of files) {
      const target = path.join(stagingDirectory, ...relativePath.split("/"))
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, content)
    }
    await publishStagingDirectory(stagingDirectory, directory)
    stagingDirectory = undefined
  } catch (error) {
    if (stagingDirectory) {
      try {
        await rm(stagingDirectory, { recursive: true, force: true })
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          "Expert squad package publication failed and staging cleanup also failed",
          { cause: error },
        )
      }
    }
    throw error
  }

  return { directory, files: files.map(([relativePath]) => relativePath) }
}
