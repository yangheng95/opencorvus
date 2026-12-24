import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { BrowserRuntime } from "../../src/browser/runtime"
import { BrowserModeSchema } from "../../src/browser-use/protocol"
import { Server } from "../../src/server/server"

function startTcpServer(): Promise<{ server: net.Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => socket.end())
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (!address || typeof address === "string") {
        server.close()
        reject(new Error("Expected IPv4 address"))
        return
      }
      resolve({ server, port: address.port })
    })
  })
}

function closeTcpServer(server: net.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()))
}

test("parseDevToolsActivePort parses Chrome 144+ WebSocket paths and rejects malformed content", () => {
  expect(BrowserRuntime.parseDevToolsActivePort("9222\n/devtools/browser/5b7a-1234_xy\n")).toEqual({
    port: 9222,
    browserPath: "/devtools/browser/5b7a-1234_xy",
    endpointURL: "ws://127.0.0.1:9222/devtools/browser/5b7a-1234_xy",
  })
  expect(BrowserRuntime.parseDevToolsActivePort("9333\r\n/devtools/browser\r\n")).toEqual({
    port: 9333,
    browserPath: "/devtools/browser",
    endpointURL: "ws://127.0.0.1:9333/devtools/browser",
  })
  expect(BrowserRuntime.parseDevToolsActivePort("0\n/devtools/browser/abc")).toBeUndefined()
  expect(BrowserRuntime.parseDevToolsActivePort("9222\n/json/version")).toBeUndefined()
  expect(BrowserRuntime.parseDevToolsActivePort("9222\n/devtools/browser/abc\nextra")).toBeUndefined()
})

test("resolveDefaultBrowserUserDataDirs maps Chrome, Edge, Brave, and Chromium across platforms and env override", () => {
  const win = BrowserRuntime.resolveDefaultBrowserUserDataDirs({
    platform: "win32",
    env: { LOCALAPPDATA: "C:\\Users\\demo\\AppData\\Local" },
    homeDir: "C:\\Users\\demo",
  })
  expect(win.map((item) => [item.id, item.inspectUrl, item.userDataDir])).toEqual([
    ["chrome", "chrome://inspect/#remote-debugging", "C:\\Users\\demo\\AppData\\Local\\Google\\Chrome\\User Data"],
    ["edge", "edge://inspect/#remote-debugging", "C:\\Users\\demo\\AppData\\Local\\Microsoft\\Edge\\User Data"],
    ["brave", "brave://inspect/#remote-debugging", "C:\\Users\\demo\\AppData\\Local\\BraveSoftware\\Brave-Browser\\User Data"],
    ["chromium", "chrome://inspect/#remote-debugging", "C:\\Users\\demo\\AppData\\Local\\Chromium\\User Data"],
  ])

  const mac = BrowserRuntime.resolveDefaultBrowserUserDataDirs({
    platform: "darwin",
    env: {},
    homeDir: "/Users/demo",
  })
  expect(mac.map((item) => [item.id, item.userDataDir])).toEqual([
    ["chrome", "/Users/demo/Library/Application Support/Google/Chrome"],
    ["edge", "/Users/demo/Library/Application Support/Microsoft Edge"],
    ["brave", "/Users/demo/Library/Application Support/BraveSoftware/Brave-Browser"],
    ["chromium", "/Users/demo/Library/Application Support/Chromium"],
  ])

  const linux = BrowserRuntime.resolveDefaultBrowserUserDataDirs({
    platform: "linux",
    env: { XDG_CONFIG_HOME: "/home/demo/.xdg" },
    homeDir: "/home/demo",
  })
  expect(linux.map((item) => [item.id, item.userDataDir])).toEqual([
    ["chrome", "/home/demo/.xdg/google-chrome"],
    ["edge", "/home/demo/.xdg/microsoft-edge"],
    ["brave", "/home/demo/.xdg/BraveSoftware/Brave-Browser"],
    ["chromium", "/home/demo/.xdg/chromium"],
  ])

  const override = BrowserRuntime.resolveDefaultBrowserUserDataDirs({
    platform: "win32",
    env: { OPENCORVUS_BROWSER_REMOTE_DEBUGGING_USER_DATA_DIR: "C:\\Temp\\isolated-chrome\\" },
    homeDir: "C:\\Users\\demo",
  })
  expect(override).toEqual([
    {
      id: "chrome",
      name: "Google Chrome",
      inspectUrl: "chrome://inspect/#remote-debugging",
      userDataDir: "C:\\Temp\\isolated-chrome",
    },
  ])
})

