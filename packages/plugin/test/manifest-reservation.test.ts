import { expect, test } from "bun:test"
import { TaskArtifactTreeNameSchema } from "../src/task-artifact.js"

test("all portable snapshot manifest spellings receive the reserved-name diagnostic", () => {
  for (const name of ["manifest.json", "Manifest.json", "MANIFEST.JSON"]) {
    expect(() => TaskArtifactTreeNameSchema.parse(name)).toThrow("manifest.json is reserved")
  }
})
