import { z } from "zod"
import { EngineArtifactTypeSchema, ArtifactReadLocatorSchema, EngineArtifactLocatorSchema } from "./locator.js"
import { ArtifactSchemaLimits, ArtifactProducerSchema, ArtifactSHA256Schema } from "../artifact-producer.js"
import { TaskArtifactRefSchema, type TaskArtifactRef } from "../task-artifact.js"
import {
  ArtifactConsumptionProvenanceFields,
  EngineArtifactImportLineageSchema,
  refineArtifactConsumptionProvenance,
  type EngineArtifactImportSource,
} from "./provenance.js"

export type ArtifactJSONValue =
  | null
  | boolean
  | number
  | string
  | ArtifactJSONValue[]
  | { [key: string]: ArtifactJSONValue }

const ArtifactJSONInvalid = Symbol("ArtifactJSONInvalid")

function encodeArtifactJSONKey(key: string): string {
  return JSON.stringify(key)
}

function restoreArtifactJSONKeys(value: ArtifactJSONValue): ArtifactJSONValue {
  if (Array.isArray(value)) return value.map(restoreArtifactJSONKeys)
  if (!value || typeof value !== "object") return value
  const restored: { [key: string]: ArtifactJSONValue } = {}
  for (const [encodedKey, item] of Object.entries(value)) {
    const key = JSON.parse(encodedKey)
    if (typeof key !== "string") throw new TypeError("Canonical Artifact JSON object key must decode to a string")
    Object.defineProperty(restored, key, {
      configurable: true,
      enumerable: true,
      value: restoreArtifactJSONKeys(item),
      writable: true,
    })
  }
  return restored
}

function canonicalizeArtifactJSONValue(
  value: unknown,
  ancestors: Set<object>,
): ArtifactJSONValue | typeof ArtifactJSONInvalid {
  if (value === null) return null
  if (typeof value === "boolean" || typeof value === "string") return value
  if (typeof value === "number") return Number.isFinite(value) ? value : ArtifactJSONInvalid
  if (!value || typeof value !== "object") return ArtifactJSONInvalid
  if (ancestors.has(value)) return ArtifactJSONInvalid
  const prototype = Object.getPrototypeOf(value)
  const descriptors = Object.getOwnPropertyDescriptors(value)
  const keys = Reflect.ownKeys(value)
  if (Array.isArray(value)) {
    if (prototype !== Array.prototype || keys.length !== value.length + 1) return ArtifactJSONInvalid
    const length = descriptors.length
    if (!length || !("value" in length) || length.enumerable || length.value !== value.length) {
      return ArtifactJSONInvalid
    }
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = descriptors[String(index)]
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) return ArtifactJSONInvalid
    }
  } else {
    if (prototype !== Object.prototype && prototype !== null) return ArtifactJSONInvalid
    for (const key of keys) {
      if (typeof key !== "string") return ArtifactJSONInvalid
      const descriptor = descriptors[key]
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) return ArtifactJSONInvalid
    }
  }
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      const canonical: ArtifactJSONValue[] = []
      for (let index = 0; index < value.length; index += 1) {
        const item = canonicalizeArtifactJSONValue(descriptors[String(index)]!.value, ancestors)
        if (item === ArtifactJSONInvalid) return ArtifactJSONInvalid
        canonical.push(item)
      }
      return canonical
    }
    const canonical: { [key: string]: ArtifactJSONValue } = {}
    for (const key of keys) {
      const item = descriptors[key as string]!.value
      if (item === undefined) continue
      const normalized = canonicalizeArtifactJSONValue(item, ancestors)
      if (normalized === ArtifactJSONInvalid) return ArtifactJSONInvalid
      canonical[encodeArtifactJSONKey(key as string)] = normalized
    }
    return canonical
  } finally {
    ancestors.delete(value)
  }
}

const ArtifactJSONValueShapeSchema: z.ZodType<ArtifactJSONValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number().finite(),
    z.string(),
    z.array(ArtifactJSONValueShapeSchema),
    z.record(z.string(), ArtifactJSONValueShapeSchema),
  ]),
)

