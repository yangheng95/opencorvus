import fs from "node:fs"
import path from "node:path"
import { canonicalExpertSquadPackageFileBytes, type CanonicalExpertSquadPackageFile } from "./expert-squad-package-file-bytes"
import { EMBEDDED_EXPERT_SQUAD_IDS } from "../src/expert-squad/builtin/ids"
import { DIRECTORY, MANIFEST, isRuntimeInternalEntry, type EmbeddedPackageSource } from "../src/expert-squad/registry/contract"

export interface ShippedPackage {
  namespace: string
  id: string
  root: string
  embedded: boolean
  files: string[]
  contents: Map<string, CanonicalExpertSquadPackageFile>
}

/** Git owns membership. All consumers use the same canonical bytes from the current working tree. */
export function shippedPackageInventory(repoRoot: string): ShippedPackage[] {
  const backend = "packages/opencorvus/src/expert-squad/builtin"
  const listed = Bun.spawnSync({
    cmd: ["git", "ls-files", "--cached", "-z", "--", DIRECTORY, backend],
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (listed.exitCode || listed.stderr.length) throw new Error(`Cannot read shipped Expert Squad inventory: ${listed.stderr.toString()}`)
  const embedded = new Set<string>(EMBEDDED_EXPERT_SQUAD_IDS)
  const packages = new Map<string, ShippedPackage>()
  const checked = new Set<string>()
  for (const tracked of listed.stdout.toString("utf8").split("\0").filter(Boolean).sort()) {
    const local = tracked.startsWith(`${backend}/`)
    const prefix = local ? backend : DIRECTORY
    const parts = tracked.slice(prefix.length + 1).split("/")
    // Adjacent root tooling and the backend integration modules are outside the packages.
    if (parts.length === 1) continue
    const namespace = local ? "builtin" : parts.shift()
    const id = parts.shift()
    if (!namespace || !id || !parts.length || parts.some(part => !part || part === "." || part === ".."))
      throw new Error(`Invalid shipped Expert Squad path: ${tracked}`)
    const root = path.join(repoRoot, prefix, ...(local ? [] : [namespace]), id)
    const entry: ShippedPackage = packages.get(id) ?? {
      namespace, id, root, embedded: namespace === "builtin" && embedded.has(id), files: [], contents: new Map(),
    }
    if (entry.root !== root) throw new Error(`Duplicate shipped Expert Squad id: ${id}`)
    if (local && !entry.embedded) throw new Error(`Undeclared backend Expert Squad: ${id}`)
    let absolute = repoRoot
    const segments = tracked.split("/")
    for (const [index, segment] of segments.entries()) {
      absolute = path.join(absolute, segment)
      if (checked.has(absolute)) continue
      const directory = index < segments.length - 1
      const status = fs.lstatSync(absolute)
      if (status.isSymbolicLink() || (directory ? !status.isDirectory() : !status.isFile()))
        throw new Error(`Invalid shipped Expert Squad entry: ${absolute}`)
      if (index >= prefix.split("/").length && isRuntimeInternalEntry(segment, directory))
        throw new Error(`Runtime entry in shipped Expert Squad: ${absolute}`)
      checked.add(absolute)
    }
    const relative = parts.join("/")
    if (entry.contents.has(relative)) throw new Error(`Duplicate shipped Expert Squad path: ${tracked}`)
    entry.files.push(relative)
    entry.contents.set(relative, canonicalExpertSquadPackageFileBytes(fs.readFileSync(absolute)))
    packages.set(id, entry)
  }
  for (const pkg of packages.values()) {
    if (!pkg.contents.has(MANIFEST)) throw new Error(`Missing shipped manifest: ${pkg.root}`)
    pkg.files.sort((a, b) => a.localeCompare(b))
  }
  return [...packages.values()].sort((a, b) => a.id.localeCompare(b.id))
}

export function shippedSource(pkg: ShippedPackage): EmbeddedPackageSource {
  return {
    namespace: pkg.namespace,
    id: pkg.id,
    files: Object.fromEntries(pkg.files.map(relative => {
      const file = pkg.contents.get(relative)!
      return [relative, file.encoding === "utf8" ? file.bytes.toString("utf8") :
        { encoding: "base64" as const, content: file.bytes.toString("base64") }]
    })),
  }
}

export function shippedDistributionSources(repoRoot: string) {
  const inventory = shippedPackageInventory(repoRoot)
  const embeddedIdentities = new Set(inventory.filter(pkg => pkg.embedded).map(pkg => `${pkg.namespace}/${pkg.id}`))
  for (const id of EMBEDDED_EXPERT_SQUAD_IDS) {
    if (!embeddedIdentities.has(`builtin/${id}`)) throw new Error(`Missing embedded Expert Squad: ${id}`)
  }
  return { sources: inventory.map(shippedSource), embeddedIdentities }
}
