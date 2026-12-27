import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { MatrixAdapter } from "../src/adapters/matrix"

async function matrixAccounts() {
  const dir = await mkdtemp(path.join(tmpdir(), "matrix-accounts-"))
  const stateFile = path.join(dir, "project.json")
  let userId = ""
  let nextBatch = ""
  let requests: Array<string | null> = []
  let synced = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req) {
      const url = new URL(req.url)
      if (url.pathname.endsWith("/account/whoami")) return Response.json({ user_id: userId })
      if (!url.pathname.endsWith("/sync")) return new Response("Unknown endpoint", { status: 404 })
      requests.push(url.searchParams.get("since"))
      if (requests.length === 1) return Response.json({ next_batch: nextBatch })
      synced.resolve()
      return new Response(new ReadableStream())
    },
  })
  const homeserver = server.url.origin
  return {
    stateFile, homeserver,
    create() {
      const adapter = new MatrixAdapter({ homeserver: homeserver + "/", token: "local", since: "seed", stateFile })
      adapter.onMessage(async () => {})
      return adapter
    },
    async sync(adapter: MatrixAdapter, identity: string, batch: string) {
      requests = []
      userId = identity
      nextBatch = batch
      synced = Promise.withResolvers<void>()
      try {
        await adapter.start()
        await synced.promise
        return requests
      } finally {
        await adapter.stop()
      }
    },
    async [Symbol.asyncDispose]() {
      await server.stop(true)
      await rm(dir, { recursive: true, force: true })
    },
  }
}

const alice = "@alice:matrix.test"
const bob = "@bob:matrix.test"

test.each(["warm", "cold"] as const)("AD-05 %s Matrix switches resume each verified account independently", async mode => {
  await using accounts = await matrixAccounts()
  const shared = accounts.create()
  const adapter = () => mode === "warm" ? shared : accounts.create()
  expect(await accounts.sync(adapter(), alice, "a1")).toEqual(["seed", "a1"])
  expect(await accounts.sync(adapter(), bob, "b1")).toEqual(["seed", "b1"])
  expect(await accounts.sync(adapter(), alice, "a2")).toEqual(["a1", "a2"])
  expect(await accounts.sync(adapter(), bob, "b2")).toEqual(["b1", "b2"])
}, 15_000)

test("AD-05 only the verified legacy owner imports its cursor and the migrated checkpoint takes precedence", async () => {
  await using accounts = await matrixAccounts()
  const legacy = () => writeFile(accounts.stateFile, JSON.stringify({
    homeserver: accounts.homeserver, userId: alice, next_batch: "legacy",
  }))
  await legacy()
  expect(await accounts.sync(accounts.create(), bob, "b1")).toEqual(["seed", "b1"])
  expect(await accounts.sync(accounts.create(), alice, "a1")).toEqual(["legacy", "a1"])
  await legacy()
  expect(await accounts.sync(accounts.create(), alice, "a2")).toEqual(["a1", "a2"])
}, 15_000)
