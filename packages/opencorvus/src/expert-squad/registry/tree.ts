import { Filesystem } from "@/util/filesystem"
import { SkillReadDiagnostics } from "@/skill/read-diagnostics"
import { Flag } from "@/flag/flag"
import { Global } from "@/global"
import type { Skill } from "@/skill"
import {
  EXPERT_SQUAD_INSTALLATION_METADATA_FILE,
  readExpertSquadInstallationMetadata,
} from "@/expert-squad/installation-metadata"
import { parseInstalledIdentity } from "./inventory-cache"
import { createHash } from "node:crypto"
import { isUtf8 } from "node:buffer"
import type { Dirent } from "fs"
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "fs/promises"
import {
  getNodeValue,
  parseTree as parseJsoncTree,
  type Node as JsoncNode,
  type ParseError,
  printParseErrorCode,
} from "jsonc-parser"
import path from "path"
import {
  type EmbeddedPackageSource,
  PACKAGE_TREE_DIGEST_ABI,
  type PackageLocation,
  type Manifest,
  SCHEMA_VERSION,
  ManifestSchema,
  isRuntimeInternalEntry,
  MANIFEST,
  TOP_LEVEL_FILES,
  TOP_LEVEL_DIRECTORIES,
  RUNTIME_INTERNAL_ENTRIES,
  PACKAGE_SNAPSHOT_ABI,
  RefSegment,
} from "./contract"

export function validatePackageSkillClosurePaths(ref: string, paths: readonly string[]) {
  const fileKeys = new Set<string>()
  const directoryKeys = new Set<string>()
  for (const relativePath of paths) {
    assertSafeManifestRelativePath(relativePath, `Package skill ${ref}`)
    const segments = relativePath.split("/")
    if (relativePath !== "SKILL.md" && segments.at(-1)?.toLowerCase() === "skill.md") {
      throw new Error(`Package skill ${ref}: nested SKILL.md ${JSON.stringify(relativePath)} is not allowed`)
    }
    const fileKey = relativePath.toLowerCase()
    if (fileKeys.has(fileKey)) {
      throw new Error(`Package skill ${ref}: duplicate path after case normalization ${JSON.stringify(relativePath)}`)
    }
    if (directoryKeys.has(fileKey)) {
      throw new Error(
        `Package skill ${ref}: file/directory collision after case normalization ${JSON.stringify(relativePath)}`,
      )
    }
    for (let index = 1; index < segments.length; index++) {
      const directoryKey = segments.slice(0, index).join("/").toLowerCase()
      if (fileKeys.has(directoryKey)) {
        throw new Error(
          `Package skill ${ref}: file/directory collision after case normalization ${JSON.stringify(relativePath)}`,
        )
      }
      directoryKeys.add(directoryKey)
    }
    fileKeys.add(fileKey)
  }
}

/**
 * Computes the canonical content digest for an embedded expert squad package
 * over its in-memory file map, mirroring the on-disk `packageDigest(root)`
 * tree algorithm (same ABI prefix and per-file framing) so built-in packages
 * carry a real 64-hex digest like every external package.
 */
export function embeddedPackageDigest(source: EmbeddedPackageSource): string {
  const relativePaths = Object.keys(source.files).sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
  const digest = createHash("sha256")
  digest.update(PACKAGE_TREE_DIGEST_ABI, "utf8")
  for (const relativePath of relativePaths) {
    const content = source.files[relativePath]!
    const bytes =
      typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content.content, content.encoding)
    const relativePathBytes = Buffer.from(relativePath, "utf8")
    const pathLength = Buffer.allocUnsafe(4)
    pathLength.writeUInt32BE(relativePathBytes.byteLength)
    const byteLength = Buffer.allocUnsafe(8)
    byteLength.writeBigUInt64BE(BigInt(bytes.byteLength))
    digest.update(pathLength)
    digest.update(relativePathBytes)
    digest.update(byteLength)
    digest.update(bytes)
  }
  return digest.digest("hex")
}

export interface ParsedPackageMetadata extends PackageLocation {
  manifest: Manifest
}

