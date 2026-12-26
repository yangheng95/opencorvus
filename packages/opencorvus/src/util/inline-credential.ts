// Recognizable standalone provider tokens may appear without a field name.
export const inlineCredential =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{12,}|eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}(?:\.[A-Za-z0-9_-]+)?)/

const SECRET_COMMAND_ARG_FLAG_PATTERN =
  /^--?(?:[a-z0-9]+[-_])*(?:token|api[-_]?key|access[-_]?key|private[-_]?key|secret|password|passwd|auth|bearer|credential|credentials|pat|cookie|jwt|key)$/i

const PLAUSIBLE_INLINE_SECRET_PATTERN = new RegExp("^" + inlineCredential.source)

const ENV_REFERENCE_TEMPLATE_PATTERN =
  /^(?:\{env:[A-Za-z_][A-Za-z0-9_]*\}|\$\{?(?:env:)?[A-Za-z_][A-Za-z0-9_]*\}?)$/

export function isEnvReferenceTemplate(value: string): boolean {
  return ENV_REFERENCE_TEMPLATE_PATTERN.test(value.trim())
}

export function isSecretCommandArgFlag(flag: string): boolean {
  return SECRET_COMMAND_ARG_FLAG_PATTERN.test(flag)
}

export function redactCommandArgs(
  command: readonly string[],
  options?: {
    sentinel?: string
    redactEnvRefs?: boolean
    redactFallbackValue?: (arg: string) => string
  },
): string[] {
  if (command.length === 0) return []
  const sentinel = options?.sentinel ?? "<redacted>"
  const redactEnvRefs = options?.redactEnvRefs ?? false
  const redactFallback = options?.redactFallbackValue
  const out: string[] = [redactFallback ? redactFallback(command[0]!) : command[0]!]
  let redactNext = false
  for (let i = 1; i < command.length; i += 1) {
    const arg = command[i]!
    if (redactNext) {
      out.push(!redactEnvRefs && isEnvReferenceTemplate(arg) ? arg : sentinel)
      redactNext = false
      continue
    }
    if (arg.startsWith("-")) {
      const eqIdx = arg.indexOf("=")
      if (eqIdx > 0) {
        const flagName = arg.slice(0, eqIdx)
        const flagValue = arg.slice(eqIdx + 1)
        if (isSecretCommandArgFlag(flagName)) {
          out.push(!redactEnvRefs && isEnvReferenceTemplate(flagValue) ? arg : `${flagName}=${sentinel}`)
          continue
        }
        if (
          PLAUSIBLE_INLINE_SECRET_PATTERN.test(flagValue) ||
          (redactEnvRefs && /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/.test(flagValue))
        ) {
          out.push(`${flagName}=${sentinel}`)
          continue
        }
      } else if (isSecretCommandArgFlag(arg)) {
        out.push(arg)
        redactNext = true
        continue
      }
    }
    if (
      PLAUSIBLE_INLINE_SECRET_PATTERN.test(arg) ||
      (redactEnvRefs && /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/.test(arg))
    ) {
      out.push(sentinel)
      continue
    }
    out.push(redactFallback ? redactFallback(arg) : arg)
  }
  return out
}

export function findRedactedCommandArgIndices(
  command: readonly string[],
  sentinel = "<redacted>",
): number[] {
  const offending: number[] = []
  let checkNext = false
  for (let i = 1; i < command.length; i += 1) {
    const arg = command[i]!
    if (checkNext) {
      if (arg.trim() === sentinel) offending.push(i)
      checkNext = false
      continue
    }
    if (arg.startsWith("-")) {
      const eqIdx = arg.indexOf("=")
      if (eqIdx > 0) {
        const flagName = arg.slice(0, eqIdx)
        const flagValue = arg.slice(eqIdx + 1)
        if (isSecretCommandArgFlag(flagName) && flagValue.trim() === sentinel) {
          offending.push(i)
          continue
        }
      } else if (isSecretCommandArgFlag(arg)) {
        checkNext = true
        continue
      }
    }
    if (arg.trim() === sentinel) {
      offending.push(i)
    }
  }
  return offending
}
