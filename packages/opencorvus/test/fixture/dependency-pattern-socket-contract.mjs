import { createRequire } from "node:module"
import { once } from "node:events"

if (process.argv[2] === "pattern") {
  const { Minimatch } = createRequire(new URL("../../package.json", import.meta.url))("minimatch")
  const segments = 32_000
  const matcher = new Minimatch(Array(segments).fill("*").join("/"))
  console.log(JSON.stringify({ segments, matched: matcher.match(Array(segments).fill("original").join("/")) }))
} else if (process.argv[2] === "socket") {
  const channel = createRequire(new URL("../../../channel-runtime/package.json", import.meta.url))
  const discord = createRequire(channel.resolve("discord.js"))
  const transport = createRequire(discord.resolve("@discordjs/ws"))
  const { WebSocket, WebSocketServer } = transport("ws")
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, maxPendingAutoPongs: 2 })
  let client
  try {
    await once(server, "listening")
    const accepted = once(server, "connection")
    client = new WebSocket(`ws://127.0.0.1:${server.address().port}`)
    await once(client, "open")
    const [peer] = await accepted
    const transportErrors = []
    peer.on("error", (error) => transportErrors.push(error.message))
    client.on("error", (error) => transportErrors.push(error.message))
    peer.on("message", (data) => peer.send(data))
    const echoed = once(client, "message")
    client.send("原始 WebSocket message")
    const [message] = await echoed
    const heartbeat = once(client, "pong")
    client.ping("heartbeat")
    const [pong] = await heartbeat
    const clientClosed = new Promise((resolve) => client.once("close", resolve))
    const serverClosed = new Promise((resolve) => peer.once("close", resolve))
    // Batch a finite set through the actual TCP socket. The receiver must
    // settle its bounded automatic response queue rather than buffer forever.
    client._socket.cork()
    for (let i = 0; i < 8; i++) client.ping(Buffer.alloc(125, i))
    client._socket.uncork()
    const [clientCode, serverCode] = await Promise.all([clientClosed, serverClosed])
    console.log(JSON.stringify({ echo: message.toString(), pong: pong.toString(), overflow: { client: clientCode, server: serverCode }, transportErrors }))
  } finally {
    client?.terminate()
    for (const peer of server.clients) peer.terminate()
    await new Promise((resolve) => server.close(resolve))
  }
} else throw new Error("Expected a dependency contract mode")
