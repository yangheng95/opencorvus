import { describe, expect, setSystemTime, spyOn, test, vi } from "bun:test"
import path from "node:path"
import { Script } from "node:vm"
import { ChannelRuntime, LineAdapter } from "@opencorvus-ai/channel-runtime"
import { BrowserExtensionRelay, type RelaySocketOwner } from "@/browser-use/extension-relay"
import { ChannelSupervisor } from "@/channel/supervisor"
import { Config } from "@/config/config"
import { Global } from "@/global"
import { log as mcpLog } from "@/mcp/contracts"
import { HostSessionMcpRuntime as host } from "@/mcp/host-session-runtime"
import { connectionStats, hostSessionConnectionOwners } from "@/mcp/instance-state"
import { toolAuthorityBinding } from "@/mcp/tool-binding"
import { ensureMissionSession } from "@/mission/session"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { DurableExecutionCapacity as capacity } from "@/runtime/durable-execution-capacity"
import { ChannelRoutes } from "@/server/routes/channel"
import { setServerUrl, tryServerUrl } from "@/server/runtime-url"
import { Session } from "@/session"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Database } from "@/storage/db"
import { EngineService } from "@/task-api"
import { withTimeout } from "@/util/await-with-timeout"
import { sha256Text } from "@/util/canonical-digest"
import { memoryDirectory, memoryProject } from "./fixture/memory"

async function until(label: string, ready: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 10_000
  while (!(await ready())) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for " + label)
    await Bun.sleep(10)
  }
}

async function runPeer(source: string, ...args: string[]) {
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  if (!root || !Database.Path().startsWith(root + path.sep)) throw new Error("Expected an isolated test database")
  const peer = Bun.spawn([process.execPath, "-e", source, ...args], {
    env: { ...process.env, OPENCORVUS_HOME: Global.Path.root },
    cwd: path.join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe",
  })
  const [code, output, errors] = await Promise.all([
    peer.exited, new Response(peer.stdout).text(), new Response(peer.stderr).text(),
  ])
  expect(code, errors).toBe(0)
  return output.trim()
}

describe.serial("F-24 physical lease ownership", () => {
  test("a delayed renewal loses both expired slots after a reduction, including the unreplaced high slot", async () => {
    const resourceKey = sha256Text("opencorvus.test.capacity.v1", crypto.randomUUID())
    const rows = () => capacity.TestHooks.snapshot(resourceKey)
    Database.Client()
    vi.useFakeTimers()
    try {
      const [low, high] = await Promise.all([1, 2].map(() => capacity.acquire({ resourceKey, limit: 2 })))
      const expiry = rows()[1].expires_at
      setSystemTime(expiry)
      const replacement = await capacity.acquire({ resourceKey, limit: 1 })
      try {
        vi.advanceTimersByTime(10_000)
        expect([low, high].map(owner => owner.signal.reason?.message)).toEqual([
          "Physical capacity slot 0 lost its lease fence",
          "Physical capacity slot 1 lost its lease fence",
        ])
        low.release()
        high.release()
        expect(rows().filter(row => row.expires_at > Date.now())).toMatchObject([{
          slot: 0, lease_id: replacement.leaseID, owner_id: replacement.ownerID, expires_at: Date.now() + 30_000,
        }])
        expect(rows()[1]).toMatchObject({ slot: 1, lease_id: high.leaseID, expires_at: expiry })
      } finally {
        low.release()
        high.release()
        replacement.release()
      }
    } finally {
      vi.useRealTimers()
      setSystemTime()
    }
  })

  test("a peer process exits holding capacity and the next owner reuses its slot at expiry", async () => {
    const resourceKey = sha256Text("opencorvus.test.capacity.v1", crypto.randomUUID())
    const owner = await runPeer(`
      import { Database } from "./src/storage/db"
      import { DurableExecutionCapacity } from "./src/runtime/durable-execution-capacity"
      if (Database.Path() !== process.argv[2]) throw new Error("Unexpected peer database")
      const lease = await DurableExecutionCapacity.acquire({ resourceKey: process.argv[1], limit: 1 })
      console.log(lease.ownerID)
      process.exit(0)
    `, resourceKey, Database.Path())
    const [held] = capacity.TestHooks.snapshot(resourceKey)
    expect(held).toMatchObject({ owner_id: owner, slot: 0 })
    setSystemTime(held.expires_at)
    try {
      const next = await capacity.acquire({ resourceKey, limit: 1 })
      try {
        expect(capacity.TestHooks.snapshot(resourceKey)).toMatchObject([{
          owner_id: next.ownerID, lease_id: next.leaseID, slot: held.slot, time_acquired: held.expires_at,
        }])
      } finally {
        next.release()
      }
    } finally {
      setSystemTime()
    }
  })
})

