import { sha256 } from "./website-registry-schema"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js"
import { ExpertSquadArchive } from "../../../opencorvus/script/website-boundary/src/expert-squad/archive.js"
import { loadEmbeddedPackageDeclaration } from "../../../opencorvus/script/website-boundary/src/expert-squad/registry/embedded.js"
import type { EmbeddedPackageSource } from "../../../opencorvus/script/website-boundary/src/expert-squad/registry/contract.js"
import { projectExpertSquadFacts } from "./expert-squad-facts"
import {
  WebsiteRegistryIntegrityError,
  canonicalWebsiteRegistryJSON,
  registryDigest,
  websiteRegistryFacts,
  type WebsiteRegistrySeed,
  type WebsiteRegistrySeedPackage,
} from "./website-registry-contract"

function distributionFile(sourceRoot: string, publicPath: string) {
  const relative = publicPath.replace(/^\/+/, "")
  const resolved = path.resolve(sourceRoot, ...relative.split("/"))
  const root = `${path.resolve(sourceRoot)}${path.sep}`
  if (!resolved.startsWith(root))
    throw new WebsiteRegistryIntegrityError(`Distribution path escapes its root: ${publicPath}`)
  return resolved
}

async function factsFromArchive(entry: WebsiteRegistrySeedPackage, bytes: Uint8Array) {
  const reader = new ZipReader(new Uint8ArrayReader(bytes))
  try {
    const entries = await reader.getEntries()
    const prefix = `${entry.identity.namespace}/${entry.identity.id}/`
    const seen = new Set<string>()
    const members = entries.map((member) => {
      if (member.directory || !member.filename.startsWith(prefix)) {
        throw new WebsiteRegistryIntegrityError(`Archive ${prefix} contains a non-package entry: ${member.filename}`)
      }
      try {
        const name = ExpertSquadArchive.canonicalEntryPath(member.filename.slice(prefix.length), seen)
        return { member, name }
      } catch (cause) {
        throw new WebsiteRegistryIntegrityError(`Invalid archive entry ${member.filename}: ${String(cause)}`, { cause })
      }
    })
    if (members.length !== entry.archive.files) {
      throw new WebsiteRegistryIntegrityError(
        `Archive file count mismatch for ${prefix}: expected ${entry.archive.files}, received ${members.length}`,
      )
    }
    const files: EmbeddedPackageSource["files"] = Object.create(null)
    for (const { member, name } of members) {
      if (!member.getData) throw new WebsiteRegistryIntegrityError(`Archive entry could not be read: ${member.filename}`)
      const content = await member.getData(new Uint8ArrayWriter())
      files[name] = { content: Buffer.from(content).toString("base64"), encoding: "base64" }
    }
    const declaration = loadEmbeddedPackageDeclaration({
      namespace: entry.identity.namespace,
      id: entry.identity.id,
      files,
    })
    return projectExpertSquadFacts(declaration)
  } finally {
    await reader.close()
  }
}