test("discoverNativeRemoteDebugging distinguishes live TCP listeners from stale DevToolsActivePort files and exposes status route", async () => {
  expect(BrowserModeSchema.parse("remote_debugging")).toBe("remote_debugging")

  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-native-rd-"))
  const chromeDir = path.join(tempRoot, "chrome")
  const edgeDir = path.join(tempRoot, "edge")
  await Promise.all([fs.mkdir(chromeDir, { recursive: true }), fs.mkdir(edgeDir, { recursive: true })])

  const stale = await startTcpServer()
  const stalePort = stale.port
  await closeTcpServer(stale.server)

  const live = await startTcpServer()
  const previousOverride = process.env.OPENCORVUS_BROWSER_REMOTE_DEBUGGING_USER_DATA_DIR
  const server = Server.listen({ hostname: "127.0.0.1", port: 0, randomPort: true })
  try {
    await fs.writeFile(path.join(chromeDir, "DevToolsActivePort"), `${stalePort}\n/devtools/browser/stale-id\n`)
    await fs.writeFile(path.join(edgeDir, "DevToolsActivePort"), `${live.port}\n/devtools/browser/live-edge-id\n`)

    const discovered = await BrowserRuntime.discoverNativeRemoteDebugging({
      candidates: [
        { id: "chrome", name: "Google Chrome", inspectUrl: "chrome://inspect/#remote-debugging", userDataDir: chromeDir },
        { id: "edge", name: "Microsoft Edge", inspectUrl: "edge://inspect/#remote-debugging", userDataDir: edgeDir },
      ],
    })
    expect(discovered).toEqual({
      available: true,
      activeBrowser: {
        id: "edge",
        name: "Microsoft Edge",
        inspectUrl: "edge://inspect/#remote-debugging",
        port: live.port,
        endpointURL: `ws://127.0.0.1:${live.port}/devtools/browser/live-edge-id`,
        userDataDir: edgeDir,
      },
      browsers: [
        {
          id: "edge",
          name: "Microsoft Edge",
          inspectUrl: "edge://inspect/#remote-debugging",
          port: live.port,
          endpointURL: `ws://127.0.0.1:${live.port}/devtools/browser/live-edge-id`,
          userDataDir: edgeDir,
        },
      ],
    })

    // Route exposes public nativeRemoteDebugging without leaking internal userDataDir or endpointURL.
    process.env.OPENCORVUS_BROWSER_REMOTE_DEBUGGING_USER_DATA_DIR = edgeDir
    const liveStatus = await (await fetch(`${server.url.origin}/global/browser-extension/status`)).json()
    expect(liveStatus.nativeRemoteDebugging).toEqual({
      available: true,
      activeBrowser: {
        id: "chrome",
        name: "Google Chrome",
        inspectUrl: "chrome://inspect/#remote-debugging",
        port: live.port,
      },
      browsers: [
        {
          id: "chrome",
          name: "Google Chrome",
          inspectUrl: "chrome://inspect/#remote-debugging",
          port: live.port,
        },
      ],
    })

    process.env.OPENCORVUS_BROWSER_REMOTE_DEBUGGING_USER_DATA_DIR = chromeDir
    const staleStatus = await (await fetch(`${server.url.origin}/global/browser-extension/status`)).json()
    expect(staleStatus.nativeRemoteDebugging).toEqual({
      available: false,
      activeBrowser: null,
      browsers: [],
    })
  } finally {
    if (previousOverride === undefined) delete process.env.OPENCORVUS_BROWSER_REMOTE_DEBUGGING_USER_DATA_DIR
    else process.env.OPENCORVUS_BROWSER_REMOTE_DEBUGGING_USER_DATA_DIR = previousOverride
    await server.stop(true)
    await closeTcpServer(live.server)
    await fs.rm(tempRoot, { recursive: true, force: true })
  }
})
