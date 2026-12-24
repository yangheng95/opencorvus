import { expect, test } from "bun:test"
import { resolveComboboxFocusedKey } from "../src/components/ui/combobox-focus"

test("focuses provisional first option while leading async options load, then advances to prepended first option", () => {
  const initial = resolveComboboxFocusedKey({
    focusedKey: null,
    hasFocusedItem: false,
    firstKey: "chat:new",
    provisionalAutoFocusKey: null,
    loadingLeadingOptions: true,
  })
  expect(initial).toEqual({
    nextFocusedKey: "chat:new",
    nextProvisionalAutoFocusKey: "chat:new",
  })

  const afterLeadingLoad = resolveComboboxFocusedKey({
    focusedKey: "chat:new",
    hasFocusedItem: true,
    firstKey: "ledger:chat:recent-1",
    provisionalAutoFocusKey: initial.nextProvisionalAutoFocusKey,
    loadingLeadingOptions: false,
  })
  expect(afterLeadingLoad).toEqual({
    nextFocusedKey: "ledger:chat:recent-1",
    nextProvisionalAutoFocusKey: null,
  })
})

test("keeps focused option pinned when user moved focus or after initial leading load settled", () => {
  const userMovedDuringLoad = resolveComboboxFocusedKey({
    focusedKey: "workspace:open-folder",
    hasFocusedItem: true,
    firstKey: "ledger:chat:recent-1",
    provisionalAutoFocusKey: "chat:new",
    loadingLeadingOptions: false,
  })
  expect(userMovedDuringLoad).toEqual({
    nextProvisionalAutoFocusKey: null,
  })

  const backgroundRefreshAfterPin = resolveComboboxFocusedKey({
    focusedKey: "ledger:chat:recent-1",
    hasFocusedItem: true,
    firstKey: "ledger:chat:newest-0",
    provisionalAutoFocusKey: null,
    loadingLeadingOptions: false,
  })
  expect(backgroundRefreshAfterPin).toEqual({
    nextProvisionalAutoFocusKey: null,
  })
})

test("honors retained option on no-op input edit and settles provisional focus when leading load returns empty", () => {
  const retained = resolveComboboxFocusedKey({
    focusedKey: null,
    hasFocusedItem: false,
    firstKey: "ledger:chat:recent-1",
    retainedKey: "ledger:chat:recent-2",
    hasRetainedItem: true,
    provisionalAutoFocusKey: null,
    loadingLeadingOptions: true,
  })
  expect(retained).toEqual({
    nextFocusedKey: "ledger:chat:recent-2",
    nextProvisionalAutoFocusKey: null,
  })

  const emptyLeadingLoad = resolveComboboxFocusedKey({
    focusedKey: "chat:new",
    hasFocusedItem: true,
    firstKey: "chat:new",
    provisionalAutoFocusKey: "chat:new",
    loadingLeadingOptions: false,
  })
  expect(emptyLeadingLoad).toEqual({
    nextProvisionalAutoFocusKey: null,
  })
})
