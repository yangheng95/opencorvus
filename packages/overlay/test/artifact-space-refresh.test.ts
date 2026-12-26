import { expect, test } from "bun:test"
import { createArtifactSpaceRefresh } from "../src/services/artifact-space"

test("continuous changes refresh during the burst and converge once a slow read settles", async () => {
  const reads: number[] = []
  let revision = 0
  let busy = false
  const refresh = createArtifactSpaceRefresh(() => busy, () => {
    busy = true
    reads.push(revision)
  }, 10)
  const notify = () => { revision++; refresh.invalidate() }
  const events = setInterval(notify, 1)
  try {
    notify()
    await Bun.sleep(60)
  } finally {
    clearInterval(events)
  }
  const first = reads[0]
  expect(first).toBeGreaterThan(0)
  expect(revision).toBeGreaterThan(first)
  expect(reads).toEqual([first])
  busy = false
  refresh.settle()
  expect(reads).toEqual([first, revision])
  refresh.reset()
})