function localServer(kind: "tools" | "changing" | "resources" | "prompts", endpoint?: string) {
  return {
    type: "local" as const,
    command: [process.execPath, "-e", `
      import readline from "node:readline"
      const kind = ${JSON.stringify(kind)}
      const endpoint = ${JSON.stringify(endpoint)}
      const capability = kind === "changing" ? "tools" : kind
      let reads = 0
      readline.createInterface({ input: process.stdin }).on("line", async line => {
        const { id, method } = JSON.parse(line)
        if (id === undefined) return
        let result
        if (method === "initialize") {
          result = { protocolVersion: "2025-06-18", capabilities: { [capability]: {} },
            serverInfo: { name: "wave7b", version: "1" } }
        } else if (method === "tools/list") {
          const names = kind === "changing" && reads++ ? ["probe"] : ["probe", "status"]
          result = { tools: names.map(name => ({ name, description: String(process.pid), inputSchema: { type: "object" } })) }
        } else if (method === "resources/list") result = { resources: [{ name: "report", uri: "file:///report" }] }
        else if (method === "prompts/list") result = { prompts: [{ name: "explain" }] }
        else if (method === "tools/call") {
          const text = await (await fetch(endpoint + process.pid)).text()
          result = { content: [{ type: "text", text }] }
        }
        console.log(JSON.stringify({ jsonrpc: "2.0", id, result }))
      })
    `],
  }
}

const ownerID = (session: string, server: string) => `session:${session}:mcp:${server}`

test("F-33 transport and committed inventory receipts agree with each live catalog, including metadata-only servers", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id } = await Session.create({ kind: "assistant" })
    const mcp = { alpha: localServer("changing"), docs: localServer("resources"), guide: localServer("prompts") }
    await Config.updateProjectPatch({ mcp })
    const config = await Config.get()
    using info = spyOn(mcpLog, "info")
    await host.prepareCatalog(config, id, Object.keys(mcp))
    const first = host.catalogSnapshots(id).flatMap(snapshot => snapshot.owner.entries)
    expect(first.map(entry => [entry.server_id, entry.inventory.tool_definitions.map(tool => tool.name),
      entry.inventory.prompt_definitions.map(prompt => prompt.name), entry.inventory.resource_definitions.map(item => item.uri)]))
      .toEqual([["alpha", ["probe", "status"], [], []], ["docs", [], [], ["file:///report"]], ["guide", [], ["explain"], []]])
    await host.ensureCatalog(config, id, ["alpha"])
    const updated = host.catalogSnapshots(id).find(snapshot => snapshot.owner.owner_id === ownerID(id, "alpha"))!
    expect(updated.tool_ids).toEqual(["alpha_probe"])
    const identity = (serverID: string) => ({
      key: ownerID(id, serverID), serverID, catalogOwnerRef: "scoped-mcp:" + ownerID(id, serverID),
    })
    const receipts = (name: string) => info.mock.calls.filter(([event]) => event === name).map(([, data]) => data)
    expect(receipts("MCP transport connected")).toEqual(first.map(entry => ({ ...identity(entry.server_id), transport: "stdio" })))
    expect(receipts("MCP inventory committed")).toEqual([...first, updated.owner.entries[0]].map(entry => ({
      ...identity(entry.server_id),
      inventoryRevision: entry.inventory_revision,
      toolCount: entry.inventory.tool_definitions.length,
      promptCount: entry.inventory.prompt_definitions.length,
      resourceCount: entry.inventory.resource_definitions.length,
    })))
    expect(await connectionStats()).toMatchObject({ connected: 3, localStdioTransports: 3, connecting: 0 })
  } })
})

