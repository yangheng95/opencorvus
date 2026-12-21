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
              signal: {
                enabled: true,
                service: peer.url.origin,
                account: "+15550001111",
              },
            },
          })

          await firstSync
          expect({
            running,
            matrix: await ChannelSupervisor.channelStatus("matrix"),
            signal: await ChannelSupervisor.channelStatus("signal"),
            handlesMatrix: await ChannelSupervisor.handles("matrix"),
            handlesSignal: await ChannelSupervisor.handles("signal"),
          }).toEqual({
            running: {
              status: "running",
              detail: "Managed runtime active for matrix.",
              channels: ["matrix"],
              logs: ["Registered: matrix", "Registered: signal", "Channel runtime active: matrix"],
              running: true,
            },
            matrix: {
              runtime_status: "running",
              runtime_detail: "Managed runtime active for matrix.",
            },
            signal: {
              runtime_status: "error",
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
