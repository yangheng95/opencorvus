import { expect, test } from "bun:test"
import { createPublicThemeController, publicTheme } from "../src/lib/public-theme"
import { referenceWorkflowCounts } from "../src/lib/expert-squad-facts"

test("CD-W2: failed writes retain the local choice across sync until another document changes it", () => {
  for (const original of [null, "light"]) {
    let stored: string | null = original
    let system: "light" | "dark" = "light"
    const applied: string[] = []
    const controller = createPublicThemeController(
      () => stored,
      () => { throw new Error("storage blocked") },
      () => system,
      (theme) => applied.push(theme),
    )
    controller.sync()
    controller.choose("dark")
    system = "dark"
    controller.sync()
    system = "light"
    controller.sync()
    controller.sync()
    expect(applied).toEqual(["light", "dark", "dark", "dark", "dark"])
    stored = "light"
    controller.storage(stored)
    controller.sync()
    expect(applied.slice(-2)).toEqual(["light", "light"])
  }
})

test("CD-W2: storage removal restores system selection after a successful write", () => {
  const store = new Map<string, string>()
  const key = publicTheme.storageKey
  const applied: string[] = []
  const controller = createPublicThemeController(
    () => store.get(key) ?? null,
    (value) => { store.set(key, value) },
    () => "dark",
    (value) => applied.push(value),
  )
  controller.choose("light")
  expect(store.get(key)).toBe("light")
  controller.sync()
  store.delete(key)
  controller.storage(null)
  expect(applied).toEqual(["light", "light", "dark"])
})

test("CD-U5/W3: reference workflow and node counts follow declarations independently of dependencies", () => {
  const workflows = [
    { nodes: [{ id: "review", dependsOn: ["plan"] }, { id: "plan", dependsOn: [] }] },
    { nodes: [{ id: "alternative", dependsOn: [] }] },
  ]
  expect(referenceWorkflowCounts(workflows)).toEqual({ workflowCount: 2, nodeCount: 3 })
  expect(referenceWorkflowCounts([])).toEqual({ workflowCount: 0, nodeCount: 0 })
})
