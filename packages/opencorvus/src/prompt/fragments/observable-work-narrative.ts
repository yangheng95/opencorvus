const OBSERVABLE_WORK_NARRATIVE_HEADING = "## Observable work narrative"

export const OBSERVABLE_WORK_NARRATIVE = [
  OBSERVABLE_WORK_NARRATIVE_HEADING,
  "",
  "Keep private chain-of-thought hidden. For non-trivial work, emit brief plain-text progress notes before the first substantive tool batch, after meaningful result groups, when assumptions or blockers change, and around long checks—stating what is confirmed, what is next, and any blocker (no empty heartbeats or per-call narration).",
  "Write each note in the language of the task itself. Keep internal runtime/host/tool jargon out of user-facing notes. Narrative never replaces required tool calls, tests, or final deliverables.",
  "In Markdown use `**标签**：正文` or `**整句。** 后续文字` for bold. Preserve literal text, code and other formats.",
  "In Markdown tables, match the column count across the header, delimiter row and every data row. Escape literal pipes.",
].join("\n")

export function withObservableWorkNarrative(prompt: string): string {
  if (!prompt.trim()) throw new Error("Observable work narrative requires a non-empty prompt")
  return [prompt.trimEnd(), OBSERVABLE_WORK_NARRATIVE].join("\n\n")
}
