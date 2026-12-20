import { t } from "./interactive/i18n"

// Parse an argv vector, without shell expansion. Preserve ordinary Windows
// separators and empty quoted arguments, including quotes inside --key=value.
export function splitCommandArgs(
  command: string,
  errors = { quote: t("unclosedQuote"), empty: t("emptyCommand") },
): string[] {
  const words: string[] = []
  let quote: string | undefined
  let word: string | undefined
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!
    const next = command[i + 1]
    if (!quote && /\s/u.test(char)) {
      if (word !== undefined) words.push(word)
      word = undefined
      continue
    }
    word ??= ""
    if (char === quote) {
      quote = undefined
    } else if (!quote && (char === '"' || char === "'")) {
      quote = char
    } else if (
      char === "\\" &&
      next &&
      quote !== "'" &&
      (next === '"' || (!quote && (next === "'" || /\s/u.test(next))))
    ) {
      word += next
      i++
    } else {
      word += char
    }
  }
  if (quote) throw new Error(errors.quote)
  if (word !== undefined) words.push(word)
  if (!words[0]?.trim()) throw new Error(errors.empty)
  return words
}