function assertNoDuplicateJsoncProperties(node: JsoncNode | undefined, source: string): void {
  if (!node) return
  if (node.type === "object" && node.children) {
    const seen = new Map<string, number>()
    for (const property of node.children) {
      if (property.type !== "property" || !property.children || property.children.length < 2) continue
      const keyNode = property.children[0]!
      const valueNode = property.children[1]!
      const key = String(keyNode.value)
      const priorOffset = seen.get(key)
      if (priorOffset !== undefined) {
        throw new Error(
          `${source}: duplicate JSONC property "${key}" at offsets ${priorOffset} and ${keyNode.offset}`,
        )
      }
      seen.set(key, keyNode.offset)
      assertNoDuplicateJsoncProperties(valueNode, source)
    }
    return
  }
  if (node.type === "array" && node.children) {
    for (const item of node.children) {
      assertNoDuplicateJsoncProperties(item, source)
    }
  }
}

export function parseJsoncText(text: string, source: string): unknown {
  const errors: ParseError[] = []
  const tree = parseJsoncTree(text, errors, { allowTrailingComma: true })
  if (errors.length) {
    const details = errors.map((error) => `${printParseErrorCode(error.error)} at offset ${error.offset}`).join("; ")
    throw new Error(`${source}: invalid JSONC: ${details}`)
  }
  if (!tree) {
    throw new Error(`${source}: invalid JSONC: empty document`)
  }
  assertNoDuplicateJsoncProperties(tree, source)
  return getNodeValue(tree)
}

export async function readJsoncFile(file: string): Promise<unknown> {
  return parseJsoncText(await Filesystem.readText(file), file)
}

export function parseManifestText(text: string, source: string): Manifest {
  return parseManifest(parseJsoncText(text, source))
}

export function parseManifest(raw: unknown): Manifest {
  if (raw && typeof raw === "object" && "schema_version" in raw) {
    const expected = SCHEMA_VERSION
    if (raw.schema_version !== expected) {
      throw new Error(
        `Unsupported Expert Squad schema version ${String(raw.schema_version)}; expected ${expected}. Replace this installed package with its current version.`,
      )
    }
  }
  return ManifestSchema.parse(raw)
}

export function agentPromptPath(agentID: string) {
  return `agents/${agentID}/system.md`
}

export function assertSafeManifestRelativePath(relativePath: string, context: string) {
  const segments = relativePath.split("/")
  if (
    !relativePath ||
    relativePath !== relativePath.trim() ||
    relativePath.includes("\\") ||
    relativePath.includes(":") ||
    path.isAbsolute(relativePath) ||
    path.win32.isAbsolute(relativePath) ||
    segments.some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error(`${context}: unsafe relative path "${relativePath}"`)
  }
}

export function assertSelectorInstructionsPath(relativePath: string, context: string) {
  assertSafeManifestRelativePath(relativePath, context)
  if (relativePath !== "selector.md") {
    throw new Error(`${context}: selector instructions must be top-level selector.md, got "${relativePath}"`)
  }
}

function assertContained(root: string, candidate: string, context: string) {
  if (!Filesystem.contains(root, candidate)) throw new Error(`${context}: path escapes expert squad package root`)
}

function resolveManifestPath(root: string, relativePath: string, context: string): string {
  assertSafeManifestRelativePath(relativePath, context)
  const segments = relativePath.split("/")
  const resolved = path.resolve(root, ...segments)
  assertContained(root, resolved, context)
  return resolved
}

export async function lstatIfExists(target: string) {
  return lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
}

export async function assertFile(root: string, relativePath: string, context: string): Promise<string> {
  const resolved = resolveManifestPath(root, relativePath, context)
  const info = await lstatIfExists(resolved)
  if (info?.isSymbolicLink()) throw new Error(`${context}: symbolic links are not allowed`)
  if (!info?.isFile()) throw new Error(`${context}: referenced file does not exist`)
  const [realRoot, realTarget] = await Promise.all([realpath(root), realpath(resolved)])
  assertContained(realRoot, realTarget, context)
  return resolved
}

export async function assertNonBlankFile(root: string, relativePath: string, context: string): Promise<string> {
  const resolved = await assertFile(root, relativePath, context)
  const content = await Filesystem.readText(resolved)
  if (!content.trim()) throw new Error(`${context}: referenced file is blank`)
  return resolved
}

export async function fileExists(file: string): Promise<boolean> {
  const info = await lstatIfExists(file)
  return !!info
}

function assertNoRuntimeInternalEntry(entry: Dirent, context: string, allowed: ReadonlySet<string> = new Set()) {
  if (isRuntimeInternalEntry(entry.name, entry.isDirectory()) && !allowed.has(entry.name)) {
    throw new Error(`${context}.${entry.name}: runtime-internal entry "${entry.name}" is not allowed`)
  }
}

