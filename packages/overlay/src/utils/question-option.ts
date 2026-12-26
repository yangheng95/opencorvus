/** Only render an option description when it adds information beyond its label. */
export function distinctOptionDescription(
  label: string | undefined,
  description: string | undefined,
): string | undefined {
  const trimmedDescription = description?.trim() ?? ""
  if (!trimmedDescription) return undefined
  const trimmedLabel = label?.trim() ?? ""
  return trimmedDescription === trimmedLabel ? undefined : trimmedDescription
}
