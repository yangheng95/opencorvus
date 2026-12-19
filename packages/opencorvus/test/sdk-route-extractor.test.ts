import { expect, test } from "bun:test"
import path from "node:path"
import { inspectRouteSource, streamViolations } from "../script/check/routes"
import { extractSdkRoutesFromText } from "../script/check/sdk-route-extractor"

test("SDK route inventory reads actual URLs after raw body and request options", () => {
  const source = `
    client.post<Response, Error, true>({
      bodySerializer: null,
      url: "/attachment",
      ...options,
      ...params,
    })
    client.get({ headers: { url: "header-label" }, url: "/provider" })
    client.put({ ...options, url: "/file/content" })
    client.patch({ body: parameters, "url": "/config" })
    client.delete({ headers: requestHeaders, url: "/session/{sessionID}" })
  `
  expect([...extractSdkRoutesFromText(source).routes].sort()).toEqual([
    "DELETE /session/{sessionID}",
    "GET /provider",
    "PATCH /config",
    "POST /attachment",
    "PUT /file/content",
  ])
})

test("SDK route inventory reads generated streaming calls and literal template URLs", () => {
  const source = [
    'client.sse.get<Event>({ signal, url: "/event", ...options })',
    "client.sse.post<Event>({ body, url: `/session/{sessionID}/prompt`, ...options })",
  ].join("\n")
  expect([...extractSdkRoutesFromText(source).streams]).toEqual(["GET /event", "POST /session/{sessionID}/prompt"])
})

test("route checker resolves storage aliases, relative imports and transaction calls", () => {
  const file = path.resolve(import.meta.dir, "../src/server/routes/example.ts")
  const { violations } = inspectRouteSource(
    file,
    `import { NotFoundError as Missing } from "@/storage/db"
import {
  Database as db,
} from "../../storage/db"
import { Database } from "@/storage/db"
db.immediateTransaction(() => {})
Database.transaction(() => {})
Database.use(() => {})
`,
  )
  expect(violations.map(({ line, rule }) => [line, rule])).toEqual([
    [2, "no-storage-db-import"],
    [5, "no-storage-db-import"],
    [6, "no-database-use"],
    [7, "no-database-use"],
    [8, "no-database-use"],
  ])
})

test("stream inventory reports the exact media and client mode mismatches", () => {
  const file = path.resolve(import.meta.dir, "../src/quicknote/routes.ts")
  const { streams } = inspectRouteSource(
    file,
    `import { streamGlobalSSE as send } from "../server/sse"
    app.get("/events", describeRoute({ operationId: "notes.events" }), c => send(c, async stream => {}))`,
  )
  const sdk = extractSdkRoutesFromText('client.get({ url: "/events" })')
  const operation = { operationId: "notes.events", responses: { 200: { content: { "text/event-stream": {} } } } }
  expect(streamViolations({ paths: { "/events": { get: operation } } }, streams, sdk.streams)).toEqual([
    { rule: "event-media-missing-sdk-stream", entries: ["GET /events"] },
  ])
  expect(streamViolations({ paths: {} }, streams, sdk.streams)).toEqual([
    { rule: "stream-handler-missing-event-media", entries: ["GET notes.events"] },
  ])
})
