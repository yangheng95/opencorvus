import type { JSONSchema } from "zod/v4/core"
import { unique } from "remeda"
import type { JSONSchema7 } from "@ai-sdk/provider"
import { schemaAllowsNull } from "./schema-nullability"
import traverse from "json-schema-traverse"

const JSON_SCHEMA_ANNOTATION_KEYS = new Set([
  "$schema",
  "$comment",
  "title",
  "description",
  "default",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly",
])

function schemaValidationIdentity(value: unknown): string {
  const schema = structuredClone(value)
  visitSchemaObjects(schema, (node) => {
    for (const key of JSON_SCHEMA_ANNOTATION_KEYS) delete node[key]
  })
  const normalize = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(normalize)
    if (!item || typeof item !== "object") return item
    return Object.fromEntries(
      Object.entries(item as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, normalize(child)]),
    )
  }
  return JSON.stringify(normalize(schema))
}

/** Visit schema positions, keeping literal JSON data and mapping names opaque. */
function visitSchemaObjects(
  schema: unknown,
  visit: (node: Record<string, unknown>, pointer: string) => void,
  prefix = "",
): void {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return
  traverse(schema, {
    cb: {
      post(node, pointer) {
        const location = prefix + pointer
        // The library covers draft-07. These standard applicators add schema
        // positions in 2019-09/2020-12 without treating unknown data as schemas.
        for (const [index, child] of (Array.isArray(node.prefixItems) ? node.prefixItems : []).entries()) {
          visitSchemaObjects(child, visit, location + "/prefixItems/" + index)
        }
        if (node.dependentSchemas && typeof node.dependentSchemas === "object") {
          for (const [key, child] of Object.entries(node.dependentSchemas)) {
            visitSchemaObjects(
              child,
              visit,
              location + "/dependentSchemas/" + key.replaceAll("~", "~0").replaceAll("/", "~1"),
            )
          }
        }
        for (const key of ["unevaluatedItems", "unevaluatedProperties", "contentSchema"]) {
          visitSchemaObjects(node[key], visit, location + "/" + key)
        }
        visit(node, location)
      },
    },
  })
}

function mergeEnumPropertySchemas(schemas: readonly Record<string, unknown>[]): Record<string, unknown> | undefined {
  const values: unknown[] = []
  for (const schema of schemas) {
    if (schema.type !== "string") return undefined
    if ("const" in schema) {
      values.push(schema.const)
      continue
    }
    if (Array.isArray(schema.enum)) {
      values.push(...schema.enum)
      continue
    }
    return undefined
  }
  const first = schemas[0]
  if (!first) return undefined
  const { const: _const, enum: _enum, ...base } = first
  return {
    ...base,
    type: "string",
    enum: [...new Map(values.map((value) => [JSON.stringify(value), value])).values()],
  }
}

function mergeVariantPropertySchemas(schemas: readonly unknown[]): unknown {
  const representatives = new Map<string, unknown>()
  for (const schema of schemas) {
    const identity = schemaValidationIdentity(schema)
    const current = representatives.get(identity)
    const descriptionLength = (value: unknown): number =>
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      typeof (value as Record<string, unknown>).description === "string"
        ? ((value as Record<string, unknown>).description as string).trim().length
        : 0
    if (current === undefined || descriptionLength(schema) > descriptionLength(current)) {
      representatives.set(identity, schema)
    }
  }
  const unique = [...representatives.values()]
  if (unique.length === 1) return unique[0]

  const records = unique.filter((schema): schema is Record<string, unknown> =>
    Boolean(schema && typeof schema === "object" && !Array.isArray(schema)),
  )
  if (records.length === unique.length) {
    const mergedEnum = mergeEnumPropertySchemas(records)
    if (mergedEnum) return mergedEnum
  }
  return { anyOf: unique }
}

