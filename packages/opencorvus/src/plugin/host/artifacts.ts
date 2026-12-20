import { createHash, randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"
import path from "node:path"
import { Instance } from "../../project/instance"
import { realpath, lstat, mkdir, readFile, writeFile, rename, rm, readdir, chmod } from "node:fs/promises"
import { Global } from "@/global"
import { compareCanonicalStrings } from "@/util/canonical-digest"
import z from "zod"

const PLUGIN_ARTIFACT_MAX_FILES = 20_000
const PLUGIN_ARTIFACT_MAX_BYTES = 512 * 1024 * 1024
export type PluginModuleArtifact = Readonly<{
  entry: string
  revision: string
  bytes: Buffer
}>

type CapturedPluginResourceEntry =
  | Readonly<{ kind: "directory"; relative: string }>
  | Readonly<{ kind: "file"; relative: string; mode: number; bytes: Buffer }>

type CapturedPluginResource = Readonly<{
  rootKind: "directory" | "file"
  digest: string
  entries: readonly CapturedPluginResourceEntry[]
}>

function bytesSHA256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

async function pluginModuleEntry(specifier: string): Promise<string> {
  let candidate = specifier.startsWith("file://") ? fileURLToPath(specifier) : specifier
  try {
    if (!path.isAbsolute(candidate)) candidate = await Bun.resolve(candidate, Instance.directory)
    const resolved = await realpath(candidate)
    const stat = await lstat(resolved)
    if (stat.isFile()) return resolved
    if (!stat.isDirectory()) throw new Error("resolved entry is not a file or directory")
    return realpath(await Bun.resolve(resolved, Instance.directory))
  } catch (cause) {
    throw new Error(`Plugin module ${specifier} has no Bun-resolvable deployment entry`, { cause })
  }
}

export async function buildPluginModuleArtifact(specifier: string): Promise<PluginModuleArtifact> {
  const entry = await pluginModuleEntry(specifier)
  const build = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    format: "esm",
    metafile: true,
    splitting: false,
    packages: "bundle",
  })
  if (!build.success) {
    throw new Error(
      `Plugin module ${specifier} could not be materialized by the Bun loader: ${build.logs.map((log) => log.message).join("; ")}`,
    )
  }
  if (!build.metafile) throw new Error(`Plugin module ${specifier} build produced no module graph`)
  if (build.outputs.length !== 1) {
    throw new Error(`Plugin module ${specifier} build produced ${build.outputs.length} outputs; expected one`)
  }
  const bytes = Buffer.from(await build.outputs[0]!.arrayBuffer())
  const inputCount = Object.keys(build.metafile.inputs).length
  if (inputCount > PLUGIN_ARTIFACT_MAX_FILES || bytes.byteLength > PLUGIN_ARTIFACT_MAX_BYTES) {
    throw new Error(
      `Plugin module artifact exceeds ${PLUGIN_ARTIFACT_MAX_FILES} inputs or ${PLUGIN_ARTIFACT_MAX_BYTES} output bytes`,
    )
  }
  return Object.freeze({ entry, revision: bytesSHA256(bytes), bytes })
}

const pluginModulePublications = new Map<string, Promise<string>>()

export async function publishPluginModuleArtifact(artifact: PluginModuleArtifact): Promise<string> {
  const active = pluginModulePublications.get(artifact.revision)
  if (active) return active
  const publication = (async () => {
    // Compiled Bun caches directory entries after an import. Publish each new
    // immutable revision in its own directory before resolving that directory.
    const outdir = path.join(Global.Path.cache, "plugin-modules", "bundle-v1", artifact.revision)
    const target = path.join(outdir, "index.mjs")
    await mkdir(outdir, { recursive: true })
    const existing = await readFile(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw error
    })
    if (existing) {
      if (bytesSHA256(existing) !== artifact.revision) {
        throw new Error(`Plugin module content-addressed cache is corrupt at ${target}`)
      }
      return realpath(target)
    }
    const temporary = path.join(outdir, `.${artifact.revision}.${process.pid}.${randomUUID()}.tmp`)
    await writeFile(temporary, artifact.bytes, { flag: "wx" })
    try {
      await rename(temporary, target)
    } catch (error) {
      const winner = await readFile(target).catch((readError: NodeJS.ErrnoException) => {
        if (readError.code === "ENOENT") return undefined
        throw readError
      })
      if (!winner || bytesSHA256(winner) !== artifact.revision) throw error
    } finally {
      await rm(temporary, { force: true })
    }
    return realpath(target)
  })()
  pluginModulePublications.set(artifact.revision, publication)
  try {
    return await publication
  } finally {
    pluginModulePublications.delete(artifact.revision)
  }
}

