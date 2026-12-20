import { randomUUID } from "node:crypto"
import { chmod, mkdtemp, rm } from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import path from "node:path"

export const BWRAP_PROXY_BRIDGE_SENTINEL = "--oc-bwrap-bridge--"
export const DEFAULT_BWRAP_CONTAINER_SOCKET_PATH = "/tmp/opencorvus-proxy.sock"

export interface BwrapProxyBridgeOptions {
  targetPort: number
  targetHost?: string
  socketPath?: string
}

export interface BwrapProxyBridgeMount {
  hostSocketPath: string
  containerSocketPath?: string
  runtimeExecutable?: string
}

export interface BwrapProxyBridge {
  readonly socketPath: string
  readonly containerSocketPath: string
  close(): Promise<void>
  [Symbol.asyncDispose](): Promise<void>
}

/**
 * In-sandbox bootstrap script executed inside `bwrap --unshare-net` via the
 * host Node/Bun runtime. It binds an ephemeral loopback TCP listener on
 * `127.0.0.1:0` inside the isolated network namespace, tunnels every connection
 * across the bind-mounted Unix domain socket to the host allowlist proxy,
 * exports standard proxy environment variables, and spawns the requested
 * command directly from `process.argv` without shell interpolation.
 */
export const BWRAP_IN_SANDBOX_PROXY_BRIDGE_SCRIPT = [
  'const net = require("node:net");',
  'const { spawn } = require("node:child_process");',
  `const marker = process.argv.indexOf(${JSON.stringify(BWRAP_PROXY_BRIDGE_SENTINEL)});`,
  'if (marker < 0 || process.argv.length <= marker + 2) { process.stderr.write("Sandbox proxy bridge missing argv\\n"); process.exit(125); }',
  'const socketPath = process.argv[marker + 1];',
  'const executable = process.argv[marker + 2];',
  'const commandArgs = process.argv.slice(marker + 3);',
  'const active = new Set();',
  'const track = (s) => { active.add(s); s.once("close", () => active.delete(s)); };',
  'const bridge = net.createServer((client) => {',
  '  track(client);',
  '  const upstream = net.connect({ path: socketPath });',
  '  track(upstream);',
  '  client.pipe(upstream);',
  '  upstream.pipe(client);',
  '  const drop = () => { if (!client.destroyed) client.destroy(); if (!upstream.destroyed) upstream.destroy(); };',
  '  client.on("error", drop);',
  '  upstream.on("error", drop);',
  '});',
  'bridge.on("error", (err) => { process.stderr.write("Sandbox proxy bridge error: " + err.message + "\\n"); process.exit(125); });',
  'bridge.listen(0, "127.0.0.1", () => {',
  '  const addr = bridge.address();',
  '  const proxyUrl = "http://127.0.0.1:" + addr.port;',
  '  const env = {',
  '    ...process.env,',
  '    HTTP_PROXY: proxyUrl,',
  '    HTTPS_PROXY: proxyUrl,',
  '    ALL_PROXY: proxyUrl,',
  '    http_proxy: proxyUrl,',
  '    https_proxy: proxyUrl,',
  '    all_proxy: proxyUrl,',
  '    NO_PROXY: "localhost,127.0.0.1,::1",',
  '    no_proxy: "localhost,127.0.0.1,::1",',
  '  };',
  '  const child = spawn(executable, commandArgs, { stdio: "inherit", env });',
  '  const shutdown = () => { for (const s of active) s.destroy(); active.clear(); try { bridge.close(); } catch {} };',
  '  for (const sig of ["SIGINT", "SIGTERM"]) {',
  '    process.on(sig, () => { try { child.kill(sig); } catch {} });',
  '  }',
  '  child.on("error", (err) => { shutdown(); process.stderr.write("Sandbox command spawn failed: " + err.message + "\\n"); process.exit(126); });',
  '  child.on("exit", (code, signal) => {',
  '    shutdown();',
  '    if (signal) { process.kill(process.pid, signal); return; }',
  '    process.exit(code ?? 1);',
  '  });',
  '});',
].join("\n")

/**
 * Host-side Unix domain socket (or Windows named pipe in cross-platform tests)
 * bridge forwarding sandboxed connections to the host `SandboxNetworkProxy`
 * (`127.0.0.1:<targetPort>`). Keeps `bwrap --unshare-net` strictly isolated
 * from direct outbound network access while allowing domain-allowlisted proxy
 * requests to reach the host proxy.
 */
export async function startBwrapProxyBridge(options: BwrapProxyBridgeOptions): Promise<BwrapProxyBridge> {
  const targetHost = options.targetHost ?? "127.0.0.1"
  const targetPort = options.targetPort
  let tempDir: string | undefined
  let socketPath = options.socketPath
  if (!socketPath) {
    if (process.platform === "win32") {
      socketPath = `\\\\.\\pipe\\oc-bwrap-proxy-${process.pid}-${randomUUID()}`
    } else {
      tempDir = await mkdtemp(path.join(os.tmpdir(), "oc-bwrap-proxy-"))
      await chmod(tempDir, 0o700).catch(() => undefined)
      socketPath = path.join(tempDir, "proxy.sock")
    }
  }

  const activeSockets = new Set<net.Socket>()
  const trackSocket = (socket: net.Socket) => {
    activeSockets.add(socket)
    socket.once("close", () => activeSockets.delete(socket))
  }

  const server = net.createServer((client) => {
    trackSocket(client)
    const upstream = net.connect({ host: targetHost, port: targetPort })
    trackSocket(upstream)
    client.pipe(upstream)
    upstream.pipe(client)
    const tearDown = () => {
      if (!client.destroyed) client.destroy()
      if (!upstream.destroyed) upstream.destroy()
    }
    client.on("error", tearDown)
    upstream.on("error", tearDown)
  })

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(socketPath!, () => {
        server.off("error", reject)
        resolve()
      })
    })
    if (process.platform !== "win32" && tempDir) {
      await chmod(socketPath, 0o600).catch(() => undefined)
    }
  } catch (error) {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }

  let closing: Promise<void> | undefined
  const close = () => closing ??= Promise.resolve().then(async () => {
    for (const socket of activeSockets) {
      socket.destroy()
    }
    activeSockets.clear()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  return {
    socketPath,
    containerSocketPath: DEFAULT_BWRAP_CONTAINER_SOCKET_PATH,
    close,
    [Symbol.asyncDispose]: close,
  }
}
