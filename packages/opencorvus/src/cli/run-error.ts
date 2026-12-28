import { NamedError } from "@opencorvus-ai/util/error"
import { executionFlags, executionValues } from "./run-options"
import { commandNames, commands, jsonFlagSubcommands } from "./command-info"

const explicit = new Set(["sandbox", "completion", ...Object.values(commands).map((c) => c.command.split(" ")[0])])
const FORMAT_JSON_COMMANDS = new Set(["task", "mission", "ledger", "permission", "question", "export"])
const DEFAULT_JSON_COMMANDS = new Set(["export"])
const JSON_FLAG_COMMANDS = new Set(["fork", "resume", "config", "status", "doctor"])
const DB_NAMED_SUBCOMMANDS = new Set(["path", "doctor", "repair", "reset", "converge-project-identities"])
const FORMAT_JSON_SUBCOMMANDS: Record<string, ReadonlySet<string>> = {
  session: new Set(["list"]),
}
const JSON_FLAG_SUBCOMMANDS: Record<string, ReadonlySet<string>> = Object.fromEntries(
  Object.entries(jsonFlagSubcommands).map(([command, specs]) => [command, commandNames(specs)]),
)
const SUBCOMMAND_VALUE_FLAGS = new Set([
  "--dir",
  "--url",
  "--attach",
  "--output",
  "-o",
  "--through",
  "--before",
  "--max-count",
  "-n",
  "--after-seq",
  "--max-events",
  "--session",
  "--title",
  "--model",
  "--agent",
  "--variant",
  "--timeout",
  "--format",
  "--output-format",
])
const EXECUTION_BOOLEAN_ALIAS_TO_CANONICAL = new Map<string, string>()
const EXECUTION_BOOLEAN_FLAGS = Object.entries(executionFlags).flatMap(([name, option]) => {
  if (option.type !== "boolean") return []
  EXECUTION_BOOLEAN_ALIAS_TO_CANONICAL.set(name, name)
  const aliases = "alias" in option ? (Array.isArray(option.alias) ? option.alias : [option.alias]) : []
  const longAliases = aliases.filter((alias) => alias.length > 1)
  for (const alias of longAliases) {
    EXECUTION_BOOLEAN_ALIAS_TO_CANONICAL.set(alias, name)
  }
  return [name, ...longAliases]
})
const GLOBAL_BOOLEAN_FLAGS = new Set(["print-logs", "help", "version"])
const STRICT_BOOLEAN_FLAGS = new Set([
  ...GLOBAL_BOOLEAN_FLAGS,
  ...EXECUTION_BOOLEAN_FLAGS,
  "json",
  "network",
  "global",
  "project",
  "strict",
  "strict-command",
  "refresh",
  "summary",
  "timeline",
  "benchmark",
  "all",
  "yes",
  "follow",
  "live",
  "idle-exit",
  "archived",
  "verbose",
  "settled-only",
  "pick",
  "print",
  "uncommitted",
  "staged",
  "unstaged",
])

const NON_BOOLEAN_FLAGS_BY_COMMAND: Record<string, ReadonlySet<string>> = {
  stats: new Set(["project"]),
}

const ROOT_VALUE_FLAGS = new Set(["--log-level", "--profile"])
const EXECUTION_COMMANDS = new Set(["run", "exec", "fork", "resume", "review"])

type ScannedCliInvocation = {
  command?: string
  subcommand?: string
  isRun: boolean
  printSpan?: { start: number; end: number; enabled: boolean }
  format?: string
  formatCount: number
  sawFormatJson: boolean
  json: boolean
  jsonCount: number
  sawJsonFlag: boolean
}

function parseInlineBooleanFlag(arg: string): { rawName: string; canonical: string; negated: boolean; value?: string } | undefined {
  if (!arg.startsWith("--") || arg === "--") return undefined
  const eqIdx = arg.indexOf("=")
  const rawName = eqIdx > 2 ? arg.slice(2, eqIdx) : arg.slice(2)
  if (!rawName) return undefined
  const negated = rawName.startsWith("no-")
  const canonical = negated ? rawName.slice(3) : rawName
  return {
    rawName,
    canonical,
    negated,
    ...(eqIdx > 2 ? { value: arg.slice(eqIdx + 1) } : {}),
  }
}