function childPID(id: string) {
  const entry = host.catalogSnapshots(id).find(row => row.owner.owner_id === ownerID(id, "worker"))
  return Number(entry?.owner.entries[0].inventory.tool_definitions[0].description)
}

function liveChildren() {
  return ProcessSupervisor.metricsSnapshot().owners["mcp-stdio"]?.pids ?? []
}

const conversation = (experience: "chat" | "work") => Session.create({
  kind: "assistant", metadata: { conversation: { experience, surface: "right-sidebar" } },
})

test("F-65 an archived Chat drains its in-flight child while a restored generation and independent owners stay live", async () => {
  await using east = await memoryProject("wave7b-east")
  await using west = await memoryProject("wave7b-west")
  const started = Promise.withResolvers<number>()
  const release = Promise.withResolvers<void>()
  await using endpoint = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      started.resolve(Number(new URL(request.url).pathname.slice(1)))
      await release.promise
      return new Response("settled")
    },
  })
  async function configure() {
    await Config.updateProjectPatch({ mcp: { worker: localServer("tools", endpoint.url.href) } })
    return Config.get()
  }
  const other = await Instance.provide({ directory: west.path, fn: async () => {
    const config = await configure()
    const { id } = await conversation("work")
    await host.prepareCatalog(config, id, ["worker"])
    return { id, pid: childPID(id) }
  } })
  await Instance.provide({ directory: east.path, fn: async () => {
    const config = await configure()
    const { id } = await conversation("chat")
    const work = await conversation("work")
    const detach = await host.attachSessionServers(id, { editor: localServer("prompts") }, new AbortController().signal)
    try {
      await host.prepareCatalog(config, id, ["worker"])
      await host.prepareCatalog(config, work.id, ["worker"])
      const pid = childPID(id)
      const sibling = childPID(work.id)
      const tool = await host.exactTool(config, id, "worker_probe")
      const binding = toolAuthorityBinding(tool)!
      const call = PermissionAuthority.authorizeAndExecute({
        projectID: Instance.project.id, sessionID: id, messageID: "msg_archive", toolCallID: "call_archive",
        providerKind: "mcp", providerID: binding.serverID, providerDigest: binding.configDigest,
        toolName: "probe", args: {},
      }, async () => tool.execute!({}, { toolCallId: "call_archive", messages: [], context: {} }))
      expect(await withTimeout(Promise.race([started.promise, call]), 5000, "MCP tool call")).toBe(pid)
      const archived = await Session.setArchived({ sessionID: id, time: Date.now() })
      await until("archive revocation", () => host.catalogSnapshots(id).length === 1)
      expect(host.attachedServerNames(id)).toEqual(["editor"])
      expect((await Session.setArchived({ sessionID: id, time: Date.now() })).time.archived).toBe(archived.time.archived)
      await expect(host.ensureCatalog(config, id, ["worker"])).rejects.toMatchObject({
        name: "McpCatalogBindingStaleError", mismatches: ["mcp.worker.generation"],
      })
      await Session.setArchived({ sessionID: id, time: null })
      await host.prepareCatalog(config, id, ["worker"])
      const fresh = childPID(id)
      expect(new Set([pid, fresh, sibling, other.pid]).size).toBe(4)
      expect(liveChildren()).toEqual(expect.arrayContaining([pid, fresh, sibling, other.pid]))
      release.resolve()
      expect(await call).toMatchObject({ content: [{ type: "text", text: "settled" }] })
      await until("old child settlement", async () => (await connectionStats()).localStdioTransports === 4)
      expect(liveChildren()).toHaveLength(4)
      expect([childPID(id), childPID(work.id)]).toEqual([fresh, sibling])
      expect(host.attachedServerNames(id)).toEqual(["editor"])
      await EngineService.deleteSession(id, { projectID: Instance.project.id })
      expect(host.attachedServerNames(id)).toEqual(["editor"])
      expect(await connectionStats()).toMatchObject({ connected: 3, localStdioTransports: 3 })
    } finally {
      release.resolve()
      await detach()
    }
  } })
  await Instance.provide({ directory: west.path, fn: async () => {
    expect(childPID(other.id)).toBe(other.pid)
    expect(liveChildren()).toEqual(expect.arrayContaining([other.pid]))
  } })
})

