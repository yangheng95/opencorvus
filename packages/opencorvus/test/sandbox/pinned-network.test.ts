import { expect, test } from "bun:test"
import dns from "node:dns/promises"
import { Sandbox } from "@/sandbox"
import { fetchPinned } from "@/sandbox/network-proxy"

const policy = { workspaceRoot: process.cwd(), mode: "workspace-write" as const, allowedDomains: ["public.example", "localhost"] }
test("resolution failure, empty resolution and private answers are typed policy decisions", async () => {
  const url = "https://public.example"
  for (const lookup of [
    async () => { throw new Error("resolution failed") },
    async () => [],
    async () => [{ address: "127.0.0.1", family: 4 }],
  ]) {
    await expect(Sandbox.assertNetworkHostResolvedAllowed(policy, url, { lookup })).rejects.toMatchObject({
      code: "SANDBOX_NETWORK_DENIED", hostname: "public.example", targetUrl: url,
    })
  }
})

test("the physical socket uses the approved address and preserves the request authority on each hop", async () => {
  const seen: string[] = []
  const [destination] = await dns.lookup("localhost", { all: true })
  const server = Bun.serve({ port: 0, hostname: destination.address, fetch(request) {
    seen.push(request.headers.get("host")!)
    return new URL(request.url).pathname === "/go"
      ? new Response(null, { status: 302, headers: { location: "/destination" } })
      : new Response("reached")
  } })
  try {
    const pinned = await fetchPinned(`http://unresolvable.invalid:${server.port}/`, {}, destination.address)
    expect(await pinned.text()).toBe("reached")
    const authority = `localhost:${server.port}`
    const result = await Sandbox.fetchWithRedirectGuard({
      policy, url: `http://${authority}/go`, signal: AbortSignal.timeout(5000),
    })
    expect(await result.owner.response.text()).toBe("reached")
    expect(result.finalUrl).toBe(`http://${authority}/destination`)
    expect(seen).toEqual([`unresolvable.invalid:${server.port}`, authority, authority])
  } finally { await server.stop(true) }
})

test("authenticated redirect chains preserve the original origin and apply method changes once", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (path === "/cross") return Response.redirect("http://localhost:1/private", 307)
      if (path === "/echo") return Response.json({
        method: request.method, body: await request.text(), type: request.headers.get("content-type"),
        key: request.headers.get("x-api-key"),
      })
      const status = Number(path.slice(1))
      return new Response("intermediate response", {status, headers: {location: status === 308 ? "/echo" : "/308"}})
    },
  })
  try {
    const request = (path: string) => Sandbox.fetchWithRedirectGuard({
      policy: { ...policy, allowedDomains: ["127.0.0.1", "localhost"] },
      url: new URL(path, server.url).href, signal: AbortSignal.timeout(5000),
      buildInit: () => ({
        method: "POST", headers: { "x-api-key": "local-test", "content-type": "application/json" }, body: "{}",
      }),
    })
    for (const code of [301, 302, 303, 307, 308]) {
      const { owner } = await request("/" + code)
      const preserve = code >= 307
      expect(await owner.response.json()).toEqual({
        method: preserve ? "POST" : "GET", body: preserve ? "{}" : "", type: preserve ? "application/json" : null, key: "local-test",
      })
    }
    await expect(request("/cross")).rejects.toMatchObject({ code: "SANDBOX_NETWORK_DENIED", hostname: "localhost" })
  } finally {
    await server.stop(true)
  }
})
