import { cp, lstat, open, readdir, rm } from "node:fs/promises"
import path from "node:path"
import { digestFilesystemTree } from "@opencorvus-ai/util/durable-publication"
import { Filesystem } from "@/util/filesystem"
import z from "zod"

export const KIND = "preservation"
export type Journal = {
  operationID: string
  target: string
  backup: string
  staging: string
  discard: string
  installationScope: string
  id: string
  databaseAuthority?: string
}
export const ResourceKeys = ["target", "backup", "staging", "discard"] as const
export type ResourceKey = (typeof ResourceKeys)[number]
const Observation = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("absent") }).strict(),
  z.object({ kind: z.literal("present"), treeDigest: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
])
type Observation = z.infer<typeof Observation>
export const Observations = z
  .object({ target: Observation, backup: Observation, staging: Observation, discard: Observation })
  .strict()
export const Disposition = z.enum(["commit_receipt_unavailable", "committed_revision_changed"])
export const Context = z
  .object({
    disposition: Disposition,
    commitReceiptIdentity: z
      .object({ taskID: z.string().min(1), artifactID: z.string().min(1) })
      .strict()
      .optional(),
    targetRevision: z
      .object({
        expectedPackageDigest: z.string().regex(/^[a-f0-9]{64}$/),
        observedPackageDigest: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .nullable(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.disposition === "committed_revision_changed" && (!value.commitReceiptIdentity || !value.targetRevision))
      context.addIssue({
        code: "custom",
        message: "Committed revision change requires its exact receipt and revision observations",
      })
  })
export type Context = z.infer<typeof Context>
const Asset = z
  .object({
    source: z.string(),
    destination: z.string(),
    observation: Observation,
    destinationObservation: Observation,
    operation: z.enum(["retain", "copy", "move"]),
    classification: z.enum(["expected", "observed_source", "observed_destination"]),
  })
  .strict()
type Asset = z.infer<typeof Asset>
export const ResourcePlan = z
  .object({
    source: z.string(),
    destination: z.string(),
    expectedObservation: Observation,
    sourceObservation: Observation,
    destinationObservation: Observation,
    additionalDestinationObservation: Observation,
    expectedObservationAvailable: z.boolean(),
    assets: z.array(Asset),
  })
  .strict()
export type ResourcePlan = z.infer<typeof ResourcePlan>
export const Plan = z
  .object({
    protocol: z.literal("opencorvus/expert-squad-mutation-resource-plan@2"),
    originalProtocol: z.enum([
      "opencorvus/expert-squad-mutation-preservation@1",
      "opencorvus/expert-squad-mutation-preservation@2",
    ]),
    context: Context,
    resources: z
      .object({ target: ResourcePlan, backup: ResourcePlan, staging: ResourcePlan, discard: ResourcePlan })
      .strict(),
  })
  .strict()
export type Plan = z.infer<typeof Plan>
const AssetObservation = z
  .object({
    resource: z.string(),
    observation: Observation,
    currentObservation: Observation,
    classification: Asset.shape.classification,
  })
  .strict()
export const ResourceObservation = z
  .object({
    protocol: z.literal("opencorvus/expert-squad-mutation-resource-observation@2"),
    resourcePlanSequence: z.number().int().positive(),
    resource: z.enum(ResourceKeys),
    previousObservationSequence: z.number().int().positive().nullable(),
    plan: ResourcePlan,
    priorAssets: z.array(AssetObservation),
  })
  .strict()
export type ResourceObservation = z.infer<typeof ResourceObservation> & { sequence: number }

export function sameObservation(left: Observation, right: Observation) {
  return left.kind === "absent"
    ? right.kind === "absent"
    : right.kind === "present" && left.treeDigest === right.treeDigest
}

export function sameFact(left: unknown, right: unknown): boolean {
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return left === right
  if (Array.isArray(left) || Array.isArray(right))
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameFact(value, right[index]))
    )
  const a = Object.entries(left),
    b = Object.entries(right)
  return (
    a.length === b.length &&
    a.every(([key, value]) => Object.hasOwn(right, key) && sameFact(value, (right as Record<string, unknown>)[key]))
  )
}

