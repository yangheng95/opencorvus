export function researchRequestHashInput(input: {
  request: string
  clarificationTranscript?: string
}): string {
  return [
    input.request,
    input.clarificationTranscript?.trim() ? `Clarification transcript:\n${input.clarificationTranscript.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n\n")
}
