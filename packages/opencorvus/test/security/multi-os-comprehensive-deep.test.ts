import { afterEach, describe, expect, test } from "bun:test"
import http from "node:http"
import net from "node:net"
import type { AddressInfo } from "node:net"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { STREAM_SOCKET_METHOD_HEADER, STREAM_SOCKET_PROTOCOL, STREAM_SOCKET_TARGET_HEADER, STREAM_SOCKET_TICKET_PREFIX } from "@opencorvus-ai/transport-protocol"
import { extensionTabAllowed } from "@/browser-use/extension-bundle"
import { BrowserUseError, DEFAULT_BROWSER_USE_CONFIG } from "@/browser-use/protocol"
import {
  assertBrowserUrlAllowed,
  browserOriginDecision,
  isLoopbackHost as isBrowserLoopbackHost,
  isPrivateOrLoopbackHost as isBrowserPrivateOrLoopbackHost,
} from "@/browser-use/security"
import { ChannelAttachment } from "@/channel/attachment"
import { ComputerUseConfigSchema } from "@/computer-use/protocol"
import { evaluateWindowPolicy, isSelfControlWindow } from "@/computer-use/safety"
import { Global } from "@/global"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Sandbox } from "@/sandbox"
import { configureCorsOrigins, isAllowedCorsOrigin, isAllowedRequestOrigin } from "@/server/cors"
import { Server } from "@/server/server"
import { createStreamSocketTransport } from "@/server/stream-socket"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { AttachmentStore } from "@/storage/attachment-store"
import { Database } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { tmpdir } from "../fixture/fixture"

async function startLocalHttpServer(
  handler: http.RequestListener,
): Promise<{ port: number; url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler)
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

async function sendProxyRequest(
  proxyPort: number,
  targetUrl: string,
  method = "GET",
): Promise<{ statusCode: number; body: string }> {
  return await new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: proxyPort,
        path: targetUrl,
        method,
        headers: { Host: new URL(targetUrl).host },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on("data", (chunk: Buffer) => chunks.push(chunk))
        res.on("end", () =>
          resolve({ statusCode: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
        )
      },
    )
    req.on("error", reject)
    req.end()
  })
}