export function planResource(
  key: ResourceKey,
  journal: Journal,
  resources: string,
  expectedObservation: Observation,
  sourceObservation: Observation,
  destinationObservation: Observation,
  additionalDestinationObservation: Observation,
  observationSequence?: number,
): ResourcePlan {
  const source = journal[key],
    destination = path.join(resources, key)
  const assets: Asset[] = []
  if (destinationObservation.kind === "present")
    assets.push({
      source: destination,
      destination,
      observation: destinationObservation,
      destinationObservation,
      operation: "retain",
      classification: sameObservation(expectedObservation, destinationObservation)
        ? "expected"
        : "observed_destination",
    })
  if (sourceObservation.kind === "present") {
    // An existing exact archive wins. A changed live target is a separate
    // observation, never a replacement for the original archived tree.
    const repeatedLiveTarget = key === "target" && sameObservation(sourceObservation, destinationObservation)
    if (!repeatedLiveTarget) {
      const classification = sameObservation(expectedObservation, sourceObservation) ? "expected" : "observed_source"
      const suffix = classification === "expected" ? "expected" : "observed"
      const primary = destinationObservation.kind === "absent" && classification === "expected"
      assets.push({
        source,
        destination: primary
          ? destination
          : path.join(
              resources,
              `${key}-${suffix}${observationSequence === undefined ? "" : `-${observationSequence}`}`,
            ),
        observation: sourceObservation,
        destinationObservation: primary ? destinationObservation : additionalDestinationObservation,
        operation: key === "target" ? "copy" : "move",
        classification,
      })
    }
  }
  return {
    source,
    destination,
    expectedObservation,
    sourceObservation,
    destinationObservation,
    additionalDestinationObservation,
    expectedObservationAvailable:
      expectedObservation.kind === "absent" ||
      sameObservation(expectedObservation, sourceObservation) ||
      sameObservation(expectedObservation, destinationObservation),
    assets,
  }
}

export function assetReferences(plans: ResourcePlan[]) {
  const result: Array<{ resource: string; observation: Observation; classification: Asset["classification"] }> = []
  for (const plan of plans)
    for (const asset of plan.assets)
      if (
        !result.some(
          (previous) =>
            previous.resource === asset.destination && sameObservation(previous.observation, asset.observation),
        )
      )
        result.push({
          resource: asset.destination,
          observation: asset.observation,
          classification: asset.classification,
        })
  return result
}

export function evidence(plan: ResourcePlan, observations: ResourceObservation[] = []) {
  const references = assetReferences([plan, ...observations.map((item) => item.plan)])
  const latest = observations.at(-1)
  const currentPlan = latest?.plan ?? plan
  const preserved = references.filter((reference) => {
    if (
      currentPlan.assets.some(
        (asset) =>
          asset.destination === reference.resource && sameObservation(asset.observation, reference.observation),
      )
    )
      return true
    const known = latest?.priorAssets.find(
      (asset) => asset.resource === reference.resource && sameObservation(asset.observation, reference.observation),
    )
    return known ? sameObservation(known.currentObservation, reference.observation) : !latest
  })
  return {
    expectedObservation: plan.expectedObservation,
    expectedObservationAvailable:
      plan.expectedObservation.kind === "absent" ||
      preserved.some((reference) => sameObservation(reference.observation, plan.expectedObservation)),
    preserved,
    missing: references.filter((reference) => !preserved.includes(reference)),
  }
}

export function retainedEvidence(plan: ResourcePlan, observations: ResourceObservation[]) {
  const { expectedObservation, expectedObservationAvailable, preserved } = evidence(plan, observations)
  return { expectedObservation, expectedObservationAvailable, preserved }
}

