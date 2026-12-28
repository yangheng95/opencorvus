import { jsonSchema, type Schema } from "ai"
import type { JSONSchema7, JSONSchema7Definition } from "@ai-sdk/provider"
import type { Provider } from "./provider"
import { ProviderTransform } from "./transform"
import { canonicalToolInputSchema, materializeToolExecutionInput } from "./tool-execution-input"

const STRICT_ROOT_UNION_ENVELOPE_KEY = "operation"
const RESPONSE_VALUE_KEY = "value"

export namespace ProviderSchema {
  // Different declarations may share JSON while enforcing different validation rules.
  const bindings = new WeakMap<Schema<unknown>, Map<string, Schema<unknown>>>()

  function isObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value)
  }

  function objectEnvelope(key: string, payload: JSONSchema7): JSONSchema7 {
    return {
      type: "object",
      properties: { [key]: payload },
      required: [key],
      additionalProperties: false,
    }
  }

  /** The provider always submits an argument object. Only the declared plan
   * decides whether its "value" property is transport or caller-owned data. */
  export function structuredResponse(schema: JSONSchema7) {
    const { $schema, ...result } = schema
    if (
      result.type === "object" ||
      (Array.isArray(result.type) && result.type.length === 1 && result.type[0] === "object") ||
      isObject(result.const) ||
      (result.enum?.length && result.enum.every(isObject))
    ) {
      return { inputSchema: { ...result, type: "object" as const }, decode: (args: unknown) => args }
    }

    // Definitions remain at the document root. All other local pointers,
    // including recursive "#" and branch references, move with the result.
    const { $id, ...body } = result
    const { $defs, definitions, ...payload } = rewriteRootRef(body, (ref) => {
      if (ref !== "#" && !ref.startsWith("#/")) return ref
      if (/^#\/(?:\$defs|definitions)(?:\/|$)/.test(ref)) return ref
      return `#/properties/${RESPONSE_VALUE_KEY}${ref.slice(1)}`
    })
    return {
      inputSchema: {
        ...($id !== undefined ? { $id } : {}),
        ...($defs ? { $defs } : {}),
        ...(definitions ? { definitions } : {}),
        ...objectEnvelope(RESPONSE_VALUE_KEY, payload),
      },
      decode(args: unknown) {
        if (!isObject(args) || !Object.hasOwn(args, RESPONSE_VALUE_KEY) || Object.keys(args).length !== 1)
          return undefined
        return args[RESPONSE_VALUE_KEY]
      },
    }
  }

  export function input(model: Provider.Model, inputSchema: unknown): Schema<unknown> {
    const canonical = canonicalToolInputSchema(inputSchema)
    const { modeKey, isOpenAIStrict } = ProviderTransform.schemaMode(model)
    let modes = bindings.get(canonical)
    const bound = modes?.get(modeKey)
    if (bound) return bound
    const rawJsonSchema = canonical.jsonSchema
    if (isPromiseLike(rawJsonSchema)) {
      throw new Error("provider schema normalization requires a synchronous JSON Schema")
    }
    const enveloped = isOpenAIStrict && isRootUnion(rawJsonSchema)
    const providerJsonSchema = enveloped ? strictRootUnionEnvelope(rawJsonSchema) : rawJsonSchema
    const binding = jsonSchema(normalize(model, providerJsonSchema), {
      async validate(value) {
        const materialized = materialize(canonical, isOpenAIStrict, value)
        if (typeof canonical.validate !== "function") return { success: true, value: materialized }
        return canonical.validate(materialized)
      },
    })
    if (!modes) {
      modes = new Map()
      bindings.set(canonical, modes)
    }
    modes.set(modeKey, binding)
    return binding
  }

  /**
   * Convert the provider ABI back to the canonical Tool input before either
   * execution or persistence. OpenAI strict mode cannot accept a root
   * anyOf/oneOf, so root unions are exposed under one `operation` property;
   * the original schema remains the sole branch validator and runtime ABI.
   */
  export function materializeInput(model: Provider.Model, inputSchema: unknown, value: unknown): unknown {
    return materialize(canonicalToolInputSchema(inputSchema), ProviderTransform.schemaMode(model).isOpenAIStrict, value)
  }

  function materialize(canonical: Schema<unknown>, strict: boolean, value: unknown) {
    const rawJsonSchema = canonical.jsonSchema
    if (isPromiseLike(rawJsonSchema)) {
      throw new Error("provider schema materialization requires a synchronous JSON Schema")
    }
    return strict ? materializeToolExecutionInput(canonical, value) : value
  }

  export function normalize(model: Provider.Model, rawJsonSchema: JSONSchema7 | PromiseLike<JSONSchema7>): JSONSchema7 {
    if (isPromiseLike(rawJsonSchema)) {
      throw new Error("provider schema normalization requires a synchronous JSON Schema")
    }
    return ProviderTransform.schema(model, rawJsonSchema)
  }

  function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
    return Boolean(value && typeof value === "object" && typeof (value as { then?: unknown }).then === "function")
  }

  function isRootUnion(schema: unknown): boolean {
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) return false
    const record = schema as Record<string, unknown>
    return record.type === undefined && (Array.isArray(record.anyOf) || Array.isArray(record.oneOf))
  }

  const SCHEMA_MAP_KEYS = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"] as const
  const SCHEMA_SINGLE_KEYS = [
    "additionalProperties",
    "additionalItems",
    "contains",
    "propertyNames",
    "not",
    "if",
    "then",
    "else",
    "unevaluatedItems",
    "unevaluatedProperties",
    "contentSchema",
  ] as const
  const SCHEMA_LIST_KEYS = ["allOf", "anyOf", "oneOf", "prefixItems"] as const

  function isRootOrBranchRef(ref: unknown): ref is string {
    return typeof ref === "string" && (ref === "#" || /^#\/(?:anyOf|oneOf)(?:\/|$)/.test(ref))
  }

  function containsRootRef(node: unknown, seen = new Set<unknown>()): boolean {
    if (!node || typeof node !== "object" || seen.has(node)) return false
    seen.add(node)
    if (Array.isArray(node)) return node.some((item) => containsRootRef(item, seen))
    const record = node as Record<string, unknown>
    if (isRootOrBranchRef(record.$ref)) return true
    for (const key of SCHEMA_MAP_KEYS) {
      const map = record[key]
      if (map && typeof map === "object" && !Array.isArray(map)) {
        if (Object.values(map).some((child) => containsRootRef(child, seen))) return true
      }
    }
    if (record.dependencies && typeof record.dependencies === "object" && !Array.isArray(record.dependencies)) {
      if (
        Object.values(record.dependencies).some(
          (child) => child && typeof child === "object" && !Array.isArray(child) && containsRootRef(child, seen),
        )
      ) {
        return true
      }
    }
    if (record.items !== undefined && containsRootRef(record.items, seen)) return true
    for (const key of SCHEMA_SINGLE_KEYS) {
      if (record[key] !== undefined && containsRootRef(record[key], seen)) return true
    }
    for (const key of SCHEMA_LIST_KEYS) {
      if (Array.isArray(record[key]) && (record[key] as unknown[]).some((child) => containsRootRef(child, seen))) {
        return true
      }
    }
    return false
  }

  function rewriteRootRef<T>(node: T, rewrite: (ref: string) => string): T {
    if (!node || typeof node !== "object") return node
    if (Array.isArray(node)) return node.map((item) => rewriteRootRef(item, rewrite)) as T
    const record = node as Record<string, unknown>
    if (typeof record.$id === "string") return node
    const out: Record<string, unknown> = { ...record }
    if (typeof out.$ref === "string") out.$ref = rewrite(out.$ref)
    for (const key of SCHEMA_MAP_KEYS) {
      const map = record[key]
      if (map && typeof map === "object" && !Array.isArray(map)) {
        out[key] = Object.fromEntries(
          Object.entries(map).map(([entryKey, child]) => [entryKey, rewriteRootRef(child, rewrite)]),
        )
      }
    }
    if (record.dependencies && typeof record.dependencies === "object" && !Array.isArray(record.dependencies)) {
      out.dependencies = Object.fromEntries(
        Object.entries(record.dependencies).map(([entryKey, child]) => [
          entryKey,
          child && typeof child === "object" && !Array.isArray(child) ? rewriteRootRef(child, rewrite) : child,
        ]),
      )
    }
    if (record.items !== undefined) {
      out.items = rewriteRootRef(record.items, rewrite)
    }
    for (const key of SCHEMA_SINGLE_KEYS) {
      if (record[key] !== undefined) out[key] = rewriteRootRef(record[key], rewrite)
    }
    for (const key of SCHEMA_LIST_KEYS) {
      if (Array.isArray(record[key])) {
        out[key] = (record[key] as unknown[]).map((child) => rewriteRootRef(child, rewrite))
      }
    }
    return out as T
  }

  function strictRootUnionEnvelope(schema: JSONSchema7): JSONSchema7 {
    const variants = schema.anyOf ?? schema.oneOf
    if (!variants) throw new Error("strict root union Tool schema has no variants")
    for (const variant of variants ?? []) {
      if (!variant || typeof variant !== "object" || Array.isArray(variant)) continue
      const properties = (variant as JSONSchema7).properties
      if (properties && typeof properties === "object" && !Array.isArray(properties) && "operation" in properties) {
        throw new Error('strict root union Tool schema reserves the provider envelope field "operation"')
      }
    }
    const annotations = Object.fromEntries(
      Object.entries(schema).filter(([key]) => !["anyOf", "oneOf", "$defs", "definitions", "$schema"].includes(key)),
    ) as JSONSchema7
    const description = "Select exactly one operation and provide the fields declared by that operation branch."
    const hasSelfRef =
      containsRootRef(variants) || containsRootRef(schema.$defs) || containsRootRef(schema.definitions)
    if (hasSelfRef) {
      const existingDefs =
        schema.$defs && typeof schema.$defs === "object" && !Array.isArray(schema.$defs)
          ? (schema.$defs as Record<string, JSONSchema7Definition>)
          : {}
      let rootDefKey = "__opencorvus_root_union"
      let suffix = 1
      while (Object.hasOwn(existingDefs, rootDefKey)) {
        rootDefKey = `__opencorvus_root_union_${suffix++}`
      }
      const rootRef = `#/$defs/${rootDefKey}`
      const rebase = (ref: string) =>
        ref === "#" ? rootRef : ref.replace(/^#\/(?:anyOf|oneOf)(?=\/|$)/, `${rootRef}/anyOf`)
      const rewrittenDefs: Record<string, JSONSchema7Definition> = Object.fromEntries(
        Object.entries(existingDefs).map(([key, def]) => [key, rewriteRootRef(def, rebase)]),
      )
      const rewrittenDefinitions: Record<string, JSONSchema7Definition> | undefined =
        schema.definitions && typeof schema.definitions === "object" && !Array.isArray(schema.definitions)
          ? Object.fromEntries(
              Object.entries(schema.definitions).map(([key, def]) => [key, rewriteRootRef(def, rebase)]),
            )
          : undefined
      return {
        ...(schema.$schema ? { $schema: schema.$schema } : {}),
        $defs: {
          ...rewrittenDefs,
          [rootDefKey]: {
            ...annotations,
            anyOf: rewriteRootRef(variants, rebase),
            description: annotations.description ?? description,
          },
        },
        ...(rewrittenDefinitions ? { definitions: rewrittenDefinitions } : {}),
        ...objectEnvelope(STRICT_ROOT_UNION_ENVELOPE_KEY, { $ref: rootRef }),
      }
    }
    return {
      ...(schema.$schema ? { $schema: schema.$schema } : {}),
      ...(schema.$defs ? { $defs: schema.$defs } : {}),
      ...(schema.definitions ? { definitions: schema.definitions } : {}),
      ...objectEnvelope(STRICT_ROOT_UNION_ENVELOPE_KEY, { ...annotations, anyOf: variants, description }),
    }
  }
}
