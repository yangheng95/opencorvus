import { expect, test } from "bun:test"
import { Server } from "@/server/server"

test("an explicit zero publishes the actual ephemeral listener origin", async () => {
  const server = Server.listen({ hostname: "127.0.0.1", port: 0 })
  try {
    expect(server.port).toBeGreaterThan(0)
    expect(server.url.origin).toBe("http://127.0.0.1:" + server.port)
    expect((await fetch(new URL("/global/health", server.url))).status).toBe(200)
  } finally {
    await server.stop(true)
  }
}, 60000)
