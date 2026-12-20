import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"

// Both development launches and published test binaries must be invalidated
// by changes to any module of the native helper.
export function windowsSupervisorBuildDirectory(manifest: string) {
  const lockfile = path.join(path.dirname(manifest), "Cargo.lock")
  const source = path.join(path.dirname(manifest), "src")
  const hash = createHash("sha256").update(readFileSync(manifest)).update(readFileSync(lockfile))
  for (const file of readdirSync(source, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".rs"))
    .sort()) {
    hash.update(file).update(readFileSync(path.join(source, file)))
  }
  const sourceIdentity = hash.digest("hex").slice(0, 16)
  return path.join(path.dirname(manifest), "target", `runtime-${sourceIdentity}`)
}
