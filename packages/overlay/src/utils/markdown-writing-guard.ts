export function canApplyMarkdownWritingCommand(input: {
  canMutate: boolean
  textView: "preview" | "source" | "split"
  commandKind: string
}): boolean {
  if (!input.canMutate) return false
  return input.commandKind === "check" || input.textView !== "preview"
}