export async function validateWebsiteRegistrySeed(seed: WebsiteRegistrySeed, sourceRoot: string) {
  if (seed.resources.total !== seed.packages.length) {
    throw new WebsiteRegistryIntegrityError(
      `Registry seed declares ${seed.resources.total} resources but contains ${seed.packages.length} packages`,
    )
  }
  const dispositionTotals = seed.packages.reduce(
    (totals, entry) => {
      totals[entry.disposition] += 1
      return totals
    },
    { embedded_already_available: 0, bundled_market_importable: 0 },
  )
  if (
    dispositionTotals.embedded_already_available !== seed.resources.embeddedAlreadyAvailable ||
    dispositionTotals.bundled_market_importable !== seed.resources.bundledMarketImportable
  ) {
    throw new WebsiteRegistryIntegrityError("Registry seed disposition totals disagree with its resource summary")
  }

  const catalogBytes = new Uint8Array(await readFile(distributionFile(sourceRoot, seed.catalog.path)))
  if (catalogBytes.byteLength !== seed.catalog.bytes || sha256(catalogBytes) !== seed.catalog.sha256) {
    throw new WebsiteRegistryIntegrityError("Registry seed catalog bytes do not match the declared publication digest")
  }
  type CatalogEntry = {
    namespace: string
    id: string
    version: string
    packageDigest: string
    disposition: WebsiteRegistrySeedPackage["disposition"]
    archive: WebsiteRegistrySeedPackage["archive"]
  }
  const catalog = JSON.parse(Buffer.from(catalogBytes).toString("utf8")) as {
    protocol?: unknown
    resources?: unknown
    packages?: CatalogEntry[]
  }
  if (
    catalog.protocol !== "opencorvus/expert-squad-static-catalog@1" ||
    canonicalWebsiteRegistryJSON(catalog.resources) !== canonicalWebsiteRegistryJSON(seed.resources) ||
    !Array.isArray(catalog.packages) ||
    catalog.packages.length !== seed.resources.total
  ) {
    throw new WebsiteRegistryIntegrityError(
      "Signed catalog header or resource summary disagrees with the Registry seed",
    )
  }
  const catalogEntries = new Map(catalog.packages.map((item) => [`${item.namespace}/${item.id}`, item] as const))
  if (catalogEntries.size !== catalog.packages.length) {
    throw new WebsiteRegistryIntegrityError("Signed catalog contains duplicate package identities")
  }
  const seenVersions = new Set<string>()
  const validated = []
  for (const entry of seed.packages) {
    const versionKey = `${entry.identity.namespace}/${entry.identity.id}@${entry.identity.version}`
    if (seenVersions.has(versionKey))
      throw new WebsiteRegistryIntegrityError(`Duplicate immutable revision: ${versionKey}`)
    seenVersions.add(versionKey)
    const archiveBytes = new Uint8Array(await readFile(distributionFile(sourceRoot, entry.archive.path)))
    if (archiveBytes.byteLength !== entry.archive.bytes || sha256(archiveBytes) !== entry.archive.sha256) {
      throw new WebsiteRegistryIntegrityError(`Archive bytes do not match the seed for ${versionKey}`)
    }
    const catalogEntry = catalogEntries.get(`${entry.identity.namespace}/${entry.identity.id}`)
    const expectedCatalogEntry: CatalogEntry = {
      namespace: entry.identity.namespace,
      id: entry.identity.id,
      version: entry.identity.version,
      packageDigest: entry.identity.digest,
      disposition: entry.disposition,
      archive: entry.archive,
    }
    if (
      !catalogEntry ||
      canonicalWebsiteRegistryJSON(catalogEntry) !== canonicalWebsiteRegistryJSON(expectedCatalogEntry)
    ) {
      throw new WebsiteRegistryIntegrityError(`Signed catalog binding disagrees with the seed for ${versionKey}`)
    }
    const { projectedCapabilities, ...archiveFacts } = await factsFromArchive(entry, archiveBytes)
    const intrinsic = websiteRegistryFacts(entry)
    if (
      registryDigest(archiveFacts) !== entry.factsSha256 ||
      canonicalWebsiteRegistryJSON(archiveFacts) !== canonicalWebsiteRegistryJSON(intrinsic) ||
      canonicalWebsiteRegistryJSON(projectedCapabilities) !== canonicalWebsiteRegistryJSON(entry.projectedCapabilities)
    ) {
      throw new WebsiteRegistryIntegrityError(`Archive-derived facts disagree with the seed for ${versionKey}`)
    }
    // Translations are supplied by the signed website release, independently
    // of the package ZIP. Keep a deterministic order for storage and replay.
    if (entry.locales[0]?.locale !== "en" || entry.locales[1]?.locale !== "zh-CN") {
      throw new WebsiteRegistryIntegrityError(`Expected en and zh-CN projections for ${versionKey}`)
    }
    validated.push({ entry, archiveBytes })
  }
  if (catalogEntries.size !== validated.length) {
    throw new WebsiteRegistryIntegrityError("Signed catalog and registry seed contain different package identities")
  }
  return { seed, catalogBytes, packages: validated }
}