async function sendProxyConnect(proxyPort: number, authority: string): Promise<string> {
  return await new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port: proxyPort }, () => {
      socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`)
    })
    let response = ""
    socket.on("data", (chunk) => {
      response += chunk.toString("utf8")
      if (response.includes("\r\n\r\n")) {
        socket.destroy()
        resolve(response)
      }
    })
    socket.on("error", reject)
    socket.on("close", () => resolve(response))
  })
}

afterEach(async () => {
  delete process.env["OPENCORVUS_SERVER_PASSWORD"]
  delete process.env["OPENCORVUS_SERVER_USERNAME"]
  delete process.env["OPENCORVUS_PUBLIC_URL"]
  delete process.env["OPENCORVUS_PUBLIC_URL_SECRET"]
  delete process.env["OPENCORVUS_SERVER_URL"]
  configureCorsOrigins([])
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Comprehensive multi-OS SSRF, IPv6, origin, and live proxy enforcement", () => {
  test("unifies IPv4/IPv6/trailing-dot/zone-ID/SIIT/NAT64 classification across Sandbox, Browser Use, and extension policies", () => {
    const loopbackCases = [
      "localhost",
      "localhost.",
      "sub.localhost",
      "sub.localhost.",
      "127.0.0.1",
      "127.255.255.254",
      "::1",
      "[::1]",
      "0:0:0:0:0:0:0:1",
      "0000:0000:0000:0000:0000:0000:0000:0001",
      "::ffff:127.0.0.1",
      "[::ffff:127.0.0.1]",
      "::ffff:7f00:1",
      "0:0:0:0:0:ffff:7f00:1",
      "0000:0000:0000:0000:0000:ffff:127.0.0.1",
      "::ffff:0:127.0.0.1",
      "::127.0.0.1",
      "64:ff9b::127.0.0.1",
    ]
    for (const host of loopbackCases) {
      expect(Sandbox.isLoopbackHost(host)).toBe(true)
      expect(isBrowserLoopbackHost(host)).toBe(true)
      expect(Sandbox.isPrivateOrLoopbackHost(host)).toBe(true)
      expect(isBrowserPrivateOrLoopbackHost(host)).toBe(true)
    }

    const privateCases = [
      "printer.local",
      "printer.local.",
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "192.168.1.1",
      "::",
      "0:0:0:0:0:0:0:0",
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe",
      "0:0:0:0:0:ffff:a9fe:a9fe",
      "::ffff:10.0.0.1",
      "::ffff:0:169.254.169.254",
      "64:ff9b::169.254.169.254",
      "fe80::1",
      "fe80::1%eth0",
      "fe90::1",
      "febf::abcd",
      "fc00::1",
      "fd12:3456::1",
    ]
    for (const host of privateCases) {
      expect(Sandbox.isPrivateOrLoopbackHost(host)).toBe(true)
      expect(isBrowserPrivateOrLoopbackHost(host)).toBe(true)
    }

    const publicCases = [
      "example.com",
      "93.184.216.34",
      "::ffff:93.184.216.34",
      "::ffff:5db8:d822",
      "2606:2800:220:1:248:1893:25c8:1946",
      "fec0::1",
    ]
    for (const host of publicCases) {
      expect(Sandbox.isLoopbackHost(host)).toBe(false)
      expect(Sandbox.isPrivateOrLoopbackHost(host)).toBe(false)
      expect(isBrowserPrivateOrLoopbackHost(host)).toBe(false)
    }

    // Browser Use URL guard blocks every IPv4-mapped IPv6, expanded IPv6, link-local, trailing dot, and non-HTTP scheme
    for (const blockedUrl of [
      "http://[::ffff:127.0.0.1]/admin",
      "http://[::ffff:7f00:1]/admin",
      "http://[::ffff:169.254.169.254]/latest/meta-data/",
      "http://[0:0:0:0:0:ffff:7f00:1]/",
      "http://[::ffff:0:127.0.0.1]/",
      "http://[0:0:0:0:0:0:0:1]/",
      "http://[0:0:0:0:0:0:0:0]/",
      "http://[fe90::1]/",
      "http://localhost./",
      "http://sub.localhost./",
      "http://printer.local./",
      "file:///etc/passwd",
      "javascript:alert(1)",
    ]) {
      expect(() => assertBrowserUrlAllowed(blockedUrl, DEFAULT_BROWSER_USE_CONFIG)).toThrow(BrowserUseError)
    }

    // Trailing-dot origin rules cannot bypass blocked_origins
    const policy = { allowed_origins: [], blocked_origins: ["evil.com", "https://secret.example"] }
    expect(browserOriginDecision(new URL("https://evil.com./login"), policy)).toBe("blocked")
    expect(browserOriginDecision(new URL("https://secret.example./api"), policy)).toBe("blocked")

    // Extension tab attachment guard blocks OpenCorvus UI on localhost., [::1], and IPv4-mapped loopback
    expect(extensionTabAllowed("http://localhost.:7878/ui", "http://127.0.0.1:7878")).toBe(false)
    expect(extensionTabAllowed("http://[::1]:7878/ui/settings", "http://127.0.0.1:7878")).toBe(false)
    expect(extensionTabAllowed("http://[::ffff:127.0.0.1]:7878/ui", "http://127.0.0.1:7878")).toBe(false)
    expect(extensionTabAllowed("https://example.org/ui", "http://127.0.0.1:7878")).toBe(true)
  })

  test("live SandboxNetworkProxy and fetchWithRedirectGuard block DNS rebinding and 302 redirects to loopback/IPv4-mapped IPv6", async () => {
    let victimHits = 0
    const victim = await startLocalHttpServer((_req, res) => {
      victimHits += 1
      res.writeHead(200, { "content-type": "text/plain" })
      res.end("SENSITIVE_LOOPBACK_PAYLOAD")
    })
    const redirector = await startLocalHttpServer((req, res) => {
      const mode = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("to")
      const location =
        mode === "mapped"
          ? `http://[::ffff:127.0.0.1]:${victim.port}/secret`
          : mode === "dot"
            ? `http://localhost.:${victim.port}/secret`
            : `http://127.0.0.1:${victim.port}/secret`
      res.writeHead(302, { Location: location })
      res.end()
    })

    const rebindingProxy = await Sandbox.startSandboxNetworkProxy({
      allowedDomains: ["rebind.example.test", "metadata.example.test"],
      lookup: async (hostname) => {
        if (hostname === "rebind.example.test") return [{ address: "::ffff:127.0.0.1", family: 6 }]
        if (hostname === "metadata.example.test") return [{ address: "169.254.169.254", family: 4 }]
        return [{ address: "93.184.216.34", family: 4 }]
      },
    })
    const allowPrivateProxy = await Sandbox.startSandboxNetworkProxy({
      allowedDomains: ["127.0.0.1"],
      allowPrivateTargets: true,
    })

    try {
      // 1. Disallowed domain blocked (403)
      const unapproved = await sendProxyRequest(rebindingProxy.port, "http://blocked.example.test/data")
      expect(unapproved.statusCode).toBe(403)

      // 2. Allowlisted domain DNS-rebinding to ::ffff:127.0.0.1 or 169.254.169.254 blocked (403)
      const rebindHttp = await sendProxyRequest(rebindingProxy.port, `http://rebind.example.test:${victim.port}/secret`)
      expect(rebindHttp.statusCode).toBe(403)
      const rebindMeta = await sendProxyRequest(rebindingProxy.port, "http://metadata.example.test/latest")
      expect(rebindMeta.statusCode).toBe(403)

      // 3. HTTP CONNECT tunnel to DNS-rebound host also blocked (403)
      const connectRebind = await sendProxyConnect(rebindingProxy.port, `rebind.example.test:${victim.port}`)
      expect(connectRebind).toContain("403 Forbidden")
      expect(victimHits).toBe(0)

      // 4. Positive end-to-end proxy forwarding when explicitly opted in with allowPrivateTargets: true
      const allowed = await sendProxyRequest(allowPrivateProxy.port, `${victim.url}/ok`)
      expect(allowed.statusCode).toBe(200)
      expect(allowed.body).toBe("SENSITIVE_LOOPBACK_PAYLOAD")
      expect(victimHits).toBe(1)

      // 5. Real fetchWithRedirectGuard blocks 302 redirects from an allowlisted host to 127.0.0.1, ::ffff:127.0.0.1, and localhost.
      const policy = Sandbox.SandboxPolicySchema.parse({
        mode: "workspace-write",
        workspaceRoot: process.cwd(),
        allowNetwork: false,
        allowedDomains: ["allowed.example.test"],
      })
      // Verify DNS-rebinding check in assertNetworkHostResolvedAllowed directly
      for (const privateResolved of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "169.254.169.254"]) {
        await expect(
          Sandbox.assertNetworkHostResolvedAllowed(policy, "http://allowed.example.test/secret", {
            lookup: async () => [{ address: privateResolved, family: privateResolved.includes(":") ? 6 : 4 }],
          }),
        ).rejects.toThrow(Sandbox.SandboxNetworkDeniedError)
      }

      const originalFetch = globalThis.fetch
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const target = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url)
        if (target.hostname === "allowed.example.test") {
          return originalFetch(`${redirector.url}${target.pathname}${target.search}`, init)
        }
        return originalFetch(input, init)
      }) as typeof fetch
      try {
        for (const mode of ["ipv4", "mapped", "dot"] as const) {
          await expect(
            Sandbox.fetchWithRedirectGuard({
              policy,
              url: `http://allowed.example.test/start?to=${mode}`,
              signal: AbortSignal.timeout(10_000),
              skipDnsResolution: true,
            }),
          ).rejects.toThrow(Sandbox.SandboxNetworkDeniedError)
        }
      } finally {
        globalThis.fetch = originalFetch
      }
      // Victim received zero additional hits from any redirect attempt
      expect(victimHits).toBe(1)
    } finally {
      await Promise.all([rebindingProxy.close(), allowPrivateProxy.close(), victim.close(), redirector.close()])
    }
  }, 30_000)
})

