import { afterEach, describe, expect, test } from "bun:test"
import { createTauriTransport } from "../src/services/tauri-transport"

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
const originalNotification = Object.getOwnPropertyDescriptor(globalThis, "Notification")
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator")

type Permission = "default" | "denied" | "granted"

function installNotificationHost(
  permission: Permission,
  invokeResult: (command: string, args?: Record<string, unknown>) => Promise<unknown> = async () => true,
  clipboardWrite: (text: string) => Promise<void> = async () => {},
) {
  const delivered: Array<{ title: string; options?: NotificationOptions; instance: HostNotification }> = []
  const invocations: Array<{ command: string; args?: Record<string, unknown> }> = []
  let focusCalls = 0
  let closeCalls = 0
  class HostNotification {
    static permission: Permission = permission
    static async requestPermission(): Promise<Permission> {
      return HostNotification.permission
    }

    onclick: ((event: Event) => unknown) | null = null

    constructor(title: string, options?: NotificationOptions) {
      delivered.push({ title, options, instance: this })
    }

    close(): void {
      closeCalls += 1
    }
  }

  Object.defineProperty(globalThis, "Notification", { configurable: true, value: HostNotification })
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { clipboard: { writeText: clipboardWrite } },
  })
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      Notification: HostNotification,
      focus: () => {
        focusCalls += 1
      },
      __TAURI__: {
        core: {
          async invoke(command: string, args?: Record<string, unknown>) {
            invocations.push({ command, args })
            return invokeResult(command, args)
          },
        },
      },
    },
  })
  return {
    HostNotification,
    delivered,
    invocations,
    counts: () => ({ focusCalls, closeCalls }),
  }
}

function restoreGlobal(
  name: "window" | "Notification" | "navigator",
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor) Object.defineProperty(globalThis, name, descriptor)
  else Reflect.deleteProperty(globalThis, name)
}

afterEach(() => {
  restoreGlobal("window", originalWindow)
  restoreGlobal("Notification", originalNotification)
  restoreGlobal("navigator", originalNavigator)
})

describe("notification host transports", () => {
  test("browser clipboard writes the exact diagnostic text through the browser host", async () => {
    const writes: string[] = []
    installNotificationHost("granted", undefined, async (text) => {
      writes.push(text)
    })
    const transport = createTauriTransport("browser")

    await transport.native({ kind: "clipboard.writeText", text: "bridge diagnostic" })
    expect(writes).toEqual(["bridge diagnostic"])
  })

  test("Tauri clipboard maps exact text to the registered native command and propagates native failure", async () => {
    let rejectClipboard = false
    const { invocations } = installNotificationHost("granted", async (command) => {
      if (command === "overlay_clipboard_write_text" && rejectClipboard) {
        throw new Error("native clipboard unavailable")
      }
      return null
    })
    const transport = createTauriTransport("tauri")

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

  test("browser returns delivery acknowledgements for the current permission state and focuses window on click", async () => {
    const { HostNotification, delivered, counts } = installNotificationHost("granted")
    const transport = createTauriTransport("browser")

    expect(await transport.native({ kind: "notification.permission" })).toBe("granted")
    expect(
      await transport.native({
        kind: "notification.send",
        title: "Mailbox notice",
        body: "Browser delivery",
        tag: "mailbox-browser",
      }),
    ).toBe(true)
    expect(delivered.map(({ title, options }) => ({ title, options }))).toEqual([
      { title: "Mailbox notice", options: { body: "Browser delivery", tag: "mailbox-browser" } },
    ])
    expect(typeof delivered[0]?.instance.onclick).toBe("function")
    delivered[0]?.instance.onclick?.({} as Event)
    expect(counts()).toEqual({ focusCalls: 1, closeCalls: 1 })

    HostNotification.permission = "denied"
    expect(await transport.native({ kind: "notification.send", title: "Lost permission", tag: "mailbox-denied" })).toBe(
      false,
    )
  })

  test("browser reports unsupported permission when the Notification Web API is unavailable", async () => {
    installNotificationHost("default")
    Reflect.deleteProperty(globalThis, "Notification")
    Reflect.deleteProperty(globalThis.window as unknown as Record<string, unknown>, "Notification")
    const browser = createTauriTransport("browser")

    expect(await browser.native({ kind: "notification.permission" })).toBe("unsupported")
    expect(await browser.native({ kind: "notification.requestPermission" })).toBe("unsupported")
    expect(await browser.native({ kind: "notification.send", title: "Unsupported" })).toBe(false)
  })

  test("Tauri routes notification permission and delivery through native Rust commands independently of window.Notification", async () => {
    let nativePermission: Permission = "denied"
    const { invocations } = installNotificationHost("denied", async (command) => {
      if (command === "overlay_notification_permission") return nativePermission
      if (command === "overlay_notification_request_permission") return nativePermission
      if (command === "overlay_notification_send") return true
      throw new Error(`unexpected command: ${command}`)
    })
    const transport = createTauriTransport("tauri")

    await expect(transport.native({ kind: "notification.send", title: "Tagged", tag: "mailbox-tauri" }))
      .rejects.toThrow(new TypeError("This host does not support notification replacement tags"))
    expect(await transport.native({ kind: "notification.permission" })).toBe("denied")
    expect(await transport.native({ kind: "notification.send", title: "Denied" })).toBe(false)

    // Simulate Windows tauri-plugin-notification init-iife.js poisoning window.Notification.permission = "denied"
    // and macOS/Linux WebViews where window.Notification is absent: native Rust authority remains decisive.
    nativePermission = "granted"
    expect(await transport.native({ kind: "notification.permission" })).toBe("granted")
    Reflect.deleteProperty(globalThis.window as unknown as Record<string, unknown>, "Notification")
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
    const { invocations } = installNotificationHost("denied", async (command) => {
      if (command === "overlay_notification_permission") return "granted"
      throw new Error("Windows toast submission failed")
    })
    const transport = createTauriTransport("tauri")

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
    const { invocations } = installNotificationHost("default", async (command) => {
      if (command === "overlay_notification_request_permission") return nativeRequestResult
      throw new Error(`unexpected command: ${command}`)
    })
    const browser = createTauriTransport("browser")
    const tauri = createTauriTransport("tauri")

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
