import { expect, test } from "bun:test"
import z from "zod"
import Ajv from "ajv"
import { asSchema, jsonSchema } from "ai"
import { materializeToolExecutionInput } from "../src/provider/tool-execution-input"
import { ProviderSchema } from "../src/provider/schema"
import { toolSchemaModel } from "./fixture/tool-schema-model"
import { MemoryTool } from "../src/tool/memory"
import { ReadTool } from "../src/tool/read"
import { WorkArtifactAuthorTool, WorkArtifactInspectTool, WorkArtifactValidateTool } from "../src/tool/work-artifact"

const target = z
  .object({
    filePath: z.string(),
    note: z.string().optional(),
  })
  .strict()
const input = z.union([target.extend({ content: z.string() }), target.extend({ attachmentUrl: z.string() })])

test("one original schema serves repeated strict inputs while each invocation validates its own value", async () => {
  const strict = toolSchemaModel("gpt-6.2-sol")
  const loose = toolSchemaModel("other", "other", "@ai-sdk/openai-compatible")
  const conversions: string[] = []
  const declaration = (kind: string) => ({
    "~standard": {
      version: 1, vendor: "receipt",
      jsonSchema: {
        input() {
          conversions.push(kind)
          return { anyOf: [
            { type: "object", properties: { kind: { const: kind }, note: { type: "string" } }, required: ["kind"] },
            { type: "object", properties: { kind: { const: "count" }, count: { type: "integer" } }, required: ["kind", "count"] },
          ] }
        },
      },
      validate: async (value: unknown) => ({ value: { kind, input: value } }),
    },
  })
  const source = declaration("read")
  const prepared = ProviderSchema.input(strict, source)
  const args = { operation: { kind: "read", note: null } }
  expect(await prepared.validate!(args)).toEqual({ success: true, value: { kind: "read", input: { kind: "read" } } })
  expect(await prepared.validate!({ operation: { kind: "count", count: 3 } })).toEqual({
    success: true, value: { kind: "read", input: { kind: "count", count: 3 } },
  })
  expect(ProviderSchema.materializeInput(strict, source, args)).toEqual({ kind: "read" })
  expect(ProviderSchema.materializeInput(loose, source, args)).toEqual(args)
  expect(materializeToolExecutionInput(declaration("write"), { operation: { kind: "write", note: null } })).toEqual({ kind: "write" })
  expect(conversions).toEqual(["read", "write"])
})

test("a lazy tool uses the current declaration at each binding and retains its own validation rules", async () => {
  const model = toolSchemaModel("gpt-6.2-sol")
  const optional = z.object({ note: z.string().optional() })
  const nullable = z.object({ note: z.string().nullable() })
  let allowNull = false
  const lazy = () => allowNull ? asSchema(nullable) : asSchema(optional)
  const first = ProviderSchema.input(model, lazy)
  allowNull = true
  const second = ProviderSchema.input(model, lazy)
  expect(await first.validate!({ note: null })).toEqual({ success: true, value: {} })
  expect(await second.validate!({ note: null })).toEqual({ success: true, value: { note: null } })
  expect(ProviderSchema.materializeInput(model, lazy, { note: null })).toEqual({ note: null })
})

test("materializes both uniquely shaped object branches through the root Provider envelope", () => {
  const providerValues = [
    { operation: { filePath: "/project/report.txt", content: "Report", note: null } },
    {
      operation: {
        filePath: "/project/report.csv",
        attachmentUrl: "/attachment/project/report.csv",
        note: "Original bytes",
      },
    },
  ]
  expect(providerValues.map((value) => input.parse(materializeToolExecutionInput(input, value)))).toEqual([
    { filePath: "/project/report.txt", content: "Report" },
    { filePath: "/project/report.csv", attachmentUrl: "/attachment/project/report.csv", note: "Original bytes" },
  ])
})

test("retains canonical union validation for conflicting active fields", () => {
  const result = input.safeParse(
    materializeToolExecutionInput(input, {
      operation: {
        filePath: "/project/report.txt",
        content: "Report",
        attachmentUrl: "/attachment/project/report.csv",
      },
    }),
  )
  expect(result.error?.issues.map((issue) => issue.code)).toEqual(["invalid_union"])
})

