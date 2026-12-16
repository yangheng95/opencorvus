import { expect, test } from "bun:test"
import { lazy } from "@/util/lazy"

test("a failed synchronous initializer can recover and cache an undefined value until reset", () => {
  let attempt = 0
  const load = lazy(() => {
    if (++attempt === 1) throw new Error("initial read failed")
    return attempt === 2 ? undefined : attempt
  })
  expect(load).toThrow("initial read failed")
  expect([load(), load(), attempt]).toEqual([undefined, undefined, 2])
  load.reset()
  expect(load()).toBe(3)
})

test("a rejected load after reset preserves the new shared operation and its result", async () => {
  const first = Promise.withResolvers<string>()
  const current = Promise.withResolvers<string>()
  const attempts = [first.promise, current.promise]
  const load = lazy(() => attempts.shift()!)
  const retired = load()
  load.reset()
  expect(load()).toBe(current.promise)
  const error = new Error("old read failed")
  first.reject(error)
  await expect(retired).rejects.toBe(error)
  expect(load()).toBe(current.promise)
  current.resolve("repaired")
  expect(await load()).toBe("repaired")
})
