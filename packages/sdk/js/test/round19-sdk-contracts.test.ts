import { expect, test } from "bun:test"
import { createOpenCorvusClient } from "../src/client.js"
import { DEFAULT_SERVER_URL } from "../src/defaults.js"
import { ServerStartupError } from "../src/server.js"
import { parseStartupReceipt, StartupReceiptError } from "../src/startup-receipt.js"

test("SDK clients use the generated origin by default and retain explicit service prefixes", async () => {
  const urls: string[] = []
  const transport = (async (request: Request) => {
    urls.push(request.url)
    return Response.json({ healthy: true })
  }) as typeof fetch
  await createOpenCorvusClient().global.health({ fetch: transport })
  const client = createOpenCorvusClient({ baseUrl: "https://example.com/proxy/api/", fetch: transport })
  await client.global.health()
  expect(urls).toEqual([DEFAULT_SERVER_URL + "/global/health", "https://example.com/proxy/api/global/health"])
  expect(client.resourceUrl("/attachment/p/item")).toBe("https://example.com/proxy/api/attachment/p/item")
})

const failure = {
  schemaVersion: 1,
  occurrenceID: "launch-19",
  outcome: "failed",
  error: "Database initialization failed",
  errorCode: "SCHEMA_DRIFT",
  databasePath: "/work/data/用户.db",
  backupPath: "/work/backups/before migration.db",
} as const

test("a server failure becomes a typed launch error carrying the original recovery evidence", () => {
  const receipt = parseStartupReceipt(JSON.stringify(failure), failure.occurrenceID)
  expect(receipt).toEqual(failure)
  if (receipt?.outcome !== "failed") throw new Error("Expected a failure receipt")
  expect(new ServerStartupError(receipt)).toMatchObject({
    name: "ServerStartupError",
    message: failure.error,
    errorCode: failure.errorCode,
    databasePath: failure.databasePath,
    backupPath: failure.backupPath,
  })
})

test("a malformed database recovery path is a receipt protocol error", () => {
  const raw = JSON.stringify({ ...failure, backupPath: 123 })
  expect(() => parseStartupReceipt(raw, failure.occurrenceID)).toThrow(StartupReceiptError)
})