function scanCliArgs(args: string[]): ScannedCliInvocation {
  let command: string | undefined
  let subcommand: string | undefined
  let printSpan: { start: number; end: number; enabled: boolean } | undefined
  let format: string | undefined
  let formatCount = 0
  let sawFormatJson = false
  let json = false
  let jsonCount = 0
  let sawJsonFlag = false

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === "--") break
    if (arg === "--format" || arg === "--output-format") {
      if (args[i + 1] === "--") break
      format = args[++i]
      formatCount++
      if (format === "json") sawFormatJson = true
      continue
    }
    if (arg.startsWith("--format=") || arg.startsWith("--output-format=")) {
      format = arg.slice(arg.indexOf("=") + 1)
      formatCount++
      if (format === "json") sawFormatJson = true
      continue
    }
    if (arg === "--json" || arg === "--no-json") {
      const negated = arg === "--no-json"
      const next = args[i + 1]
      if (next === "true" || next === "false") {
        i++
        json = negated ? next !== "true" : next === "true"
      } else {
        json = !negated
      }
      jsonCount++
      if (json) sawJsonFlag = true
      continue
    }
    if (arg.startsWith("--json=")) {
      const value = arg.slice(arg.indexOf("=") + 1)
      if (value === "true" || value === "false") {
        json = value === "true"
        jsonCount++
        if (json) sawJsonFlag = true
      }
      continue
    }

    if (command === undefined && printSpan === undefined) {
      if (arg === "-p") {
        const next = args[i + 1]
        if (next === "true" || next === "false") {
          printSpan = { start: i, end: i + 2, enabled: next === "true" }
          i++
        } else {
          printSpan = { start: i, end: i + 1, enabled: true }
        }
        continue
      }
      const parsedPrint = parseInlineBooleanFlag(arg)
      if (parsedPrint?.canonical === "print") {
        if (parsedPrint.value !== undefined) {
          if (parsedPrint.value === "true" || parsedPrint.value === "false") {
            const enabled = parsedPrint.negated ? parsedPrint.value !== "true" : parsedPrint.value === "true"
            printSpan = { start: i, end: i + 1, enabled }
          }
          continue
        }
        const next = args[i + 1]
        if (next === "true" || next === "false") {
          const enabled = parsedPrint.negated ? next !== "true" : next === "true"
          printSpan = { start: i, end: i + 2, enabled }
          i++
        } else {
          printSpan = { start: i, end: i + 1, enabled: !parsedPrint.negated }
        }
        continue
      }
    }

    const parsedBool = parseInlineBooleanFlag(arg)
    if (parsedBool && parsedBool.value === undefined) {
      const nonBoolean = command ? NON_BOOLEAN_FLAGS_BY_COMMAND[command] : undefined
      const isBooleanOption =
        GLOBAL_BOOLEAN_FLAGS.has(parsedBool.canonical) ||
        (STRICT_BOOLEAN_FLAGS.has(parsedBool.canonical) && !nonBoolean?.has(parsedBool.canonical))
      if (isBooleanOption) {
        const next = args[i + 1]
        if (next === "true" || next === "false") i++
        continue
      }
    }

    if (command === undefined && !printSpan?.enabled) {
      if ((ROOT_VALUE_FLAGS.has(arg) || executionValues.has(arg)) && !args[i + 1]?.startsWith("-")) i++
      else if (!arg.startsWith("-")) command = arg
    } else if (command !== undefined && subcommand === undefined && !printSpan?.enabled) {
      if (
        (ROOT_VALUE_FLAGS.has(arg) || executionValues.has(arg) || SUBCOMMAND_VALUE_FLAGS.has(arg)) &&
        !args[i + 1]?.startsWith("-")
      ) {
        i++
      } else if (!arg.startsWith("-")) {
        subcommand = arg
      }
    }
  }

  const isRun =
    Boolean(printSpan?.enabled) ||
    command === undefined ||
    !explicit.has(command) ||
    EXECUTION_COMMANDS.has(command)

  return {
    command,
    subcommand,
    isRun,
    printSpan,
    format,
    formatCount,
    sawFormatJson,
    json,
    jsonCount,
    sawJsonFlag,
  }
}

/** Reject invalid --flag=value boolean spellings and contradictory boolean pairs before yargs lossily coerces them. */
export function assertValidCliBooleanFlags(args: string[]): void {
  const scanned = scanCliArgs(args)
  const nonBoolean = scanned.command ? NON_BOOLEAN_FLAGS_BY_COMMAND[scanned.command] : undefined
  const isStrictBoolean = (name: string) => STRICT_BOOLEAN_FLAGS.has(name) && !nonBoolean?.has(name)
  const canonicalKey = (name: string) =>
    scanned.isRun ? (EXECUTION_BOOLEAN_ALIAS_TO_CANONICAL.get(name) ?? name) : name
  const seen = new Map<string, boolean>()
  const record = (name: string, value: boolean) => {
    const key = canonicalKey(name)
    const previous = seen.get(key)
    if (previous !== undefined && previous !== value) {
      throw new TypeError(`Conflicting --${key} values: specify true or false, not both`)
    }
    seen.set(key, value)
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === "--") break
    if (arg === "-p" && scanned.isRun) {
      const next = args[i + 1]
      if (next === "true" || next === "false") {
        i++
        record("print", next === "true")
      } else {
        record("print", true)
      }
      continue
    }
    if (!arg.startsWith("--")) continue
    const parsed = parseInlineBooleanFlag(arg)
    if (!parsed) continue
    const { rawName, canonical, negated, value } = parsed
    if (!isStrictBoolean(canonical)) continue
    if (value !== undefined) {
      if (value !== "true" && value !== "false") {
        throw new TypeError(`Invalid --${rawName} value "${value}": must be true or false`)
      }
      const effective = negated ? value !== "true" : value === "true"
      record(canonical, effective)
      continue
    }
    const next = args[i + 1]
    if (next === "true" || next === "false") {
      i++
      const effective = negated ? next !== "true" : next === "true"
      record(canonical, effective)
    } else {
      record(canonical, !negated)
    }
  }
}