test("preserves a real nullable value in a nested discriminated object branch", () => {
  const text = z
    .object({
      kind: z.literal("text"),
      options: z.object({ value: z.string().optional() }).strict(),
    })
    .strict()
  const values = z.discriminatedUnion("kind", [
    z
      .object({ kind: z.literal("data"), options: z.object({ value: z.string().nullable().optional() }).strict() })
      .strict(),
    z.object({ kind: z.literal("count"), options: z.object({ value: z.number().optional() }).strict() }).strict(),
  ])
  const schema = z.union([text, values])
  expect(
    schema.parse(
      materializeToolExecutionInput(schema, {
        operation: { kind: "data", options: { value: null } },
      }),
    ),
  ).toEqual({ kind: "data", options: { value: null } })
})

test("strict workspace reads retain ordered media paths, an image region and a paged text entry", async () => {
  const model = toolSchemaModel("gpt-6.2-sol")
  const { parameters } = await ReadTool.init()
  const prepared = asSchema(ProviderSchema.input(model, parameters))
  const validate = new Ajv({ allErrors: true, strict: false }).compile(prepared.jsonSchema)
  const imageRegion = { x1: 100, y1: 250, x2: 900, y2: 800, zoom: 2 }
  const pixels = { x: 12011, y: 17, width: 1, height: 65 }
  const batch = {
    files: [
      "汇总.xlsx", "封面.png",
      { filePath: "明细.jpg", imageRegion, offset: null, column: null, limit: null },
      { filePath: "标尺.png", imageRegion: { ...pixels, zoom: null }, offset: null, column: null, limit: null },
      { filePath: "账本.csv", imageRegion: null, offset: 2, column: null, limit: 4 },
    ],
  }
  const result = {
    files: ["汇总.xlsx", "封面.png", { filePath: "明细.jpg", imageRegion },
      { filePath: "标尺.png", imageRegion: pixels }, { filePath: "账本.csv", offset: 2, limit: 4 }],
  }
  const single = { filePath: "清单.txt", imageRegion: null, offset: 3, column: null, limit: 140, asAttachment: null }
  for (const [operation, value] of [[batch, result], [single, { filePath: "清单.txt", offset: 3, limit: 140 }]] as const) {
    expect(validate({ operation }), JSON.stringify(validate.errors)).toBe(true)
    expect(await prepared.validate!({ operation })).toEqual({ success: true, value })
    expect(ProviderSchema.materializeInput(model, parameters, { operation })).toEqual(value)
  }
  validate({ operation: { ...batch, limit: 140 } })
  expect(validate.errors).toContainEqual(expect.objectContaining({
    keyword: "additionalProperties", instancePath: "/operation", params: { additionalProperty: "limit" },
  }))
})

test("flat workspace reads accept both shapes and report the batch window correction", async () => {
  const model = toolSchemaModel("other", "other", "@ai-sdk/openai-compatible")
  const { parameters } = await ReadTool.init()
  const prepared = asSchema(ProviderSchema.input(model, parameters))
  const validate = new Ajv({ allErrors: true, strict: false }).compile(prepared.jsonSchema)
  for (const value of [
    { filePath: "notes.md", limit: 140 },
    { filePath: "ruler.png", imageRegion: { x: 12011, y: 17, width: 1, height: 65, zoom: 8 } },
    { files: ["a.jpg", { filePath: "b.csv", limit: 4 }] },
  ]) {
    expect(validate(value), JSON.stringify(validate.errors)).toBe(true)
    expect(await prepared.validate!(value)).toEqual({ success: true, value })
  }
  expect(await prepared.validate!({ files: ["a.jpg", "b.csv"], limit: 140 })).toMatchObject({
    error: { issues: [{ code: "unrecognized_keys", keys: ["limit"], message: expect.stringContaining("per entry in files") }] },
  })
})

test("shared memory input shapes keep exact actions on strict and flat provider calls", async () => {
  const { parameters } = await MemoryTool.init()
  for (const model of [
    toolSchemaModel("gpt-6.2-sol"),
    toolSchemaModel("other", "other", "@ai-sdk/openai-compatible"),
  ]) {
    const prepared = asSchema(ProviderSchema.input(model, parameters))
    const validate = new Ajv({ allErrors: true, strict: false }).compile(prepared.jsonSchema)
    for (const action of ["session_read", "project_organize", "global_read", "list", "get", "delete"]) {
      const input = action === "get" || action === "delete" ? { action, fileId: "note-1" } : { action }
      const wire = model.providerID === "openai" ? { operation: input } : input
      expect(validate(wire), JSON.stringify(validate.errors)).toBe(true)
      expect(await prepared.validate!(wire)).toEqual({ success: true, value: input })
    }
  }
})

