import { createHash } from "node:crypto"
import type { PublicSquadRecord } from "../content/public-market"
import { z } from "zod"

export function canonicalWebsiteRegistryJSON(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(normalize)
    if (!input || typeof input !== "object") return input
    return Object.fromEntries(
      Object.entries(input as Record<string, unknown>)
        .sort(([left], [right]) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")))
        .map(([key, item]) => [key, normalize(item)]),
    )
  }
  return JSON.stringify(normalize(value))
}

const sha256 = z.string().regex(/^[a-f0-9]{64}$/)
const identifier = z.string().min(1).max(128)

const workflowNodeSchema = z.object({
  id: identifier,
  agentID: identifier,
  description: z.string(),
  dependsOn: z.array(identifier),
  localizedDescription: z.object({ root: z.string(), "zh-cn": z.string() }),
})

const dispositionSchema = z.enum(["embedded_already_available", "bundled_market_importable"])

const websiteRegistryPackageSchema = z.object({
  identity: z.object({
    namespace: identifier,
    id: identifier,
    version: z.string().min(1).max(128),
    digest: sha256,
  }),
  name: z.string().min(1),
  label: z.string().min(1),
  description: z.string(),
  selectorSummary: z.string(),
  pillars: z.array(z.enum(["code", "work"])).min(1),
  agents: z.array(
    z.object({
      id: identifier,
      label: z.string().min(1),
      description: z.string().optional(),
      baseRole: identifier,
      displayLabel: z.object({ root: z.string().min(1), "zh-cn": z.string().min(1) }),
      localizedDescription: z.object({ root: z.string().optional(), "zh-cn": z.string().optional() }),
    }),
  ),
  workflows: z.array(
    z.object({
      id: identifier,
      label: z.string().min(1),
      description: z.string(),
      displayLabel: z.object({ root: z.string().min(1), "zh-cn": z.string().min(1) }),
      localizedDescription: z.object({ root: z.string(), "zh-cn": z.string() }),
      nodes: z.array(workflowNodeSchema),
    }),
  ),
  projectedCapabilities: z.object({
    skills: z.number().int().nonnegative(),
    tools: z.number().int().nonnegative(),
    mcp: z.number().int().nonnegative(),
  }),
  packageOwnedCapabilities: z.object({
    skills: z.number().int().nonnegative(),
    tools: z.number().int().nonnegative(),
    mcp: z.number().int().nonnegative(),
  }),
  configuration: z.object({ fields: z.number().int().nonnegative(), required: z.number().int().nonnegative() }),
  disposition: dispositionSchema,
  archive: z.object({
    path: z.string().startsWith("/expert-squads/archives/"),
    sha256,
    bytes: z.number().int().positive(),
    files: z.number().int().positive(),
  }),
  locales: z
    .array(
      z.object({
        locale: z.enum(["en", "zh-CN"]),
        label: z.string().min(1),
        description: z.string(),
        selectorSummary: z.string(),
      }),
    )
    .length(2),
  factsSha256: sha256,
})

export const websiteRegistrySeedSchema = z.object({
  protocol: z.literal("opencorvus/website-registry-seed@1"),
  schemaVersion: z.literal(1),
  catalog: z.object({
    path: z.string().startsWith("/expert-squads/catalogs/"),
    sha256,
    bytes: z.number().int().positive(),
  }),
  resources: z.object({
    total: z.number().int().positive(),
    embeddedAlreadyAvailable: z.number().int().nonnegative(),
    bundledMarketImportable: z.number().int().nonnegative(),
  }),
  packages: z.array(websiteRegistryPackageSchema).min(1),
})

export type WebsiteRegistrySeed = z.infer<typeof websiteRegistrySeedSchema>
export type WebsiteRegistrySeedPackage = WebsiteRegistrySeed["packages"][number]

// A revision contains only facts supplied by the package. Expanded platform
// capability sets, distribution metadata and both display languages belong
// to a publication. In particular, root display text may differ from the manifest.
type Projection = Omit<WebsiteRegistrySeedPackage, "factsSha256">

export function websiteRegistryFacts({
  identity,
  name,
  label,
  description,
  selectorSummary,
  pillars,
  agents,
  workflows,
  packageOwnedCapabilities,
  configuration,
}: Projection) {
  return {
    identity,
    name,
    label,
    description,
    selectorSummary,
    pillars,
    packageOwnedCapabilities,
    configuration,
    agents: agents.map(({ id, label, description, baseRole }) => ({ id, label, description, baseRole })),
    workflows: workflows.map(({ id, label, description, nodes }) => ({
      id,
      label,
      description,
      nodes: nodes.map(({ id, agentID, description, dependsOn }) => ({ id, agentID, description, dependsOn })),
    })),
  }
}

export function websiteRegistryProjection(
  record: PublicSquadRecord,
  disposition: string,
  archive: Projection["archive"],
): Projection {
  return {
    identity: record.identity,
    name: record.name,
    label: record.label,
    description: record.canonicalDescription,
    selectorSummary: record.canonicalSelectorSummary,
    pillars: [...record.pillars],
    agents: [...record.agents],
    workflows: record.workflows.map((workflow) => ({
      ...workflow,
      nodes: workflow.nodes.map((node) => ({ ...node, dependsOn: [...node.dependsOn] })),
    })),
    projectedCapabilities: record.projectedCapabilities,
    packageOwnedCapabilities: record.packageOwnedCapabilities,
    configuration: record.configuration,
    disposition: dispositionSchema.parse(disposition),
    archive,
    locales: [
      {
        locale: "en",
        label: record.displayLabel.root,
        description: record.description.root,
        selectorSummary: record.selectorSummary.root,
      },
      {
        locale: "zh-CN",
        label: record.displayLabel["zh-cn"],
        description: record.description["zh-cn"],
        selectorSummary: record.selectorSummary["zh-cn"],
      },
    ],
  }
}

export function registryDigest(value: unknown) {
  return createHash("sha256").update(canonicalWebsiteRegistryJSON(value)).digest("hex")
}

export type ValidatedWebsiteRegistrySeed = {
  seed: WebsiteRegistrySeed
  catalogBytes: Uint8Array
  packages: Array<{ entry: WebsiteRegistrySeedPackage; archiveBytes: Uint8Array }>
}

export type WebsitePublicationSummary = {
  id: number
  catalogSha256: string
  total: number
  embeddedAlreadyAvailable: number
  bundledMarketImportable: number
  activatedAt: string
}

export type WebsiteArchiveDescriptor = {
  revisionID: number
  sha256: string
  bytes: number
  relativePath: string
  filename: string
}

export class WebsiteRegistryConflictError extends Error {
  override readonly name = "WebsiteRegistryConflictError"
}

export class WebsiteRegistryIntegrityError extends Error {
  override readonly name = "WebsiteRegistryIntegrityError"
}

export const squadParams = websiteRegistryPackageSchema.shape.identity.pick({ namespace: true, id: true })
export const archiveParams = squadParams.extend({
  version: websiteRegistryPackageSchema.shape.identity.shape.version,
  packageDigest: websiteRegistryPackageSchema.shape.identity.shape.digest,
})
export class WebsiteRegistryMissingError extends Error {}
export class WebsiteRegistryStorageError extends Error {}
export class WebsiteRegistryCounterError extends Error {}
