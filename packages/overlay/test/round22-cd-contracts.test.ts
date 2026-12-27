import { expect, test } from "bun:test"
import { createDirtyPathLookup } from "../src/services/file-workbench"
import { descendantSuffix } from "../src/services/file-workbench/mutations"
import { isProviderFormDirty, providerFormValues } from "../src/services/provider-form"
import { createProviderDraftGuard } from "../src/components/settings/providers/provider-connections"
import { createPairingDisclosure } from "../src/components/BrowserExtensionCard.controller"
import {
  artifactSpaceReadState, hasRestrictiveSpaceFilters, resolveArtifactSpaceEmptyState,
} from "../src/services/artifact-space"
import { vegaEscapeOwner } from "../src/components/interactive-artifact/inline-vega-view"
import * as commit from "../src/services/tree/commit"
import * as events from "../src/services/tree/message-events"

test("CD-U2: dirty files and their ancestors use the project server's path syntax", () => {
  for (const directory of ["D:\\Repo", "//host/share/Repo"]) {
    const dirty = createDirtyPathLookup(["Src/Index.ts", "Lib\\Types\\Schema.ts"], directory)
    expect(dirty("src/index.ts", false)).toBe(true)
    expect(dirty("src", true)).toBe(true)
    expect(dirty("LIB/types", true)).toBe(true)
    expect(dirty("li", true)).toBe(false)
    expect(descendantSuffix("Lib\\Types\\Schema.ts", "lib", directory)).toBe("Types/Schema.ts")
  }
  const posix = createDirtyPathLookup(["Src/Index.ts"], "/repo")
  expect([posix("Src/Index.ts", false), posix("Src", true), posix("src", true), posix("src/index.ts", false)])
    .toEqual([true, true, false, false])
})

test("CD-01: cancel preserves input and only the latest confirmed intent replaces the draft", async () => {
  let scope = {}
  const blank = providerFormValues({})
  const pending: Array<(confirmed: boolean) => void> = []
  let draft = { occurrence: 1, input: "pending" }
  const guard = createProviderDraftGuard(
    () => ({ scope, occurrence: draft.occurrence }),
    () => isProviderFormDirty({ id: "", initial: blank, values: blank, apiKey: draft.input }),
    () => new Promise<boolean>((resolve) => pending.push(resolve)),
  )
  const replace = (input: string) => guard.request(() => { draft = { occurrence: draft.occurrence + 1, input } })
  const cancel = replace("add")
  pending[0]!(false)
  await cancel
  expect(draft).toEqual({ occurrence: 1, input: "pending" })
  const first = replace("add")
  const next = replace("edit-b")
  pending[1]!(true)
  await first
  expect(draft).toEqual({ occurrence: 1, input: "pending" })
  pending[2]!(true)
  await next
  expect(draft).toEqual({ occurrence: 2, input: "edit-b" })
  const stale = replace("edit-c")
  draft = { occurrence: 3, input: "new draft" }
  pending[3]!(true)
  await stale
  expect(draft).toEqual({ occurrence: 3, input: "new draft" })
  const changedProject = replace("other project")
  scope = {}
  pending[4]!(true)
  await changedProject
  expect(draft).toEqual({ occurrence: 3, input: "new draft" })
  const edited = replace("discard")
  guard.retire()
  draft.input = "changed during confirmation"
  pending[5]!(true)
  await edited
  expect(draft).toEqual({ occurrence: 3, input: "changed during confirmation" })
  const add = replace("")
  pending[6]!(true)
  await add
  expect(draft).toEqual({ occurrence: 4, input: "" })
  await replace("clean edit")
  expect(draft).toEqual({ occurrence: 5, input: "clean edit" })
})

test("CD-03: closing, switching methods and disposal retire pending reveals", async () => {
  for (const transition of ["close", "method", "dispose"]) {
    const disclosure = createPairingDisclosure()
    disclosure.setAdvancedOpen(true)
    await disclosure.reveal(async () => "first")
    expect(disclosure.token()).toBe("first")
    const pending = disclosure.reveal(async () => "late")
    if (transition === "close") disclosure.setAdvancedOpen(false)
    if (transition === "method") disclosure.changeMethod()
    if (transition === "dispose") disclosure.dispose()
    disclosure.setAdvancedOpen(true)
    await pending
    expect({ open: disclosure.advancedOpen(), token: disclosure.token() })
      .toEqual({ open: transition !== "dispose", token: "" })
    if (transition !== "dispose") {
      await disclosure.reveal(async () => "fresh")
      expect(disclosure.token()).toBe("fresh")
    }
  }
})

test("CD-08: read failures, retries and authoritative snapshots are distinct", () => {
  const error = new Error("offline")
  expect(artifactSpaceReadState(0, false, error)).toBe("unavailable")
  expect(artifactSpaceReadState(0, true, null)).toBe("loading")
  expect(artifactSpaceReadState(0, false, null)).toBe("empty")
  expect(artifactSpaceReadState(2, false, error)).toBe("items")
})

test("CD-09: inclusive query flags and restrictive filters choose distinct recovery actions", () => {
  const inclusive = { includeArchived: true, includeForkCopies: true }
  for (const query of [inclusive, { includeArchived: true }]) {
    expect(resolveArtifactSpaceEmptyState({ ...query, hasActiveFilters: hasRestrictiveSpaceFilters(query) }).action)
      .toBe("none")
  }
  for (const filter of [{ search: "report" }, { pinnedOnly: true }, { directory: "/project" }, { ownerKind: "task" }] as const) {
    const hasActiveFilters = hasRestrictiveSpaceFilters({ ...inclusive, ...filter })
    expect(resolveArtifactSpaceEmptyState({ hasActiveFilters, includeArchived: true }).action).toBe("clear_filters")
  }
})

test("CD-11: Escape ownership follows the focused menu and foreground layer", () => {
  const active = { menuTarget: true, visible: true, blocked: false }
  expect(vegaEscapeOwner(active)).toBe("menu")
  expect(vegaEscapeOwner({ ...active, menuTarget: false })).toBe("foreground")
  expect(vegaEscapeOwner({ ...active, visible: false })).toBe("foreground")
  expect(vegaEscapeOwner({ ...active, blocked: true })).toBe("foreground")
})

test("CD-S6: tree commit exposes the four message handlers by identity", () => {
  for (const name of ["retireIncomingFullMessage", "handleMessageUpdated", "handleMessageRemoved", "handleMessageMoved"] as const) {
    expect(typeof commit[name]).toBe("function")
    expect(commit[name]).toBe(events[name])
  }
})