export async function readOptionalDirectoryEntries(dir: string, context: string): Promise<Dirent[]> {
  const info = await lstatIfExists(dir)
  if (!info) return []
  if (info.isSymbolicLink()) throw new Error(`${context}: symbolic links are not allowed`)
  if (!info.isDirectory()) throw new Error(`${context}: expected directory`)
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isSymbolicLink()) throw new Error(`${context}.${entry.name}: symbolic links are not allowed`)
    assertNoRuntimeInternalEntry(entry, context)
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name))
}

export async function readRequiredDirectoryEntries(
  dir: string,
  context: string,
  allowedRuntimeInternalEntries: ReadonlySet<string> = new Set(),
): Promise<Dirent[]> {
  const info = await lstatIfExists(dir)
  if (info?.isSymbolicLink()) throw new Error(`${context}: symbolic links are not allowed`)
  if (!info?.isDirectory()) throw new Error(`${context}: expected directory`)
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isSymbolicLink()) throw new Error(`${context}.${entry.name}: symbolic links are not allowed`)
    assertNoRuntimeInternalEntry(entry, context, allowedRuntimeInternalEntries)
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name))
}

export async function collectFileEntries(dir: string, context: string): Promise<string[]> {
  const entries = await readOptionalDirectoryEntries(dir, context)
  for (const entry of entries) {
    if (!entry.isFile()) throw new Error(`${context}.${entry.name}: expected file`)
  }
  return entries.map((entry) => entry.name)
}

export async function validatePackageRoot(root: string) {
  const entries = await readRequiredDirectoryEntries(
    root,
    "expert squad package root",
    new Set([EXPERT_SQUAD_INSTALLATION_METADATA_FILE]),
  )
  const names = new Set(entries.map((entry) => entry.name))
  if (!names.has(MANIFEST)) throw new Error(`expert squad package root: missing ${MANIFEST}`)
  if (!names.has("README.md")) throw new Error("expert squad package root: missing README.md")

  for (const entry of entries) {
    if (entry.isFile() && entry.name === EXPERT_SQUAD_INSTALLATION_METADATA_FILE) {
      await readExpertSquadInstallationMetadata(root)
      continue
    }
    if (entry.isFile() && TOP_LEVEL_FILES.has(entry.name)) continue
    if (entry.isDirectory() && TOP_LEVEL_DIRECTORIES.has(entry.name)) continue
    if (RUNTIME_INTERNAL_ENTRIES.has(entry.name)) {
      throw new Error(`expert squad package root: runtime-internal entry "${entry.name}" is not allowed`)
    }
    if (TOP_LEVEL_FILES.has(entry.name)) {
      throw new Error(`expert squad package root: top-level entry "${entry.name}" must be a file`)
    }
    if (TOP_LEVEL_DIRECTORIES.has(entry.name)) {
      throw new Error(`expert squad package root: top-level entry "${entry.name}" must be a directory`)
    }
    throw new Error(`expert squad package root: unknown top-level entry "${entry.name}"`)
  }
}

export async function validatePackageTree(root: string) {
  async function walk(current: string, context: string) {
    const isRoot = Filesystem.normalizePath(current) === Filesystem.normalizePath(root)
    for (const entry of await readRequiredDirectoryEntries(
      current,
      context,
      isRoot ? new Set([EXPERT_SQUAD_INSTALLATION_METADATA_FILE]) : new Set(),
    )) {
      if (isRoot && entry.name === EXPERT_SQUAD_INSTALLATION_METADATA_FILE) continue
      if (entry.isDirectory()) await walk(path.join(current, entry.name), `${context}.${entry.name}`)
    }
  }

  await walk(root, "expert squad package tree")
}

type PackageTreeSnapshot = Readonly<{
  digest: string
  files: readonly Readonly<{ relativePath: string; bytes: Buffer }>[]
}>

