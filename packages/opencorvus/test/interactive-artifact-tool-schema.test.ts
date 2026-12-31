import { describe, expect, test } from "bun:test"
import Ajv from "ajv"
import { asSchema, tool } from "ai"
import { normalizedProviderToolDefinition } from "../src/capability/reveal-owner"
import { activatedCapability, ActivatedCapability, assertCapabilityToolDefinitionBudget } from "../src/capability/reveal-receipt"
import { canonicalToolInputSchema } from "../src/provider/tool-execution-input"
import type { Provider } from "../src/provider/provider"
import { SessionLoop } from "../src/session/loop"
import { canonicalPublishableInteractiveArtifactFromToolPayload, InteractiveArtifactPayload } from "../src/interactive-artifact/schema"
import {
  createPublishInteractiveArtifactAiTool,
  PublishInteractiveArtifactParameters,
  PublishInteractiveArtifactTool,
} from "../src/tool/publish-interactive-artifact"

function providerModels(): Provider.Model[] {
  const common = {
    limit: { context: 1_000_000, input: 900_000, output: 4_096 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: true,
      temperature: false,
      input: { text: true, image: false, audio: false, video: false },
      output: { text: true, image: false, audio: false, video: false },
    },
    options: {},
  }
  return [
    {
      ...common,
      id: "claude-artifact-schema",
      providerID: "anthropic",
      name: "Anthropic artifact schema",
      api: { id: "claude-artifact-schema", npm: "@ai-sdk/anthropic" },
    },
    {
      ...common,
      id: "gpt-artifact-schema",
      providerID: "openai",
      name: "OpenAI artifact schema",
      api: { id: "gpt-artifact-schema", npm: "@ai-sdk/openai" },
    },
  ] as Provider.Model[]
}

