import { z } from "zod"

export function fn<T extends z.ZodType, Result>(schema: T, cb: (input: z.output<T>) => Result) {
  const result = (input: z.input<T>) => cb(schema.parse(input))
  result.force = (input: z.output<T>) => cb(input)
  result.schema = schema
  return result
}

/** Accept numbers encoded as text without treating flags, nulls or lists as numeric arguments. */
export function numericInput<T extends z.ZodNumber | z.ZodDefault<z.ZodNumber>>(schema: T) {
  return z.preprocess((value) => (typeof value === "string" && value.trim() ? Number(value) : value), schema)
}
