export function resolveStructuredOutputFormat<T extends "text" | "table" | "tsv">(input: {
  format?: string
  json?: boolean
  textFormat: T
}): T | "json" {
  if (input.format !== undefined && input.json !== undefined) {
    const expected = input.json ? "json" : input.textFormat
    if (input.format !== expected) {
      throw new TypeError(
        `Conflicting output format flags: --format ${input.format} cannot be combined with ${input.json ? "--json" : "--no-json"}`,
      )
    }
  }
  if (input.format === "json" || input.json === true) return "json"
  return input.textFormat
}

export function resolveDbOutputFormat(input: { format?: string; json?: boolean }): "json" | "tsv" {
  return resolveStructuredOutputFormat({ ...input, textFormat: "tsv" })
}

export function resolveTextOrJsonOutputFormat(input: { format?: string; json?: boolean }): "text" | "json" {
  return resolveStructuredOutputFormat({ ...input, textFormat: "text" })
}

export function resolveTableOrJsonOutputFormat(input: { format?: string; json?: boolean }): "table" | "json" {
  return resolveStructuredOutputFormat({ ...input, textFormat: "table" })
}
