import { expect, test } from "bun:test"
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
  const savedWindow = (globalThis as any).window
  ;(globalThis as any).window = { __TAURI__: { event: { listen: async () => () => undefined } } }
  const calls: string[] = []
  let failNextCheck = false
  let finishDownload!: () => void
  const downloaded = new Promise<void>((resolve) => (finishDownload = resolve))
  __setHostTransportForTest({
    kind: "tauri",
    capabilities: { nativeCommands: { "desktopUpdate.check": true } },
    native: async (command: { kind: string }) => {
      calls.push(command.kind)
      if (command.kind === "desktopUpdate.check") {
        if (failNextCheck) throw { code: "DESKTOP_UPDATE_CHECK_FAILED", message: "Channel unreachable" }
        return {
          currentVersion: "0.1.12",
          available: true,
          version: "0.1.13",
          downloadedBytes: calls.length > 1 ? 256 : undefined,
        }
      }
      finishDownload()
      return { currentVersion: "0.1.12", available: true, version: "0.1.13", downloadedBytes: 256 }
    },
  } as any)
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
    ;(globalThis as any).window = savedWindow
  }
})