test("strict history requests distinguish project citations from exact session filters", async () => {
  const model = toolSchemaModel("gpt-6.2-sol")
  const { parameters } = await MemoryTool.init()
  const prepared = asSchema(ProviderSchema.input(model, parameters))
  const validate = new Ajv({ allErrors: true, strict: false }).compile(prepared.jsonSchema)
  const scope = expect.objectContaining({
    anyOf: expect.arrayContaining([
      expect.objectContaining({ type: "string", minLength: 1, description: "Exact session. Omit or pass null for the project." }),
      expect.objectContaining({ type: "null" }),
    ]),
  })
  // Bun's nested asymmetric matcher replaces the array that Ajv reads for enums.
  expect(structuredClone(prepared.jsonSchema)).toMatchObject({
    properties: { operation: { anyOf: expect.arrayContaining([
      expect.objectContaining({ properties: expect.objectContaining({
        action: expect.objectContaining({ const: "history_context" }),
        messageID: expect.objectContaining({
          type: "string", minLength: 1, description: "Project message ID identifies the session and attachmentRefs.",
        }),
        sessionID: scope,
      }) }),
      expect.objectContaining({ properties: expect.objectContaining({
        action: expect.objectContaining({ const: "history_search" }),
        excludeCurrentSession: expect.anything(),
        sessionID: scope,
      }) }),
    ]) } },
  })
  for (const [request, optional] of [
    [{ action: "history_context", messageID: "msg_original", attachmentOffset: 2 },
      { before: null, after: null, targetOffset: null, maxCharsPerMessage: null }],
    [{ action: "history_search", query: "交班", excludeCurrentSession: true },
      { maxResults: null, contextWindow: null, includeArchived: null }],
  ] as const) {
    for (const sessionID of [null, "ses_source"]) {
      const wire = { operation: { ...request, ...optional, sessionID } }
      expect(validate(wire), JSON.stringify(validate.errors)).toBe(true)
      expect(await prepared.validate!(wire)).toEqual({
        success: true,
        value: sessionID === null ? request : { ...request, sessionID },
      })
    }
  }
})

test("Office source tools materialize named and unnamed flat inputs from the strict provider schema", async () => {
  const model = toolSchemaModel("gpt-6.2-sol")
  for (const tool of [WorkArtifactInspectTool, WorkArtifactValidateTool]) {
    const { parameters } = await tool.init()
    const prepared = asSchema(ProviderSchema.input(model, parameters))
    const validate = new Ajv({ allErrors: true, strict: false }).compile(prepared.jsonSchema)
    for (const value of [
      { profile: "office.document@1", source_url: "/attachment/project/report.docx" },
      { profile: "office.spreadsheet@1", source_url: "/attachment/project/records.xlsx" },
      { profile: "office.presentation@1", source_url: "/attachment/project/briefing.pptx" },
    ] as const) {
      for (const source_filename of [null, value.source_url.split("/").at(-1)!]) {
        const wire = { ...value, source_filename }
        const canonical = source_filename === null ? value : { ...value, source_filename }
        expect(validate(wire), JSON.stringify(validate.errors)).toBe(true)
        expect(await prepared.validate!(wire)).toEqual({ success: true, value: canonical })
        expect(parameters.parse(canonical)).toEqual(canonical)
      }
    }
  }
})