export async function capturePackageTree(root: string, validateContract = true): Promise<PackageTreeSnapshot> {
  const normalizedRoot = Filesystem.normalizePath(root)
  if (validateContract) {
    await validatePackageRoot(normalizedRoot)
    await validatePackageTree(normalizedRoot)
  }
  const files: Array<{ relativePath: string; bytes: Buffer }> = []

  async function walk(current: string) {
    const isRoot = Filesystem.normalizePath(current) === normalizedRoot
    for (const entry of await readRequiredDirectoryEntries(
      current,
      "expert squad package digest",
      isRoot ? new Set([EXPERT_SQUAD_INSTALLATION_METADATA_FILE]) : new Set(),
    )) {
      if (isRoot && entry.name === EXPERT_SQUAD_INSTALLATION_METADATA_FILE) continue
      const target = path.join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(target)
        continue
      }
      if (!entry.isFile()) {
        throw new Error(`expert squad package digest.${entry.name}: expected regular file`)
      }
      files.push({
        relativePath: path.relative(normalizedRoot, target).split(path.sep).join("/"),
        bytes: await readFile(target),
      })
    }
  }

  await walk(normalizedRoot)
  files.sort((left, right) =>
    left.relativePath < right.relativePath ? -1 : left.relativePath > right.relativePath ? 1 : 0,
  )
  const digest = createHash("sha256")
  digest.update(PACKAGE_TREE_DIGEST_ABI, "utf8")
  for (const file of files) {
    const relativePath = file.relativePath
    const relativePathBytes = Buffer.from(relativePath, "utf8")
    const pathLength = Buffer.allocUnsafe(4)
    pathLength.writeUInt32BE(relativePathBytes.byteLength)
    const byteLength = Buffer.allocUnsafe(8)
    byteLength.writeBigUInt64BE(BigInt(file.bytes.byteLength))
    digest.update(pathLength)
    digest.update(relativePathBytes)
    digest.update(byteLength)
    digest.update(file.bytes)
  }
  return Object.freeze({ digest: digest.digest("hex"), files: Object.freeze(files) })
}

export async function packageDigest(root: string): Promise<string> {
  return (await capturePackageTree(root)).digest
}

/**
 * Canonical byte digest for an installed package candidate, including
 * malformed or unexpected files. This lets the control plane report exact
 * drift without treating invalid bytes as a valid package declaration.
 */
export async function installedPackageDigest(root: string): Promise<string> {
  return (await capturePackageTree(root, false)).digest
}

async function publishedSnapshotMatches(target: string, digest: string): Promise<boolean> {
  const existing = await lstatIfExists(target)
  if (!existing) return false
  if (!existing.isDirectory() || (await packageDigest(target)) !== digest) {
    throw new Error(`expert squad immutable package snapshot is corrupt: ${target}`)
  }
  return true
}

export async function writeCapturedPackage(staging: string, snapshot: PackageTreeSnapshot) {
  for (const file of snapshot.files) {
    const destination = path.join(staging, ...file.relativePath.split("/"))
    await mkdir(path.dirname(destination), { recursive: true })
    await writeFile(destination, file.bytes, { flag: "wx" })
  }
}

export async function materializeCapturedPackageSnapshot(
  snapshot: PackageTreeSnapshot,
): Promise<Readonly<{ root: string; digest: string }>> {
  return SkillReadDiagnostics.phase(
    "projection.package-publication",
    async () => {
      const metadata = { digest: snapshot.digest, fileCount: snapshot.files.length }
      const snapshotsRoot = path.join(Global.Path.data, "expert-squad-package-revisions", PACKAGE_SNAPSHOT_ABI)
      const target = path.join(snapshotsRoot, snapshot.digest)
      await mkdir(snapshotsRoot, { recursive: true })
      if (
        await SkillReadDiagnostics.phase(
          "projection.package-existing-verify",
          () => publishedSnapshotMatches(target, snapshot.digest),
          metadata,
        )
      ) {
        return Object.freeze({ root: target, digest: snapshot.digest })
      }

      const staging = await mkdtemp(path.join(snapshotsRoot, ".snapshot-"))
      const publicationMetadata = { ...metadata, stagingBasename: path.basename(staging) }
      try {
        await SkillReadDiagnostics.phase(
          "projection.package-staging-write",
          () => writeCapturedPackage(staging, snapshot),
          publicationMetadata,
        )
        for (let attempt = 1; attempt <= Flag.OPENCORVUS_FILESYSTEM_RENAME_ATTEMPTS; attempt += 1) {
          try {
            await SkillReadDiagnostics.phase(
              "projection.package-atomic-publication",
              () => Filesystem.renameNoReplace(staging, target),
              publicationMetadata,
            )
            break
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code
            const competingPublication =
              code === "EEXIST" || code === "ENOTEMPTY" || code === "EPERM" || code === "EACCES" || code === "EBUSY"
            if (!competingPublication) {
              SkillReadDiagnostics.publicationDecision(publicationMetadata, error, false)
              throw error
            }
            const verified = await SkillReadDiagnostics.phase(
              "projection.package-competing-verify",
              () => publishedSnapshotMatches(target, snapshot.digest),
              publicationMetadata,
            )
            SkillReadDiagnostics.publicationDecision(publicationMetadata, error, true, verified)
            if (verified) {
              await rm(staging, { recursive: true, force: true })
              break
            }
            const retryable = code === "EPERM" || code === "EACCES" || code === "EBUSY"
            if (!retryable || attempt === Flag.OPENCORVUS_FILESYSTEM_RENAME_ATTEMPTS) throw error
            await new Promise<void>((resolve) =>
              setTimeout(resolve, Flag.OPENCORVUS_FILESYSTEM_RENAME_DELAY_MS * attempt),
            )
          }
        }
        if (
          (await SkillReadDiagnostics.phase(
            "projection.package-final-verify",
            () => packageDigest(target),
            publicationMetadata,
          )) !== snapshot.digest
        ) {
          throw new Error(`expert squad immutable package snapshot digest mismatch: ${target}`)
        }
        return Object.freeze({ root: target, digest: snapshot.digest })
      } catch (error) {
        await rm(staging, { recursive: true, force: true })
        throw error
      }
    },
    { digest: snapshot.digest, fileCount: snapshot.files.length },
  )
}

