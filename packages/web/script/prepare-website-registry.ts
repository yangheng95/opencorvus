import path from "node:path"
import { fileURLToPath } from "node:url"
import { rm, rename, stat } from "node:fs/promises"
import { WebsiteRegistry, readWebsiteRegistrySeed } from "../src/lib/website-registry"
import { importWebsiteRegistryPublication } from "../src/lib/website-registry-import"

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const generatedRoot = path.join(webRoot, ".generated")
const seedFile = path.join(generatedRoot, "website-registry-seed.json")
const databasePath = path.join(generatedRoot, "website-registry-publication.sqlite3")
const dataRoot = path.join(generatedRoot, "website-registry-data")

const stage = databasePath + "." + crypto.randomUUID() + ".tmp"
const registry = await WebsiteRegistry.provision(stage, dataRoot)
try {
  const seed = await readWebsiteRegistrySeed(seedFile)
  const publicationID = await importWebsiteRegistryPublication(registry, seed, generatedRoot)
  const ready = await registry.readiness()
  await registry.prepareForAtomicSwap()
  for (const suffix of ["-wal", "-shm"]) {
    try {
      await stat(databasePath + suffix)
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") continue
      throw error
    }
    throw new Error("Refusing to replace an active website registry")
  }
  await rename(stage, databasePath)
  console.log(JSON.stringify({ publicationID, databasePath, dataRoot, ready }))
} finally {
  registry.close()
  for (const suffix of ["", "-wal", "-shm"]) await rm(stage + suffix, { force: true })
}
