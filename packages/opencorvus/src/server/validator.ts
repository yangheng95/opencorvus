import type { Context, MiddlewareHandler } from "hono"
import { HTTPException } from "hono/http-exception"
import { validator as openapiValidator } from "hono-openapi"
import {
  isTaskRecordReadRoute,
  routeRequiresProjectDirectory,
  STREAM_INSTANCE_QUERY_KEY,
} from "@opencorvus-ai/transport-protocol"
import z from "zod"
import { badRequestBody } from "./error"
import { findDuplicateJsonObjectKey } from "./json-duplicate-key"

function schemaDeclaresQueryKey(schema: unknown, key: string): boolean {
  let current: unknown = schema
  for (let depth = 0; depth < 8 && current && typeof current === "object"; depth++) {
    const candidate = current as {
      shape?: Record<string, unknown>
      def?: { shape?: Record<string, unknown>; innerType?: unknown; in?: unknown; schema?: unknown }
      _def?: { shape?: Record<string, unknown> | (() => Record<string, unknown>); innerType?: unknown; schema?: unknown }
    }
    const shape =
      candidate.shape ??
      candidate.def?.shape ??
      (typeof candidate._def?.shape === "function" ? candidate._def.shape() : candidate._def?.shape)
    if (shape && typeof shape === "object") {
      return Object.prototype.hasOwnProperty.call(shape, key)
    }
    current = candidate.def?.innerType ?? candidate.def?.in ?? candidate.def?.schema ?? candidate._def?.innerType ?? candidate._def?.schema
  }
  return false
}

function acceptsEventStream(accept: string | undefined): boolean {
  if (!accept) return false
  return accept.split(",").some((part) => part.split(";", 1)[0]?.trim().toLowerCase() === "text/event-stream")
}

