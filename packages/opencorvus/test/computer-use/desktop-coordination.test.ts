import { expect, test } from "bun:test"
import { windowKey, withPhysicalDesktop } from "@/computer-use/desktop-coordination"

test("dispatch rotates only the exact live window lease and retires the physical desktop", async () => {
  const signal = new AbortController().signal
  const ids = ["9007199254740992", "9007199254740993"]
  const windows = ids.map(window_id => ({ window_id, pid: 4126, title: "doc", app_name: "editor", z_index: 1,
    is_on_screen: true, minimized: false, bounds: { x: 0, y: 0, width: 4, height: 5 } }))
  const a = windowKey(4126, ids[0]!)
  const b = windowKey(4126, ids[1]!)
  const before = await withPhysicalDesktop(signal, async versions => {
    const initial = [await versions.observe(a), await versions.observe(b), await versions.observe("desktop")]
    await versions.dispatch({ windows, target: a, desktop: false })
    return initial
  })
  await withPhysicalDesktop(signal, async versions => {
    const after = [await versions.observe(a), await versions.observe(b), await versions.observe("desktop")]
    expect(after[1]).toBe(before[1])
    expect(new Set([...before, ...after]).size).toBe(5)
  })
})
