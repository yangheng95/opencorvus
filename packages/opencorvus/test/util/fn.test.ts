import { expect, test } from "bun:test"
import { z } from "zod"
import { fn } from "@/util/fn"

test("validated calls parse defaults and transformations before the handler receives them", () => {
  const schema = z.object({
    sequence: z.string().regex(/^\d+$/).transform(Number),
    mode: z.enum(["manual", "automatic"]).default("manual"),
  })
  const describe = fn(schema, value => [value.sequence.toFixed(1), value.mode])
  expect(describe({ sequence: "17" })).toEqual(["17.0", "manual"])
  expect(describe.force({ sequence: 9, mode: "automatic" })).toEqual(["9.0", "automatic"])
  expect(describe.schema.parse({ sequence: "12" })).toEqual({ sequence: 12, mode: "manual" })
  expect(() => describe({ sequence: "invalid" })).toThrow(z.ZodError)
})