describe("Comprehensive live HTTP server, CORS, auth, WebSocket, file traversal, attachment, and computer health tests", () => {
  test("CORS and Request Origin allow localhost, 127.0.0.1, IPv6 [::1], and Tauri origins while rejecting untrusted origins", () => {
    for (const allowed of [
      "http://localhost:5173",
      "http://127.0.0.1:7878",
      "http://[::1]:7878",
      "http://[::1]",
      "tauri://localhost",
      "http://tauri.localhost",
      "https://tauri.localhost",
      "https://opencorvus.ai",
      "https://app.opencorvus.ai",
    ]) {
      expect(isAllowedCorsOrigin(allowed)).toBe(true)
      expect(isAllowedRequestOrigin(allowed, "127.0.0.1:7878")).toBe(true)
    }

    for (const rejected of [
      "https://evil.example",
      "https://opencorvus.ai.evil.example",
      "http://evil.localhost:7878",
      "https://user:pass@localhost:7878",
      "http://127.0.0.1:7878/path",
      "javascript:alert(1)",
    ]) {
      expect(isAllowedCorsOrigin(rejected)).toBe(false)
      expect(isAllowedRequestOrigin(rejected, "127.0.0.1:7878")).toBe(false)
    }
  })

  test("live Server.App() enforces Basic Auth, IPv6 loopback CORS, WebSocket ticket/origin checks, file traversal/symlink isolation, and /computer/health", async () => {
    await using project = await memoryProject("multi-os-live-server")
    await using outside = await tmpdir()

    // Seed an in-project file, an outside secret file, and a symlink/junction pointing outside
    const safeFile = path.join(project.path, "hello.txt")
    const outsideSecret = path.join(outside.path, "secret.txt")
    const escapeLink = path.join(project.path, "escape-dir")
    await fs.writeFile(safeFile, "inside workspace ok")
    await fs.writeFile(outsideSecret, "TOP_SECRET_OUTSIDE_PROJECT")
    await fs.symlink(outside.path, escapeLink, process.platform === "win32" ? "junction" : "dir")

    // 1. Live CORS (including IPv6 loopback [::1]) and Origin enforcement on Server.App()
    const okIpv6Cors = await Server.App().request("/global/health", {
      headers: {
        Origin: "http://[::1]:5173",
      },
    })
    expect(okIpv6Cors.status).toBe(200)
    expect(okIpv6Cors.headers.get("access-control-allow-origin")).toBe("http://[::1]:5173")

    const forbiddenOrigin = await Server.App().request("/global/health", {
      headers: {
        Origin: "https://attacker.example",
      },
    })
    expect(forbiddenOrigin.status).toBe(403)

    // 1b. Live Basic Auth enforcement in an isolated process with OPENCORVUS_SERVER_PASSWORD set at boot
    const authProbe = Bun.spawnSync({
      cmd: [
        process.execPath,
        "-e",
        `
        import { Server } from "./src/server/server"
        const noAuth = await Server.App().request("/global/health")
        const wrongAuth = await Server.App().request("/global/health", {
          headers: { Authorization: "Basic " + Buffer.from("auditor:wrong").toString("base64") },
        })
        const okAuth = await Server.App().request("/global/health", {
          headers: {
            Authorization: "Basic " + Buffer.from("auditor:s3cr3t-pass").toString("base64"),
            Origin: "http://[::1]:5173",
          },
        })
        const optionsPreflight = await Server.App().request("/global/health", {
          method: "OPTIONS",
          headers: { Origin: "http://[::1]:5173", "Access-Control-Request-Method": "GET" },
        })
        console.log(JSON.stringify({
          noAuth: noAuth.status,
          wrongAuth: wrongAuth.status,
          okAuth: okAuth.status,
          okOrigin: okAuth.headers.get("access-control-allow-origin"),
          optionsStatus: optionsPreflight.status,
        }))
        `,
      ],
      cwd: path.resolve(import.meta.dir, "../.."),
      env: {
        ...process.env,
        OPENCORVUS_SERVER_USERNAME: "auditor",
        OPENCORVUS_SERVER_PASSWORD: "s3cr3t-pass",
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(authProbe.exitCode).toBe(0)
    expect(JSON.parse(authProbe.stdout.toString("utf8").trim())).toEqual({
      noAuth: 401,
      wrongAuth: 401,
      okAuth: 200,
      okOrigin: "http://[::1]:5173",
      optionsStatus: 204,
    })

    // 2. WebSocket stream ticket & Origin enforcement
    const transport = createStreamSocketTransport(() => new Response("data: ok\n\n", { headers: { "content-type": "text/event-stream" } }))
    try {
      const prepared = await transport.prepare(
        new Request("http://127.0.0.1:7878/global/transport/stream", {
          method: "POST",
          headers: {
            Origin: "http://[::1]:5173",
            [STREAM_SOCKET_METHOD_HEADER]: "GET",
            [STREAM_SOCKET_TARGET_HEADER]: "/global/event",
          },
        }),
      )
      expect(prepared.status).toBe(200)
      const { ticket } = (await prepared.json()) as { ticket: string }

      const fakeUpgradeServer = { upgrade: () => true }
      // Reject disallowed Origin (403)
      const evilUpgrade = transport.upgrade(
        new Request("http://127.0.0.1:7878/global/transport/ws", {
          headers: {
            Host: "127.0.0.1:7878",
            Origin: "https://attacker.example",
            "sec-websocket-protocol": `${STREAM_SOCKET_PROTOCOL}, ${STREAM_SOCKET_TICKET_PREFIX}${ticket}`,
          },
        }),
        fakeUpgradeServer,
      )
      expect(evilUpgrade?.status).toBe(403)

      // Reject mismatched Origin using valid ticket (401)
      const crossOriginTicket = transport.upgrade(
        new Request("http://127.0.0.1:7878/global/transport/ws", {
          headers: {
            Host: "127.0.0.1:7878",
            Origin: "http://127.0.0.1:5173",
            "sec-websocket-protocol": `${STREAM_SOCKET_PROTOCOL}, ${STREAM_SOCKET_TICKET_PREFIX}${ticket}`,
          },
        }),
        fakeUpgradeServer,
      )
      expect(crossOriginTicket?.status).toBe(401)

      // Accept exact matching Origin once, then reject ticket replay (401)
      const firstUpgrade = transport.upgrade(
        new Request("http://127.0.0.1:7878/global/transport/ws", {
          headers: {
            Host: "127.0.0.1:7878",
            Origin: "http://[::1]:5173",
            "sec-websocket-protocol": `${STREAM_SOCKET_PROTOCOL}, ${STREAM_SOCKET_TICKET_PREFIX}${ticket}`,
          },
        }),
        fakeUpgradeServer,
      )
      expect(firstUpgrade).toBeUndefined()
      const replayUpgrade = transport.upgrade(
        new Request("http://127.0.0.1:7878/global/transport/ws", {
          headers: {
            Host: "127.0.0.1:7878",
            Origin: "http://[::1]:5173",
            "sec-websocket-protocol": `${STREAM_SOCKET_PROTOCOL}, ${STREAM_SOCKET_TICKET_PREFIX}${ticket}`,
          },
        }),
        fakeUpgradeServer,
      )
      expect(replayUpgrade?.status).toBe(401)
    } finally {
      transport.dispose()
    }

    // 3. Real /file/content & /file/download boundary enforcement
    const okRead = await Server.App().request(
      `/file/content?path=hello.txt&directory=${encodeURIComponent(project.path)}`,
    )
    expect(okRead.status).toBe(200)
    expect((await okRead.json()).content).toBe("inside workspace ok")

    for (const badPath of [
      "../secret.txt",
      "../../etc/passwd",
      outsideSecret,
      "escape-dir/secret.txt",
      "hello.txt\0.png",
    ]) {
      const readRes = await Server.App().request(
        `/file/content?path=${encodeURIComponent(badPath)}&directory=${encodeURIComponent(project.path)}`,
      )
      expect(readRes.status).toBe(400)
      expect((await readRes.json()).name).toBe("FileInvalidPathError")

      const listRes = await Server.App().request(
        `/file?path=${encodeURIComponent(badPath)}&directory=${encodeURIComponent(project.path)}`,
      )
      expect(listRes.status).toBe(400)
      expect((await listRes.json()).name).toBe("FileInvalidPathError")
    }

    // 4. Real /computer/health live native probe
    const healthRes = await Server.App().request(
      `/computer/health?directory=${encodeURIComponent(project.path)}`,
    )
    expect(healthRes.status).toBe(200)
    const health = (await healthRes.json()) as {
      schema_version: string
      driver_version: string
      platform: string
      overall: string
      checks: Array<{ name: string; status: string; message: string }>
    }
    expect(health.platform).toBe(process.platform)
    expect(typeof health.schema_version).toBe("string")
    expect(health.driver_version.length).toBeGreaterThan(0)
    expect(["ok", "pass", "degraded", "warn", "fail"]).toContain(health.overall)
    expect(Array.isArray(health.checks)).toBe(true)
    expect(health.checks.length).toBeGreaterThan(0)
    for (const check of health.checks) {
      expect(typeof check.name).toBe("string")
      expect(typeof check.status).toBe("string")
      expect(typeof check.message).toBe("string")
    }
  }, 60_000)

  test("SVG attachment round-trip publishes a private blob and metadata in the project database directory", async () => {
    await using project = await memoryProject("attachment-round-trip")
    const svgPayload = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    const upload = await Server.App().request(
      `/attachment?filename=diagram.svg&directory=${encodeURIComponent(project.path)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "image/svg+xml",
        },
        body: svgPayload,
      },
    )
    expect(upload.status).toBe(200)
    const ref = (await upload.json()) as { url: string; sha: string }
    const fetched = await Server.App().request(
      `${ref.url}?directory=${encodeURIComponent(project.path)}`,
    )
    expect(fetched.status).toBe(200)
    expect(fetched.headers.get("content-type")).toBe("application/octet-stream")
    expect(fetched.headers.get("content-disposition")).toStartWith("attachment;")
    expect(fetched.headers.get("x-content-type-options")).toBe("nosniff")
    expect(await fetched.text()).toBe(svgPayload)

    const located = AttachmentStore.nameFromUrl(ref.url)!
    const blob = AttachmentStore.resolveAbsolute(located.projectID, located.name)!
    const metadata = `${blob}.metadata.json`
    const directory = path.dirname(blob)
    const root = ProjectRuntimePaths.attachmentBlobRoot(project.path)
    expect(path.dirname(directory)).toBe(root)
    expect(await fs.readFile(blob, "utf8")).toBe(svgPayload)
    expect(await AttachmentStore.readReference(located.projectID, located.name)).toMatchObject({ url: ref.url, sha: ref.sha })
    for (const dir of [root, directory]) {
      const stat = await fs.stat(dir)
      expect(stat.isDirectory()).toBe(true)
      if (process.platform !== "win32") expect(stat.mode & 0o777).toBe(0o700)
    }
    for (const file of [blob, metadata]) {
      const stat = await fs.stat(file)
      expect(stat.isFile()).toBe(true)
      if (process.platform !== "win32") expect(stat.mode & 0o777).toBe(0o600)
    }
  }, 60_000)

  test("ChannelAttachment honors Global.provideRoot isolation, rejects [::1]/loopback as public URL, and enforces HMAC signatures", async () => {
    await using project = await memoryProject("multi-os-channel-attachment")
    await using scratch = await tmpdir()
    const isolatedRoot = path.join(scratch.path, "isolated-runtime")
    await Global.provideRoot(isolatedRoot, async () => {
      try {
        await Global.bootstrap()
        await Instance.provide({
          directory: project.path,
          fn: async () => {
            // Loopback URLs including IPv6 [::1] and trailing-dot localhost. must NOT be accepted as public URLs
            for (const loopbackUrl of ["http://[::1]:4096", "http://127.0.0.1:4096", "http://localhost.:4096"]) {
              process.env["OPENCORVUS_SERVER_URL"] = loopbackUrl
              await expect(
                ChannelAttachment.create({
                  filename: "note.txt",
                  mime: "text/plain",
                  data: Buffer.from("hello").toString("base64"),
                }),
              ).rejects.toThrow(/No public URL configured/)
            }

            process.env["OPENCORVUS_PUBLIC_URL"] = "https://gateway.example.test"
            process.env["OPENCORVUS_PUBLIC_URL_SECRET"] = "channel-hmac-secret-test"
            const created = await ChannelAttachment.create({
              filename: "report.txt",
              mime: "text/plain",
              data: Buffer.from("isolated channel payload").toString("base64"),
            })

            // Verify files were written strictly under the isolated Global.Path.data, never the real host home
            const channelDir = path.join(Global.Path.data, "channel-attachments")
            const attachmentDir = path.join(channelDir, created.id)
            const dirStat = await fs.stat(attachmentDir)
            expect(dirStat.isDirectory()).toBe(true)
            if (process.platform !== "win32") {
              expect((await fs.stat(channelDir)).mode & 0o777).toBe(0o700)
              expect(dirStat.mode & 0o777).toBe(0o700)
              expect((await fs.stat(path.join(attachmentDir, "metadata.json"))).mode & 0o777).toBe(0o600)
            }

            const parsedUrl = new URL(created.url)
            const expires = parsedUrl.searchParams.get("e")
            const signature = parsedUrl.searchParams.get("s")
            expect(await ChannelAttachment.authorize(created.id, expires, signature)).toBe(true)
            expect(await ChannelAttachment.authorize(created.id, expires, "0".repeat(64))).toBe(false)
            expect(await ChannelAttachment.authorize(created.id, "1", signature)).toBe(false)
            expect(await ChannelAttachment.authorize("../escape", expires, signature)).toBe(false)

            const loaded = await ChannelAttachment.get(created.id)
            expect(loaded?.bytes.toString("utf8")).toBe("isolated channel payload")
          },
        })
      } finally {
        await Instance.disposeAll()
        Database.close()
      }
    })
  }, 60_000)
})

describe("Comprehensive cross-OS path escape, native OS sandbox execution, and Computer Use safety tests", () => {
  test("home-prefix expansion blocks ~// and ~/\\ root-override escapes across Filesystem and Sandbox", async () => {
    const posixHome = "/Users/alice"
    expect(Filesystem.expandHomePrefix("~//etc/passwd", posixHome)).toBe(
      path.join(posixHome, process.platform === "win32" ? "etc/passwd" : "etc/passwd"),
    )
    expect(Filesystem.expandHomePrefix("~/", posixHome)).toBe(posixHome)
    expect(Filesystem.expandHomePrefix("~//", posixHome)).toBe(posixHome)
    expect(Filesystem.expandHomePrefix("~/\\Windows\\System32", "C:\\Users\\alice")).toBe(
      path.join("C:\\Users\\alice", process.platform === "win32" ? "Windows\\System32" : "Windows/System32"),
    )

    const seatbelt = Sandbox.buildSeatbeltProfile(
      {
        mode: "workspace-write",
        workspaceRoot: "/repo/app",
        extraWritablePaths: ["~//etc/passwd", "~/\\var/tmp"],
        deniedSensitiveSubpaths: ["~//secret-dir"],
        allowNetwork: false,
      },
      { homeDir: "/Users/alice", tmpDir: "/repo/sandbox-tmp" },
    )
    expect(seatbelt).toContain('(allow file-write* (require-all (subpath "/repo/app")')
    expect(seatbelt).toContain('(allow file-write* (subpath "/Users/alice/etc/passwd"))')
    expect(seatbelt).toContain('(allow file-write* (subpath "/Users/alice/var/tmp"))')
    expect(seatbelt).toContain('(deny file-write* (subpath "/Users/alice/secret-dir"))')
    const seatbeltWriteAllows = seatbelt
      .split("\n")
      .filter((line) => line.startsWith("(allow file-write* (subpath "))
    expect(seatbeltWriteAllows).toEqual([
      '(allow file-write* (subpath "/repo/sandbox-tmp"))',
      '(allow file-write* (subpath "/private/tmp"))',
      '(allow file-write* (subpath "/Users/alice/etc/passwd"))',
      '(allow file-write* (subpath "/Users/alice/var/tmp"))',
    ])

    // Real filesystem check: ~// escape in extraWritablePaths stays rooted inside homeDir, never grants system root
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "oc-tilde-escape-"))
    try {
      const workspace = path.join(base, "ws")
      const fakeHome = path.join(base, "home")
      const sandboxTmp = path.join(base, "sandbox-tmp")
      const outsideRootTarget = path.join(base, "outside", "pwned.txt")
      await fs.mkdir(workspace, { recursive: true })
      await fs.mkdir(fakeHome, { recursive: true })
      await fs.mkdir(sandboxTmp, { recursive: true })
      await fs.mkdir(path.dirname(outsideRootTarget), { recursive: true })

      const bwrap = Sandbox.buildBubblewrapArgs(
        {
          mode: "workspace-write",
          workspaceRoot: workspace,
          extraWritablePaths: ["~//etc/passwd"],
          allowNetwork: false,
        },
        ["/bin/sh", "-c", "true"],
        { homeDir: fakeHome, existsSync: () => false },
      )
      const bwrapBinds: Array<[string, string]> = []
      for (let i = 0; i < bwrap.length; i += 1) {
        if (bwrap[i] === "--bind") bwrapBinds.push([bwrap[i + 1]!, bwrap[i + 2]!])
      }
      const canonicalWorkspace = await fs.realpath(workspace)
      const writable = path.join(await fs.realpath(fakeHome), "etc", "passwd")
      expect(bwrapBinds).toEqual([
        [canonicalWorkspace, canonicalWorkspace],
        [writable, writable],
      ])

      const policy = {
        mode: "workspace-write" as const,
        workspaceRoot: workspace,
        extraWritablePaths: [`~//${outsideRootTarget.replace(/^[A-Za-z]:/, "")}`],
      }
      expect(() =>
        Sandbox.assertFileWriteAllowed(policy, outsideRootTarget, { homeDir: fakeHome, tmpDir: sandboxTmp }),
      ).toThrow(Sandbox.SandboxWriteDeniedError)
      // Protected workspace files (.env, .git/hooks, .opencorvus) are always denied
      for (const protectedTarget of [
        path.join(workspace, ".env"),
        path.join(workspace, ".env.production"),
        path.join(workspace, ".git", "hooks", "pre-commit"),
        path.join(workspace, ".opencorvus", "config.json"),
      ]) {
        expect(() =>
          Sandbox.assertFileWriteAllowed(policy, protectedTarget, { homeDir: fakeHome, tmpDir: sandboxTmp }),
        ).toThrow(Sandbox.SandboxWriteDeniedError)
      }
    } finally {
      await fs.rm(base, { recursive: true, force: true })
    }
  })

  test("native Windows ProcessSupervisor enforces Low-Integrity Read-Only MIC token on real child processes", async () => {
    if (process.platform !== "win32") return

    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "oc-win-mic-"))
    const blockedFile = path.join(scratch, "should-not-exist.txt")
    const allowedFile = path.join(scratch, "restricted-token-ok.txt")
    const cmdExe = process.env["ComSpec"] || "C:\\Windows\\System32\\cmd.exe"

    try {
      // 1. Low-Integrity Read-Only sandbox token: child process inherits Low Mandatory Level
      //    and Windows kernel blocks creating/writing files in normal Medium-Integrity folders.
      const lowIntegrityWrite = await ProcessSupervisor.spawnHostCommand({
        executable: process.execPath,
        args: ["-e", 'require("node:fs").writeFileSync(process.argv[1], "blocked")', blockedFile],
        cwd: scratch,
        windowsSandboxProfile: "low_integrity_read_only",
        owner: "multi-os-deep-test",
      })
      const lowWriteStderr: Buffer[] = []
      lowIntegrityWrite.stderr?.on("data", (chunk: Buffer) => lowWriteStderr.push(chunk))
      const lowWriteCode = await lowIntegrityWrite.exited
      await lowIntegrityWrite.settled
      expect(lowWriteCode).not.toBe(0)
      expect(Buffer.concat(lowWriteStderr).toString("utf8")).toMatch(/EACCES|EPERM|denied/i)
      await expect(fs.stat(blockedFile)).rejects.toMatchObject({ code: "ENOENT" })

      // 2. Low-Integrity Read-Only child can still read & report its Low Mandatory Level token via whoami /groups
      const lowIntegrityProbe = await ProcessSupervisor.spawnHostCommand({
        executable: cmdExe,
        args: ["/d", "/s", "/c", "whoami /groups"],
        cwd: scratch,
        windowsSandboxProfile: "low_integrity_read_only",
        owner: "multi-os-deep-test",
      })
      const probeChunks: Buffer[] = []
      lowIntegrityProbe.stdout?.on("data", (chunk: Buffer) => probeChunks.push(chunk))
      const probeCode = await lowIntegrityProbe.exited
      await lowIntegrityProbe.settled
      expect(probeCode).toBe(0)
      expect(Buffer.concat(probeChunks).toString("utf8")).toContain("S-1-16-4096")

      // 3. Restricted Token (workspace-write host shell profile) runs under DISABLE_MAX_PRIVILEGE + Job UI restrictions
      const restrictedWrite = await ProcessSupervisor.spawnHostCommand({
        executable: process.execPath,
        args: ["-e", 'require("node:fs").writeFileSync(process.argv[1], "ok")', allowedFile],
        cwd: scratch,
        windowsSandboxProfile: "restricted_token",
        owner: "multi-os-deep-test",
      })
      const restrictedCode = await restrictedWrite.exited
      await restrictedWrite.settled
      expect(restrictedCode).toBe(0)
      expect((await fs.readFile(allowedFile, "utf8")).trim()).toBe("ok")
    } finally {
      await fs.rm(scratch, { recursive: true, force: true })
    }
  }, 60_000)

  test("Computer Use enforces fail-closed app_allowlist, broad self-control detection, cross-OS .exe/.app normalization, and native OS security brokers", () => {
    const defaultCfg = ComputerUseConfigSchema.parse({})

    // Self-control variants across Windows, macOS, and Linux
    for (const selfCandidate of [
      { pid: process.pid, appName: "bun", title: "Worker" },
      { pid: 99999, appName: "OpenCorvus", title: "Overlay" },
      { pid: 99999, appName: "opencorvus-overlay.exe", title: "Overlay" },
      { pid: 99999, appName: "opencorvus_overlay", title: "Main" },
      { pid: 99999, appName: "OpenCorvusDesktop", title: "Main" },
      { pid: 99999, appName: "Electron", title: "OpenCorvus Approval" },
    ]) {
      expect(isSelfControlWindow(selfCandidate)).toBe(true)
      expect(evaluateWindowPolicy(selfCandidate, defaultCfg)).toMatchObject({
        allowed: false,
        code: "COMPUTER_SELF_CONTROL_FORBIDDEN",
      })
    }
    // Ordinary editor/browser window mentioning opencorvus in the middle of title is not treated as self-control
    expect(isSelfControlWindow({ pid: 99999, appName: "Code.exe", title: "README.md - opencorvus - Visual Studio Code" })).toBe(false)

    // Cross-OS default OS elevation/credential brokers & password managers
    for (const sensitive of [
      { appName: "1Password.exe", title: "Vault" },
      { appName: "1Password.app", title: "Vault" },
      { appName: "consent.exe", title: "User Account Control" },
      { appName: "CredentialUIBroker.exe", title: "Windows Security" },
      { appName: "SecurityAgent", title: "macOS Authentication" },
      { appName: "CoreServicesUIAgent", title: "System Prompt" },
      { appName: "polkit-gnome-authentication-agent-1", title: "Authenticate" },
      { appName: "polkit-kde-authentication-agent-1", title: "Authentication Required" },
      { appName: "gcr-prompter", title: "Unlock Login Keyring" },
      { appName: "seahorse", title: "Passwords and Keys" },
    ]) {
      expect(evaluateWindowPolicy({ pid: 5000, ...sensitive }, defaultCfg)).toMatchObject({
        allowed: false,
        code: "COMPUTER_SENSITIVE_APP_DENIED",
      })
    }

    // Fail-closed app_allowlist when appName is empty, plus cross-OS .exe/.app matching
    const allowlistCfg = ComputerUseConfigSchema.parse({ app_allowlist: ["Notepad", "Safari.app"] })
    expect(evaluateWindowPolicy({ pid: 4001, appName: "", title: "Unnamed Window" }, allowlistCfg)).toMatchObject({
      allowed: false,
      code: "COMPUTER_SENSITIVE_APP_DENIED",
    })
    expect(evaluateWindowPolicy({ pid: 4001, appName: "   ", title: "Blank App" }, allowlistCfg)).toMatchObject({
      allowed: false,
      code: "COMPUTER_SENSITIVE_APP_DENIED",
    })
    expect(evaluateWindowPolicy({ pid: 4002, appName: "Notepad.exe", title: "Notes" }, allowlistCfg)).toEqual({
      allowed: true,
    })
    expect(evaluateWindowPolicy({ pid: 4003, appName: "Safari", title: "Docs" }, allowlistCfg)).toEqual({
      allowed: true,
    })
  })
})
