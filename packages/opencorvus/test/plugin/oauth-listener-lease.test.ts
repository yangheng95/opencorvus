import { expect, test } from "bun:test"
import { createServer } from "node:http"
import { ManagedOAuthListenerOwner } from "@/plugin/oauth-lifecycle"

test("a lease during stop waits for a fresh live callback listener", async () => {
  const owner = new ManagedOAuthListenerOwner<ReturnType<typeof createServer>>()
  let generation = 0
  const acquire = () => owner.startAndLease(() => {
    const id = ++generation
    return createServer((_request, response) => response.end(String(id)))
  }, (server, ready) => server.listen(0, "127.0.0.1", ready))
  const first = await acquire()
  const stopped = owner.stop(first.lease)
  const next = acquire()
  await stopped
  const replacement = await next
  try {
    await owner.stop(first.lease)
    const address = replacement.server.address()
    if (!address || typeof address === "string") throw new Error("Expected a callback port")
    expect(replacement.server.listening).toBe(true)
    const response = await fetch("http://127.0.0.1:" + address.port, { headers: { connection: "close" } })
    expect(await response.text()).toBe("2")
  } finally {
    await owner.stop(replacement.lease)
  }
})
