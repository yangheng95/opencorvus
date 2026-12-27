import path from "node:path"
import { fileURLToPath } from "node:url"
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import { shippedDistributionSources } from "../../opencorvus/script/website-boundary/script/expert-squad-shipped-inventory.js"
import { ExpertSquadArchive } from "../../opencorvus/script/website-boundary/src/expert-squad/archive.js"
import type { ExpertSquadRegistry } from "../../opencorvus/script/website-boundary/src/expert-squad/registry.js"

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
export const distributionOutputRoot = path.join(webRoot, ".generated", "expert-squads")
export const distributionMetadataPath = path.join(webRoot, "src", "content", "expert-squad-distribution.generated.ts")

type TrustedKey = { keyId: string; publicKeySpkiBase64: string }
type DistributionOptions = { sources: ExpertSquadRegistry.EmbeddedPackageSource[]; embeddedIdentities: Set<string> }

function trustedKeysFromEnvironment(): TrustedKey[] {
  const raw = process.env.EXPERT_SQUAD_TRUSTED_KEYS_JSON
  if (!raw) return []
  const parsed = JSON.parse(raw)
  if (!Array.isArray(parsed)) throw new Error("EXPERT_SQUAD_TRUSTED_KEYS_JSON must be an array")
  const seen = new Set<string>()
  return parsed.map((value) => {
    if (
      !value ||
      typeof value !== "object" ||
      typeof value.keyId !== "string" ||
      !/^[A-Za-z0-9._-]{1,128}$/.test(value.keyId) ||
      seen.has(value.keyId) ||
      typeof value.publicKeySpkiBase64 !== "string" ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(value.publicKeySpkiBase64)
    ) {
      throw new Error("EXPERT_SQUAD_TRUSTED_KEYS_JSON contains an invalid or duplicate key")
    }
    seen.add(value.keyId)
    return { keyId: value.keyId, publicKeySpkiBase64: value.publicKeySpkiBase64 }
  })
}

function canonicalJSON(value: unknown) {
  return `${JSON.stringify(value, null, 2)}\n`
}

function publicPath(...parts: string[]) {
  return ["expert-squads", ...parts].join("/")
}

async function writeBytes(root: string, relativePath: string, bytes: Uint8Array) {
  const target = path.join(root, ...relativePath.split("/"))
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, bytes)
}

