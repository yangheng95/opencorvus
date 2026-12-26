import { expect, test } from "bun:test"
import { createPreviewGeometry } from "../src/services/browser-preview-geometry"

test.each(["A", "C"])("native geometry settles the mounted lease at A → B → %s", async (end) => {
  const geometry = createPreviewGeometry()
  const started = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  let desired = "lease:A"
  let mounted = ""
  const writes: string[] = []
  const sync = () => geometry.reconcile(() => desired, async () => {
    const key = desired
    writes.push(key)
    if (key === "lease:B") {
      started.resolve()
      await gate.promise
    }
    return key
  }, () => { mounted = writes.at(-1)! })

  await sync()
  expect(geometry.ready("lease:A")).toBe(true)
  desired = "lease:B"
  const resizing = sync()
  await started.promise
  desired = "lease:" + end
  expect(sync()).toBe(resizing)
  expect(geometry.syncing()).toBe(true)
  gate.resolve()
  await resizing
  expect(writes).toEqual(["lease:A", "lease:B", desired])
  expect(mounted).toBe(desired)
  expect(geometry.ready(desired)).toBe(true)
})

test("a new binding remains ready when a detached native command settles late", async () => {
  const geometry = createPreviewGeometry()
  const old = Promise.withResolvers<string>()
  const started = Promise.withResolvers<void>()
  let mounted = ""
  const first = geometry.reconcile(() => "first:A", () => {
    started.resolve()
    return old.promise
  }, () => { mounted = "first" })
  await started.promise
  geometry.reset()
  await geometry.reconcile(() => "second:B", async () => "second:B", () => { mounted = "second" })
  old.resolve("first:A")
  await first
  expect(mounted).toBe("second")
  expect(geometry.ready("second:B")).toBe(true)
})
