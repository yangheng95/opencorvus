import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { isGeneratedArtifactPath, PRETTIER_ARTIFACT_PATHS } from "../../../../script/generated-artifacts.js"
import { validateExpertSquadSourceCapabilities } from "../src/expert-squad-authoring.js"

function validate(excluded_globs: string[]) {
  return validateExpertSquadSourceCapabilities({
    collaborations: [],
    manifests: [],
    definition: {
      schema_version: 1,
      source_root_hint: import.meta.dir,
      source_pipeline: { path: "pipeline.json", version: "1" },
      excluded_sources: ["scratch"],
      platform_surface_definitions: [{ id: "archive", description: "Archive inputs" }],
      imported_closures: [],
      native_replacements: [],
      role_capabilities: [],
      collaborations: [],
      pipeline_groups: [],
      unavailable: [],
      pipeline_assets: [
        {
          id: "notes",
          source: "notes",
          file_count: 1,
          sha256: createHash("sha256").update("notes").digest("hex"),
          owners: [{ kind: "platform", surface_id: "archive" }],
          excluded_globs,
        },
      ],
    },
  })
}

test("pipeline exclusions preserve wildcard names and recursive directory globs", () => {
  const globs = ["*.tmp", "dist/**", "notes?.md", "**/cache/*.log"]
  expect(validate(globs).pipeline_assets[0]?.excluded_globs).toEqual(globs)
})

test.each(["", "../x", "a/../x", "./x", "/root/*", "C:/x", "a\\b", "a//b", "tmp/", "a\0b", "x\ny"])(
  "unsafe exclusion %j reports the invalid pattern",
  (pattern) => {
    expect(() => validate([pattern])).toThrow("Invalid relative excluded_globs pattern: " + JSON.stringify(pattern))
  },
)

test("the generated worker template inventory participates in root formatting and freshness checks", () => {
  const file = "packages/sdk/js/src/expert-squad/files.ts"
  expect(isGeneratedArtifactPath(file)).toBe(true)
  expect(PRETTIER_ARTIFACT_PATHS).toContain(file)
})