export async function publishGeneratedText(file: string, contents: string, check: boolean) {
  const current = await readFile(file).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  })
  if (current?.equals(Buffer.from(contents))) return
  if (check) throw new Error(`Stale generated website output: ${file}`)
  await mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${crypto.randomUUID()}.tmp`
  try {
    await writeFile(temporary, contents, { flag: "wx" })
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}

async function publishDistribution(stage: string, outputRoot: string, metadataPath: string, metadata: string) {
  // A non-empty directory cannot be replaced directly on Windows. Retain the
  // previous tree until both the complete new tree and its metadata are live.
  const previous = stage + ".previous"
  let backedUp = false
  try {
    await rename(outputRoot, previous)
    backedUp = true
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error
  }
  let published = false
  try {
    await rename(stage, outputRoot)
    published = true
    await publishGeneratedText(metadataPath, metadata, false)
  } catch (error) {
    try {
      if (published) await rename(outputRoot, stage)
      if (backedUp) await rename(previous, outputRoot)
    } catch (rollback) {
      throw new AggregateError([error, rollback], `Distribution rollback failed. Inspect ${previous}`)
    }
    throw error
  }
  if (backedUp) await rm(previous, { recursive: true, force: true })
}

export async function generateExpertSquadDistribution(
  outputRoot = distributionOutputRoot,
  metadataPath = distributionMetadataPath,
  trustedKeys: TrustedKey[] | undefined = undefined,
  options: DistributionOptions = shippedDistributionSources(path.resolve(webRoot, "../..")),
  mode: "full" | "metadata" | "check" = "full",
) {
  // Deployment trust roots are projected at build time. Repository freshness
  // must be independent of the caller's deployment environment.
  const keys = trustedKeys ?? (mode === "check" ? [] : trustedKeysFromEnvironment())
  if (mode !== "full") {
    const { metadata, ...result } = await buildDistribution(options, keys)
    await publishGeneratedText(metadataPath, metadata, mode === "check")
    return { ...result, outputRoot }
  }

  await mkdir(path.dirname(outputRoot), { recursive: true })
  const stage = await mkdtemp(outputRoot + ".staging-")
  try {
    const { metadata, ...result } = await buildDistribution(options, keys, stage)
    for (const item of result.checksums) {
      const bytes = await readFile(path.join(stage, item.path.slice("expert-squads/".length)))
      if (bytes.length !== item.bytes || ExpertSquadArchive.sha256(bytes) !== item.sha256) {
        throw new Error(`Staged distribution file disagrees with its catalog: ${item.path}`)
      }
    }
    await publishDistribution(stage, outputRoot, metadataPath, metadata)
    return { ...result, outputRoot }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

async function buildDistribution(options: DistributionOptions, trustedKeys: TrustedKey[], outputRoot?: string) {
  const { embeddedIdentities } = options
  const sources = [...options.sources].sort((left, right) =>
    ExpertSquadArchive.compareUTF8(`${left.namespace}/${left.id}`, `${right.namespace}/${right.id}`),
  )
  const identities = sources.map((source) => `${source.namespace}/${source.id}`)
  if (new Set(identities).size !== identities.length) throw new Error("Shipped Expert Squad identities must be unique")

  const catalogEntries = []
  const checksums: Array<{ path: string; sha256: string; bytes: number }> = []
  for (const source of sources) {
    const archive = await ExpertSquadArchive.createFromEmbeddedSource(source)
    const archiveRelativePath = publicPath(
      "archives",
      archive.namespace,
      archive.id,
      archive.version,
      archive.packageDigest,
      `${archive.archiveSha256}.zip`,
    )
    if (outputRoot) await writeBytes(outputRoot, archiveRelativePath.slice("expert-squads/".length), archive.bytes)
    checksums.push({ path: archiveRelativePath, sha256: archive.archiveSha256, bytes: archive.bytes.byteLength })
    catalogEntries.push({
      namespace: archive.namespace,
      id: archive.id,
      version: archive.version,
      packageDigest: archive.packageDigest,
      disposition: embeddedIdentities.has(`${archive.namespace}/${archive.id}`)
        ? "embedded_already_available"
        : "bundled_market_importable",
      archive: {
        path: `/${archiveRelativePath}`,
        sha256: archive.archiveSha256,
        bytes: archive.bytes.byteLength,
        files: archive.fileCount,
      },
    })
  }

  const catalog = {
    protocol: "opencorvus/expert-squad-static-catalog@1",
    resources: {
      total: sources.length,
      embeddedAlreadyAvailable: identities.filter((identity) => embeddedIdentities.has(identity)).length,
      bundledMarketImportable: identities.filter((identity) => !embeddedIdentities.has(identity)).length,
    },
    packages: catalogEntries,
  }
  const catalogBytes = Buffer.from(canonicalJSON(catalog), "utf8")
  const catalogSha256 = ExpertSquadArchive.sha256(catalogBytes)
  const catalogRelativePath = publicPath("catalogs", `${catalogSha256}.json`)
  if (outputRoot) await writeBytes(outputRoot, catalogRelativePath.slice("expert-squads/".length), catalogBytes)
  checksums.push({ path: catalogRelativePath, sha256: catalogSha256, bytes: catalogBytes.byteLength })

  const publicationInput = {
    protocol: "opencorvus/expert-squad-publication-input@1",
    catalog: { path: `/${catalogRelativePath}`, sha256: catalogSha256, bytes: catalogBytes.byteLength },
    resources: catalog.resources,
  }
  const publicationInputBytes = Buffer.from(canonicalJSON(publicationInput), "utf8")
  const publicationInputPath = "publication-input.json"
  if (outputRoot) await writeBytes(outputRoot, publicationInputPath, publicationInputBytes)
  checksums.push({
    path: publicPath(publicationInputPath),
    sha256: ExpertSquadArchive.sha256(publicationInputBytes),
    bytes: publicationInputBytes.byteLength,
  })

  checksums.sort((left, right) => ExpertSquadArchive.compareUTF8(left.path, right.path))
  const checksumText = `${checksums.map((item) => `${item.sha256}  ${item.path}`).join("\n")}\n`
  if (outputRoot) await writeFile(path.join(outputRoot, "SHA256SUMS"), checksumText)

  const metadata = [
    "// Auto-generated by script/generate-expert-squad-distribution.ts.",
    "// The final signed bundle path is resolved at runtime from /expert-squads/catalog.json.",
    `export const generatedExpertSquadDistribution = ${JSON.stringify(
      {
        ...catalog.resources,
        catalogSha256,
        catalogPath: `/${catalogRelativePath}`,
        catalogBytes: catalogBytes.byteLength,
        trustedKeys,
      },
      null,
      2,
    )} as const`,
    "",
  ].join("\n")

  return { catalog, catalogSha256, catalogPath: `/${catalogRelativePath}`, checksums, metadata }
}

if (import.meta.main) {
  const result = await generateExpertSquadDistribution(
    undefined,
    undefined,
    undefined,
    undefined,
    process.argv.includes("--check") ? "check" : process.argv.includes("--metadata-only") ? "metadata" : "full",
  )
  console.log(
    JSON.stringify({
      catalogSha256: result.catalogSha256,
      resources: result.catalog.resources,
      files: result.checksums.length + 1,
      outputRoot: result.outputRoot,
    }),
  )
}
