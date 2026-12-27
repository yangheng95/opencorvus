import { expect, test } from "bun:test"
import { createPublicThemeController } from "../src/lib/public-theme"

test("invalid cross-tab values clear the stored preference and preserve a failed local write", () => {
  let stored = "dark"
  const applied: string[] = []
  const controller = createPublicThemeController(
    () => stored,
    () => { throw new Error("storage blocked") },
    () => "light",
    (value) => applied.push(value),
  )
  controller.sync()
  stored = "invalid"
  controller.storage(stored)
  controller.sync()
  controller.choose("dark")
  controller.storage(stored)
  controller.sync()
  expect(applied).toEqual(["dark", "light", "light", "dark", "dark", "dark"])
})
