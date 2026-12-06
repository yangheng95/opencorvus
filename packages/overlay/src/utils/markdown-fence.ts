export function markdownBacktickFence(value: string, minimum: number): string {
  let length = minimum
  for (const match of value.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1)
  return "`".repeat(length)
}

/** Preserve plain text and whitespace as literal CommonMark content. */
export function markdownLiteralBlock(value: string): string {
  const fence = markdownBacktickFence(value, 3)
  return `${fence}text\n${value}\n${fence}`
}
