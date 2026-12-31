import { expect, test } from "bun:test"
import { decodeNativeResult, type NativeCommand } from "../packages/transport-protocol/src/native-commands"
import { HOST_CAPABILITIES } from "../packages/overlay/src/services/host-transport"
import { __setHostTransportForTest } from "../packages/overlay/src/services/host-transport-runtime"
import {
  checkDesktopUpdate,
  desktopUpdateCheck,
  downloadDesktopUpdate,
  desktopUpdateError,
  desktopUpdateInfo,
  startDesktopUpdateMonitor,
  stopDesktopUpdateMonitor,
} from "../packages/overlay/src/services/desktop-update"

test("startup and manual checks announce a release, then a user download prepares the selected version", async () => {
  const commands: NativeCommand[] = []
  let failNextCheck = false
  let downloadedBytes: number | undefined
  type HostTransport = NonNullable<Parameters<typeof __setHostTransportForTest>[0]>
  const host: HostTransport = {
    kind: "tauri",
    capabilities: HOST_CAPABILITIES.tauri,
    request: async () => {
      throw new Error("Unexpected request")
    },
    openStream: () => {
      throw new Error("Unexpected stream")
    },
    listen: async () => () => undefined,
    native: async <C extends NativeCommand>(command: C) => {
      commands.push(command)
      if (command.kind === "desktopUpdate.check") {
        if (failNextCheck) throw { code: "DESKTOP_UPDATE_CHECK_FAILED", message: "Channel unreachable" }
      } else if (command.kind === "desktopUpdate.download") {
        downloadedBytes = 256
      } else {
        throw new Error("Unexpected native command " + command.kind)
      }
      return decodeNativeResult<C["kind"]>(command.kind, {
        currentVersion: "0.1.12",
        available: true,
        version: "0.1.13",
        downloadedBytes,
      })
    },
  }
  __setHostTransportForTest(host)
  try {
    startDesktopUpdateMonitor()
    await Bun.sleep(0)
    const check = { kind: "desktopUpdate.check" }
    const available = { currentVersion: "0.1.12", version: "0.1.13", available: true }
    expect(desktopUpdateCheck()).toMatchObject({ status: "available", checkedAt: expect.any(Number), info: available })
    expect(commands).toEqual([check])
    await checkDesktopUpdate()
    expect(commands).toEqual([check, check])
    expect(desktopUpdateInfo()).toMatchObject(available)

    await Promise.all([downloadDesktopUpdate(), downloadDesktopUpdate()])
    const download = { kind: "desktopUpdate.download", expectedVersion: available.version }
    expect(commands).toEqual([check, check, download])
    expect(desktopUpdateInfo()).toMatchObject({ ...available, downloadedBytes: 256 })

    failNextCheck = true
    await checkDesktopUpdate()
    expect(desktopUpdateCheck()).toEqual({
      status: "failed",
      checkedAt: expect.any(Number),
      error: { code: "DESKTOP_UPDATE_CHECK_FAILED", message: "Channel unreachable" },
    })
    expect(desktopUpdateError()).toBe("DESKTOP_UPDATE_CHECK_FAILED: Channel unreachable")
    failNextCheck = false
    await checkDesktopUpdate()
    expect(desktopUpdateCheck()).toMatchObject({
      status: "available",
      checkedAt: expect.any(Number),
      info: { currentVersion: "0.1.12", version: "0.1.13", available: true, downloadedBytes: 256 },
    })
    expect(commands).toEqual([check, check, download, check, check])
  } finally {
    stopDesktopUpdateMonitor()
    __setHostTransportForTest(undefined)
  }
})
