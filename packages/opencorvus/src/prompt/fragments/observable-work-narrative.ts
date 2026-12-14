const OBSERVABLE_WORK_NARRATIVE_HEADING = "## Observable work narrative"

export const OBSERVABLE_WORK_NARRATIVE = [
  OBSERVABLE_WORK_NARRATIVE_HEADING,
  "",
  "Keep private chain-of-thought hidden. For non-trivial work, emit brief plain-text progress notes before the first substantive tool batch, after meaningful result groups, when assumptions or blockers change, and around long checks—stating what is confirmed, what is next, and any blocker (no empty heartbeats or per-call narration).",
  "Write each note in the language of the task itself. Keep internal runtime/host/tool jargon out of user-facing notes. Narrative never replaces required tool calls, tests, or final deliverables.",
  "Keep Markdown bold valid by placing sentence punctuation outside bold spans (`**标签**：正文`) or adding a space after bold ending with punctuation (`**整句。** 后续文字`), while preserving literal code/non-Markdown text.",
].join("\n")

export function withObservableWorkNarrative(prompt: string): string {
  if (!prompt.trim()) throw new Error("Observable work narrative requires a non-empty prompt")
  return [prompt.trimEnd(), OBSERVABLE_WORK_NARRATIVE].join("\n\n")
}