test("materializes the production Office author default locale and literal blank cells", async () => {
  const parameters = (await WorkArtifactAuthorTool.init()).parameters
  const model = toolSchemaModel("gpt-6.1-sol")
  const prepared = asSchema(ProviderSchema.input(model, parameters))
  const providerInput = {
    operation: {
      profile: "office.spreadsheet@1",
      filename: "Handoff.xlsx",
      locale: null,
      theme: null,
      sheets: [
        {
          name: "Records",
          columns: ["ID", "Amount"],
          column_number_formats: null,
          column_widths: null,
          charts: null,
          column_alignments: null,
          freeze_header: null,
          freeze_columns: null,
          auto_filter: null,
          summary_rows: null,
          section_rows: null,
          cell_styles: null,
          validations: null,
          zebra: null,
          wrap_text: null,
          tab_color: null,
          financial_color_coding: null,
          conditional_formats: null,
          sparklines: null,
          title: null,
          subtitle: null,
          show_gridlines: null,
          print_landscape: null,
          fit_to_page: null,
          rows: [
            ["N03", null],
            ["N04", 0],
          ],
        },
      ],
    },
  }
  const validate = new Ajv({ allErrors: true, strict: false, formats: { "date-time": true } }).compile(
    prepared.jsonSchema,
  )
  expect(validate(providerInput), JSON.stringify(validate.errors)).toBe(true)
  expect(await prepared.validate!(providerInput)).toEqual({
    success: true,
    value: {
      profile: "office.spreadsheet@1",
      filename: "Handoff.xlsx",
      locale: "en-US",
      sheets: [
        {
          name: "Records",
          columns: ["ID", "Amount"],
          rows: [
            ["N03", null],
            ["N04", 0],
          ],
        },
      ],
    },
  })
})

test("resolves nested object leaves and their payload references from the original schema root", () => {
  const schema = jsonSchema({
    anyOf: [{ $ref: "#/$defs/text" }, { oneOf: [{ $ref: "#/$defs/data" }] }],
    $defs: {
      text: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "payload"],
        properties: { kind: { const: "text" }, payload: { type: "string" } },
      },
      data: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "payload"],
        properties: { kind: { const: "data" }, payload: { $ref: "#/$defs/payload" } },
      },
      payload: {
        type: "object",
        additionalProperties: false,
        required: ["value"],
        properties: { value: { type: ["string", "null"] }, note: { type: "string" } },
      },
    },
  })
  expect(
    materializeToolExecutionInput(schema, {
      operation: { kind: "data", payload: { value: null, note: null } },
    }),
  ).toEqual({ kind: "data", payload: { value: null } })
})

test("returns the explicit schema error for a union recurring at the same input location", () => {
  const schema = jsonSchema({
    anyOf: [{ $ref: "#/$defs/nested" }],
    $defs: {
      nested: { anyOf: [{ $ref: "#/$defs/nested" }, { $ref: "#/$defs/data" }] },
      data: {
        type: "object",
        additionalProperties: false,
        required: ["kind"],
        properties: { kind: { const: "data" }, note: { type: "string" } },
      },
    },
  })
  expect(() => materializeToolExecutionInput(schema, { operation: { kind: "data", note: null } })).toThrow(
    new Error("Tool input schema has a recursive union without advancing the input location"),
  )
})

test("materializes a recursive union that advances to child input values", () => {
  const schema = jsonSchema({
    anyOf: [{ $ref: "#/$defs/data" }],
    $defs: {
      data: {
        type: "object",
        additionalProperties: false,
        required: ["kind"],
        properties: {
          kind: { const: "data" },
          note: { type: "string" },
          children: { type: "array", items: { anyOf: [{ $ref: "#/$defs/data" }] } },
        },
      },
    },
  })
  expect(
    materializeToolExecutionInput(schema, {
      operation: { kind: "data", note: null, children: [{ kind: "data", note: null }] },
    }),
  ).toEqual({ kind: "data", children: [{ kind: "data" }] })
})

test("strictRootUnionEnvelope rewrites recursive root $ref '#' into $defs while validating nested payloads", async () => {
  const model = toolSchemaModel("gpt-6.2-sol")
  const raw = jsonSchema({
    anyOf: [
      {
        type: "object",
        additionalProperties: false,
        required: ["kind", "value"],
        properties: {
          kind: { const: "leaf" },
          value: { type: "string" },
          note: { type: "string" },
        },
      },
      {
        type: "object",
        additionalProperties: false,
        required: ["kind", "child"],
        properties: {
          kind: { const: "wrap" },
          child: { $ref: "#" },
        },
      },
    ],
  })
  const prepared = asSchema(ProviderSchema.input(model, raw))
  const validate = new Ajv({ allErrors: true, strict: false }).compile(prepared.jsonSchema)
  const wire = {
    operation: {
      kind: "wrap",
      child: { kind: "leaf", value: "inner", note: null },
    },
  }
  expect(validate(wire), JSON.stringify(validate.errors)).toBe(true)
  expect(await prepared.validate!(wire)).toEqual({
    success: true,
    value: { kind: "wrap", child: { kind: "leaf", value: "inner" } },
  })
})