export async function preserveAsset(asset: Asset) {
  if (
    asset.destinationObservation.kind === "present" &&
    !sameObservation(asset.destinationObservation, asset.observation)
  )
    throw new Error("Mutation preservation planned destination already contains distinct evidence")
  const destination = await observe(asset.destination)
  const source = asset.source === asset.destination ? destination : await observe(asset.source)
  if (destination.kind === "present") {
    if (!sameObservation(destination, asset.observation))
      throw new Error("Mutation preservation planned destination changed")
    if (asset.operation === "copy" && !sameObservation(source, asset.observation))
      throw new Error("Mutation preservation planned copy source changed")
    if (asset.operation === "move" && source.kind !== "absent" && !sameObservation(source, asset.observation))
      throw new Error("Mutation preservation planned moved source changed")
    return
  }
  if (asset.operation === "retain" || !sameObservation(source, asset.observation))
    throw new Error("Mutation preservation planned source is unavailable or changed")
  if (asset.operation === "copy") {
    const temporary = path.join(path.dirname(asset.destination), `.${path.basename(asset.destination)}-copy.tmp`)
    if (await exists(temporary)) await rm(temporary, { recursive: true, force: false })
    await cp(asset.source, temporary, { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true })
    if (
      !sameObservation(await observe(temporary), asset.observation) ||
      !sameObservation(await observe(asset.source), asset.observation)
    )
      throw new Error("Installed mutation target changed while preserving its planned bytes")
    await syncCopiedTree(temporary)
    await Filesystem.renameDurableNoReplace(temporary, asset.destination)
  } else await Filesystem.renameDurableNoReplace(asset.source, asset.destination)
  if (!sameObservation(await observe(asset.destination), asset.observation))
    throw new Error("Preserved mutation planned bytes changed")
}

export async function plannedResourceMatches(item: ResourcePlan, priorAssets: ResourceObservation["priorAssets"] = []) {
  const source = await observe(item.source)
  if (!sameObservation(source, item.sourceObservation)) {
    const moved = item.assets.find((asset) => asset.source === item.source && asset.operation === "move")
    if (source.kind !== "absent" || !moved || !sameObservation(await observe(moved.destination), moved.observation))
      return false
  }
  const destination = await observe(item.destination)
  const published = item.assets.find((asset) => asset.destination === item.destination)
  if (
    !sameObservation(destination, item.destinationObservation) &&
    (!published || !sameObservation(destination, published.observation))
  )
    return false
  for (const asset of item.assets) {
    const current = await observe(asset.destination)
    if (!sameObservation(current, asset.destinationObservation) && !sameObservation(current, asset.observation))
      return false
  }
  for (const prior of priorAssets) {
    const current = await observe(prior.resource)
    if (sameObservation(current, prior.currentObservation)) continue
    if (
      !item.assets.some((asset) => asset.destination === prior.resource && sameObservation(current, asset.observation))
    )
      return false
  }
  return true
}

export async function observeResourcePlan(
  key: ResourceKey,
  journal: Journal,
  resources: string,
  expected: Observation,
  observationSequence?: number,
) {
  const source = await observe(journal[key]),
    destination = await observe(path.join(resources, key))
  const suffix = sameObservation(expected, source) ? "expected" : "observed"
  const separate =
    source.kind === "present" &&
    !(key === "target" && sameObservation(source, destination)) &&
    (destination.kind === "present" || !sameObservation(source, expected))
  const additional = separate
    ? await observe(
        path.join(resources, `${key}-${suffix}${observationSequence === undefined ? "" : `-${observationSequence}`}`),
      )
    : { kind: "absent" as const }
  return planResource(key, journal, resources, expected, source, destination, additional, observationSequence)
}

export async function exists(file: string) {
  return lstat(file).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false
      throw error
    },
  )
}

export async function observe(file: string): Promise<Observation> {
  return (await exists(file)) ? { kind: "present", treeDigest: await digestFilesystemTree(file) } : { kind: "absent" }
}

async function syncCopiedTree(root: string): Promise<void> {
  const state = await lstat(root)
  if (state.isDirectory()) {
    for (const entry of await readdir(root)) await syncCopiedTree(path.join(root, entry))
    await Filesystem.syncDirectoryMetadata(root)
  } else if (state.isFile()) {
    const handle = await open(root, "r+")
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  }
}
