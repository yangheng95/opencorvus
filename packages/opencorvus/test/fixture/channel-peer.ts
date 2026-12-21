export function startChannelPeer() {
  const handshakes = new Map<string, number>()
  const firstSync = Promise.withResolvers<void>()
  const peer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname.startsWith("/v1/receive/")) {
        return new Response("Signal unavailable", { status: 503 })
      }
      const match = /^(?:\/(west|alternate|unavailable))?\/_matrix\/client\/v3\/(account\/whoami|sync)$/.exec(
        new URL(request.url).pathname,
      )
      if (!match) return new Response("Unexpected local protocol path", { status: 404 })
      const [, scope = "primary", operation] = match
      if (operation === "account/whoami") {
        handshakes.set(scope, (handshakes.get(scope) ?? 0) + 1)
        await Bun.sleep(50)
        if (scope === "unavailable") return new Response("Local handshake unavailable", { status: 503 })
        return Response.json({ user_id: `@owned-${scope}:local` })
      }
      firstSync.resolve()
      await Bun.sleep(50)
      return Response.json({ next_batch: "polled", rooms: { join: {} } })
    },
  })
  return { peer, handshakes, firstSync: firstSync.promise }
}