test("flat root union schema resolves local $ref object variants and preserves mixed non-object unions losslessly", () => {
  const flatModel = toolSchemaModel("other", "other", "@ai-sdk/openai-compatible")
  const refUnion = {
    $defs: {
      Alpha: {
        type: "object" as const,
        properties: { kind: { type: "string" as const, const: "alpha" }, a: { type: "string" as const } },
        required: ["kind", "a"],
      },
      Beta: {
        type: "object" as const,
        properties: { kind: { type: "string" as const, const: "beta" }, b: { type: "number" as const } },
        required: ["kind", "b"],
      },
    },
    anyOf: [{ $ref: "#/$defs/Alpha" }, { $ref: "#/$defs/Beta" }],
  }
  const flattened = ProviderSchema.normalize(flatModel, refUnion)
  expect(flattened).toMatchObject({
    type: "object",
    required: ["kind"],
    properties: {
      kind: { type: "string", enum: ["alpha", "beta"] },
      a: { type: "string" },
      b: { type: "number" },
    },
  })

  const mixedUnion = {
    anyOf: [
      { type: "object" as const, properties: { kind: { type: "string" as const } }, required: ["kind"] },
      { type: "string" as const },
    ],
  }
  const preserved = ProviderSchema.normalize(flatModel, mixedUnion)
  expect(preserved).toEqual(mixedUnion)
})

test("materializeToolExecutionInput strips optional nulls inside nullable array unions", () => {
  const schema = z.object({
    items: z
      .array(
        z
          .object({
            name: z.string(),
            note: z.string().optional(),
          })
          .strict(),
      )
      .nullable(),
  })
  expect(
    schema.parse(
      materializeToolExecutionInput(schema, {
        items: [{ name: "row-1", note: null }],
      }),
    ),
  ).toEqual({ items: [{ name: "row-1" }] })
  expect(
    schema.parse(
      materializeToolExecutionInput(schema, {
        items: null,
      }),
    ),
  ).toEqual({ items: null })
})

test("OpenAI strict mode folds representable allOf constraints and both strict and flat projections rebase #/anyOf/0 refs cleanly", async () => {
  const strictModel = toolSchemaModel("gpt-6.2-sol")
  const flatModel = toolSchemaModel("other", "other", "@ai-sdk/openai-compatible")

  // W6A-13: multi-constraint allOf folds into direct scalar bounds in OpenAI strict schema
  const allOfSchema = {
    type: "object" as const,
    properties: {
      count: {
        type: "integer" as const,
        allOf: [{ minimum: 1 }, { maximum: 4 }],
      },
    },
    required: ["count"],
  }
  const normalizedStrict = ProviderSchema.normalize(strictModel, allOfSchema)
  expect(normalizedStrict.properties?.count).toEqual({ type: "integer", minimum: 1, maximum: 4 })

  // W6A-15: root union with descendant branch pointer #/anyOf/0 compiles cleanly in both strict and flat modes
  const branchRefUnion: Parameters<typeof ProviderSchema.normalize>[1] = {
    anyOf: [
      {
        type: "object" as const,
        additionalProperties: false,
        required: ["value"],
        properties: {
          value: { type: "string" as const },
          next: { $ref: "#/anyOf/0" },
        },
      },
      {
        type: "object" as const,
        additionalProperties: false,
        required: ["id"],
        properties: {
          id: { type: "number" as const },
        },
      },
    ],
  }
  const strictPrepared = asSchema(ProviderSchema.input(strictModel, jsonSchema(branchRefUnion)))
  const strictValidate = new Ajv({ allErrors: true, strict: false }).compile(strictPrepared.jsonSchema)
  expect(
    strictValidate({ operation: { value: "head", next: { value: "tail", next: null } } }),
    JSON.stringify(strictValidate.errors),
  ).toBe(true)
  expect(
    await strictPrepared.validate!({ operation: { value: "head", next: { value: "tail", next: null } } }),
  ).toEqual({
    success: true,
    value: { value: "head", next: { value: "tail" } },
  })

  const flatNormalized = ProviderSchema.normalize(flatModel, branchRefUnion)
  const flatValidate = new Ajv({ allErrors: true, strict: false }).compile(flatNormalized)
  expect(flatValidate({ value: "head", next: { value: "tail" } }), JSON.stringify(flatValidate.errors)).toBe(true)
})