function resolveLocalObjectVariant(
  variant: unknown,
  root: Record<string, unknown>,
): Record<string, unknown> | undefined {
  let current = variant
  const visited = new Set<string>()
  while (current && typeof current === "object" && !Array.isArray(current) && "$ref" in current) {
    const ref = (current as Record<string, unknown>).$ref
    if (typeof ref !== "string" || !ref.startsWith("#/") || visited.has(ref)) return undefined
    visited.add(ref)
    let target: unknown = root
    const segments = ref
      .slice(2)
      .split("/")
      .map((part) => decodeURIComponent(part).replace(/~1/g, "/").replace(/~0/g, "~"))
    for (const segment of segments) {
      if (!target || typeof target !== "object" || !Object.hasOwn(target, segment)) return undefined
      target = (target as Record<string, unknown>)[segment]
    }
    current = target
  }
  if (
    !current ||
    typeof current !== "object" ||
    Array.isArray(current) ||
    (current as Record<string, unknown>).type !== "object" ||
    !(current as Record<string, unknown>).properties ||
    typeof (current as Record<string, unknown>).properties !== "object" ||
    Array.isArray((current as Record<string, unknown>).properties)
  ) {
    return undefined
  }
  return current as Record<string, unknown>
}

function collectRootUnionBranchRefs(
  node: unknown,
  unionKey: "anyOf" | "oneOf",
  indices: Set<number>,
  seen = new Set<unknown>(),
): void {
  if (!node || typeof node !== "object" || seen.has(node)) return
  seen.add(node)
  if (Array.isArray(node)) {
    for (const item of node) collectRootUnionBranchRefs(item, unionKey, indices, seen)
    return
  }
  const record = node as Record<string, unknown>
  if (typeof record.$ref === "string") {
    const match = new RegExp(`^#/${unionKey}/(\\d+)(?:/|$)`).exec(record.$ref)
    if (match) indices.add(Number(match[1]))
  }
  for (const [key, value] of Object.entries(record)) {
    if (key === "const" || key === "enum" || key === "examples" || key === "default") continue
    collectRootUnionBranchRefs(value, unionKey, indices, seen)
  }
}

function rewriteRootUnionBranchRefs<T>(node: T, unionKey: "anyOf" | "oneOf", map: ReadonlyMap<number, string>): T {
  if (!node || typeof node !== "object") return node
  if (Array.isArray(node)) return node.map((item) => rewriteRootUnionBranchRefs(item, unionKey, map)) as T
  const record = node as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (key === "$ref" && typeof value === "string") {
      const match = new RegExp(`^#/${unionKey}/(\\d+)(.*)$`).exec(value)
      if (match) {
        const defName = map.get(Number(match[1]))
        if (defName) {
          out[key] = `#/$defs/${defName}${match[2] ?? ""}`
          continue
        }
      }
      out[key] = value
      continue
    }
    if (key === "const" || key === "enum" || key === "examples" || key === "default") {
      out[key] = value
      continue
    }
    out[key] = rewriteRootUnionBranchRefs(value, unionKey, map)
  }
  return out as T
}

