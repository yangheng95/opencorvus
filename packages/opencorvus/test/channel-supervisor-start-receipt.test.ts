import { describe, expect, test } from "bun:test"
import { ChannelSupervisor } from "../src/channel/supervisor"
import { Instance } from "../src/project/instance"
import { setServerUrl } from "../src/server/runtime-url"
import { startChannelPeer } from "./fixture/channel-peer"
import { memoryDirectory } from "./fixture/memory"

describe("ChannelSupervisor physical runtime receipt", () => {
  test("publishes only channels admitted by the runtime start receipt", async () => {
    await using project = await memoryDirectory()
    const { peer, firstSync } = startChannelPeer()
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          setServerUrl(peer.url)
          const running = await ChannelSupervisor.sync({
            channel: {
              matrix: {
                enabled: true,
                homeserver: peer.url.origin,
                token: crypto.randomUUID(),
              },
              wecom: { enabled: true, agentId: "0" },
              signal: {
                enabled: true,
                service: peer.url.origin,
                account: "+15550001111",
              },
            },
          })

          await firstSync
          expect(await ChannelSupervisor.channelStatus("wecom")).toEqual({
            runtime_status: "error",
            runtime_reason: "error",
            runtime_detail: "WeCom agentId must be a positive integer",
          })
          expect({
            running,
            matrix: await ChannelSupervisor.channelStatus("matrix"),
            signal: await ChannelSupervisor.channelStatus("signal"),
            handlesMatrix: await ChannelSupervisor.handles("matrix"),
            handlesSignal: await ChannelSupervisor.handles("signal"),
          }).toEqual({
            running: {
              status: "running",
              detail:
                "Managed runtime active for matrix. Failed: wecom (WeCom agentId must be a positive integer); signal (Channel polling failed: 503).",
              channels: ["matrix"],
              logs: ["Registered: matrix", "Registered: signal", "Channel runtime active: matrix"],
              running: true,
            },
            matrix: {
              runtime_status: "running",
              runtime_reason: "running",
              runtime_detail: "Managed runtime active for matrix.",
            },
            signal: {
              runtime_status: "error",
              runtime_reason: "error",
              runtime_detail: "Channel polling failed: 503",
            },
            handlesMatrix: true,
            handlesSignal: false,
          })

          expect(await ChannelSupervisor.sync({})).toMatchObject({
            status: "disabled",
            channels: [],
            running: false,
          })
        },
      })
    } finally {
      try {
        await Instance.disposeAll()
      } finally {
        await peer.stop(true)
      }
    }
  })
})

test("cli-minimal exposes the configuration catalog and disables every managed activation", async () => {
  await using project = await memoryDirectory()
  const previous = process.env.OPENCORVUS_RUNTIME_PROFILE
  process.env.OPENCORVUS_RUNTIME_PROFILE = "cli-minimal"
  try {
    await Instance.provide({ directory: project.path, fn: async () => {
      const { ChannelRegistry } = await import("@/channel/registry")
      const config = { channel: { matrix: { enabled: true, homeserver: "http://localhost", token: crypto.randomUUID() } } }
      const disabled = { status: "disabled", running: false, channels: [], detail: expect.stringContaining("cli-minimal") }
      expect(await ChannelSupervisor.initialize(config)).toMatchObject(disabled)
      expect(await ChannelSupervisor.sync(config)).toMatchObject(disabled)
      expect(await ChannelSupervisor.restart()).toMatchObject(disabled)
      const { ChannelRoutes } = await import("@/server/routes/channel")
      const response = await ChannelRoutes().request("/runtime/restart", { method: "POST" })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject(disabled)
      expect((await ChannelRegistry.list()).find(row => row.id === "matrix")).toMatchObject({
        id: "matrix", runtime_status: "disabled", runtime_detail: disabled.detail,
      })
    } })
  } finally {
    if (previous === undefined) delete process.env.OPENCORVUS_RUNTIME_PROFILE
    else process.env.OPENCORVUS_RUNTIME_PROFILE = previous
    await Instance.disposeAll()
  }
})
