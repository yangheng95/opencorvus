import { describe, expect, test } from "bun:test"
import {
  HOST_CAPABILITIES,
  type HostCapabilities,
  type HostKind,
  NATIVE_COMMAND_KINDS,
  type NativeCommandKind,
} from "../src/services/host-transport"

function supported(capabilities: HostCapabilities): NativeCommandKind[] {
  return NATIVE_COMMAND_KINDS.filter((kind) => capabilities.nativeCommands[kind])
}

describe("HostTransport capability contract", () => {
  test("every host declares the same exhaustive NativeCommand key set", () => {
    for (const kind of ["tauri", "browser"] satisfies HostKind[]) {
      expect(Object.keys(HOST_CAPABILITIES[kind].nativeCommands).sort()).toEqual([...NATIVE_COMMAND_KINDS].sort())
    }
  })

  test("capability matrix matches implemented native command surfaces", () => {
    const previous = globalThis.__OPENCORVUS_DEVTOOLS__
    try {
      for (const compiled of [true, false]) {
        globalThis.__OPENCORVUS_DEVTOOLS__ = compiled
        expect(supported(HOST_CAPABILITIES.tauri)).toEqual(
          NATIVE_COMMAND_KINDS.filter((kind) => compiled || kind !== "devtools.toggle"),
        )
      }
    } finally {
      globalThis.__OPENCORVUS_DEVTOOLS__ = previous
    }
    expect(HOST_CAPABILITIES.tauri.ui.notificationReplacementTag).toBe(false)
    expect(HOST_CAPABILITIES.browser.ui.notificationReplacementTag).toBe(true)
    // open-url is implemented on the browser branch of tauri-transport.
    expect(supported(HOST_CAPABILITIES.browser)).toEqual([
      "open-url",
      "clipboard.writeText",
      "settings.load",
      "settings.save",
      "notification.permission",
      "notification.requestPermission",
      "notification.send",
    ])
    expect(HOST_CAPABILITIES.tauri.ui.desktopNotificationsRequirePermission).toBe(true)
    expect(HOST_CAPABILITIES.browser.ui.desktopNotificationsRequirePermission).toBe(true)
    // Whether a click has to be in progress to open an external URL. The
    // browser grants `window.open` only during transient activation.
    expect(HOST_CAPABILITIES.tauri.ui.externalUrlNeedsUserGesture).toBe(false)
    expect(HOST_CAPABILITIES.browser.ui.externalUrlNeedsUserGesture).toBe(true)
  })
})