function flattenRootObjectUnionSchema(
  input: unknown,
  options: { preserveVariantConstraints?: boolean } = {},
): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input
  const schema = input as Record<string, unknown>
  if (schema.type) return schema
  const unionKey = Array.isArray(schema.anyOf) ? "anyOf" : Array.isArray(schema.oneOf) ? "oneOf" : undefined
  if (!unionKey) return schema
  const rawVariants = schema[unionKey] as unknown[]
  if (rawVariants.length === 0) return schema
  const variants: Record<string, unknown>[] = []
  for (const rawVariant of rawVariants) {
    const resolved = resolveLocalObjectVariant(rawVariant, schema)
    // Only flatten when every union branch resolves losslessly to an object with properties.
    if (!resolved) return schema
    variants.push(resolved)
  }

  // Rebase any internal pointers targeting #/anyOf/<idx> or #/oneOf/<idx>
  // into $defs before removing the root union keyword.
  const referencedIndices = new Set<number>()
  collectRootUnionBranchRefs(schema, unionKey, referencedIndices)
  let branchRefMap: Map<number, string> | undefined
  let hoistedDefs: Record<string, unknown> | undefined
  if (referencedIndices.size > 0) {
    const existingDefs =
      schema.$defs && typeof schema.$defs === "object" && !Array.isArray(schema.$defs)
        ? { ...(schema.$defs as Record<string, unknown>) }
        : {}
    branchRefMap = new Map<number, string>()
    for (const idx of referencedIndices) {
      if (idx < 0 || idx >= rawVariants.length) return schema
      let key = `__opencorvus_union_branch_${idx}`
      let suffix = 1
      while (Object.hasOwn(existingDefs, key)) {
        key = `__opencorvus_union_branch_${idx}_${suffix++}`
      }
      branchRefMap.set(idx, key)
      existingDefs[key] = undefined
    }
    for (const [idx, key] of branchRefMap.entries()) {
      existingDefs[key] = rewriteRootUnionBranchRefs(rawVariants[idx], unionKey, branchRefMap)
    }
    for (const [defKey, defVal] of Object.entries(existingDefs)) {
      if (![...branchRefMap.values()].includes(defKey)) {
        existingDefs[defKey] = rewriteRootUnionBranchRefs(defVal, unionKey, branchRefMap)
      }
    }
    hoistedDefs = existingDefs
  }

  const effectiveVariants = branchRefMap
    ? variants.map((variant) => rewriteRootUnionBranchRefs(variant, unionKey, branchRefMap!))
    : variants

  const propertySchemas = new Map<string, unknown[]>()
  let requiredByEveryVariant: Set<string> | undefined
  for (const variant of effectiveVariants) {
    for (const [field, propertySchema] of Object.entries(variant.properties as Record<string, unknown>)) {
      const definitions = propertySchemas.get(field) ?? []
      definitions.push(propertySchema)
      propertySchemas.set(field, definitions)
    }
    const required = new Set(
      Array.isArray(variant.required)
        ? variant.required.filter((field): field is string => typeof field === "string")
        : [],
    )
    requiredByEveryVariant =
      requiredByEveryVariant === undefined
        ? required
        : new Set([...requiredByEveryVariant].filter((field) => required.has(field)))
  }

  const { anyOf: _anyOf, oneOf: _oneOf, ...rawRoot } = schema
  const root = branchRefMap ? rewriteRootUnionBranchRefs(rawRoot, unionKey, branchRefMap) : rawRoot
  const allFields = [...propertySchemas.keys()]
  const allVariantsDisallowAdditional = effectiveVariants.every((variant) => variant.additionalProperties === false)
  const requiredCommon = [...(requiredByEveryVariant ?? [])]
  const commonRequiredSet = new Set(requiredCommon)
  let variantConstraints: Record<string, unknown>[] | undefined
  if (options.preserveVariantConstraints) {
    const built = effectiveVariants.map((variant) => {
      const variantProps = variant.properties as Record<string, unknown>
      const variantRequired = Array.isArray(variant.required)
        ? variant.required.filter((field): field is string => typeof field === "string")
        : []
      const extraRequired = variantRequired.filter((field) => !commonRequiredSet.has(field))
      const forbidden = allFields.filter((field) => !Object.hasOwn(variantProps, field))
      const constraint: Record<string, unknown> = {}
      if (variantRequired.length > 0) constraint.required = variantRequired
      if (forbidden.length === 1) {
        constraint.not = { required: [forbidden[0]] }
      } else if (forbidden.length > 1) {
        constraint.not = { anyOf: forbidden.map((field) => ({ required: [field] })) }
      }
      return { constraint, meaningful: extraRequired.length > 0 || forbidden.length > 0 }
    })
    if (
      built.some((item) => item.meaningful) &&
      built.every((item) => Object.keys(item.constraint).length > 0)
    ) {
      variantConstraints = built.map((item) => item.constraint)
    }
  }
  return {
    ...root,
    ...(hoistedDefs ? { $defs: hoistedDefs } : {}),
    type: "object",
    properties: Object.fromEntries(
      [...propertySchemas.entries()].map(([field, definitions]) => [field, mergeVariantPropertySchemas(definitions)]),
    ),
    required: requiredCommon,
    ...(allVariantsDisallowAdditional && root.additionalProperties === undefined
      ? { additionalProperties: false }
      : {}),
    ...(variantConstraints ? { anyOf: variantConstraints } : {}),
  }
}

const schemaTransformCache = new WeakMap<object, Map<string, JSONSchema7>>()

function declareLiteralType(node: Record<string, unknown>) {
  if (node.type !== undefined) return
  const values = Object.hasOwn(node, "const") ? [node.const] : Array.isArray(node.enum) ? node.enum : []
  const types = unique(values.map(jsonLiteralType))
  if (types.length && types.every(type => type !== undefined)) {
    node.type = types.length === 1 ? types[0] : types
  }
}

