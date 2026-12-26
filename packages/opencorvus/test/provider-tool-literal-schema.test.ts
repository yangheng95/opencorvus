import { expect, test } from "bun:test"
import Ajv from "ajv"
import { asSchema, type ToolExecutionOptions } from "ai"
import { toolSchemaModel } from "./fixture/tool-schema-model"
import { SessionLoop } from "../src/session/loop"
import { ProviderSchema } from "../src/provider/schema"
import { Message } from "../src/session/message"

const model = toolSchemaModel("gpt-6.1-sol")
const options = {
  toolCallId: "call_literal_schema_contract",
  messages: [],
  abortSignal: new AbortController().signal,
  context: {},
} satisfies ToolExecutionOptions<unknown>

test("projects the exact JSON type of finite scalar domains and captures their real values", async () => {
  const properties = {
    kind: { const: "settlement" },
    version: { const: 1 },
    fraction: { const: 1.5 },
    verified: { const: true },
    missing: { const: null },
    currency: { enum: ["CNY", "USD", null] },
    mixed: { enum: ["unknown", 0, false, null] },
    declared: { type: "integer", enum: [1, 2] },
  }
  const value = {
    kind: "settlement",
    version: 1,
    fraction: 1.5,
    verified: true,
    missing: null,
    currency: null,
    mixed: 0,
    declared: 2,
  }
  let captured: unknown
  const prepared = SessionLoop.prepareProviderTool({
    name: "StructuredOutput",
    source: "structured",
    model,
    tool: SessionLoop.createStructuredOutputTool({
      schema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
      onSuccess: (result) => {
        captured = result
      },
    }),
  })
  const declaration = asSchema(prepared.inputSchema).jsonSchema as { properties: Record<string, unknown> }
  expect(declaration.properties).toEqual({
    kind: { const: "settlement", type: "string" },
    version: { const: 1, type: "number" },
    fraction: { const: 1.5, type: "number" },
    verified: { const: true, type: "boolean" },
    missing: { const: null, type: "null" },
    currency: { enum: ["CNY", "USD", null], type: ["string", "null"] },
    mixed: { enum: ["unknown", 0, false, null], type: ["string", "number", "boolean", "null"] },
    declared: { type: "integer", enum: [1, 2] },
  })
  expect(new Ajv({ strict: false }).validate(declaration, value)).toBe(true)
  await prepared.execute!(value, options)
  expect(captured).toEqual(value)
})

test("preserves complete object and array literals and their schema-like business keys", async () => {
  const literal = {
    properties: { kind: "record", enabled: false },
    required: ["original"],
    type: "business-label",
    enum: ["original", null],
  }
  const properties = {
    record: { const: literal },
    choices: { enum: [literal, [literal, null]] },
    list: { const: [literal, null] },
  }
  const schema = {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
    default: { properties: { kind: "default-label" } },
    examples: [{ properties: { kind: "example-label" } }],
  }
  let captured: unknown
  const prepared = SessionLoop.prepareProviderTool({
    name: "StructuredOutput",
    source: "structured",
    model,
    tool: SessionLoop.createStructuredOutputTool({
      schema,
      onSuccess: (result) => {
        captured = result
      },
    }),
  })
  const declaration = asSchema(prepared.inputSchema).jsonSchema as Record<string, unknown>
  expect(declaration).toEqual({
    ...schema,
    properties: {
      record: { const: literal, type: "object" },
      choices: { enum: [literal, [literal, null]], type: ["object", "array"] },
      list: { const: [literal, null], type: "array" },
    },
  })
  const value = { record: literal, choices: [literal, null], list: [literal, null] }
  expect(new Ajv({ strict: false, useDefaults: false }).validate(declaration, value)).toBe(true)
  await prepared.execute!(value, options)
  expect(captured).toEqual(value)
})

test("preserves distinct literal business descriptions when merging root union value domains", () => {
  const values = [{ value: { description: "北仓" } }, { value: { description: "南仓" } }]
  const declaration = ProviderSchema.normalize(model, {
    anyOf: values.map((value) => ({
      type: "object",
      properties: { value: { const: value.value } },
      required: ["value"],
      additionalProperties: false,
    })),
  })
  const validate = new Ajv({ strict: false }).compile(declaration)
  expect(values.map((value) => validate(value))).toEqual([true, true])
})