function supportsFormatJson(command: string | undefined, subcommand: string | undefined): boolean {
  if (!command) return false
  if (command === "db") return !subcommand || !DB_NAMED_SUBCOMMANDS.has(subcommand)
  if (FORMAT_JSON_COMMANDS.has(command)) return true
  return Boolean(subcommand && FORMAT_JSON_SUBCOMMANDS[command]?.has(subcommand))
}

function supportsJsonFlag(command: string | undefined, subcommand: string | undefined): boolean {
  if (!command) return false
  if (command === "db") {
    return !subcommand || !DB_NAMED_SUBCOMMANDS.has(subcommand) || Boolean(JSON_FLAG_SUBCOMMANDS.db?.has(subcommand))
  }
  if (JSON_FLAG_COMMANDS.has(command)) return true
  return Boolean(subcommand && JSON_FLAG_SUBCOMMANDS[command]?.has(subcommand))
}

export function resolveDbOutputFormat(input: { format?: string; json?: boolean }): "json" | "tsv" {
  if (input.format !== undefined && input.json !== undefined) {
    const expected = input.json ? "json" : "tsv"
    if (input.format !== expected) {
      throw new TypeError(
        `Conflicting output format flags: --format ${input.format} cannot be combined with ${input.json ? "--json" : "--no-json"}`,
      )
    }
  }
  if (input.format === "json" || input.json === true) return "json"
  return "tsv"
}

/** Resolve root print dispatch and its error protocol before yargs can reject input. */
export function executionInvocation(args: string[]) {
  const scanned = scanCliArgs(args)
  const { command, subcommand, isRun, printSpan, format, formatCount, sawFormatJson, json, jsonCount, sawJsonFlag } =
    scanned
  const effectiveFormatJson =
    formatCount > 1
      ? sawFormatJson
      : formatCount === 0 && command !== undefined && DEFAULT_JSON_COMMANDS.has(command)
        ? true
        : format === "json"
  const formatJson = effectiveFormatJson && (isRun || supportsFormatJson(command, subcommand))
  const effectiveFlagJson = jsonCount > 1 ? sawJsonFlag : json
  const flagJson = effectiveFlagJson && supportsJsonFlag(command, subcommand)
  let effectiveJson = formatJson || flagJson
  if (command === "db" && supportsFormatJson(command, subcommand) && formatCount <= 1 && jsonCount <= 1) {
    try {
      effectiveJson =
        resolveDbOutputFormat({
          format: formatCount === 1 ? format : undefined,
          json: jsonCount === 1 ? json : undefined,
        }) === "json"
    } catch {
      effectiveJson = sawFormatJson || sawJsonFlag
    }
  }
  return {
    args: printSpan?.enabled
      ? ["run", ...args.slice(0, printSpan.start), ...args.slice(printSpan.end)]
      : args,
    json: effectiveJson,
  }
}

export function isJsonRun(args: string[]) {
  return executionInvocation(args).json
}

export function runErrorObject(cause: unknown): { name: string; data: Record<string, unknown> } {
  if (cause instanceof AggregateError && cause.errors.length > 0) {
    const primary = runErrorObject(cause.errors[0])
    const secondary = cause.errors.slice(1).map((item) => (item instanceof Error ? item.message : String(item)))
    return {
      name: primary.name,
      data: secondary.length > 0 ? { ...primary.data, settlementErrors: secondary } : primary.data,
    }
  }
  if (cause instanceof NamedError) {
    const obj = cause.toObject()
    const data =
      obj.data && typeof obj.data === "object" && !Array.isArray(obj.data)
        ? (obj.data as Record<string, unknown>)
        : { message: cause.message, value: obj.data }
    return { name: obj.name, data }
  }
  if (
    cause &&
    typeof cause === "object" &&
    "success" in cause &&
    cause.success === false &&
    "data" in cause &&
    cause.data &&
    typeof cause.data === "object" &&
    "message" in cause.data
  ) {
    return {
      name: "BadRequestError",
      data: {
        message: cause.data.message,
        ...("error" in cause && Array.isArray(cause.error) && { error: cause.error }),
      },
    }
  }
  if (
    cause &&
    typeof cause === "object" &&
    "name" in cause &&
    "data" in cause &&
    typeof cause.name === "string" &&
    cause.data &&
    typeof cause.data === "object"
  ) {
    return { name: cause.name, data: cause.data as Record<string, unknown> }
  }
  return {
    name: cause instanceof Error ? cause.name : "RunError",
    data: { message: cause instanceof Error ? cause.message : String(cause) },
  }
}

export function writeRunError(cause: unknown, sessionID?: string): void {
  process.stdout.write(
    JSON.stringify({
      type: "error",
      timestamp: Date.now(),
      ...(sessionID ? { sessionID } : {}),
      error: runErrorObject(cause),
    }) + "\n",
  )
}