function mergeRepresentableAllOf(node: Record<string, unknown>): void {
  if (!Array.isArray(node.allOf) || node.allOf.length === 0) return
  const branches = node.allOf
  const disallowed = new Set(["$ref", "allOf", "anyOf", "oneOf", "not", "if", "then", "else"])
  const lowerBoundKeys = new Set(["minimum", "exclusiveMinimum", "minLength", "minItems", "minProperties"])
  const upperBoundKeys = new Set(["maximum", "exclusiveMaximum", "maxLength", "maxItems", "maxProperties"])
  const merged: Record<string, unknown> = { ...node }
  delete merged.allOf

  for (const rawBranch of branches) {
    if (!rawBranch || typeof rawBranch !== "object" || Array.isArray(rawBranch)) return
    const branch = rawBranch as Record<string, unknown>
    for (const [key, value] of Object.entries(branch)) {
      if (disallowed.has(key)) return
      if (key === "type") {
        if (merged.type !== undefined && merged.type !== value) return
        merged.type = value
        continue
      }
      if (lowerBoundKeys.has(key) && typeof value === "number") {
        const existing = merged[key]
        if (existing !== undefined && typeof existing !== "number") return
        merged[key] = typeof existing === "number" ? Math.max(existing, value) : value
        continue
      }
      if (upperBoundKeys.has(key) && typeof value === "number") {
        const existing = merged[key]
        if (existing !== undefined && typeof existing !== "number") return
        merged[key] = typeof existing === "number" ? Math.min(existing, value) : value
        continue
      }
      if (key === "required" && Array.isArray(value)) {
        const existing = Array.isArray(merged.required) ? merged.required : []
        merged.required = unique([...existing, ...value])
        continue
      }
      if (key === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
        const existing =
          merged.properties && typeof merged.properties === "object" && !Array.isArray(merged.properties)
            ? { ...(merged.properties as Record<string, unknown>) }
            : {}
        for (const [prop, propSchema] of Object.entries(value as Record<string, unknown>)) {
          if (Object.hasOwn(existing, prop)) return
          existing[prop] = propSchema
        }
        merged.properties = existing
        continue
      }
      if (JSON_SCHEMA_ANNOTATION_KEYS.has(key)) {
        if (merged[key] === undefined) merged[key] = value
        continue
      }
      if (merged[key] !== undefined) {
        if (JSON.stringify(merged[key]) !== JSON.stringify(value)) return
      } else {
        merged[key] = value
      }
    }
  }

  delete node.allOf
  Object.assign(node, merged)
}

function normalizeOpenAIStrictToolSchema(schema: JSONSchema7): JSONSchema7 {
  const omittedNulls = new Map<string, Set<string>>()
  let hasReferenceScope = false
  visitSchemaObjects(schema, (node, pointer) => {
    // A reference can target literal data below /const. Preserve every original
    // location when reference resolution or a declared scope is involved.
    if (
      ["$ref", "$id", "$anchor", "$dynamicRef", "$dynamicAnchor", "$recursiveRef", "$recursiveAnchor"].some((key) =>
        Object.hasOwn(node, key),
      )
    )
      hasReferenceScope = true
    const properties = node.properties
    if (!properties || typeof properties !== "object" || Array.isArray(properties)) return
    const required = new Set(
      Array.isArray(node.required) ? node.required.filter((item) => typeof item === "string") : [],
    )
    omittedNulls.set(
      pointer,
      new Set(
        Object.entries(properties)
          .filter(([key, value]) => !required.has(key) && !schemaAllowsNull(value, schema))
          .map(([key]) => key),
      ),
    )
  })
  const output = structuredClone(schema)
  visitSchemaObjects(output, (node, pointer) => {
    if (
      !hasReferenceScope &&
      Object.hasOwn(node, "const") &&
      node.const !== null &&
      typeof node.const === "object" &&
      !Array.isArray(node.const) &&
      (node.type === undefined || node.type === "object") &&
      Object.keys(node).every((key) => key === "const" || key === "type" || JSON_SCHEMA_ANNOTATION_KEYS.has(key))
    ) {
      const literal = exactObjectLiteralSchema(node.const)
      if (literal) {
        delete node.const
        Object.assign(node, literal)
      }
    }
    mergeRepresentableAllOf(node)
    declareLiteralType(node)
    const properties = node.properties
    if (!properties || typeof properties !== "object" || Array.isArray(properties)) return
    const strictProperties = Object.fromEntries(
      Object.entries(properties).map(([key, value]) => [
        key,
        omittedNulls.get(pointer)?.has(key) ? nullableOpenAISchema(value) : value,
      ]),
    )
    node.properties = strictProperties
    node.required = Object.keys(strictProperties)
    if (node.additionalProperties === undefined) node.additionalProperties = false
  })
  return output
}

