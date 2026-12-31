import { expect, test } from "bun:test"
import Ajv from "ajv"
import Ajv2019 from "ajv/dist/2019"
import Ajv2020 from "ajv/dist/2020"
import { asSchema, jsonSchema, tool, InvalidToolInputError, type ToolExecutionOptions } from "ai"
import z from "zod"
import { toolSchemaModel } from "./fixture/tool-schema-model"
import { SessionLoop } from "../src/session/loop"
import { Message } from "../src/session/message"

const model = toolSchemaModel("gpt-6.1-sol")
const options = {
  toolCallId: "call_null_value_contract",
  messages: [],
  context: {},
  abortSignal: new AbortController().signal,
} satisfies ToolExecutionOptions<Record<string, never>>

async function captureStructured(schema: Record<string, unknown>, value: Record<string, unknown>) {
  let captured: unknown
  const prepared = SessionLoop.prepareProviderTool({
    name: "StructuredOutput",
    source: "structured",
    model,
    tool: SessionLoop.createStructuredOutputTool({
      schema,
      onSuccess: (output) => {
        captured = output
      },
    }),
  })
  const declaration = asSchema(prepared.inputSchema)
  const validate = new Ajv({ strict: false, validateFormats: false }).compile(declaration.jsonSchema)
  expect(validate(value), JSON.stringify(validate.errors)).toBe(true)
  await prepared.execute!(value, options)
  return captured
}

test("strict structured arguments decode scalar, array and union values exactly once", async () => {
  const rows = { type: "array", items: { type: "integer" } }
  const union = { anyOf: [rows, { type: "string" }, { type: "object", properties: { value: { type: "integer" } }, required: ["value"] }] }
  const cases: [Record<string, unknown>, unknown][] = [
    [rows, [1, 2, 3]], [rows, []], [{ type: "string" }, "approved"], [{ type: "string" }, ""],
    [{ type: "boolean" }, false], [{ type: "integer" }, 0], [{ type: "number" }, 1.25],
    [{ type: "null" }, null], [{ type: ["null", "object"] }, null],
    [union, [2, 3]], [union, "ok"], [union, { value: 0 }],
    [{ enum: [false, null, "approved"] }, false], [{}, null],
  ]
  for (const [schema, value] of cases) expect(await captureStructured(schema, { value })).toEqual(value)
  const direct = { type: "object", properties: { value: { type: "boolean" } }, required: ["value"] }
  expect(await captureStructured(direct, { value: false })).toEqual({ value: false })
  expect(await captureStructured({ ...direct, type: ["object"] }, { value: true })).toEqual({ value: true })
  expect(await captureStructured({
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "array",
    items: [{ type: "integer" }, { type: "boolean" }],
    additionalItems: false,
  }, { value: [0, false] })).toEqual([0, false])
})

test("strict response envelopes retain both definition maps and rebase recursive and branch references", async () => {
  const schema = {
    $ref: "#/$defs/list",
    $defs: { list: { type: "array", items: { $ref: "#/definitions/count" } } },
    definitions: { count: { type: "integer", minimum: 0 } },
  }
  expect(await captureStructured(schema, { value: [0, 1, 2] })).toEqual([0, 1, 2])
  const recursive = {
    oneOf: [
      { type: "integer" },
      { type: "array", items: { $ref: "#" } },
      { type: "object", properties: { value: { $ref: "#/oneOf/0" } }, required: ["value"] },
    ],
  }
  const tree = [0, [1, { value: 2 }]]
  expect(await captureStructured(recursive, { value: tree })).toEqual(tree)
})

test("structured validation reports a typed error for invalid referenced values or malformed envelopes", async () => {
  const schema = { $ref: "#/$defs/count", $defs: { count: { type: "integer", minimum: 0 } } }
  const captured: unknown[] = []
  const prepared = SessionLoop.prepareProviderTool({
    name: "StructuredOutput",
    source: "structured",
    model,
    tool: SessionLoop.createStructuredOutputTool({ schema, onSuccess: (value) => captured.push(value) }),
  })
  for (const input of [{ value: -1 }, { value: "0" }, {}, { value: 0, extra: true }, 0]) {
    await expect(prepared.execute!(input, options)).rejects.toBeInstanceOf(Message.StructuredOutputPayloadError)
  }
  await prepared.execute!({ value: 0 }, options)
  expect(captured).toEqual([0])
})

test("captures real null values accepted by const, enum, unrestricted and boolean schemas", async () => {
  expect(
    await captureStructured(
      {
        type: "object",
        properties: {
          fixed: { const: null },
          choice: { enum: ["known", null] },
          unrestricted: {},
          permitted: true,
          optionalHint: { type: "string" },
        },
        additionalProperties: false,
      },
      { fixed: null, choice: null, unrestricted: null, permitted: null, optionalHint: null },
    ),
  ).toEqual({
    fixed: null,
    choice: null,
    unrestricted: null,
    permitted: null,
  })
})