/**
 * Validate the raw JavaScript value before Zod reconstructs objects. The
 * recursive output schema remains representable as provider JSON Schema,
 * while the pre-parse check still rejects accessors, sparse arrays, cycles,
 * custom prototypes, and other values whose transport representation would
 * differ from the input.
 */
export const ArtifactJSONValueSchema = z.preprocess((value, context) => {
  const canonical = canonicalizeArtifactJSONValue(value, new Set())
  if (canonical !== ArtifactJSONInvalid) return canonical
  context.addIssue({
    code: "custom",
    message:
      "must be a finite, acyclic canonical JSON value without sparse arrays, extra array properties, root or array-item undefined, functions, symbols, accessors, or custom prototypes; undefined object properties are represented by omission",
  })
  return z.NEVER
}, ArtifactJSONValueShapeSchema.overwrite(restoreArtifactJSONKeys))

export const EngineArtifactPublishInputSchema = z
  .object({
    artifact_type: EngineArtifactTypeSchema,
    schema_version: z.number().int().positive(),
    label: z.string().trim().min(1).max(ArtifactSchemaLimits.labelLength),
    payload: ArtifactJSONValueSchema,
    resources: z.array(TaskArtifactRefSchema).max(ArtifactSchemaLimits.publishResources).default([]),
    source_artifact_locators: z.array(ArtifactReadLocatorSchema).max(ArtifactSchemaLimits.publishResources).default([]),
    idempotent: z
      .literal(true)
      .optional()
      .describe(
        "Trusted package publishers may request atomic reuse when owner, type, schema, label, payload, resource content identities, and exact sources are identical.",
      ),
  })
  .strict()

export const EngineArtifactEnvelopeSchema = z
  .object({
    artifact_type: EngineArtifactTypeSchema,
    schema_version: z.number().int().positive(),
    producer: ArtifactProducerSchema,
    payload: ArtifactJSONValueSchema,
    resources: z.array(TaskArtifactRefSchema).max(ArtifactSchemaLimits.publishResources),
    ...ArtifactConsumptionProvenanceFields,
    import_lineage: EngineArtifactImportLineageSchema.optional(),
  })
  .strict()
  .superRefine(refineArtifactConsumptionProvenance)

export const EngineArtifactPublishResultSchema = z
  .object({
    locator: EngineArtifactLocatorSchema,
    sha256: ArtifactSHA256Schema,
  })
  .strict()

/** Read only the import facts transported in this exact current-Task envelope. */
export function engineArtifactSourceChain(envelope: EngineArtifactEnvelope): readonly EngineArtifactImportSource[] {
  if (!envelope.import_lineage) return []
  const { prior_imports, ...immediate } = envelope.import_lineage
  return [immediate, ...(prior_imports ?? [])]
}
export type EngineArtifactPublishInput = z.infer<typeof EngineArtifactPublishInputSchema>
export type EngineArtifactPublishRequest = z.input<typeof EngineArtifactPublishInputSchema>
/**
 * Package-facing publish request. Host readers hand back `readonly` arrays
 * (`taskArtifacts.resources`), so the package-facing shape accepts them
 * directly rather than making every publisher copy the list to satisfy a
 * mutability the Host never needs.
 *
 * Sources are not among these fields. A package declares one by calling
 * `engineArtifacts.select`, which is the same act the Host's own publisher
 * requires, and the Host consumes that invocation’s selected set once per publication. Asking
 * a package to restate them made a Tool argument out of a fact the Host had
 * already derived — and a package that exposed that argument to its model
 * asked the model to hand-build locator objects, which is the shape that
 * produced publications no input could satisfy.
 */
export type PackageEngineArtifactPublishRequest = Omit<
  EngineArtifactPublishRequest,
  "idempotent" | "resources" | "source_artifact_locators"
> & {
  resources?: readonly TaskArtifactRef[]
}
export type EngineArtifactEnvelope = z.infer<typeof EngineArtifactEnvelopeSchema>
export type EngineArtifactPublishResult = z.infer<typeof EngineArtifactPublishResultSchema>