test("projects schema map entries named after keywords with original-root references", async () => {
  let captured: unknown
  const prepared = SessionLoop.prepareProviderTool({
    name: "StructuredOutput",
    source: "structured",
    model,
    tool: SessionLoop.createStructuredOutputTool({
      schema: {
        type: "object",
        properties: { missing: { $ref: "#/$defs/const" }, label: { $ref: "#/$defs/properties" } },
        required: ["missing", "label"],
        additionalProperties: false,
        $defs: { const: { const: null }, properties: { enum: ["原始"] } },
      },
      onSuccess: (result) => {
        captured = result
      },
    }),
  })
  const declaration = asSchema(prepared.inputSchema).jsonSchema as Record<string, unknown>
  expect(declaration.$defs).toEqual({
    const: { const: null, type: "null" },
    properties: { enum: ["原始"], type: "string" },
  })
  const value = { missing: null, label: "原始" }
  expect(new Ajv({ strict: false }).validate(declaration, value)).toBe(true)
  await prepared.execute!(value, options)
  expect(captured).toEqual(value)
})

test("projects finite values at standard 2019 and 2020 schema positions", () => {
  const declaration = ProviderSchema.normalize(model, {
    type: "object",
    properties: {},
    dependentSchemas: { "属性~/": { type: "object", properties: { flag: { const: true } } } },
    unevaluatedProperties: { const: null },
    allOf: [
      {
        required: ["tuple", "document"],
        properties: {
          tuple: { type: "array", prefixItems: [{ const: "原始" }], unevaluatedItems: { const: null } },
          document: { type: "string", contentSchema: { const: { description: "原文" } } },
        },
      },
    ],
  } as never) as {
    dependentSchemas: Record<string, { properties: { flag: unknown } }>
    unevaluatedProperties: unknown
    required: string[]
    properties: { tuple: unknown; document: { contentSchema: unknown } }
  }
  expect({
    dependent: declaration.dependentSchemas["属性~/"].properties.flag,
    unevaluatedProperties: declaration.unevaluatedProperties,
    required: declaration.required,
    tuple: declaration.properties.tuple,
    content: declaration.properties.document.contentSchema,
  }).toEqual({
    dependent: { anyOf: [{ const: true, type: "boolean" }, { type: "null" }] },
    unevaluatedProperties: { const: null, type: "null" },
    required: ["tuple", "document"],
    tuple: {
      type: "array",
      prefixItems: [{ const: "原始", type: "string" }],
      unevaluatedItems: { const: null, type: "null" },
    },
    content: {
      type: "object",
      properties: { description: { type: "string", const: "原文" } },
      required: ["description"],
      additionalProperties: false,
    },
  })
})

test("authors an exact object tree through the real prepared tool and its original payload contract", async () => {
  const literal = {
    source: "settlement-review.csv",
    currency: null,
    config: { verified: false, count: 0, rate: 1.5, empty: {} },
    "中文~/": { $ref: "原始业务内容", type: "业务类型" },
  }
  let captured: unknown
  const prepared = SessionLoop.prepareProviderTool({
    name: "StructuredOutput",
    source: "structured",
    model,
    tool: SessionLoop.createStructuredOutputTool({
      schema: {
        type: "object",
        properties: { marker: { const: literal, description: "精确配置" } },
        required: ["marker"],
        additionalProperties: false,
      },
      onSuccess: (value) => {
        captured = value
      },
    }),
  })
  const declaration = asSchema(prepared.inputSchema).jsonSchema as { properties: { marker: unknown } }
  expect(declaration.properties.marker).toEqual({
    description: "精确配置",
    type: "object",
    properties: {
      source: { type: "string", const: "settlement-review.csv" },
      currency: { type: "null", const: null },
      config: {
        type: "object",
        properties: {
          verified: { type: "boolean", const: false },
          count: { type: "number", const: 0 },
          rate: { type: "number", const: 1.5 },
          empty: { type: "object", properties: {}, required: [], additionalProperties: false },
        },
        required: ["verified", "count", "rate", "empty"],
        additionalProperties: false,
      },
      "中文~/": {
        type: "object",
        properties: { $ref: { type: "string", const: "原始业务内容" }, type: { type: "string", const: "业务类型" } },
        required: ["$ref", "type"],
        additionalProperties: false,
      },
    },
    required: ["source", "currency", "config", "中文~/"],
    additionalProperties: false,
  })
  expect(new Ajv({ strict: false }).validate(declaration, { marker: literal })).toBe(true)
  await prepared.execute!({ marker: literal }, options)
  expect(captured).toEqual({ marker: literal })
  await expect(prepared.execute!({ marker: { ...literal, currency: "CNY" } }, options)).rejects.toBeInstanceOf(
    Message.StructuredOutputPayloadError,
  )
})