test("materializes a provider optional placeholder according to all canonical constraints", async () => {
  expect(
    await captureStructured(
      {
        type: "object",
        properties: { selected: { type: ["string", "null"], enum: ["known"] } },
        additionalProperties: false,
      },
      { selected: null },
    ),
  ).toEqual({})
})

test("materializes optional placeholders inside annotated shared inputs for a dispatch collection", async () => {
  const target = z.strictObject({
    message: z.string(),
    agent: z.string().optional(),
    note: z.string().nullable().optional(),
  })
  const turn = z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("initial"), input: target.describe("Exact initial input") }),
    z.strictObject({ kind: z.literal("continuation"), input: target.optional().describe("Replacement input") }),
  ])
  const schema = z.toJSONSchema(z.strictObject({ dispatches: z.array(turn) }), { target: "draft-7", reused: "ref" })
  const input = { message: "draft", agent: null, note: null }
  const dispatches = [{ kind: "initial", input }, { kind: "continuation", input }]
  expect(await captureStructured(schema, { dispatches })).toEqual({
    dispatches: [
      { kind: "initial", input: { message: "draft", note: null } },
      { kind: "continuation", input: { message: "draft", note: null } },
    ],
  })
})

test("applies complete compound constraints and original-root references to optional null values", async () => {
  expect(
    await captureStructured(
      {
        type: "object",
        properties: {
          "金额~/原值 #1": { $ref: "#/$defs/blank" },
          combined: { allOf: [{ enum: [null, "known"] }, { not: { type: "string" } }] },
          exclusive: { oneOf: [{ const: null }, { type: "string" }] },
          conditional: { if: { type: "null" }, then: { const: null }, else: { type: "string" } },
          omitted: { oneOf: [{ type: ["string", "null"] }, { const: null }] },
        },
        $defs: { blank: { const: null } },
        additionalProperties: false,
      },
      { "金额~/原值 #1": null, combined: null, exclusive: null, conditional: null, omitted: null },
    ),
  ).toEqual({
    "金额~/原值 #1": null,
    combined: null,
    exclusive: null,
    conditional: null,
  })
})

test.each([
  ["http://json-schema.org/draft-07/schema#", Ajv],
  ["https://json-schema.org/draft/2019-09/schema", Ajv2019],
  ["https://json-schema.org/draft/2020-12/schema", Ajv2020],
] as const)("materializes referenced MCP input using its declared %s dialect", async (dialect, Validator) => {
  const prepared = SessionLoop.prepareProviderTool({
    name: "null_value_contract",
    source: "mcp",
    model,
    tool: tool({
      inputSchema: jsonSchema({
        $schema: dialect,
        type: "object",
        properties: { preserved: { $ref: "#/$defs/blank" }, hint: { type: "string" } },
        $defs: { blank: { allOf: [{ const: null }, { type: ["null", "string"] }] } },
        additionalProperties: false,
      }),
      execute: async (input) => input,
    }),
  })
  const input = { preserved: null, hint: null }
  const validate = new Validator({ strict: false, validateFormats: false }).compile(
    asSchema(prepared.inputSchema).jsonSchema,
  )
  expect(validate(input), JSON.stringify(validate.errors)).toBe(true)
  expect(await prepared.execute!(input, options)).toEqual({ preserved: null })
})

test.each([false, true])(
  "preserves canonical nullable data with a shared discriminator, nullable first=%s",
  async (nullableFirst) => {
    const branches = [false, true].map((nullable) => ({
      type: "object",
      properties: {
        kind: { const: "record" },
        options: {
          type: "object",
          properties: { value: nullable ? { type: ["string", "null"] } : { type: "string" } },
          additionalProperties: false,
        },
      },
      required: ["kind", "options"],
      additionalProperties: false,
    }))
    if (nullableFirst) branches.reverse()
    expect(
      await captureStructured(
        {
          type: "object",
          properties: { result: { anyOf: branches } },
          required: ["result"],
          additionalProperties: false,
        },
        { result: { kind: "record", options: { value: null } } },
      ),
    ).toEqual({
      result: { kind: "record", options: { value: null } },
    })
  },
)

test("preserves real extra data authorized by an open object branch", async () => {
  expect(
    await captureStructured(
      {
        type: "object",
        properties: {
          result: {
            anyOf: [
              {
                type: "object",
                properties: { kind: { const: "note" }, text: { type: "string" } },
                required: ["kind", "text"],
                additionalProperties: true,
              },
              {
                type: "object",
                properties: { kind: { const: "data" }, rows: { type: "array", items: { type: "string" } } },
                required: ["kind", "rows"],
                additionalProperties: false,
              },
            ],
          },
        },
        required: ["result"],
        additionalProperties: false,
      },
      { result: { kind: "note", text: "交接", rows: ["N01"], total: null } },
    ),
  ).toEqual({
    result: { kind: "note", text: "交接", rows: ["N01"], total: null },
  })
})

