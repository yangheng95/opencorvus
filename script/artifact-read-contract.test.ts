import { expect, test } from "bun:test"
import { ArtifactReadChunkSchema, ArtifactReadReferenceChunkSchema } from "../packages/plugin/src/artifact/read-contract"

for (const schema of [ArtifactReadChunkSchema, ArtifactReadReferenceChunkSchema]) {
  const chunk = schema.pick({ text: true })
  test(`artifact UTF-8 text budget for ${schema === ArtifactReadChunkSchema ? "direct" : "reference"} reads`, () => {
    const text = "🌍".repeat(16_384)
    expect(chunk.parse({ text })).toEqual({ text })
    for (const [input, message] of [
      [text + "🌍", "Artifact text exceeds 65536 UTF-8 bytes"],
      ["\ud800", "Invalid text encoding"],
    ]) {
      expect(chunk.safeParse({ text: input }).error?.issues).toEqual([{ code: "custom", path: ["text"], message }])
    }
  })
}
