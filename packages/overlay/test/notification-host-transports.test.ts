import { describe, expect, test } from "bun:test"
import { createTauriTransport } from "../src/services/tauri-transport"

type Permission = "default" | "denied" | "granted" | "unsupported"

function installNotificationHost(
  permission: Permission,
  invokeResult: (command: string) => Promise<unknown> = async () => true,
  writeClipboard: (text: string) => Promise<void> = async () => {},
) {
  const delivered: unknown[] = []
  const invocations: unknown[] = []
  const state = { permission }
  const browser = createTauriTransport("browser", { browser: {
    writeClipboard,
    notificationPermission: () => state.permission,
    requestNotificationPermission: async () => state.permission,
    deliverNotification: ({ title, body, tag }) => { delivered.push({ title, options: { body, tag } }) },
  } })
  const tauri = createTauriTransport("tauri", { native: {
    async invoke(command, args) {
      invocations.push({ command, args })
      return invokeResult(command)
    },
  } })
  return { state, delivered, invocations, browser, tauri }
}

describe("notification host transports", () => {
  test("browser clipboard writes the exact diagnostic text through the browser host", async () => {
    const writes: string[] = []
    const { browser: transport } = installNotificationHost("granted", undefined, async (text) => {
      writes.push(text)
    })

    await transport.native({ kind: "clipboard.writeText", text: "bridge diagnostic" })
    expect(writes).toEqual(["bridge diagnostic"])
  })

  test("Tauri clipboard maps exact text to the registered native command and propagates native failure", async () => {
    let rejectClipboard = false
    const { invocations, tauri: transport } = installNotificationHost("granted", async (command) => {
      if (command === "overlay_clipboard_write_text" && rejectClipboard) {
        throw new Error("native clipboard unavailable")
      }
      return null
    })

    expect(await transport.native({ kind: "clipboard.writeText", text: "bridge diagnostic" })).toBeUndefined()
    rejectClipboard = true
    await expect(transport.native({ kind: "clipboard.writeText", text: "second diagnostic" })).rejects.toThrow(
      "native clipboard unavailable",
    )
    expect(invocations).toEqual([
      { command: "overlay_clipboard_write_text", args: { text: "bridge diagnostic" } },
      { command: "overlay_clipboard_write_text", args: { text: "second diagnostic" } },
    ])
  })

  test("browser returns delivery acknowledgements for the current permission state", async () => {
    const { state, delivered, browser: transport } = installNotificationHost("granted")

    expect(await transport.native({ kind: "notification.permission" })).toBe("granted")
    expect(
      await transport.native({
        kind: "notification.send",
        title: "Mailbox notice",
        body: "Browser delivery",
        tag: "mailbox-browser",
      }),
    ).toBe(true)
    expect(delivered).toEqual([
      { title: "Mailbox notice", options: { body: "Browser delivery", tag: "mailbox-browser" } },
    ])

    state.permission = "denied"
    expect(await transport.native({ kind: "notification.send", title: "Lost permission", tag: "mailbox-denied" })).toBe(
      false,
    )
  })

  test("browser reports unsupported permission when the Notification Web API is unavailable", async () => {
    const { browser } = installNotificationHost("unsupported")

    expect(await browser.native({ kind: "notification.permission" })).toBe("unsupported")
    expect(await browser.native({ kind: "notification.requestPermission" })).toBe("unsupported")
    expect(await browser.native({ kind: "notification.send", title: "Unsupported" })).toBe(false)
  })

  test("Tauri routes notification permission and delivery through native Rust commands independently of window.Notification", async () => {
    let nativePermission: Permission = "denied"
    const { invocations, tauri: transport } = installNotificationHost("denied", async (command) => {
      if (command === "overlay_notification_permission") return nativePermission
      if (command === "overlay_notification_request_permission") return nativePermission
      if (command === "overlay_notification_send") return true
      throw new Error(`unexpected command: ${command}`)
    })

    await expect(transport.native({ kind: "notification.send", title: "Tagged", tag: "mailbox-tauri" }))
      .rejects.toThrow(new TypeError("This host does not support notification replacement tags"))
    expect(await transport.native({ kind: "notification.permission" })).toBe("denied")
    expect(await transport.native({ kind: "notification.send", title: "Denied" })).toBe(false)

    nativePermission = "granted"
    expect(await transport.native({ kind: "notification.permission" })).toBe("granted")
    expect(
      await transport.native({
        kind: "notification.send",
        title: "Mailbox attention",
        body: "Tauri delivery",
      }),
    ).toBe(true)
    expect(invocations).toEqual([
      { command: "overlay_notification_permission", args: undefined },
      { command: "overlay_notification_permission", args: undefined },
      { command: "overlay_notification_permission", args: undefined },
      { command: "overlay_notification_permission", args: undefined },
      {
        command: "overlay_notification_send",
        args: { title: "Mailbox attention", body: "Tauri delivery" },
      },
    ])
  })

  test("Tauri propagates a rejected native toast instead of recording false delivery", async () => {
    const { invocations, tauri: transport } = installNotificationHost("denied", async (command) => {
      if (command === "overlay_notification_permission") return "granted"
      throw new Error("Windows toast submission failed")
    })

    await expect(
      transport.native({
        kind: "notification.send",
        title: "Mailbox attention",
        body: "Native failure",
      }),
    ).rejects.toThrow("Windows toast submission failed")
    expect(invocations).toEqual([
      { command: "overlay_notification_permission", args: undefined },
      {
        command: "overlay_notification_send",
        args: { title: "Mailbox attention", body: "Native failure" },
      },
    ])
  })

  test("both browser and Tauri permission requests preserve the host result", async () => {
    let nativeRequestResult: Permission = "granted"
    const { invocations, tauri, browser } = installNotificationHost("default", async (command) => {
      if (command === "overlay_notification_request_permission") return nativeRequestResult
      throw new Error(`unexpected command: ${command}`)
    })

    expect(await browser.native({ kind: "notification.requestPermission" })).toBe("default")
    expect(await tauri.native({ kind: "notification.requestPermission" })).toBe("granted")
    nativeRequestResult = "denied"
    expect(await tauri.native({ kind: "notification.requestPermission" })).toBe("denied")
    expect(invocations).toEqual([
      { command: "overlay_notification_request_permission", args: undefined },
      { command: "overlay_notification_request_permission", args: undefined },
    ])
  })
})