test("F-65 an external Mission archive wakes the retained project, then catalog preparation restores the exact owner", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch({ mcp: { worker: localServer("tools") } })
    const config = await Config.get()
    const { id } = await ensureMissionSession({
      missionID: "wave7b", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
    })
    const work = await conversation("work")
    await host.prepareCatalog(config, id, ["worker"])
    await host.prepareCatalog(config, work.id, ["worker"])
    const sibling = childPID(work.id)
    const key = `mcp:worker:${id}`
    const old = hostSessionConnectionOwners().get(key)!.owner
    await Database.awaitEffectIdle(10_000)
    await runPeer(`
      import { Database } from "bun:sqlite"
      const db = new Database(process.argv[1], { readwrite: true })
      db.run("UPDATE session SET time_archived = ? WHERE id = ? AND project_id = ?", [Date.now(), process.argv[2], process.argv[3]])
      db.close()
    `, Database.Path(), id, Instance.project.id)
    await until("peer archive settlement", async () => (await connectionStats()).connected === 1)
    expect(liveChildren()).toEqual([sibling])
    await Session.setArchived({ sessionID: id, time: null })
    await host.ensureCatalog(config, id, ["worker"])
    const fresh = hostSessionConnectionOwners().get(key)!.owner
    expect(new Set([old, fresh]).size).toBe(2)
    expect(fresh.catalogSnapshot()).toMatchObject({
      owner_id: ownerID(id, "worker"), entries: [{ server_id: "worker", status: { status: "connected" } }],
    })
    expect(await connectionStats()).toMatchObject({ connected: 2, localStdioTransports: 2 })
  } })
})

