import { expect, test } from "bun:test"
import { isMarketEntryInstalledInScope } from "../src/components/settings/market-model"

test("isMarketEntryInstalledInScope matches only the selected installation scope", () => {
  expect(isMarketEntryInstalledInScope({ installation_scopes: [] }, "global")).toBe(false)
  expect(isMarketEntryInstalledInScope({ installation_scopes: [] }, "project")).toBe(false)
  expect(isMarketEntryInstalledInScope({ installation_scopes: ["global"] }, "global")).toBe(true)
  expect(isMarketEntryInstalledInScope({ installation_scopes: ["global"] }, "project")).toBe(false)
  expect(isMarketEntryInstalledInScope({ installation_scopes: ["project"] }, "project")).toBe(true)
  expect(isMarketEntryInstalledInScope({ installation_scopes: ["project"] }, "global")).toBe(false)
  expect(isMarketEntryInstalledInScope({ installation_scopes: ["global", "project"] }, "global")).toBe(true)
  expect(isMarketEntryInstalledInScope({ installation_scopes: ["global", "project"] }, "project")).toBe(true)
})
