import { NamedError } from "@opencorvus-ai/util/error"
import { executionFlags, executionValues } from "./run-options"
import { cliOutputCapabilities, commandNames, commands, sessionDeleteCommand } from "./command-info"

const explicit = new Set(["sandbox", "completion", ...Object.values(commands).map((c) => c.command.split(" ")[0])])
const FORMAT_JSON_COMMANDS = new Set<string>(cliOutputCapabilities.formatJsonCommands)
const DEFAULT_JSON_COMMANDS = new Set<string>(cliOutputCapabilities.defaultJsonCommands)
const JSON_FLAG_COMMANDS = new Set<string>(cliOutputCapabilities.jsonFlagCommands)
const DB_NAMED_SUBCOMMANDS = new Set(["path", "doctor", "repair", "reset", "converge-project-identities"])
const FORMAT_JSON_SUBCOMMANDS: Record<string, ReadonlySet<string>> = Object.fromEntries(
  Object.entries(cliOutputCapabilities.formatJsonSubcommands).map(([command, specs]) => [command, commandNames(specs)]),
)
const JSON_FLAG_SUBCOMMANDS: Record<string, ReadonlySet<string>> = Object.fromEntries(
  Object.entries(cliOutputCapabilities.jsonFlagSubcommands).map(([command, specs]) => [command, commandNames(specs)]),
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
function booleanAliases(options: Record<string, { type: string; alias?: string | readonly string[] }>) {
  const names = new Map<string, string>()
  for (const [name, option] of Object.entries(options)) {
    if (option.type !== "boolean") continue
    names.set(name, name)
    const aliases = typeof option.alias === "string" ? [option.alias] : option.alias ?? []
    for (const alias of aliases) names.set(alias, name)
  }
  return names
}
const EXECUTION_BOOLEANS = booleanAliases({ ...executionFlags, print: { type: "boolean", alias: "p" } })
const SESSION_DELETE_NAMES = commandNames([sessionDeleteCommand])
const SESSION_DELETE_BOOLEANS = booleanAliases({
  [sessionDeleteCommand.confirmation.name]: sessionDeleteCommand.confirmation.option,
})
const UNINSTALL_BOOLEANS = booleanAliases({
  "keep-config": { type: "boolean", alias: "c" },
  "keep-data": { type: "boolean", alias: "d" },
  "dry-run": { type: "boolean" },
  force: { type: "boolean", alias: "f" },
})
const FORCE_BOOLEANS = booleanAliases({
  force: { type: "boolean", alias: "f" },
})
const GLOBAL_BOOLEAN_FLAGS = new Set(["print-logs", "help", "version"])
const STRICT_BOOLEAN_FLAGS = new Set([
  ...GLOBAL_BOOLEAN_FLAGS,
  ...[...EXECUTION_BOOLEANS.keys()].filter((name) => name.length > 1),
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
  sessionDeleteCommand.confirmation.name,
  "follow",
  "live",
  "idle-exit",
  "archived",
  "verbose",
  "settled-only",
  "pick",
  "uncommitted",
  "staged",
  "unstaged",
  "dry-run",
  "keep-config",
  "keep-data",
  "force",
  "apply",
  "rebuild-fts",
  "import-all",
  "mdns",
])

const NON_BOOLEAN_FLAGS_BY_COMMAND: Record<string, ReadonlySet<string>> = {
  stats: new Set(["project"]),
}

const ROOT_VALUE_FLAGS = new Set(["--log-level", "--profile"])
const EXECUTION_COMMANDS = new Set(["run", "exec", "fork", "resume", "review"])

type PrintFlagSpan = { start: number; end: number; enabled: boolean }

type ScannedCliInvocation = {
  command?: string
  subcommand?: string
  isRun: boolean
  printSpans: PrintFlagSpan[]
  printMode: "omitted" | "enabled" | "disabled"
  format?: string
  formatCount: number
  sawFormatJson: boolean
  json: boolean
  jsonCount: number
  sawJsonFlag: boolean
}

function parseShortBooleanFlag(
  arg: string,
  aliases: ReadonlyMap<string, string>,
): { rawName: string; canonical: string; value?: string } | undefined {
  if (!arg.startsWith("-") || arg.startsWith("--") || arg.length < 2) return undefined
  const eqIdx = arg.indexOf("=")
  const names = eqIdx > 1 ? arg.slice(1, eqIdx) : arg.slice(1)
  const rawName = names[0]!
  // yargs expands repeated switches such as -yy into multiple confirmations.
  if (names !== rawName.repeat(names.length)) return undefined
  const canonical = aliases.get(rawName)
  if (!canonical) return undefined
  return {
    rawName,
    canonical,
    ...(eqIdx > 1 ? { value: arg.slice(eqIdx + 1) } : {}),
  }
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
  const printSpans: PrintFlagSpan[] = []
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
    if (arg.startsWith("--json=") || arg.startsWith("--no-json=")) {
      const negated = arg.startsWith("--no-json=")
      const value = arg.slice(arg.indexOf("=") + 1)
      if (value === "true" || value === "false") {
        json = negated ? value !== "true" : value === "true"
        jsonCount++
        if (json) sawJsonFlag = true
      }
      continue
    }

    const inRootOrExecution = command === undefined || !explicit.has(command) || EXECUTION_COMMANDS.has(command)
    if (inRootOrExecution) {
      const parsedShort = parseShortBooleanFlag(arg, EXECUTION_BOOLEANS)
      if (parsedShort?.canonical === "print") {
        if (parsedShort.value !== undefined) {
          if (parsedShort.value === "true" || parsedShort.value === "false") {
            printSpans.push({ start: i, end: i + 1, enabled: parsedShort.value === "true" })
          }
          continue
        }
        const next = args[i + 1]
        if (next === "true" || next === "false") {
          printSpans.push({ start: i, end: i + 2, enabled: next === "true" })
          i++
        } else {
          printSpans.push({ start: i, end: i + 1, enabled: true })
        }
        continue
      }
      if (parsedShort) {
        if (parsedShort.value === undefined) {
          const next = args[i + 1]
          if (next === "true" || next === "false") i++
        }
        continue
      }
      const parsedPrint = parseInlineBooleanFlag(arg)
      if (parsedPrint?.canonical === "print") {
        if (parsedPrint.value !== undefined) {
          if (parsedPrint.value === "true" || parsedPrint.value === "false") {
            const enabled = parsedPrint.negated ? parsedPrint.value !== "true" : parsedPrint.value === "true"
            printSpans.push({ start: i, end: i + 1, enabled })
          }
          continue
        }
        const next = args[i + 1]
        if (next === "true" || next === "false") {
          const enabled = parsedPrint.negated ? next !== "true" : next === "true"
          printSpans.push({ start: i, end: i + 2, enabled })
          i++
        } else {
          printSpans.push({ start: i, end: i + 1, enabled: !parsedPrint.negated })
        }
        continue
      }
    }

    if (command === commands.session.command && subcommand === undefined) {
      const confirmation = parseShortBooleanFlag(arg, SESSION_DELETE_BOOLEANS)
      if (confirmation && confirmation.value === undefined) {
        const next = args[i + 1]
        if (next === "true" || next === "false") i++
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

    const printEnabled = printSpans.some((span) => span.enabled)
    if (command === undefined && !printEnabled) {
      if ((ROOT_VALUE_FLAGS.has(arg) || executionValues.has(arg)) && !args[i + 1]?.startsWith("-")) i++
      else if (!arg.startsWith("-")) command = arg
    } else if (command !== undefined && subcommand === undefined && !printEnabled) {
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

  const printMode: ScannedCliInvocation["printMode"] =
    printSpans.some((span) => span.enabled)
      ? "enabled"
      : printSpans.length > 0
        ? "disabled"
        : "omitted"

  const isRun =
    printMode === "enabled" ||
    command === undefined ||
    !explicit.has(command) ||
    EXECUTION_COMMANDS.has(command)

  return {
    command,
    subcommand,
    isRun,
    printSpans,
    printMode,
    format,
    formatCount,
    sawFormatJson,
    json,
    jsonCount,
    sawJsonFlag,
  }
}

function isSessionDelete({ command, subcommand }: ScannedCliInvocation) {
  return command === commands.session.command && subcommand !== undefined && SESSION_DELETE_NAMES.has(subcommand)
}

function shortBooleanAliasesFor(scanned: ScannedCliInvocation): ReadonlyMap<string, string> | undefined {
  if (isSessionDelete(scanned)) return SESSION_DELETE_BOOLEANS
  if (scanned.command === "uninstall") return UNINSTALL_BOOLEANS
  if (scanned.command === "db" || scanned.command === "pr") return FORCE_BOOLEANS
  if (scanned.isRun) return EXECUTION_BOOLEANS
  return undefined
}

/** Reject invalid --flag=value boolean spellings and contradictory boolean pairs before yargs lossily coerces them. */
export function assertValidCliBooleanFlags(args: string[]): void {
  const scanned = scanCliArgs(args)
  const nonBoolean = scanned.command ? NON_BOOLEAN_FLAGS_BY_COMMAND[scanned.command] : undefined
  const isStrictBoolean = (name: string) => STRICT_BOOLEAN_FLAGS.has(name) && !nonBoolean?.has(name)
  const aliases = shortBooleanAliasesFor(scanned)
  const seen = new Map<string, boolean>()
  const record = (key: string, value: boolean) => {
    const previous = seen.get(key)
    if (previous !== undefined && previous !== value) {
      throw new TypeError(`Conflicting --${key} values: specify true or false, not both`)
    }
    seen.set(key, value)
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === "--") break
    const short = aliases && parseShortBooleanFlag(arg, aliases)
    const parsed = short ?? parseInlineBooleanFlag(arg)
    if (!parsed) continue
    const { rawName, value } = parsed
    const canonical = aliases?.get(parsed.canonical) ?? parsed.canonical
    const negated = "negated" in parsed && parsed.negated
    if (!isStrictBoolean(canonical)) continue
    if (value !== undefined) {
      if (value !== "true" && value !== "false") {
        throw new TypeError(`Invalid ${short ? "-" : "--"}${rawName} value "${value}": must be true or false`)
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

export function resolveStructuredOutputFormat<T extends "text" | "table" | "tsv">(input: {
  format?: string
  json?: boolean
  textFormat: T
}): T | "json" {
  if (input.format !== undefined && input.json !== undefined) {
    const expected = input.json ? "json" : input.textFormat
    if (input.format !== expected) {
      throw new TypeError(
        `Conflicting output format flags: --format ${input.format} cannot be combined with ${input.json ? "--json" : "--no-json"}`,
      )
    }
  }
  if (input.format === "json" || input.json === true) return "json"
  return input.textFormat
}

export function resolveDbOutputFormat(input: { format?: string; json?: boolean }): "json" | "tsv" {
  return resolveStructuredOutputFormat({ ...input, textFormat: "tsv" })
}

export function resolveTextOrJsonOutputFormat(input: { format?: string; json?: boolean }): "text" | "json" {
  return resolveStructuredOutputFormat({ ...input, textFormat: "text" })
}

export function resolveTableOrJsonOutputFormat(input: { format?: string; json?: boolean }): "table" | "json" {
  return resolveStructuredOutputFormat({ ...input, textFormat: "table" })
}

function stripSpans(args: string[], spans: readonly PrintFlagSpan[]): string[] {
  if (spans.length === 0) return args
  const out: string[] = []
  let cursor = 0
  for (const span of spans) {
    if (span.start > cursor) out.push(...args.slice(cursor, span.start))
    cursor = Math.max(cursor, span.end)
  }
  if (cursor < args.length) out.push(...args.slice(cursor))
  return out
}

/** Resolve root print dispatch and its error protocol before yargs can reject input. */
export function executionInvocation(args: string[]) {
  const scanned = scanCliArgs(args)
  const { command, subcommand, isRun, printSpans, printMode, format, formatCount, sawFormatJson, json, jsonCount, sawJsonFlag } =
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
  } else if (
    command !== undefined &&
    supportsFormatJson(command, subcommand) &&
    supportsJsonFlag(command, subcommand) &&
    formatCount <= 1 &&
    jsonCount <= 1
  ) {
    const textFormat =
      command === "models" || command === "stats" ? "text" : "table"
    try {
      effectiveJson =
        resolveStructuredOutputFormat({
          format: formatCount === 1 ? format : undefined,
          json: jsonCount === 1 ? json : undefined,
          textFormat,
        }) === "json"
    } catch {
      effectiveJson = sawFormatJson || sawJsonFlag
    }
  }
  const isExplicitCommand = command !== undefined && (explicit.has(command) || EXECUTION_COMMANDS.has(command))
  const isExplicitRunCommand = command === "run" || command === "exec"
  const hasExplicitNonExecutionCommand = isExplicitCommand && !EXECUTION_COMMANDS.has(command)
  const rewrittenArgs =
    printMode === "enabled" && !isExplicitCommand
      ? ["run", ...stripSpans(args, printSpans)]
      : printMode === "enabled" && isExplicitRunCommand
        ? stripSpans(args, printSpans)
        : printMode === "disabled" && hasExplicitNonExecutionCommand
          ? stripSpans(args, printSpans)
          : printMode === "disabled" && !isExplicitCommand && printSpans.length > 0
            ? ["--no-print", ...stripSpans(args, printSpans)]
            : args
  // yargs treats --no-flag=value as a separately named option and rejects it under
  // .strict(). Normalize valid negated inline strict booleans uniformly to their
  // effective positive form across every command.
  const nonBoolean = command ? NON_BOOLEAN_FLAGS_BY_COMMAND[command] : undefined
  const isStrictBoolean = (name: string) => STRICT_BOOLEAN_FLAGS.has(name) && !nonBoolean?.has(name)
  const aliases = shortBooleanAliasesFor(scanned)
  const end = rewrittenArgs.indexOf("--")
  const normalized = rewrittenArgs.map((arg, index) => {
    if (end !== -1 && index >= end) return arg
    const flag = parseInlineBooleanFlag(arg)
    if (!flag?.negated || flag.value === undefined) return arg
    if (flag.value !== "true" && flag.value !== "false") return arg
    const canonical = aliases?.get(flag.canonical) ?? flag.canonical
    if (!isStrictBoolean(canonical)) return arg
    return `--${canonical}=${flag.value === "false"}`
  })
  return { args: normalized, json: effectiveJson }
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