test("F-202 restart returns the reconciliation receipt for shutdown, rollback and serialized cleanup retries", async () => {
  await using project = await memoryProject("wave7b-channel")
  await using sibling = await memoryProject("wave7b-channel-sibling")
  const readPage = Promise.withResolvers<void>()
  await using events = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/channel/delivery") {
        readPage.resolve()
        return Response.json({ status: "page", parts: [] })
      }
      return new Response("data: {}\n\n", { headers: { "content-type": "text/event-stream" } })
    },
  })
  const reserve = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
  const port = reserve.port!
  await reserve.stop(true)
  const token = crypto.randomUUID()
  const secret = crypto.randomUUID()
  const config = { channel: { line: { enabled: true, token, secret, webhookHost: "127.0.0.1", webhookPort: String(port) } } }
  const previous = tryServerUrl()
  setServerUrl(events.url)
  try {
    const siblingConfig = { channel: { line: { ...config.channel.line, webhookPort: "0" } } }
    const syncSibling = (input: Record<string, unknown>) =>
      Instance.provide({ directory: sibling.path, fn: () => ChannelSupervisor.sync(input) })
    const running = { status: "running", channels: ["line"], running: true }
    const before = await syncSibling(siblingConfig)
    expect(before).toMatchObject(running)
    await withTimeout(readPage.promise, 10_000, "channel delivery page")
    await Instance.provide({ directory: project.path, fn: async () => {
      const pending = { status: "error", channels: [], running: false, detail: expect.stringContaining("cleanup pending") }
      expect(await ChannelSupervisor.sync(config)).toMatchObject(running)
      const restart = () => ChannelRoutes().request("/runtime/restart", { method: "POST" })
      {
        using stop = spyOn(LineAdapter.prototype, "stop").mockRejectedValueOnce(new Error("stop " + token))
        const response = await restart()
        expect(response.status).toBe(409)
        expect(await response.json()).toMatchObject({
          name: "ProjectConfigCommittedReconcileError",
          data: {
            committed: true,
            failures: ["ChannelRuntimeStartError: Channel runtime failed: Channel runtime failed to release resource owners; Error: stop [redacted]"],
          },
        })
        expect(await ChannelSupervisor.status()).toMatchObject(pending)
      }
      const startup = new Error("start " + secret)
      const rollback = new Error("rollback " + token)
      const attempt = async () => {
        try {
          await ChannelSupervisor.restart()
        } catch (error) {
          if (error instanceof ChannelSupervisor.RuntimeStartError) return error
          throw error
        }
        throw new Error("Expected a typed reconciliation error")
      }
      {
        using start = spyOn(ChannelRuntime.prototype, "start").mockRejectedValueOnce(startup)
        const original = ChannelRuntime.prototype.stop
        using stop = spyOn(ChannelRuntime.prototype, "stop")
          .mockImplementationOnce(original)
          .mockRejectedValueOnce(rollback)
        const failure = await attempt()
        expect(failure.data).toMatchObject({
          channels: ["line"],
          detail: "Channel runtime failed: Channel runtime startup and rollback failed for line; Error: start [redacted]; Error: rollback [redacted]",
        })
        expect(failure.cause).toBeInstanceOf(AggregateError)
        const causes = (failure.cause as AggregateError).errors
        expect(causes[0]).toBe(startup)
        expect(causes[1]).toBe(rollback)
        expect(await ChannelSupervisor.status()).toMatchObject(pending)
      }
      {
        const retry = new Error("retry " + secret)
        const steps: string[] = []
        using stop = spyOn(ChannelRuntime.prototype, "stop").mockImplementation(async () => {
          steps.push("start")
          await Bun.sleep(5)
          steps.push("failed")
          throw retry
        })
        const failures = await Promise.all([attempt(), attempt()])
        expect(steps).toEqual(["start", "failed", "start", "failed"])
        for (const error of failures) {
          expect((error.cause as AggregateError).errors[0]).toBe(retry)
          expect(error.data).toMatchObject({
            channels: ["line"],
            detail: "Channel runtime failed: Channel runtime cleanup retry failed for 1 owner(s); Error: retry [redacted]",
          })
        }
        expect(await ChannelSupervisor.status()).toMatchObject(pending)
      }
      expect(await ChannelSupervisor.restart()).toMatchObject(running)
      expect(await (await fetch(`http://127.0.0.1:${port}/line`)).text()).toBe("ok")
      expect(await ChannelSupervisor.sync({})).toMatchObject({ status: "disabled", running: false, channels: [] })
    } })
    expect(await syncSibling({ ...siblingConfig, unrelated: { revised: true } })).toEqual(before)
    expect(await syncSibling({})).toMatchObject({ status: "disabled", channels: [], running: false })
  } finally {
    setServerUrl(previous)
  }
})

test("F-32 the relay accepts a paused first inventory and fences delayed reads across reconnect and resume", async () => {
  await using directory = await memoryDirectory()
  await Global.provideRoot(directory.path, exerciseRelayInventory)
})