export async function capturePluginResource(
  source: string,
  budget: { files: number; bytes: number },
): Promise<CapturedPluginResource> {
  const root = await realpath(source)
  const rootStat = await lstat(root)
  const rootKind = rootStat.isDirectory() ? "directory" : rootStat.isFile() ? "file" : undefined
  if (!rootKind) throw new Error(`Unsupported Plugin resource artifact: ${source}`)
  const captured: CapturedPluginResourceEntry[] = []
  const visit = async (absolute: string, relative: string, ancestors: ReadonlySet<string>): Promise<void> => {
    const stat = await lstat(absolute)
    if (stat.isSymbolicLink()) {
      const target = await realpath(absolute)
      if (ancestors.has(target)) throw new Error(`Plugin resource contains a symlink cycle at ${relative || "."}`)
      await visit(target, relative, new Set([...ancestors, target]))
      return
    }
    if (stat.isDirectory()) {
      captured.push(Object.freeze({ kind: "directory", relative }))
      const children = (await readdir(absolute, { withFileTypes: true })).sort((left, right) =>
        compareCanonicalStrings(left.name, right.name),
      )
      for (const child of children) {
        await visit(path.join(absolute, child.name), relative ? `${relative}/${child.name}` : child.name, ancestors)
      }
      return
    }
    if (!stat.isFile()) throw new Error(`Unsupported Plugin resource entry: ${absolute}`)
    const bytes = await readFile(absolute)
    budget.files++
    budget.bytes += bytes.byteLength
    if (budget.files > PLUGIN_ARTIFACT_MAX_FILES || budget.bytes > PLUGIN_ARTIFACT_MAX_BYTES) {
      throw new Error(
        `Plugin resources exceed ${PLUGIN_ARTIFACT_MAX_FILES} files or ${PLUGIN_ARTIFACT_MAX_BYTES} bytes`,
      )
    }
    captured.push(Object.freeze({ kind: "file", relative, mode: stat.mode & 0o777, bytes }))
  }
  await visit(root, "", new Set([root]))
  const hash = createHash("sha256").update(`plugin-resource-artifact-v1\0${rootKind}\0`)
  for (const entry of captured) {
    hash.update(`${entry.kind === "directory" ? "d" : "f"}\0${entry.relative}\0`)
    if (entry.kind === "file") {
      hash.update(`${entry.mode}\0${entry.bytes.byteLength}\0`)
      hash.update(entry.bytes)
    }
  }
  return Object.freeze({ rootKind, digest: hash.digest("hex"), entries: Object.freeze(captured) })
}

function pluginResourcePayloadPath(root: string, kind: CapturedPluginResource["rootKind"]): string {
  return path.join(root, kind === "directory" ? "directory" : "file")
}

async function writeCapturedPluginResource(root: string, captured: CapturedPluginResource): Promise<string> {
  const payload = pluginResourcePayloadPath(root, captured.rootKind)
  if (captured.rootKind === "directory") await mkdir(payload, { recursive: true })
  for (const entry of captured.entries) {
    const target = entry.relative ? path.join(payload, ...entry.relative.split("/")) : payload
    if (entry.kind === "directory") {
      await mkdir(target, { recursive: true })
      continue
    }
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, entry.bytes, { flag: "wx", mode: entry.mode })
    await chmod(target, entry.mode)
  }
  await writeFile(
    path.join(root, "receipt.json"),
    `${JSON.stringify({ schema_version: 1, digest: captured.digest, root_kind: captured.rootKind })}\n`,
    { flag: "wx" },
  )
  return payload
}

async function verifyPublishedPluginResource(
  root: string,
  expected: CapturedPluginResource,
): Promise<string | undefined> {
  const receipt = await readFile(path.join(root, "receipt.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  if (!receipt) return undefined
  const parsed = z
    .object({
      schema_version: z.literal(1),
      digest: z.string().regex(/^[a-f0-9]{64}$/),
      root_kind: z.enum(["directory", "file"]),
    })
    .strict()
    .safeParse(JSON.parse(receipt))
  if (!parsed.success || parsed.data.digest !== expected.digest || parsed.data.root_kind !== expected.rootKind) {
    throw new Error(`Plugin resource content-addressed cache receipt is corrupt at ${root}`)
  }
  const payload = pluginResourcePayloadPath(root, expected.rootKind)
  const verified = await capturePluginResource(payload, { files: 0, bytes: 0 })
  if (verified.digest !== expected.digest) {
    throw new Error(`Plugin resource content-addressed cache payload is corrupt at ${payload}`)
  }
  return payload
}

const pluginResourcePublications = new Map<string, Promise<string>>()

export async function publishPluginResource(captured: CapturedPluginResource, resourceID: string): Promise<string> {
  const active = pluginResourcePublications.get(captured.digest)
  if (active) return active
  const publication = (async () => {
    const outdir = path.join(Global.Path.cache, "plugin-resources", "snapshot-v1")
    const target = path.join(outdir, captured.digest)
    await mkdir(outdir, { recursive: true })
    const existing = await verifyPublishedPluginResource(target, captured)
    if (existing) return existing
    const staging = path.join(outdir, `.${captured.digest}.${process.pid}.${randomUUID()}.tmp`)
    await mkdir(staging, { recursive: false })
    try {
      await writeCapturedPluginResource(staging, captured)
      try {
        await rename(staging, target)
      } catch (error) {
        const winner = await verifyPublishedPluginResource(target, captured)
        if (!winner) throw error
      }
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
    const published = await verifyPublishedPluginResource(target, captured)
    if (!published) throw new Error(`Plugin resource ${resourceID} was not published at ${target}`)
    return published
  })()
  pluginResourcePublications.set(captured.digest, publication)
  try {
    return await publication
  } finally {
    pluginResourcePublications.delete(captured.digest)
  }
}

async function pluginModuleRevision(specifier: string): Promise<string> {
  return (await buildPluginModuleArtifact(specifier)).revision
}

export namespace TestHooks {
  export let afterModuleArtifactBuilt:
    | ((input: { specifier: string; revision: string }) => void | Promise<void>)
    | undefined

  export function moduleRevision(specifier: string): Promise<string> {
    return pluginModuleRevision(specifier)
  }
}
