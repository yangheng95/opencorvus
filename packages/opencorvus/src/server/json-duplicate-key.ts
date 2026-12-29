import type { MiddlewareHandler } from "hono"
import { findDuplicateJsonObjectKey } from "@/util/json-duplicate-key"
import { badRequestBody } from "./error"

export { findDuplicateJsonObjectKey }

export const rejectDuplicateJsonObjectKeys: MiddlewareHandler = async (c, next) => {
  const rawText = await c.req.raw.clone().text().catch(() => "")
  const duplicate = rawText ? findDuplicateJsonObjectKey(rawText) : undefined
  if (duplicate !== undefined) {
    return c.json(badRequestBody(`Duplicate JSON object key at "${duplicate}"`), 400)
  }
  await next()
}
