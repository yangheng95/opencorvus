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
