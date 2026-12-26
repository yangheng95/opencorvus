import Ajv from "ajv"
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

const VEGA_LITE_SCHEMA_URL_PATTERN = /^https?:\/\/vega\.github\.io\/schema\/vega-lite\/v\d+(?:\.\d+)*\.json$/

export function validateVegaPublication(payload: Plot) {
  const views = payload.renderer === "chart@1" ? [payload] : payload.views
  for (const [index, view] of views.entries()) {
    const root = payload.renderer === "chart@1" ? "spec" : `views[${index}].spec`
    const declaredSchema = view.spec.$schema
    if (declaredSchema !== undefined) {
      if (typeof declaredSchema !== "string" || !VEGA_LITE_SCHEMA_URL_PATTERN.test(declaredSchema)) {
        throw new Error(
          `Invalid Vega-Lite ${root}/$schema: must match "https://vega.github.io/schema/vega-lite/v5.json" (ending with ".json") or be omitted`,
        )
      }
    }
    // The native View supplies the rows separately from the authored spec.
    if (validate({ ...view.spec, data: { values: payload.data } })) continue
    // Union branches produce many root-level errors. Report the deepest
    // failing field and the distinct constraints at that location.
    const errors = validate.errors!
    const path = errors.reduce((best, e) => e.instancePath.split("/").length > best.split("/").length ? e.instancePath : best, "")
    const issues = errors
      .filter((e) => e.instancePath === path && e.keyword !== "anyOf")
      .map((e) => e.keyword === "additionalProperties" ? `unexpected property ${e.params.additionalProperty}` : e.message)
    throw new Error(`Invalid Vega-Lite ${root}${path}: ${[...new Set(issues)].slice(0, 3).join(" or ")}`)
  }
}
