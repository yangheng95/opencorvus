export interface ComposerRunControlState {
  parallelism: number | null
  questionExpiry: boolean | null
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

export function composerRunControlState(config: unknown): ComposerRunControlState {
  const root = objectValue(config)
  const assistant = objectValue(root?.assistant)
  const experimental = objectValue(root?.experimental)
  const parallelismValue = assistant?.max_executor_groups
  const questionValue = experimental?.auto_question

  return {
    parallelism:
      typeof parallelismValue === "number" && Number.isInteger(parallelismValue) && parallelismValue >= 1
        ? parallelismValue
        : null,
    questionExpiry: typeof questionValue === "boolean" ? questionValue : null,
  }
}

export function parallelismConfigPatch(value: number): Record<string, unknown> {
  if (!Number.isInteger(value) || value < 1) throw new Error("Parallelism must be a positive integer")
  return { assistant: { max_executor_groups: value } }
}

export function questionExpiryConfigPatch(enabled: boolean) {
  return { experimental: { auto_question: enabled } }
}
