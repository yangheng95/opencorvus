export function usageTokens(input = 0, output = 0) {
  return { input, output, total: input + output, reasoning: 0, cache: { read: 0, write: 0 } }
}
