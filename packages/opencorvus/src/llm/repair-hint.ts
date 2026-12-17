/** Recover the accepted discriminator values from the same schema that rejected the tool call. */
import { InvalidToolInputError } from "ai"
import type { ToolCallRepairFunction, ToolSet } from "ai"

export type JsonSchemaNode = Record<string, any>

/** Keep validation issues available for both schema repair and the streamed failure receipt. */
export function toolInputIssues(err: unknown): any[] | undefined {
  if (!InvalidToolInputError.isInstance(err)) return
  let e: unknown = err
  const seen = new Set<unknown>()
  while (e && typeof e === "object" && !seen.has(e)) {
    seen.add(e)
    if ("issues" in e && Array.isArray(e.issues) && e.issues.length) return e.issues
    e = "cause" in e ? e.cause : undefined
  }
  return undefined
}

/** Resolve a `$ref` ("#/$defs/X" | "#/definitions/X") against the root doc. */
function derefSchema(node: any, root: JsonSchemaNode, depth = 0): JsonSchemaNode | undefined {
  if (!node || typeof node !== "object" || depth > 12) return node
  const ref = node.$ref
  if (typeof ref === "string") {
    const m = ref.match(/^#\/(\$defs|definitions)\/(.+)$/)
    if (m) {
      const bucket = (root as any)[m[1]] as Record<string, any> | undefined
      const target = bucket?.[decodeURIComponent(m[2])]
      if (target) return derefSchema(target, root, depth + 1)
    }
  }
  return node
}

/** Pick the discriminated-union branch matching `value` by any literal
 *  (`const`/`enum`) property — generic, not hard-coded to a "kind" key. */
function pickUnionBranch(branches: any[], value: unknown, root: JsonSchemaNode): JsonSchemaNode | undefined {
  if (!value || typeof value !== "object") return undefined
  for (const raw of branches) {
    const b = derefSchema(raw, root)
    const props = b?.properties as Record<string, any> | undefined
    if (!props) continue
    for (const [key, rawProp] of Object.entries(props)) {
      const prop = derefSchema(rawProp, root)
      if (!prop) continue
      const v = (value as any)[key]
      if ("const" in prop && prop.const === v) return b
      if (Array.isArray(prop.enum) && prop.enum.includes(v)) return b
    }
  }
  return undefined
}

function valueAtPath(obj: unknown, path: (string | number)[]): unknown {
  let v: any = obj
  for (const seg of path) {
    if (v == null) return undefined
    v = v[seg as any]
  }
  return v
}

/** From a tool's JSON Schema + the failing `invalid_union` issue + the model's
 *  submitted input, derive the legal discriminator values at the failure site.
 *  Returns undefined (no fabrication — rule 1) when it cannot be derived; the
 *  caller then preserves the original SDK behaviour. */
export function discriminatorRepairHint(
  schema: JsonSchemaNode,
  issue: { path?: (string | number)[]; discriminator?: unknown },
  input: unknown,
): { at: string; field: string; values: unknown[]; supplied: unknown } | undefined {
  const path = Array.isArray(issue.path) ? issue.path : []
  if (path.length === 0) return undefined
  const disc = typeof issue.discriminator === "string" ? issue.discriminator : String(path[path.length - 1])
  const containerPath = path.slice(0, -1)

  let node: any = derefSchema(schema, schema)
  let val: any = input
  for (const seg of containerPath) {
    let guard = 0
    while (node && (Array.isArray(node.anyOf) || Array.isArray(node.oneOf)) && guard++ < 12) {
      const branch = pickUnionBranch(node.anyOf ?? node.oneOf, val, schema)
      if (!branch) break
      node = derefSchema(branch, schema)
    }
    if (!node) return undefined
    if (typeof seg === "number") {
      node = derefSchema(node.items, schema)
      val = Array.isArray(val) ? val[seg] : undefined
    } else {
      node = derefSchema(node.properties?.[seg], schema)
      val = val && typeof val === "object" ? (val as any)[seg] : undefined
    }
    if (!node) return undefined
  }

  const branches = node?.anyOf ?? node?.oneOf
  if (!Array.isArray(branches)) return undefined
  const values: unknown[] = []
  for (const raw of branches) {
    const b = derefSchema(raw, schema)
    const prop = b?.properties ? derefSchema(b.properties[disc], schema) : undefined
    if (!prop) continue
    if ("const" in prop) values.push(prop.const)
    else if (Array.isArray(prop.enum)) values.push(...prop.enum)
  }
  const unique = [...new Map(values.map((v) => [JSON.stringify(v), v])).values()]
  if (unique.length === 0) return undefined
  return { at: path.join("."), field: disc, values: unique, supplied: valueAtPath(input, path) }
}

/** The shared stream wrapper can correct tool name casing or report the allowed
 * discriminator values. Other input errors retain their structured issues. */
export function createToolCallRepair(
  tools: ToolSet,
  log?: { info: (message: string, extra?: Record<string, unknown>) => void },
): ToolCallRepairFunction<ToolSet> {
  // Own-property case-folded map prevents Object.prototype matches (e.g. "Constructor" -> "constructor")
  // and repairs mixed-case MCP/extension tool names as well as lowercase built-ins in O(1).
  const canonicalByLower = new Map<string, string>()
  for (const name of Object.keys(tools)) {
    const folded = name.toLowerCase()
    if (!canonicalByLower.has(folded)) canonicalByLower.set(folded, name)
  }

  return async (failed) => {
    const rawName = failed.toolCall.toolName
    const trimmedLower = rawName.trim().toLowerCase()
    const canonical = canonicalByLower.get(trimmedLower)
    if (canonical !== undefined && canonical !== rawName) {
      log?.info("repairing tool call", { tool: rawName, repaired: canonical })
      return { ...failed.toolCall, toolName: canonical }
    }
    const issues = toolInputIssues(failed.error)
    if (issues) {
      const union = issues.find((it) => it && typeof it === "object" && it.code === "invalid_union")
      if (union && Array.isArray(union.path) && union.path.length > 0) {
        let jsonSchema: JsonSchemaNode | undefined
        try {
          jsonSchema = (await failed.inputSchema({ toolName: failed.toolCall.toolName })) as JsonSchemaNode
        } catch {
          jsonSchema = undefined
        }
        let submitted: unknown
        try {
          submitted = JSON.parse(failed.toolCall.input)
        } catch {
          submitted = undefined
        }
        const hint = jsonSchema ? discriminatorRepairHint(jsonSchema, union, submitted) : undefined
        if (hint) {
          log?.info("repair: enumerating discriminator legal values", {
            tool: failed.toolCall.toolName,
            at: hint.at,
            values: hint.values,
          })
          throw new Error(
            `Schema rejected this ${failed.toolCall.toolName} call: the ` +
              `discriminator field "${hint.at}" must be exactly one of ` +
              `${hint.values.map((v) => JSON.stringify(v)).join(" | ")}, ` +
              `but you sent ${JSON.stringify(hint.supplied)}. Reissue the ` +
              `call with "${hint.field}" set to one of those exact values, ` +
              `then include the fields that the chosen variant requires.`,
          )
        }
      }
    }
    // Could not repair — SDK emits a native tool-error the model reads/retries.
    return null
  }
}
