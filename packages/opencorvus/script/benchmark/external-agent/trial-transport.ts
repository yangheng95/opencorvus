import z from "zod"
import crypto from "node:crypto"
import { parseRequiredJsonResponse } from "./contract"
import { trial, terminationAbort, arguments_ } from "./trial-context"

export async function requestJSON<T>(
  schema: z.ZodType<T>,
  route: string,
  init: RequestInit = {},
  projectScoped = true,
): Promise<T> {
  if (!trial.backend) throw new Error("OpenCorvus benchmark Server is not listening")
  const url = new URL(route, trial.backend.url)
  const headers = new Headers(init.headers)
  headers.set("x-opencorvus-request-id", crypto.randomUUID())
  if (projectScoped) {
    url.searchParams.set("directory", trial.projectDirectory)
    headers.set("x-opencorvus-directory", trial.projectDirectory)
  }
  const response = await fetch(url, {
    ...init,
    headers,
    timeout: false,
    signal: AbortSignal.any([terminationAbort.signal, AbortSignal.timeout(arguments_.inactivityMs)]),
  } as BunFetchRequestInit)
  const body = await response.text()
  if (!response.ok) throw new Error(`${init.method ?? "GET"} ${url.pathname} failed ${response.status}: ${body}`)
  return parseRequiredJsonResponse(body, url.pathname, (value) => schema.parse(value))
}
