import path from "node:path"
import { mkdir, open, readFile, rm } from "node:fs/promises"
import { RegistryConnection } from "./website-registry-connection"
import { prepareForAtomicSwap, backup } from "./website-registry-maintenance"
import { archive, archiveResponse } from "./website-registry-archives"
import { importValidatedPublication, activePublication } from "./website-registry-publication"
import { squads, squad, projectRepresentation } from "./website-registry-representation"
import { viewSummary, recordView } from "./website-registry-views"
import { readiness } from "./website-registry-integrity"
import {
  websiteRegistrySeedSchema,
  type ValidatedWebsiteRegistrySeed,
  type WebsiteArchiveDescriptor,
  WebsiteRegistryIntegrityError,
} from "./website-registry-contract"

export { inspectWebsiteRegistrySchema, SCHEMA_CHECKSUM, LEGACY_SCHEMA_CHECKSUM } from "./website-registry-schema"
export { registryResponse } from "./website-registry-representation"
export type { WebsiteViewSummary } from "./website-registry-views"

export class WebsiteRegistry extends RegistryConnection {
  private constructor(databasePath: string, dataRoot: string, create: boolean) {
    super(databasePath, dataRoot, create)
  }

  static async open(databasePath: string, dataRoot: string) {
    return new WebsiteRegistry(databasePath, dataRoot, false)
  }
  static async provision(databasePath: string, dataRoot: string) {
    await mkdir(path.dirname(databasePath), { recursive: true })
    await mkdir(dataRoot, { recursive: true })
    const file = await open(databasePath, "wx", 0o600)
    await file.close()
    try {
      return new WebsiteRegistry(databasePath, dataRoot, true)
    } catch (error) {
      await rm(databasePath, { force: true })
      throw error
    }
  }

  publication() {
    return activePublication(this)
  }
  squads() {
    return squads(this)
  }
  squad(namespace: string, id: string) {
    return squad(this, namespace, id)
  }
  representation(
    locale: "root" | "zh-cn",
    selection: { namespace: string; id: string } | { limit: number; offset: number },
  ) {
    return projectRepresentation(this, locale, selection)
  }
  importValidatedPublication(validated: ValidatedWebsiteRegistrySeed) {
    return importValidatedPublication(this, validated)
  }
  archive(namespace: string, id: string, version: string, digest: string) {
    return archive(this, namespace, id, version, digest)
  }
  archiveResponse(descriptor: WebsiteArchiveDescriptor, method: "GET" | "HEAD" = "GET") {
    return archiveResponse(this, descriptor, method)
  }
  viewSummary(now?: number) {
    return viewSummary(this, now)
  }
  recordView(now?: number) {
    return recordView(this, now)
  }
  readiness() {
    return readiness(this)
  }
  backup(target: string) {
    return backup(this, target)
  }
  prepareForAtomicSwap() {
    return prepareForAtomicSwap(this)
  }
}

let runtimeRegistry: Promise<WebsiteRegistry> | undefined

function websiteRegistryPaths() {
  const production = process.env.NODE_ENV === "production"
  const databasePath = process.env.OPENCORVUS_WEB_REGISTRY_DB
  const dataRoot = process.env.OPENCORVUS_WEB_REGISTRY_DATA
  if (production && (!databasePath || !dataRoot)) {
    throw new WebsiteRegistryIntegrityError(
      "Production requires OPENCORVUS_WEB_REGISTRY_DB and OPENCORVUS_WEB_REGISTRY_DATA",
    )
  }
  return {
    databasePath: path.resolve(
      databasePath ?? path.join(process.cwd(), ".generated", "website-registry-publication.sqlite3"),
    ),
    dataRoot: path.resolve(dataRoot ?? path.join(process.cwd(), ".generated", "website-registry-data")),
  }
}

export function getWebsiteRegistry() {
  const paths = websiteRegistryPaths()
  runtimeRegistry ??= WebsiteRegistry.open(paths.databasePath, paths.dataRoot).catch((error) => {
    runtimeRegistry = undefined
    throw error
  })
  return runtimeRegistry
}

export async function readWebsiteRegistrySeed(seedFile: string) {
  return websiteRegistrySeedSchema.parse(JSON.parse(await readFile(seedFile, "utf8")))
}
