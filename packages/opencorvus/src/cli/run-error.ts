import { NamedError } from "@opencorvus-ai/util/error"
import { commands } from "./command-info"

const explicit = new Set(["sandbox", "completion", ...Object.values(commands).map(c => c.command.split(" ")[0])])

/** Also covers failures raised before the command handler (argument parsing/startup). */
export function isJsonRun(args: string[]): boolean {
  let command: string | undefined
  let print = false
  let format: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === "--") break
    if (arg === "--format") {
      if (args[i + 1] === "--") break
      format = args[++i]
    } else if (arg.startsWith("--format=")) {
      format = arg.slice("--format=".length)
    } else if (arg === "--json" && (command === "fork" || command === "resume")) {
      return true
    } else if (arg === "-p" || arg === "--print") {
      if (!command) print = true
    } else if (arg.startsWith("-")) {
      if (command || print) continue
      // Before a command, an unrecognised option may own the next word.
      // A value such as "--profile run" must never select the run protocol.
      if (
        !arg.includes("=") &&
        ![
          "--print-logs",
          "--no-print-logs",
          "--help",
          "-h",
          "--version",
          "-v",
          "--thinking",
          "--continue",
          "-c",
          "--fork",
        ].includes(arg)
      ) {
        if (args[i + 1] && !args[i + 1]!.startsWith("-")) i++
      }
    } else {
      command ??= arg
    }
  }
  return format === "json" && (print || ["run","exec","fork","resume","review"].includes(command ?? "") ||
    (!!command && !explicit.has(command)))
}

export function runErrorObject(cause: unknown): { name: string; data: Record<string, unknown> } {
  if (cause instanceof NamedError) return cause.toObject()
  if (cause && typeof cause === "object" && "success" in cause && cause.success === false &&
      "data" in cause && cause.data && typeof cause.data === "object" && "message" in cause.data) {
    return {name:"BadRequestError",data:{message:cause.data.message}}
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
