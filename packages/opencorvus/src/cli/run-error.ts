import { NamedError } from "@opencorvus-ai/util/error"
import { commands } from "./command-info"

const explicit = new Set(["sandbox", "completion", ...Object.values(commands).map((c) => c.command.split(" ")[0])])
const rootValues = new Set([
  "--profile",
  "--log-level",
  "--model",
  "-m",
  "-C",
  "--dir",
  "--cd",
  "--attach",
  "--url",
  "--color",
  "--agent",
  "--variant",
  "--session",
  "-s",
  "--command",
  "--title",
  "--preset",
  "--permission-mode",
  "--sandbox",
  "--output-schema",
  "--output-last-message",
  "-o",
  "--file",
  "-f",
  "--image",
  "-i",
])

/** Resolve root print dispatch and its error protocol before yargs can reject input. */
export function executionInvocation(args: string[]) {
  let command: string | undefined
  let print = -1
  let format: string | undefined
  let json = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === "--") break
    if (arg === "--format") {
      if (args[i + 1] === "--") break
      format = args[++i]
    } else if (arg.startsWith("--format=")) {
      format = arg.slice("--format=".length)
    } else if (arg === "--json" || arg === "--json=true") {
      json = true
    } else if (command === undefined && print < 0) {
      if (arg === "-p" || arg === "--print") print = i
      else if (rootValues.has(arg) && !args[i + 1]?.startsWith("-")) i++
      else if (!arg.startsWith("-")) command = arg
    }
  }
  const run =
    print >= 0 ||
    command === undefined ||
    !explicit.has(command) ||
    ["run", "exec", "fork", "resume", "review"].includes(command)
  return {
    args: print < 0 ? args : ["run", ...args.slice(0, print), ...args.slice(print + 1)],
    json: (run && format === "json") || (json && (command === "fork" || command === "resume")),
  }
}

export function isJsonRun(args: string[]) {
  return executionInvocation(args).json
}

export function runErrorObject(cause: unknown): { name: string; data: Record<string, unknown> } {
  if (cause instanceof NamedError) return cause.toObject()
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
    return { name: "BadRequestError", data: { message: cause.data.message } }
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
