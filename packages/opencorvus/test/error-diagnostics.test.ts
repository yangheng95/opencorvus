import { expect, test } from "bun:test"
import { errorDiagnostic } from "../src/util/error-diagnostics"

test("retains ordered startup recovery and cleanup failures in fatal diagnostics", () => {
  const recovery = Object.assign(new Error("started Task recovery failed"), { code: "RECOVERY_FAILED" })
  const cleanup = new Error("runtime cleanup failed", { cause: new Error("ownership release failed") })
  const diagnostic = errorDiagnostic(
    new AggregateError([recovery, cleanup], "Started Task recovery and runtime cleanup failed"),
  )

  expect(diagnostic).toMatchObject({
    name: "AggregateError",
    message: "Started Task recovery and runtime cleanup failed",
    errors: [
      { name: "Error", message: "started Task recovery failed", code: "RECOVERY_FAILED" },
      {
        name: "Error",
        message: "runtime cleanup failed",
        cause: { name: "Error", message: "ownership release failed" },
      },
    ],
  })
})

test("bounds extraction of infinite AggregateError.errors iterables without exhausting them", () => {
  let yielded = 0
  const infiniteIterable: Iterable<unknown> = {
    *[Symbol.iterator]() {
      while (true) {
        const index = yielded++
        yield new Error(`child-${index}`)
      }
    },
  }
  const agg = new AggregateError([], "infinite children")
  Object.defineProperty(agg, "errors", { value: infiniteIterable, configurable: true })

  const diagnostic = errorDiagnostic(agg)
  expect(diagnostic.name).toBe("AggregateError")
  expect(diagnostic.message).toBe("infinite children")
  expect(diagnostic.errors).toHaveLength(16)
  expect(diagnostic.errors?.[0]?.message).toBe("child-0")
  expect(diagnostic.errors?.[15]?.message).toBe("child-15")
  expect(diagnostic.truncatedErrors).toBe(1)
  expect(yielded).toBe(17)
})
