import Ajv from "ajv"
import { version as vegaLiteVersion } from "vega-lite"
import schema from "vega-lite/vega-lite-schema.json" with { type: "json" }
import type { InteractiveArtifactPayload } from "./schema"

// Loaded only for new plot publications. Keep the renderer and its grammar on
// the same catalog version, without embedding this schema in model requests.
const validate = new Ajv({
  strict: false,
  validateFormats: false, // Vega's format annotations are outside the JSON structural contract.
  inlineRefs: false,
  code: { optimize: false },
}).compile(schema)

type Plot = Extract<InteractiveArtifactPayload, { renderer: "chart@1" | "dashboard@1" }>

export const VEGA_LITE_INSTALLED_VERSION = vegaLiteVersion
const VEGA_LITE_MAJOR = Number.parseInt(VEGA_LITE_INSTALLED_VERSION.split(".")[0] ?? "", 10) || 6
export const CANONICAL_VEGA_LITE_SCHEMA_URL = `https://vega.github.io/schema/vega-lite/v${VEGA_LITE_MAJOR}.json`

const VEGA_LITE_SCHEMA_URL_PATTERN = new RegExp(
  `^https?://vega\\.github\\.io/schema/vega-lite/v${VEGA_LITE_MAJOR}(?:\\.\\d+)*\\.json$`,
)

function validateViewSpec(spec: Record<string, unknown>, data: Plot["data"], root: string): Record<string, unknown> {
  const declaredSchema = spec.$schema
  if (declaredSchema !== undefined) {
    if (typeof declaredSchema !== "string" || !VEGA_LITE_SCHEMA_URL_PATTERN.test(declaredSchema)) {
      throw new Error(
        `Invalid Vega-Lite ${root}/$schema: must match "${CANONICAL_VEGA_LITE_SCHEMA_URL}" (installed Vega-Lite v${VEGA_LITE_INSTALLED_VERSION}, ending with ".json") or be omitted`,
      )
    }
  }
  const canonicalSpec = declaredSchema === undefined ? { $schema: CANONICAL_VEGA_LITE_SCHEMA_URL, ...spec } : spec
  // The native View supplies the rows separately from the authored spec.
  if (validate({ ...canonicalSpec, data: { values: data } })) return canonicalSpec
  // Union branches produce many root-level errors. Report the deepest
  // failing field and the distinct constraints at that location.
  const errors = validate.errors!
  const path = errors.reduce((best, e) => e.instancePath.split("/").length > best.split("/").length ? e.instancePath : best, "")
  const issues = errors
    .filter((e) => e.instancePath === path && e.keyword !== "anyOf")
    .map((e) => e.keyword === "additionalProperties" ? `unexpected property ${e.params.additionalProperty}` : e.message)
  throw new Error(`Invalid Vega-Lite ${root}${path}: ${[...new Set(issues)].slice(0, 3).join(" or ")}`)
}

export function validateVegaPublication(payload: Plot): Plot {
  if (payload.renderer === "chart@1") {
    const spec = validateViewSpec(payload.spec, payload.data, "spec")
    return spec === payload.spec ? payload : { ...payload, spec }
  }
  const views = payload.views.map((view, index) => {
    const spec = validateViewSpec(view.spec, payload.data, `views[${index}].spec`)
    return spec === view.spec ? view : { ...view, spec }
  })
  return { ...payload, views }
}
