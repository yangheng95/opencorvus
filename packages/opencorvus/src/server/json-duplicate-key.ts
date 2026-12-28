import { visit as visitJson } from "jsonc-parser"
import type { MiddlewareHandler } from "hono"
import { badRequestBody } from "./error"

export function findDuplicateJsonObjectKey(rawText: string): string | undefined {
  type Frame = { kind: "object"; keys: Set<string>; pendingKey?: string } | { kind: "array" }
  const stack: Frame[] = []
  let duplicatePath: string | undefined
  visitJson(
    rawText,
    {
      onObjectBegin() {
        stack.push({ kind: "object", keys: new Set<string>() })
      },
      onObjectProperty(property) {
        const top = stack.at(-1)
        if (!top || top.kind !== "object") return
        if (top.keys.has(property) && duplicatePath === undefined) {
          const parents = stack
            .slice(0, -1)
            .map((frame) => (frame.kind === "object" ? frame.pendingKey : undefined))
            .filter((part): part is string => typeof part === "string" && part.length > 0)
          duplicatePath = [...parents, property].join(".")
        }
        top.keys.add(property)
        top.pendingKey = property
      },
      onObjectEnd() {
        stack.pop()
      },
      onArrayBegin() {
        stack.push({ kind: "array" })
      },
      onArrayEnd() {
        stack.pop()
      },
    },
    { allowTrailingComma: false, disallowComments: true },
  )
  return duplicatePath
}

export const rejectDuplicateJsonObjectKeys: MiddlewareHandler = async (c, next) => {
  const rawText = await c.req.raw.clone().text().catch(() => "")
  const duplicate = rawText ? findDuplicateJsonObjectKey(rawText) : undefined
  if (duplicate) {
    return c.json(badRequestBody(`Duplicate JSON object key at "${duplicate}"`), 400)
  }
  await next()
}
