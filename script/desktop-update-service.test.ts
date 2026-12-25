import { expect, test } from "bun:test"
import {
  decodeNativeResult,
  NATIVE_COMMAND_KINDS,
  type NativeCommand,
} from "../packages/transport-protocol/src/native-commands"
import { __setHostTransportForTest } from "../packages/overlay/src/services/host-transport-runtime"
import {
  checkDesktopUpdate,
  desktopUpdateCheck,
  desktopUpdateDownloading,
  desktopUpdateError,
  desktopUpdateInfo,
  startDesktopUpdateMonitor,
  stopDesktopUpdateMonitor,
} from "../packages/overlay/src/services/desktop-update"

test("startup downloads an update and a successful retry confirms the prepared version and size after a failed check", async () => {
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { __TAURI__: { event: { listen: async () => () => undefined } } },
  })
  const calls: string[] = []
  let failNextCheck = false
  let finishDownload!: () => void
  const downloaded = new Promise<void>((resolve) => (finishDownload = resolve))
  type HostTransport = NonNullable<Parameters<typeof __setHostTransportForTest>[0]>
  const host: HostTransport = {
    kind: "tauri",
    capabilities: {
      nativeCommands: Object.fromEntries(
        NATIVE_COMMAND_KINDS.map((kind) => [kind, kind === "desktopUpdate.check" || kind === "desktopUpdate.download"]),
      ) as HostTransport["capabilities"]["nativeCommands"],
      ui: {
        overlayZoomHotkeys: false,
        manualWorkspacePathEntry: false,
        externalUrlNeedsUserGesture: false,
        desktopNotificationsRequirePermission: false,
        projectEditors: [],
        notificationReplacementTag: false,
      },
    },
    request: async () => {
      throw new Error("Unexpected request")
    },
    openStream: () => {
      throw new Error("Unexpected stream")
    },
    native: async <C extends NativeCommand>(command: C) => {
      calls.push(command.kind)
      if (command.kind === "desktopUpdate.check") {
        if (failNextCheck) throw { code: "DESKTOP_UPDATE_CHECK_FAILED", message: "Channel unreachable" }
      } else if (command.kind === "desktopUpdate.download") {
        finishDownload()
      } else {
        throw new Error("Unexpected native command " + command.kind)
      }
      return decodeNativeResult<C["kind"]>(command.kind, {
        currentVersion: "0.1.12",
        available: true,
        version: "0.1.13",
        downloadedBytes: calls.length > 1 ? 256 : undefined,
      })
    },
  }
  __setHostTransportForTest(host)
  try {
    startDesktopUpdateMonitor()
    await downloaded
    for (let attempt = 0; desktopUpdateDownloading() && attempt < 20; attempt++) await Bun.sleep(1)
    expect(desktopUpdateDownloading()).toBe(false)
    await checkDesktopUpdate()
    expect({ calls, info: desktopUpdateInfo() }).toEqual({
      calls: ["desktopUpdate.check", "desktopUpdate.download", "desktopUpdate.check"],
      info: {
        currentVersion: "0.1.12",
        available: true,
        version: "0.1.13",
        notes: undefined,
        publicationDate: undefined,
        downloadedBytes: 256,
      },
    })
    failNextCheck = true
    await checkDesktopUpdate({ background: true })
    expect(desktopUpdateCheck()).toEqual({
      status: "failed",
      checkedAt: expect.any(Number),
      error: { code: "DESKTOP_UPDATE_CHECK_FAILED", message: "Channel unreachable" },
    })
    expect(desktopUpdateError()).toBe("DESKTOP_UPDATE_CHECK_FAILED: Channel unreachable")
    failNextCheck = false
    await checkDesktopUpdate({ background: true, download: true })
    expect(desktopUpdateCheck()).toMatchObject({
      status: "available",
      checkedAt: expect.any(Number),
      info: { currentVersion: "0.1.12", version: "0.1.13", available: true, downloadedBytes: 256 },
    })
    expect(calls.slice(3)).toEqual(["desktopUpdate.check", "desktopUpdate.check"])
  } finally {
    stopDesktopUpdateMonitor()
    __setHostTransportForTest(undefined)
    if (savedWindow) Object.defineProperty(globalThis, "window", savedWindow)
    else Reflect.deleteProperty(globalThis, "window")
  }
})
