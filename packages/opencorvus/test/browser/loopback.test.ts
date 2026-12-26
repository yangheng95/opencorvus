import fs from "node:fs/promises"
import path from "node:path"
import { resolveBrowserNodeSidecarRuntime } from "@/browser/runtime/node-sidecar"
import { runHostCommandWithInactivity } from "@/shell/command-inactivity"
import { memoryDirectory } from "../fixture/memory"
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

test("a stalled loopback handshake uses the managed Chrome startup deadline", async () => {
  await using directory = await memoryDirectory()
  const sidecar = await resolveBrowserNodeSidecarRuntime()
  const build = await Bun.build({
    entrypoints: [path.resolve(import.meta.dir, "../../src/browser/runtime/index.ts")],
    target: "node", format: "esm",
  })
  if (!build.success) throw new AggregateError(build.logs, "Browser runtime build failed")
  await Bun.write(path.join(directory.path, "runtime.mjs"), build.outputs[0])
  const sockets = new Set<net.Socket>()
  const server = net.createServer(socket => {
    sockets.add(socket)
    socket.on("error", () => socket.destroy())
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  try {
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Expected a loopback port")
    await fs.writeFile(path.join(directory.path, "DevToolsActivePort"), String(address.port))
    // Only the transport runs. The endpoint is a local TCP listener and the
    // explicit nonexistent executable keeps the probe independent of Chrome.
    const result = await runHostCommandWithInactivity({
      executable: sidecar.nodeExecutable,
      cwd: directory.path,
      env: { ...process.env, OPENCORVUS_BROWSER_NODE_SOURCE_PACKAGE_DIR: path.resolve(import.meta.dir, "../..") },
      args: ["--input-type=module", "-e", `
        import { BrowserRuntime } from "./runtime.mjs"
        try {
          await BrowserRuntime.connectPlaywrightBrowserToChromeChannelInNodeProcess({
            userDataDir: process.cwd(), executablePath: "./missing-browser", startupTimeoutMs: 2500,
          })
        } catch (error) {
          console.log(JSON.stringify({ code: error.code, message: error.message }))
        }
      `],
      inactivityTimeoutMs: 12_000,
    })
    expect(result.exitCode, result.stderr || result.failure?.message).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({
      code: "browser_connect_failed", message: expect.stringContaining("Chrome startup timed out"),
    })
    expect(sockets.size).toBe(1)
  } finally {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}, 20_000)
