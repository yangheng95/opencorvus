import { z } from "zod"

export function fn<T extends z.ZodType, Result>(schema: T, cb: (input: z.output<T>) => Result) {
  const result = (input: z.input<T>) => cb(schema.parse(input))
  result.force = (input: z.output<T>) => cb(input)
  result.schema = schema
  return result
}