function contextWithoutQueryKeys(c: Context, omitted: ReadonlySet<string>): Context {
  const realReq = c.req
  const proxiedReq = new Proxy(realReq, {
    get(target, prop, receiver) {
      if (prop === "query") {
        return (key?: string) => {
          if (key !== undefined) return omitted.has(key) ? undefined : target.query(key)
          const all = { ...target.query() }
          for (const name of omitted) delete all[name]
          return all
        }
      }
      if (prop === "queries") {
        return (key?: string) => {
          if (key !== undefined) return omitted.has(key) ? undefined : target.queries(key)
          const all = { ...target.queries() }
          for (const name of omitted) delete all[name]
          return all
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  return new Proxy(c, {
    get(target, prop, receiver) {
      if (prop === "req") return proxiedReq
      const value = Reflect.get(target, prop, receiver)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}

const fatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true })

export async function validateJsonRequestBody<S extends z.ZodType>(request: Request, schema: S): Promise<z.output<S>> {
  let text: string
  try {
    const bytes = await request.arrayBuffer()
    text = fatalUtf8Decoder.decode(bytes)
  } catch (error) {
    if (error instanceof TypeError) {
      throw new HTTPException(400, {
        res: Response.json(badRequestBody("Request body must be valid UTF-8 JSON"), { status: 400 }),
      })
    }
    throw error
  }
  const duplicateKey = text ? findDuplicateJsonObjectKey(text) : undefined
  if (duplicateKey !== undefined) {
    throw new HTTPException(400, {
      res: Response.json(badRequestBody(`Duplicate JSON object key at "${duplicateKey}"`), { status: 400 }),
    })
  }
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new HTTPException(400, {
      res: Response.json(badRequestBody("Malformed JSON in request body"), { status: 400 }),
    })
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    throw new HTTPException(400, {
      res: Response.json(badRequestBody("Request validation failed", parsed.error.issues), { status: 400 }),
    })
  }
  return parsed.data
}

export async function validateOptionalJsonRequestBody<S extends z.ZodType>(
  request: Request,
  schema: S,
  options?: { defaultValue?: unknown; invalidMessage?: string },
): Promise<z.output<S>> {
  let text: string
  try {
    const bytes = await request.arrayBuffer()
    text = fatalUtf8Decoder.decode(bytes)
  } catch (error) {
    if (error instanceof TypeError) {
      throw new HTTPException(400, {
        res: Response.json(badRequestBody("Request body must be valid UTF-8 JSON"), { status: 400 }),
      })
    }
    throw error
  }
  let body: unknown = options?.defaultValue ?? {}
  if (text.length > 0) {
    const duplicateKey = findDuplicateJsonObjectKey(text)
    if (duplicateKey !== undefined) {
      throw new HTTPException(400, {
        res: Response.json(badRequestBody(`Duplicate JSON object key at "${duplicateKey}"`), { status: 400 }),
      })
    }
    try {
      body = JSON.parse(text)
    } catch {
      throw new HTTPException(400, {
        res: Response.json(badRequestBody(options?.invalidMessage ?? "Malformed JSON in request body"), { status: 400 }),
      })
    }
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    const detail = parsed.error.issues[0]?.message
    const prefix = options?.invalidMessage ?? "Request validation failed"
    throw new HTTPException(400, {
      res: Response.json(
        badRequestBody(detail ? `${prefix}: ${detail}` : prefix, parsed.error.issues),
        { status: 400 },
      ),
    })
  }
  return parsed.data
}

const EmptyOptionalJsonBody = z.object({}).strict()

export const validateEmptyOptionalJsonBody: MiddlewareHandler = async (c, next) => {
  await validateOptionalJsonRequestBody(c.req.raw, EmptyOptionalJsonBody)
  return next()
}

const JSON_MEDIA_TYPE_PATTERN = /^application\/(?:[a-z0-9.+-]+\+)?json$/i

export function validator<
  Target extends Parameters<typeof openapiValidator>[0],
  Schema extends Parameters<typeof openapiValidator>[1],
>(target: Target, schema: Schema) {
  const inner = openapiValidator(target, schema, (result, c) => {
    if (!result.success) return c.json(badRequestBody("Request validation failed", result.error), 400)
  })
  if (target === "json") {
    const wrapped: MiddlewareHandler = async (c, next) => {
      let text: string
      let byteLength = 0
      try {
        const bytes = await c.req.raw.clone().arrayBuffer()
        byteLength = bytes.byteLength
        text = fatalUtf8Decoder.decode(bytes)
      } catch (error) {
        if (error instanceof TypeError) {
          return c.json(badRequestBody("Request body must be valid UTF-8 JSON"), 400)
        }
        throw error
      }
      if (byteLength > 0) {
        const mediaType = c.req.header("content-type")?.split(";", 1)[0]?.trim() ?? ""
        if (!JSON_MEDIA_TYPE_PATTERN.test(mediaType)) {
          return c.json(badRequestBody("Request body must use Content-Type: application/json"), 400)
        }
      }
      const duplicateKey = text ? findDuplicateJsonObjectKey(text) : undefined
      if (duplicateKey !== undefined) {
        return c.json(badRequestBody(`Duplicate JSON object key at "${duplicateKey}"`), 400)
      }
      return inner(c, next)
    }
    for (const symbol of Object.getOwnPropertySymbols(inner)) {
      ;(wrapped as unknown as Record<symbol, unknown>)[symbol] = (inner as unknown as Record<symbol, unknown>)[symbol]
    }
    return wrapped as typeof inner
  }
  if (target !== "query") {
    return inner
  }
  const declaresDirectory = schemaDeclaresQueryKey(schema, "directory")
  const declaresStreamInstance = schemaDeclaresQueryKey(schema, STREAM_INSTANCE_QUERY_KEY)
  if (declaresDirectory && declaresStreamInstance) {
    return inner
  }
  const wrapped: MiddlewareHandler = (c, next) => {
    const stripDirectory =
      !declaresDirectory &&
      (routeRequiresProjectDirectory(c.req.path, c.req.method) || isTaskRecordReadRoute(c.req.path, c.req.method)) &&
      c.req.query("directory") !== undefined
    const stripStreamInstance =
      !declaresStreamInstance &&
      acceptsEventStream(c.req.header("accept")) &&
      c.req.query(STREAM_INSTANCE_QUERY_KEY) !== undefined
    if (stripDirectory || stripStreamInstance) {
      const omitted = new Set<string>()
      if (stripDirectory) omitted.add("directory")
      if (stripStreamInstance) omitted.add(STREAM_INSTANCE_QUERY_KEY)
      return inner(contextWithoutQueryKeys(c, omitted), next)
    }
    return inner(c, next)
  }
  for (const symbol of Object.getOwnPropertySymbols(inner)) {
    ;(wrapped as unknown as Record<symbol, unknown>)[symbol] = (inner as unknown as Record<symbol, unknown>)[symbol]
  }
  return wrapped as typeof inner
}