/** A closed property tree denotes exactly one JSON object, including null leaves.
 * Arrays need positional constraints and remain outside this proven subset. */
function exactObjectLiteralSchema(value: unknown, active = new Set<object>()): Record<string, unknown> | undefined {
  const type = jsonLiteralType(value)
  if (type === undefined || type === "array") return undefined
  if (type !== "object") return { type, const: value }
  if (!value || typeof value !== "object" || active.has(value)) return undefined
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return undefined
  active.add(value)
  try {
    const entries: Array<[string, Record<string, unknown>]> = []
    for (const [key, child] of Object.entries(value)) {
      const property = exactObjectLiteralSchema(child, active)
      if (!property) return undefined
      entries.push([key, property])
    }
    return {
      type: "object",
      properties: Object.fromEntries(entries),
      required: entries.map(([key]) => key),
      additionalProperties: false,
    }
  } finally {
    active.delete(value)
  }
}

function jsonLiteralType(value: unknown): string | undefined {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  if (typeof value === "object") return "object"
  if (typeof value === "number") return Number.isFinite(value) ? "number" : undefined
  if (typeof value === "string" || typeof value === "boolean") return typeof value
  return undefined
}

function nullableOpenAISchema(schema: unknown): unknown {
  return { anyOf: [schema, { type: "null" }] }
}

export type SchemaMode = { isGemini: boolean; isOpenAIStrict: boolean; modeKey: string }

export function transformSchema(schema: JSONSchema.BaseSchema | JSONSchema7, mode: SchemaMode): JSONSchema7 {
  const { isGemini, isOpenAIStrict, modeKey } = mode
  const cacheKey = schema !== null && typeof schema === "object" ? (schema as object) : undefined
  if (cacheKey) {
    const hit = schemaTransformCache.get(cacheKey)?.get(modeKey)
    if (hit) return hit
  }

  let current: JSONSchema.BaseSchema | JSONSchema7 = schema
  if (isGemini) {
    // parametersJsonSchema carries JSON values. Traverse schema positions only:
    // a literal or property map may itself contain enum, type or required.
    current = structuredClone(schema)
    visitSchemaObjects(current, node => {
      mergeRepresentableAllOf(node)
    declareLiteralType(node)
      const types = Array.isArray(node.type) ? node.type : [node.type]
      if (types.includes("array") && node.items === undefined) node.items = {}
      if (types.includes("object")) {
        const properties = node.properties
        if (properties && typeof properties === "object" && Array.isArray(node.required)) {
          node.required = node.required.filter(name => Object.hasOwn(properties, name))
        }
      } else if (node.type !== undefined) {
        delete node.properties
        delete node.required
      }
    })
  }

  // OpenAI Responses and Gemini require tool parameters to be a root object.
  // A discriminated union therefore becomes one provider-facing superset
  // while preserving closed-object strictness and, for standard JSON Schema
  // providers, branch required/exclusivity constraints. Repeated properties
  // are joined by their actual value domains rather than using whichever
  // branch happened to be listed first.
  current = flattenRootObjectUnionSchema(current, {
    preserveVariantConstraints: !isGemini && !isOpenAIStrict,
  }) as JSONSchema7

  const transformed = (
    isOpenAIStrict ? normalizeOpenAIStrictToolSchema(current as JSONSchema7) : current
  ) as JSONSchema7

  if (cacheKey) {
    let byMode = schemaTransformCache.get(cacheKey)
    if (!byMode) {
      byMode = new Map()
      schemaTransformCache.set(cacheKey, byMode)
    }
    byMode.set(modeKey, transformed)
  }

  return transformed
}