export function capturePackageSource(root: string) {
  return SkillReadDiagnostics.phase("projection.package-source-capture", () => capturePackageTree(root))
}

/** Provisioning inspects installed bytes, not executable capability declarations. */
export async function readInstalledPackageRevision(root: string, options: { preserveSnapshot?: boolean } = {}) {
  const snapshot = await capturePackageSource(root)
  const manifestFile = snapshot.files.find((file) => file.relativePath === MANIFEST)
  if (!manifestFile) throw new Error(`Installed Expert Squad is missing ${MANIFEST}: ${root}`)
  const raw = parseJsoncText(manifestFile.bytes.toString("utf8"), path.join(root, MANIFEST))
  const identity = parseInstalledIdentity(raw, { source: "disk", root })
  if (options.preserveSnapshot) await materializeCapturedPackageSnapshot(snapshot)
  return {
    ...identity,
    packageDigest: snapshot.digest,
    root,
  }
}

export async function materializeEmbeddedPackageSnapshot(
  source: EmbeddedPackageSource,
): Promise<Readonly<{ root: string; digest: string }>> {
  const files = Object.entries(source.files)
    .map(([relativePath, content]) => ({
      relativePath,
      bytes:
        typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content.content, content.encoding),
    }))
    .sort((left, right) => left.relativePath.localeCompare(right.relativePath))
  const digest = embeddedPackageDigest(source)
  return materializeCapturedPackageSnapshot(Object.freeze({ digest, files: Object.freeze(files) }))
}

export function putUnique<T>(map: Map<string, T>, ref: string, value: T, context: string) {
  if (map.has(ref)) throw new Error(`${context}: duplicate package ref "${ref}"`)
  map.set(ref, value)
}

export function assertCanonicalRefSegment(value: string, context: string) {
  if (!RefSegment.safeParse(value).success) throw new Error(`${context}: invalid canonical ref segment "${value}"`)
}

export function relativeRefSegment(root: string, current: string, context: string): string {
  const relative = path.relative(root, current).split(path.sep).join("/")
  if (!relative || relative.startsWith("../") || relative === "..") {
    throw new Error(`${context}: SKILL.md must live inside a named skill directory`)
  }
  return relative
}

export function packageRelativeSource(packageRoot: string, source: string, context: string): string {
  const relative = path.relative(packageRoot, source).split(path.sep).join("/")
  if (!relative || relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)) {
    throw new Error(`${context}: source path escapes expert squad package root`)
  }
  return relative
}

export function sha256(content: Uint8Array | string): string {
  return createHash("sha256").update(content).digest("hex")
}

export function encodedBundleFile(bytes: Uint8Array): Skill.BundleFile {
  return isUtf8(bytes)
    ? Buffer.from(bytes).toString("utf8")
    : { encoding: "base64", content: Buffer.from(bytes).toString("base64") }
}

export function embeddedPackageFileBytes(file: Skill.BundleFile): Uint8Array {
  if (typeof file === "string") return Buffer.from(file, "utf8")
  if (file.encoding === "base64") return Buffer.from(file.content, "base64")
  return Buffer.from(file.content, "utf8")
}

export function embeddedPackageTextFile(file: Skill.BundleFile | undefined, context: string): string {
  if (file === undefined) throw new Error(`${context}: missing text file`)
  const bytes = embeddedPackageFileBytes(file)
  if (!isUtf8(bytes)) throw new Error(`${context}: expected UTF-8 text file`)
  return Buffer.from(bytes).toString("utf8")
}