test("materializes an optional object placeholder while keeping real null leaves", async () => {
  const literal = { currency: null, verified: false }
  const captured: unknown[] = []
  const prepared = SessionLoop.prepareProviderTool({
    name: "StructuredOutput",
    source: "structured",
    model,
    tool: SessionLoop.createStructuredOutputTool({
      schema: {
        type: "object",
        properties: { marker: { const: literal } },
        required: [],
        additionalProperties: false,
      },
      onSuccess: (value) => {
        captured.push(value)
      },
    }),
  })
  const declaration = asSchema(prepared.inputSchema).jsonSchema as { properties: { marker: unknown } }
  expect(declaration.properties.marker).toEqual({
    anyOf: [
      {
        type: "object",
        properties: { currency: { type: "null", const: null }, verified: { type: "boolean", const: false } },
        required: ["currency", "verified"],
        additionalProperties: false,
      },
      { type: "null" },
    ],
  })
  await prepared.execute!({ marker: null }, options)
  await prepared.execute!({ marker: literal }, options)
  expect(captured).toEqual([{}, { marker: literal }])
})

test("captures a root object literal including its exact empty object", async () => {
  const literal = { source: "北仓", empty: {} }
  let captured: unknown
  const prepared = SessionLoop.prepareProviderTool({
    name: "StructuredOutput",
    source: "structured",
    model,
    tool: SessionLoop.createStructuredOutputTool({
      schema: { const: literal },
      onSuccess: (value) => {
        captured = value
      },
    }),
  })
  expect(asSchema(prepared.inputSchema).jsonSchema).toEqual({
    type: "object",
    properties: {
      source: { type: "string", const: "北仓" },
      empty: { type: "object", properties: {}, required: [], additionalProperties: false },
    },
    required: ["source", "empty"],
    additionalProperties: false,
  })
  await prepared.execute!(literal, options)
  expect(captured).toEqual(literal)
})

test("keeps a reference into literal business data at its original schema location", async () => {
  const schema = {
    type: "object" as const,
    properties: { shape: { const: { type: "string" } }, text: { $ref: "#/properties/shape/const" } },
    required: ["shape", "text"],
    additionalProperties: false,
  }
  const declaration = ProviderSchema.normalize(model, schema)
  expect(declaration).toEqual({
    ...schema,
    properties: { ...schema.properties, shape: { const: { type: "string" }, type: "object" } },
  })
  expect(new Ajv({ strict: false }).validate(declaration, { shape: { type: "string" }, text: "原引用" })).toBe(true)
})

test("keeps other constraints on a constant in the same declaration", () => {
  const declaration = ProviderSchema.normalize(model, {
    type: "object",
    properties: { marker: { const: { source: "北仓" }, minProperties: 1 } },
    required: ["marker"],
    additionalProperties: false,
  }) as { properties: { marker: unknown } }
  expect(declaration.properties.marker).toEqual({ const: { source: "北仓" }, minProperties: 1, type: "object" })
  expect(new Ajv({ strict: false }).validate(declaration, { marker: { source: "北仓" } })).toBe(true)
})
