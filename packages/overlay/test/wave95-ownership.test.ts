import { afterEach, expect, test } from "bun:test"
import { providerUsagePollDelay, requireProviderReload } from "../src/services/config-load"
import { requestWorkspaceSelection } from "../src/services/workspace/selection"
import { createTerminalBinding } from "../src/components/terminal/pane-session"
import { boardStore, setBoardStore } from "../src/store/board"

const original = { selectedSource: boardStore.selectedSource, board: boardStore.board, selectEpoch: boardStore.selectEpoch }
afterEach(() => { setBoardStore(original) })

for (const failure of [false, true]) {
  test(`a delayed project preflight yields to the next selection (missing: ${failure})`, async () => {
    const path = Promise.withResolvers<void>()
    const slow = requestWorkspaceSelection(undefined, () => path.promise)
    expect(boardStore.selectEpoch).toBe(original.selectEpoch)
    const admission = await requestWorkspaceSelection({ kind: "task", id: "tsk_B", directory: "/repo/B" })
    expect(admission).toMatchObject({ kind: "admitted", epoch: original.selectEpoch + 1 })
    if (failure) path.reject(new Error("missing A"))
    else path.resolve()
    await expect(slow).rejects.toMatchObject({ name: "AbortError" })
    expect(boardStore.selectEpoch).toBe(original.selectEpoch + 1)
  })
}

test("current path failures retain the selected epoch and their original diagnostic", async () => {
  const error = new Error("missing project")
  await expect(requestWorkspaceSelection(undefined, async () => { throw error })).rejects.toBe(error)
  expect(boardStore.selectEpoch).toBe(original.selectEpoch)
})

test("account usage retries transient failures up to five minutes and resumes normal cadence on recovery", () => {
  expect([1, 2, 3, 20, 0].map(count => providerUsagePollDelay(count, "PROVIDER_USAGE_REQUEST_FAILED")))
    .toEqual([120_000, 240_000, 300_000, 300_000, 60_000])
  expect(providerUsagePollDelay(1, "PROVIDER_USAGE_RESPONSE_INVALID")).toBe(120_000)
  expect(providerUsagePollDelay(1, 503)).toBe(120_000)
  for (const reason of ["PROVIDER_USAGE_UNSUPPORTED", "PROVIDER_CREDENTIAL_REQUIRED", 401, 403] as const)
    expect(providerUsagePollDelay(1, reason)).toBeNull()
})

test("post-authentication reload reports each settled resource failure", () => {
  expect(() => requireProviderReload([{ resource: "catalog", message: "catalog offline" }])).toThrow("catalog offline")
  expect(() => requireProviderReload([
    { resource: "catalog", message: "catalog offline" }, { resource: "auth", message: "login expired" },
  ])).toThrow("catalog offline\nlogin expired")
})

test("terminal binding survives hidden authority rotation and binds the new scope once", () => {
  const events: string[] = []
  const bind = createTerminalBinding(directory => events.push(`start:${directory}`), () => events.push("retire"))
  bind([true, "/a", 1])
  bind([false, "/a", 1])
  bind([false, "/a", 2])
  expect(events).toEqual(["start:/a", "retire"])
  bind([true, "/a", 2])
  bind([false, "/a", 2])
  bind([true, "/a", 2])
  bind([true, "/b", 2])
  expect(events).toEqual(["start:/a", "retire", "start:/a", "retire", "start:/b"])
})

test("a retained terminal attachment retires before first activation under a new authority", () => {
  const events: string[] = []
  const bind = createTerminalBinding(directory => events.push(directory), () => events.push("retire"))
  bind([false, "/a", 1])
  bind([true, "/a", 2])
  expect(events).toEqual(["retire", "/a"])
})
