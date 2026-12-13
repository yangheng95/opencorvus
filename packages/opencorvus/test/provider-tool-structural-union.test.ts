import { expect, test } from "bun:test"
import z from "zod"
import Ajv from "ajv"
import { asSchema, jsonSchema } from "ai"
import { materializeToolExecutionInput } from "../src/provider/tool-execution-input"
import { ProviderSchema } from "../src/provider/schema"
import type { Provider } from "../src/provider/provider"
import { ReadTool } from "../src/tool/read"
import { WorkArtifactAuthorTool, WorkArtifactInspectTool, WorkArtifactValidateTool } from "../src/tool/work-artifact"

const target = z
  .object({
    filePath: z.string(),
    note: z.string().optional(),
  })
  .strict()
const input = z.union([target.extend({ content: z.string() }), target.extend({ attachmentUrl: z.string() })])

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

test("strict workspace reads retain ordered media paths and a paged text entry", async () => {
  const model = {
    id: "gpt-6.2-sol",
    providerID: "openai",
    api: { id: "gpt-6.2-sol", npm: "@ai-sdk/openai" },
  } as Provider.Model
  const { parameters } = await ReadTool.init()
  const prepared = asSchema(ProviderSchema.input(model, parameters))
  const validate = new Ajv({ allErrors: true, strict: false }).compile(prepared.jsonSchema)
  const value = {
    filePath: null, asAttachment: null, offset: null, column: null, limit: null,
    files: ["汇总.xlsx", "封面.png", { filePath: "账本.csv", offset: 2, column: null, limit: 4 }],
  }
  expect(validate(value), JSON.stringify(validate.errors)).toBe(true)
  expect(await prepared.validate!(value)).toEqual({
    success: true,
    value: { files: ["汇总.xlsx", "封面.png", { filePath: "账本.csv", offset: 2, limit: 4 }] },
  })
})

test("Office source tools materialize named and unnamed flat inputs from the strict provider schema", async () => {
  const model = {
    id: "gpt-6.2-sol",
    providerID: "openai",
    api: { id: "gpt-6.2-sol", npm: "@ai-sdk/openai" },
  } as Provider.Model
  for (const tool of [WorkArtifactInspectTool, WorkArtifactValidateTool]) {
    const { parameters } = await tool.init()
    const prepared = asSchema(ProviderSchema.input(model, parameters))
    const validate = new Ajv({ allErrors: true, strict: false }).compile(prepared.jsonSchema)
    for (const value of [
      { profile: "office.document@1", source_url: "/attachment/project/report.docx" },
      { profile: "office.spreadsheet@1", source_url: "/attachment/project/records.xlsx" },
      { profile: "office.presentation@1", source_url: "/attachment/project/briefing.pptx" },
    ]) {
      for (const source_filename of [null, value.source_url.split("/").at(-1)!]) {
        const wire = { ...value, source_filename }
        const canonical = source_filename === null ? value : wire
        expect(validate(wire), JSON.stringify(validate.errors)).toBe(true)
        expect(await prepared.validate!(wire)).toEqual({ success: true, value: canonical })
        expect(parameters.parse(canonical)).toEqual(canonical)
      }
    }
  }
})

test("materializes the production Office author default locale and literal blank cells", async () => {
  const parameters = (await WorkArtifactAuthorTool.init()).parameters
  const model = {
    id: "gpt-6.1-sol",
    providerID: "openai",
    api: { id: "gpt-6.1-sol", npm: "@ai-sdk/openai" },
  } as Provider.Model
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
