import { describe, expect, test } from "bun:test"
import Ajv from "ajv"
import { asSchema } from "ai"
import type { Provider } from "../src/provider/provider"
import { SessionLoop } from "../src/session/loop"
import { canonicalPublishableInteractiveArtifactFromToolPayload, InteractiveArtifactPayload } from "../src/interactive-artifact/schema"
import {
  createPublishInteractiveArtifactAiTool,
  PublishInteractiveArtifactParameters,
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
