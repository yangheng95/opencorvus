export function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

export function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}
