import { local } from "../interactive/i18n"
import { readFile, rename, writeFile, unlink } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import type { AssistantMessage, Part, JsonSchema } from "@opencorvus-ai/sdk"

export async function outputSchema(file: string) {
  const schema: JsonSchema = JSON.parse(await readFile(file, "utf8"))
  if (!schema || Array.isArray(schema) || typeof schema !== "object")
    throw new Error(local("Expected a JSON Schema object", "需要 JSON Schema 对象"))
  const { compileStructuredOutputPayloadValidator, validateStructuredOutputPayload } = await import(
    "../../runtime/turn-budget"
  )
  const validate = compileStructuredOutputPayloadValidator(schema)
  return {
    format: { type: "json_schema" as const, schema },
    validate: (value: unknown) => validateStructuredOutputPayload(value, validate),
  }
}
export type Schema = Awaited<ReturnType<typeof outputSchema>>
export type Reply = { info: AssistantMessage; parts: Part[] }

export function finalResult(reply: Reply, schema?: Schema) {
  if (schema) {
    const payload = schema.validate(reply.info.structured)
    if (!payload.ok) throw { name: "StructuredOutputFailed", data: { message: payload.reason } }
    return payload.value
  }
  return reply.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n")
}

export async function saveResult(file: string, text: string, signal?: AbortSignal) {
  const temporary = file + "." + randomUUID() + ".tmp"
  try {
    await writeFile(temporary, text, { flag: "wx", mode: 0o600, signal })
    signal?.throwIfAborted()
    await rename(temporary, file)
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}
