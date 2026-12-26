import { NamedError } from "@opencorvus-ai/util/error"
import { executionValues } from "./run-options"
import { commands } from "./command-info"

const explicit = new Set(["sandbox", "completion", ...Object.values(commands).map((c) => c.command.split(" ")[0])])
const FORMAT_JSON_COMMANDS = new Set(["task", "mission", "ledger", "permission", "question", "session", "db", "export"])
const JSON_FLAG_COMMANDS = new Set(["fork", "resume", "session", "sandbox", "config", "status", "doctor", "db", "auth", "mcp"])
/** Resolve root print dispatch and its error protocol before yargs can reject input. */
export function executionInvocation(args: string[]) {
  let command: string | undefined
  let print = -1
  let format: string | undefined
  let json = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === "--") break
    if (arg === "--format" || arg === "--output-format") {
      if (args[i + 1] === "--") break
      format = args[++i]
    } else if (arg.startsWith("--format=") || arg.startsWith("--output-format=")) {
      format = arg.slice(arg.indexOf("=") + 1)
    } else if (arg === "--json" || arg === "--json=true") {
      json = true
    } else if (command === undefined && print < 0) {
      if (arg === "-p" || arg === "--print") print = i
      else if (executionValues.has(arg) && !args[i + 1]?.startsWith("-")) i++
      else if (!arg.startsWith("-")) command = arg
    }
  }
  const run =
    print >= 0 ||
    command === undefined ||
    !explicit.has(command) ||
    ["run", "exec", "fork", "resume", "review"].includes(command)
  const formatJson = format === "json" && (run || (command !== undefined && FORMAT_JSON_COMMANDS.has(command)))
  const flagJson = json && command !== undefined && JSON_FLAG_COMMANDS.has(command)
  return {
    args: print < 0 ? args : ["run", ...args.slice(0, print), ...args.slice(print + 1)],
    json: formatJson || flagJson,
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
