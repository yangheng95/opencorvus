import { expect, test } from "bun:test"
import { publicTheme } from "../src/lib/public-theme"

test("public pages and docs share the theme storage key", () => {
  expect(publicTheme.storageKey).toBe("opencorvus.public-theme")
})
