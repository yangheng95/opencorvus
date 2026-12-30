function yargsCamelCase(flag: string): string {
  return flag
    .toLowerCase()
    .replace(/^_+/, (match) => match)
    .replace(/[-_]+([a-z0-9])/g, (_, ch: string) => ch.toUpperCase())
}

function collectSuppliedFlagNames(args: readonly string[]): Set<string> {
  const supplied = new Set<string>()
  for (const arg of args) {
    if (arg === "--") break
    if (arg.startsWith("--") && arg.length > 2) {
      const eq = arg.indexOf("=")
      const raw = eq > 2 ? arg.slice(2, eq) : arg.slice(2)
      if (!raw) continue
      supplied.add(raw)
      if (raw.startsWith("no-") && raw.length > 3) {
        supplied.add(raw.slice(3))
      }
      continue
    }
    if (arg.startsWith("-") && arg.length >= 2 && !/^-\d/.test(arg)) {
      const eq = arg.indexOf("=")
      const cluster = eq > 1 ? arg.slice(1, eq) : arg.slice(1)
      for (const ch of cluster) supplied.add(ch)
    }
  }
  return supplied
}

const UNKNOWN_ARGUMENT_PATTERNS: ReadonlyArray<{
  prefix: RegExp
  singular: string
  plural: string
}> = [
  { prefix: /^Unknown arguments?: /, singular: "Unknown argument: ", plural: "Unknown arguments: " },
  { prefix: /^无法识别(?:的|这些)选项：/, singular: "无法识别的选项：", plural: "无法识别这些选项：" },
]

/**
 * Reconcile yargs unknown-argument diagnostics against the user-supplied CLI
 * flags so yargs-parser's synthetic camelCase expansions (e.g. `unknownSwitch`
 * for `--unknown-switch`) are not reported as a second unknown option.
 */
export function normalizeYargsUnknownArgumentsMessage(message: string, args: readonly string[]): string {
  for (const pattern of UNKNOWN_ARGUMENT_PATTERNS) {
    const match = pattern.prefix.exec(message)
    if (!match) continue
    const tail = message.slice(match[0].length)
    const tokens = tail
      .split(", ")
      .map((item) => item.trim())
      .filter(Boolean)
    if (tokens.length <= 1) return message
    const supplied = collectSuppliedFlagNames(args)
    const syntheticCamel = new Set<string>()
    for (const token of tokens) {
      if (!token.includes("-") && !token.includes("_")) continue
      if (!supplied.has(token)) continue
      const camel = yargsCamelCase(token)
      if (camel !== token && !supplied.has(camel)) {
        syntheticCamel.add(camel)
      }
    }
    if (syntheticCamel.size === 0) return message
    const filtered = tokens.filter((token) => !syntheticCamel.has(token))
    if (filtered.length === 0) return message
    const prefix = filtered.length === 1 ? pattern.singular : pattern.plural
    return prefix + filtered.join(", ")
  }
  return message
}
