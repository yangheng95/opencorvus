import { JSON_SCHEMA, Type, load as loadYaml } from "js-yaml"

export interface CordisJsTagValue {
  readonly __cordisJsExpr: string
}

export function isCordisJsTagValue(value: unknown): value is CordisJsTagValue {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { __cordisJsExpr?: unknown }).__cordisJsExpr === "string"
  )
}

function makeReadOnlyJsScalarType(tag: string) {
  return new Type(tag, {
    kind: "scalar",
    construct(data: unknown): CordisJsTagValue {
      return { __cordisJsExpr: typeof data === "string" ? data.trim() : "" }
    },
  })
}

const SAFE_CORDIS_YAML_SCHEMA = JSON_SCHEMA.extend([
  makeReadOnlyJsScalarType("!js"),
  makeReadOnlyJsScalarType("tag:yaml.org,2002:js"),
  makeReadOnlyJsScalarType("tag:yaml.org,2002:js/function"),
  new Type("tag:yaml.org,2002:js/undefined", {
    kind: "scalar",
    construct(): undefined {
      return undefined
    },
  }),
])

/**
 * Parse YAML (including DeepSeek Harness Cordis patch files containing `!!js` tags)
 * without executing any JavaScript expressions. `!!js` scalars are preserved as
 * inert `{ __cordisJsExpr }` records for static environment-variable extraction.
 */
export function parseSafeCordisYaml(source: string): unknown {
  return loadYaml(source, { schema: SAFE_CORDIS_YAML_SCHEMA })
}

/**
 * Extract a static `process.env.<NAME>` environment variable identifier from a
 * Cordis `!!js` expression without evaluating arbitrary code.
 */
export function extractProcessEnvVarFromJsExpr(expr: string): string | undefined {
  const trimmed = expr.trim()
  const dotMatch = /^process\.env\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(trimmed)
  if (dotMatch) return dotMatch[1]
  const bracketMatch = /^process\.env\[(?:"([A-Za-z_][A-Za-z0-9_]*)"|'([A-Za-z_][A-Za-z0-9_]*)')\]$/.exec(trimmed)
  if (bracketMatch) return bracketMatch[1] ?? bracketMatch[2]
  return undefined
}