async function exerciseRelayInventory() {
  const frames: Array<{ type: string; paused: boolean; ids: number[] }> = []
  const stopped = Promise.withResolvers<void>()
  let replace: (() => void) | undefined
  let relay: BrowserExtensionRelay
  await using server = Bun.serve<RelaySocketOwner>({
    hostname: "127.0.0.1", port: 0,
    fetch: (request, listener) => relay.upgrade(request, listener),
    websocket: {
      open(ws) {
        replace = () => ws.close(4002, "Replaced")
        ws.data.open(ws)
      },
      close(ws) { ws.data.close() },
      message(ws, data) {
        const message = JSON.parse(String(data))
        if (message.tabs) frames.push({
          type: message.type, paused: message.paused, ids: message.tabs.map((tab: { id: number }) => tab.id),
        })
        ws.data.message(data)
      },
    },
  })
  relay = new BrowserExtensionRelay(server.port!)
  try {
    const pairing = await relay.bundle.exclusive(() => relay.bundle.pair(false, true))
    const script = new Script(await Bun.file(path.join(relay.bundle.installDir, "background.js")).text())
    const tab = { id: 42, windowId: 1, url: "https://example.org/", title: "Current", active: true }
    let nextRead: (() => Promise<typeof tab[]>) | undefined
    function holdRead() {
      const started = Promise.withResolvers<void>()
      const result = Promise.withResolvers<typeof tab[]>()
      nextRead = () => {
        nextRead = undefined
        started.resolve()
        return result.promise
      }
      return { started: started.promise, finish: () => result.resolve([{ ...tab, id: 7 }]) }
    }
    const opening = holdRead()
    const event = { addListener() {} }
    let paused = false
    type Control = { type: "pause"; paused: boolean } | { type: "reconnect" }
    const sender = { id: "wave", url: "chrome-extension://wave/popup.html" }
    type Status = { paused: boolean; connected: boolean }
    let receive!: (message: Control | { type: "status" }, from: typeof sender, reply: (status: Status) => void) => void
    const control = (message: Control | { type: "status" }) => new Promise<Status>(resolve => receive(message, sender, resolve))
    // Only the extension host APIs are supplied here. The packaged worker
    // exchanges real WebSocket frames with the production relay.
    script.runInNewContext({
      navigator: { userAgent: "Chrome/130" }, WebSocket, URL, setInterval, clearInterval, setTimeout, clearTimeout,
      chrome: {
        storage: {
          local: { get: async () => ({ paused, relay: pairing }), set: async (value: { paused: boolean }) => { paused = value.paused } },
          session: { get: async () => ({}), remove: async () => {}, set: async () => stopped.resolve() },
        },
        action: { setBadgeBackgroundColor() {}, setBadgeText() {} },
        downloads: { onCreated: event },
        debugger: { onDetach: event, onEvent: event },
        alarms: { create() {}, onAlarm: event },
        runtime: {
          id: sender.id, getURL: (name: string) => "chrome-extension://wave/" + name,
          getManifest: () => ({ version: "1.0.0" }), onInstalled: event, onStartup: event,
          onMessage: { addListener(listener: typeof receive) { receive = listener } },
        },
        tabs: {
          query: async () => nextRead ? nextRead() : [tab],
          onCreated: event, onActivated: event, onRemoved: event, onUpdated: event,
        },
        windows: { getLastFocused: async () => ({ id: 1 }), onFocusChanged: event },
      },
    })
    await withTimeout(opening.started, 5000, "initial inventory")
    await control({ type: "pause", paused: true })
    opening.finish()
    await until("paused handshake", async () => (await control({ type: "status" })).connected)
    expect(frames[0]).toEqual({ type: "hello", paused: true, ids: [] })
    expect(relay.status()).toMatchObject({ connected: true, paused: true, tabs: [], tabCount: 0 })

    const stale = holdRead()
    const resume = control({ type: "pause", paused: false })
    await withTimeout(stale.started, 5000, "old socket enumeration")
    await control({ type: "reconnect" })
    await until("new socket inventory", async () => (await control({ type: "status" })).connected && relay.status().tabCount === 1)
    stale.finish()
    await resume
    expect(frames.filter(frame => frame.type === "hello")).toEqual([
      { type: "hello", paused: true, ids: [] }, { type: "hello", paused: false, ids: [42] },
    ])
    for (const value of [true, false, true]) {
      await control({ type: "pause", paused: value })
      await until("committed pause transition", () => relay.status().paused === value)
      expect(frames.at(-1)).toEqual({ type: "tabs_changed", paused: value, ids: value ? [] : [42] })
      expect(relay.status().tabs.map(item => item.id)).toEqual(value ? [] : [42])
    }
  } finally {
    try {
      replace?.()
      if (replace) await withTimeout(stopped.promise, 5000, "worker disconnection")
    } finally {
      relay.dispose()
    }
  }
}
