import { expect } from "bun:test"
import Ajv2020 from "ajv/dist/2020.js"
import { runOutsideInstanceContext } from "../../src/project/instance"
import { Server } from "../../src/server/server"

type Document = Awaited<ReturnType<typeof Server.openapi>>

export async function request(directory: string, method: string, route: string, body?: unknown) {
  const response = await runOutsideInstanceContext(() =>
    Server.App().request(route, {
      method,
      headers: { "x-opencorvus-directory": directory, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return { status: response.status, body: await response.json() }
}

export function operation(document: Document, id: string) {
  for (const [route, methods] of Object.entries(document.paths ?? {})) {
    for (const [method, value] of Object.entries(methods)) {
      if (value && typeof value === "object" && "operationId" in value && value.operationId === id) {
        return { route, method: method.toUpperCase(), value }
      }
    }
  }
  throw new Error(`Runtime document did not publish operation ${id}`)
}

export function conforms(document: Document, id: string, actual: { status: number; body: unknown }) {
  const published = operation(document, id).value
  const response = published.responses?.[String(actual.status)]
  const schema = response && "content" in response ? response.content?.["application/json"]?.schema : undefined
  if (!schema) throw new Error(`${id} did not publish its HTTP ${actual.status} JSON response`)
  const validate = new Ajv2020({ strict: false, allErrors: true, validateFormats: false }).compile({
    ...schema,
    components: document.components,
  })
  expect({ valid: validate(actual.body), errors: validate.errors }).toEqual({ valid: true, errors: null })
}

export async function documentFor(directory: string) {
  const actual = await request(directory, "GET", "/doc")
  expect(actual.status).toBe(200)
  return actual.body as Document
}