test("returns the typed canonical input error for an active foreign field in a closed constant branch", async () => {
  const prepared = SessionLoop.prepareProviderTool({
    name: "closed_record_contract",
    source: "registry",
    model,
    tool: tool({
      inputSchema: z.union([
        z.object({ kind: z.literal("note"), text: z.string() }).strict(),
        z.object({ kind: z.literal("data"), rows: z.array(z.string()) }).strict(),
      ]),
      execute: async (input) => input,
    }),
  })
  await expect(
    prepared.execute!({ operation: { kind: "note", text: "交接", rows: ["N01"] } }, options),
  ).rejects.toBeInstanceOf(InvalidToolInputError)
})

test("preserves real null while materializing a separate optional placeholder across shared-constant branches", async () => {
  const branches = [false, true].map((nullable) => ({
    type: "object",
    properties: {
      kind: { const: "record" },
      options: {
        type: "object",
        properties: { value: nullable ? { type: ["string", "null"] } : { type: "string" }, hint: { type: "string" } },
        additionalProperties: false,
      },
    },
    required: ["kind", "options"],
    additionalProperties: false,
  }))
  expect(
    await captureStructured(
      {
        type: "object",
        properties: { result: { anyOf: branches } },
        required: ["result"],
        additionalProperties: false,
      },
      { result: { kind: "record", options: { value: null, hint: null } } },
    ),
  ).toEqual({
    result: { kind: "record", options: { value: null } },
  })
})

test("returns the canonical typed error for incomparable null interpretations", async () => {
  const prepared = SessionLoop.prepareProviderTool({
    name: "incomparable_record_contract",
    source: "registry",
    model,
    tool: tool({
      inputSchema: z.union([
        z
          .object({ kind: z.literal("record"), alpha: z.string().nullable().optional(), beta: z.string().optional() })
          .strict(),
        z
          .object({ kind: z.literal("record"), alpha: z.string().optional(), beta: z.string().nullable().optional() })
          .strict(),
      ]),
      execute: async (input) => input,
    }),
  })
  await expect(
    prepared.execute!({ operation: { kind: "record", alpha: null, beta: null } }, options),
  ).rejects.toBeInstanceOf(InvalidToolInputError)
})

test("materializes a recognized foreign null placeholder for the selected closed branch", async () => {
  const prepared = SessionLoop.prepareProviderTool({
    name: "closed_placeholder_contract",
    source: "registry",
    model,
    tool: tool({
      inputSchema: z.union([
        z.object({ kind: z.literal("note"), text: z.string() }).strict(),
        z.object({ kind: z.literal("data"), rows: z.array(z.string()) }).strict(),
      ]),
      execute: async (input) => input,
    }),
  })
  expect(await prepared.execute!({ operation: { kind: "note", text: "交接", rows: null } }, options)).toEqual({
    kind: "note",
    text: "交接",
  })
})

test("materializes referenced branches while preserving the complete outer constraint", async () => {
  expect(
    await captureStructured(
      {
        type: "object",
        properties: {
          result: {
            anyOf: [{ $ref: "#/$defs/text" }, { $ref: "#/$defs/nullable" }],
            allOf: [{ required: ["value"] }],
          },
        },
        required: ["result"],
        additionalProperties: false,
        $defs: Object.fromEntries(
          ["text", "nullable"].map((name) => [
            name,
            {
              type: "object",
              properties: {
                kind: { const: "record" },
                value: { type: name === "text" ? "string" : ["string", "null"] },
                hint: { type: "string" },
              },
              required: ["kind"],
              additionalProperties: false,
            },
          ]),
        ),
      },
      { result: { kind: "record", value: null, hint: null } },
    ),
  ).toEqual({ result: { kind: "record", value: null } })
})

test("returns the structured output error when materialized candidates violate oneOf exclusivity", async () => {
  const branch = {
    type: "object",
    properties: { kind: { const: "record" }, hint: { type: "string" } },
    required: ["kind"],
    additionalProperties: false,
  }
  await expect(
    captureStructured(
      {
        type: "object",
        properties: {
          result: {
            oneOf: [
              branch,
              {
                type: "object",
                properties: { kind: { const: "record" } },
                required: ["kind"],
                additionalProperties: false,
              },
            ],
          },
        },
        required: ["result"],
        additionalProperties: false,
      },
      { result: { kind: "record", hint: null } },
    ),
  ).rejects.toBeInstanceOf(Message.StructuredOutputPayloadError)
})
