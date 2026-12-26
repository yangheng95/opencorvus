import fs from "fs"
import path from "path"

// build.ts recreates each selected artifact directory before compiling it.
// Other overlay payloads can be inputs to a subsequent Docker build.
const overlayPayload = /^opencorvus-overlay-server-(?:linux|windows|darwin)-(?:x64|arm64)(?:-baseline)?(?:-musl)?$/

export async function cleanBuildDist(distDir: string): Promise<void> {
  await fs.promises.mkdir(distDir, { recursive: true })
  const entries = await fs.promises.readdir(distDir, { withFileTypes: true })
  await Promise.all(
    entries
      .filter((entry) => entry.name !== "binary" && !(entry.isDirectory() && overlayPayload.test(entry.name)))
      .map((entry) => fs.promises.rm(path.join(distDir, entry.name), { recursive: true, force: true })),
  )
}
