import { test, expect } from "bun:test"
import net from "node:net"
import { once } from "node:events"
import { BrowserRuntime } from "@/browser/runtime"

test.each(["127.0.0.1", "::1"])("loopback probe reports the listening host and releases its sockets on %s", async host => {
  const server = net.createServer(socket => socket.end())
  server.listen(0, host)
  await once(server, "listening")
  try {
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Expected a TCP listener")
    expect(await BrowserRuntime.probeLoopbackHost(address.port)).toBe(host === "::1" ? "[::1]" : host)
    expect(await BrowserRuntime.probeLoopbackTcpPort(address.port)).toBe(true)
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})
