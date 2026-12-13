export function replaceExact(content: string, oldString: string, newString: string, replaceAll = false): string {
  if (oldString === newString) {
    throw new Error("No changes to apply: oldString and newString are identical.")
  }

  const index = content.indexOf(oldString)
  if (index === -1 || !oldString) {
    throw new Error(
      "Could not find oldString in the file. Read the file to verify the exact lines and surrounding context.",
    )
  }
  // A string replacement template would interpret $&, $$ and related sequences.
  if (replaceAll) return content.replaceAll(oldString, () => newString)
  if (content.lastIndexOf(oldString) !== index) {
    throw new Error("Found multiple matches for oldString. Provide more surrounding context to make the match unique.")
  }
  return content.substring(0, index) + newString + content.substring(index + oldString.length)
}
