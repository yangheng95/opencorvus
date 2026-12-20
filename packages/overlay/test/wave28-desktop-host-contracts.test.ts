import { test, expect } from "bun:test"
import {
  registerNativeSurfaceOcclusionHooks,
  occludeNativeSurfaces,
  revealNativeSurfaces,
  retryNativeSurfaceRestoration,
} from "../src/services/native-surface-occlusion"
import { MailboxNotificationProjector } from "../src/services/desktop-notifications"
import type { MailboxItem } from "../src/services/mailbox"

test("overlapping occlusion owners serialize restoration retries and subsequent admission", async () => {
  const calls: string[] = []
  let attempts = 0
  const unregister = registerNativeSurfaceOcclusionHooks({
    async hide() {
      calls.push("hidden")
    },
    async restore() {
      calls.push("restore")
      if (++attempts === 1) throw new Error("temporary restore failure")
    },
  })
  try {
    await occludeNativeSurfaces("config")
    await occludeNativeSurfaces("dialog")
    await revealNativeSurfaces("config")
    await expect(revealNativeSurfaces("dialog")).rejects.toThrow("temporary restore failure")
    await Promise.all([retryNativeSurfaceRestoration(), retryNativeSurfaceRestoration(), occludeNativeSurfaces("next")])
    await revealNativeSurfaces("next")
    expect(calls).toEqual(["hidden", "restore", "restore", "hidden", "restore"])
  } finally {
    unregister()
  }
})

test("notification watermark advances across same-time ties only after delivery", async () => {
  const delivered: string[] = []
  let deferred = true
  const projector = new MailboxNotificationProjector({
    canSendNotification: async () => true,
    sendNotification: async (item) => {
      if (item.id === "b" && deferred) {
        deferred = false
        return "deferred"
      }
      delivered.push(item.id)
      return "delivered"
    },
  })
  const row = (id: string, createdAt: number) => ({ id, createdAt }) as MailboxItem
  const active = () => true
  await projector.project([row("a", 1)], active)
  const delta = [row("z", 2), row("c", 1), row("b", 1), row("a", 1)]
  await projector.project(delta, active)
  await Promise.all([projector.project(delta, active), projector.project(delta, active)])
  expect(delivered).toEqual(["b", "c", "z"])
  expect(projector.needsPage({ id: "next", createdAt: 3 })).toBe(true)
})
