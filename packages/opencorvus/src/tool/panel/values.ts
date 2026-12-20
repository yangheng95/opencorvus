export function nonEmptyString(input: unknown) {
  return typeof input === "string" && input.trim().length > 0 ? input.trim() : undefined
}