describe("interactive artifact Tool schema", () => {
  test.each(providerModels())("shares a compact, executable 19-renderer declaration and reveal receipt on $providerID", async (model) => {
    const name = PublishInteractiveArtifactTool.id
    const registry = await PublishInteractiveArtifactTool.init()
    const direct = createPublishInteractiveArtifactAiTool()
    expect(canonicalToolInputSchema(registry.parameters)).toBe(canonicalToolInputSchema(direct.inputSchema))
    const prepared = SessionLoop.prepareProviderTool({
      name, source: "registry", model, tool: tool({ description: registry.description, inputSchema: registry.parameters }),
    })
    const extra = SessionLoop.prepareProviderTool({ name, source: "extra", model, tool: direct })
    const schema = canonicalToolInputSchema(prepared.inputSchema)
    expect(canonicalToolInputSchema(extra.inputSchema)).toBe(schema)
    const definition = normalizedProviderToolDefinition(name, prepared)
    expect(normalizedProviderToolDefinition(name, extra)).toEqual(definition)

    // Project the same Zod shape through the default inline provider conversion.
    const inline = SessionLoop.prepareProviderTool({
      name, source: "registry", model, tool: tool({ inputSchema: registry.parameters.clone() }),
    })
    const before = JSON.stringify(normalizedProviderToolDefinition(name, inline).input_schema).length
    const after = JSON.stringify(definition.input_schema).length
    // Draft 7 uses longer #/definitions references than the former 2020-12
    // projection. Check sharing against the inline form and the actual tool budget.
    expect(schema.jsonSchema.$schema).toBe("http://json-schema.org/draft-07/schema#")
    expect(Object.keys(schema.jsonSchema.definitions ?? {}).length).toBeGreaterThan(0)
    expect(after, `${model.providerID} schema characters: ${before} -> ${after}`).toBeLessThan(before)
    const ref = { kind: "tool", source: "platform", owner_ref: "tool-registry", local_ref: name } as const
    const receipt = ActivatedCapability.parse(activatedCapability(ref, ref, definition))
    const metrics = assertCapabilityToolDefinitionBudget(name, definition)
    expect(receipt).toMatchObject({ payload_chars: JSON.stringify(definition).length, payload_tokens: metrics.tokens })

    const strict = model.providerID === "openai"
    const optional = (...keys: string[]) => strict ? Object.fromEntries(keys.map(key => [key, null])) : {}
    const attachment = (mime: string) => ({
      sha: "a".repeat(64), url: "/attachment/prj_example/asset", mime, size: 12, ...optional("filename"),
    })
    const contents = [
      { renderer: "document@1", markdown: "Text" },
      { renderer: "table@1", columns: [{ id: "a", label: "A", dataType: "number" }], rows: [{ a: 1 }] },
      { renderer: "chart@1", spec: {}, data: [{ a: 1 }] },
      { renderer: "diagram@1", source: "graph LR\nA --> B" },
      { renderer: "code@1", language: "plaintext", source: "a", editable: false, ...optional("filename") },
      { renderer: "diff@1", language: "plaintext", original: "a", modified: "b", ...optional("originalLabel", "modifiedLabel") },
      { renderer: "candlestick@1", series: [{ time: 1, open: 2, close: 3, low: 1, high: 4, ...optional("volume") }] },
      { renderer: "media@1", kind: "image", source: attachment("image/png"), alt: "Map", ...optional("caption") },
      { renderer: "file-preview@1", kind: "pdf", source: attachment("application/pdf") },
      { renderer: "map@1", geojson: { type: "FeatureCollection", features: [
        { type: "Feature", geometry: { type: "MultiPoint", coordinates: [[1, 2]] }, properties: {} },
      ] } },
      { renderer: "notebook@1", cells: [{ kind: "markdown", markdown: "Report" }] },
      { renderer: "presentation@1", aspectRatio: "16:9", slides: [
        { id: "a", title: "First", markdown: "Report", ...optional("notes", "image", "imageAlt") },
      ] },
      { renderer: "spreadsheet@1", editable: false, sheets: [
        { id: "a", name: "Sheet", rowCount: 1, columnCount: 1, frozenRows: 0, frozenColumns: 0, cells: [] },
      ] },
      { renderer: "dashboard@1", metrics: [], filters: [], views: [{ id: "a", title: "A", spec: {}, span: "half" }], data: [{ a: 1 }] },
      { renderer: "timeline@1", groups: [], items: [
        { id: "a", kind: "point", content: "A", start: "2026-12-29T12:00:00Z", ...optional("group", "color") },
      ], ...optional("viewport") },
      { renderer: "network@1", layout: "grid", nodes: [{ id: "a", label: "A", ...optional("group", "metadata") }], edges: [] },
      { renderer: "tree@1", defaultExpandedDepth: 1, nodes: [{ id: "a", label: "A", ...optional("parentID", "description", "metadata") }] },
      { renderer: "terminal@1", output: "done", columns: 80, rows: 24, ...optional("command", "workingDirectory", "exitCode") },
      { renderer: "model-3d@1", source: attachment("model/gltf-binary"), alt: "Model", exposure: 1, ...optional("poster", "animation", "cameraOrbit") },
    ] as const
    const validate = new Ajv({ strict: false, formats: { "date-time": true } }).compile(schema.jsonSchema)
    expect(new Set(contents.map(content => content.renderer)).size).toBe(19)
    for (const content of contents) {
      const input = { artifact: { schemaVersion: "1", title: "Example", content, ...optional("presentation") } }
      expect(validate(input), `${content.renderer}: ${JSON.stringify(validate.errors)}`).toBe(true)
      const result = await schema.validate!(input)
      if (!result.success) throw result.error
      const parsed = PublishInteractiveArtifactParameters.parse(result.value)
      expect(canonicalPublishableInteractiveArtifactFromToolPayload(parsed.artifact).renderer).toBe(content.renderer)
    }
    const mismatch = {
      artifact: { schemaVersion: "1", title: "Mismatch", ...optional("presentation"), content: {
        renderer: "media@1", kind: "image", source: attachment("video/mp4"), alt: "Image", ...optional("caption"),
      } },
    }
    expect(validate(mismatch)).toBe(true)
    const rejected = await schema.validate!(mismatch)
    expect(rejected).toMatchObject({
      success: false, error: { issues: [expect.objectContaining({
        path: ["artifact", "content", "source", "mime"], message: "media kind must match attachment MIME",
      })] },
    })
  })

  test.each(["\nflowchart TD\n  A --> B\n", " \r\nflowchart TD\r\nA[未闭合节点\r\n\t"])(
    "preserves complete Mermaid source through Tool and canonical publication parsing: %j", (source) => {
      const input = { artifact: { schemaVersion: "1" as const, title: "Source handoff", content: { renderer: "diagram@1" as const, source } } }
      const parsed = PublishInteractiveArtifactParameters.parse(input)
      expect(parsed).toEqual(input)
      const canonical = canonicalPublishableInteractiveArtifactFromToolPayload(parsed.artifact)
      expect(InteractiveArtifactPayload.parse(canonical)).toEqual({ schemaVersion: "1", title: "Source handoff", renderer: "diagram@1", source })
    },
  )

  test("maps whitespace-only Mermaid source to its explicit validation contract", () => {
    const parsed = PublishInteractiveArtifactParameters.safeParse({ artifact: { schemaVersion: "1", title: "Blank", content: { renderer: "diagram@1", source: " \r\n\t " } } })
    expect(parsed.error?.issues.map(({ path, message }) => ({ path, message }))).toContainEqual(
      { path: ["artifact", "content", "source"], message: "diagram source must contain non-whitespace characters" },
    )
  })

  test("preserves the complete diagram source at the publication length boundary", () => {
    const prefix = "flowchart LR\n  A[\"原件😀\"] --> B[\"交接\"]\n"
    const source = prefix + " ".repeat(200_000 - prefix.length)
    const input = { artifact: { schemaVersion: "1" as const, title: "Full source", content: { renderer: "diagram@1" as const, source } } }
    const parsed = PublishInteractiveArtifactParameters.parse(input)
    expect(parsed).toEqual(input)
    const canonical = canonicalPublishableInteractiveArtifactFromToolPayload(parsed.artifact)
    expect(InteractiveArtifactPayload.parse(canonical)).toEqual({ schemaVersion: "1", title: "Full source", renderer: "diagram@1", source })
  })

  test("maps a diagram beyond the publication length boundary to its precise source error", () => {
    const result = PublishInteractiveArtifactParameters.safeParse({
      artifact: { schemaVersion: "1", title: "Over budget", content: { renderer: "diagram@1", source: "x".repeat(200_001) } },
    })
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({ code: "too_big", maximum: 200_000, inclusive: true, path: ["artifact", "content", "source"] }),
    )
  })

  test("accepts the canonical document payload through the factored Provider projection", () => {
    const result = PublishInteractiveArtifactParameters.parse({
      artifact: {
        schemaVersion: "1",
        title: "Mission outcome",
        content: {
          renderer: "document@1",
          markdown: "# Accepted\n\nThe Mission completed with canonical evidence.",
        },
      },
    })

    expect(result).toEqual({
      artifact: {
        schemaVersion: "1",
        title: "Mission outcome",
        content: {
          renderer: "document@1",
          markdown: "# Accepted\n\nThe Mission completed with canonical evidence.",
        },
      },
    })
  })

  test("provides satisfiable OpenAI and Anthropic schemas for one canonical document", () => {
    const providerInput = {
      artifact: {
        schemaVersion: "1",
        title: "Mission outcome",
        presentation: { height: 240 },
        content: {
          renderer: "document@1",
          markdown: "# Accepted\n\nThe Mission completed with canonical evidence.",
        },
      },
    }
    const acceptedProviders = providerModels().map((model) => {
      const prepared = SessionLoop.prepareProviderTool({
        name: "publish_interactive_artifact",
        source: "registry",
        model,
        tool: createPublishInteractiveArtifactAiTool(),
      })
      const schema = asSchema((prepared as { inputSchema?: unknown }).inputSchema as never).jsonSchema
      const validate = new Ajv({ allErrors: true, strict: false, formats: { "date-time": true } }).compile(schema)
      expect(validate(providerInput), JSON.stringify(validate.errors)).toBe(true)
      return model.providerID
    })

    expect(acceptedProviders.sort()).toEqual(["anthropic", "openai"])
  })

  test("publishes literal blanks and formula cells through the strict Provider contract", async () => {
    const model = providerModels().find((candidate) => candidate.providerID === "openai")!
    const prepared = SessionLoop.prepareProviderTool({
      name: "publish_interactive_artifact",
      source: "registry",
      model,
      tool: createPublishInteractiveArtifactAiTool(),
    })
    const schema = asSchema((prepared as { inputSchema?: unknown }).inputSchema as never)
    const providerInput = {
      artifact: {
        schemaVersion: "1",
        title: "Formula review",
        presentation: null,
        content: {
          renderer: "spreadsheet@1",
          editable: true,
          sheets: [
            {
              id: "records",
              name: "Records",
              rowCount: 2,
              columnCount: 2,
              frozenRows: 0,
              frozenColumns: 0,
              cells: [
                { address: "A1", value: null, numberFormat: null, style: null },
                { address: "A2", value: 12.5, numberFormat: "0.00", style: null },
                { address: "B2", formula: "=A2*2", computed: 25, numberFormat: "0.00", style: null },
              ],
            },
          ],
        },
      },
    }
    const validate = new Ajv({ allErrors: true, strict: false, formats: { "date-time": true } }).compile(
      schema.jsonSchema,
    )
    expect(validate(providerInput), JSON.stringify(validate.errors)).toBe(true)
    expect(await schema.validate!(providerInput)).toEqual({
      success: true,
      value: {
        artifact: {
          schemaVersion: "1",
          title: "Formula review",
          content: {
            renderer: "spreadsheet@1",
            editable: true,
            sheets: [
              {
                id: "records",
                name: "Records",
                rowCount: 2,
                columnCount: 2,
                frozenRows: 0,
                frozenColumns: 0,
                cells: [
                  { address: "A1", value: null },
                  { address: "A2", value: 12.5, numberFormat: "0.00" },
                  { address: "B2", formula: "=A2*2", computed: 25, numberFormat: "0.00" },
                ],
              },
            ],
          },
        },
      },
    })
  })

  test("preserves canonical renderer refinements in the factored Provider projection", () => {
    const result = PublishInteractiveArtifactParameters.safeParse({
      artifact: {
        schemaVersion: "1",
        title: "Mismatched media",
        content: {
          renderer: "media@1",
          kind: "image",
          source: {
            sha: "a".repeat(64),
            url: "/attachment/prj_example/video.mp4",
            mime: "video/mp4",
            size: 128,
          },
          alt: "A canonical attachment with a mismatched MIME type",
        },
      },
    })

    expect(result.error?.issues.map((issue) => ({ path: issue.path, message: issue.message }))).toContainEqual({
      path: ["artifact", "content", "source", "mime"],
      message: "media kind must match attachment MIME",
    })
  })

  test("maps unknown Tool input to the strict projection error before canonical persistence", () => {
    const result = PublishInteractiveArtifactParameters.safeParse({
      artifact: {
        schemaVersion: "1",
        title: "Mission outcome",
        forged: "must not be stripped",
        content: {
          renderer: "document@1",
          markdown: "# Accepted",
        },
      },
    })

    expect(result.error?.issues).toEqual([
      expect.objectContaining({ code: "unrecognized_keys", keys: ["forged"], path: ["artifact"] }),
    ])
  })
})
