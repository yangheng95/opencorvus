import { t } from "../interactive/i18n"
import { CliValidationTypeError } from "../error"
import { registeredCommandNames } from "../command-info"
import type { Options } from "../execution/run"

type Input = Omit<Options, "words"> & {
  sessionID?: string
  prompt?: string[]
  "--"?: string[]
  print?: boolean
  json?: boolean
  strictCommand?: boolean
}

export function validateInteractiveOutput(args: Input, term = process.env.TERM) {
  if (term === "dumb") throw new TypeError(t("dumbTerminal"))
  const flag =
    args.timeout !== undefined
      ? "--timeout"
      : args.requestId !== undefined
        ? "--request-id"
        : args.maxTurns !== undefined
          ? "--max-turns"
          : args.appendSystemPrompt !== undefined
            ? "--append-system-prompt"
            : args.quiet
              ? "--quiet"
              : args.stream === false
                ? "--no-stream"
                : args.showUsage
                  ? "--show-usage"
                  : undefined
  if (flag) throw new TypeError(t("printOnly", { flag }))
}

export async function interactive(args: Input, continuation = false) {
  const words = [...(args.prompt ?? []), ...(args["--"] ?? [])]
  if (args.strictCommand && words.length > 0) {
    const registered = registeredCommandNames().join(", ")
    throw new CliValidationTypeError(
      `Unknown command "${words[0]}". Pass \`opencorvus run ...\` to send a prompt, or use a registered command: ${registered}.`,
    )
  }
  let session = continuation ? args.sessionID : args.resume || args.session
  continuation ||= args.resume !== undefined
  if (continuation && args.last && session) {
    words.unshift(session)
    session = undefined
  }
  const format = args.json ? "json" : args.format
  const options = { ...args, session, format, words, continuation }
  if (args.print === false) {
    if (!process.stdin.isTTY || !process.stdout.isTTY || format === "json") {
      throw new TypeError(
        "Headless prompt execution was explicitly disabled with --no-print / --print=false. Pass `opencorvus run ...` or omit --no-print to run a non-interactive prompt.",
      )
    }
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY || args.print || format === "json") {
    const { run } = await import("../execution/run")
    return run({
      ...options,
      pick: continuation && !session && !args.last && !!process.stdin.isTTY && !!process.stderr.isTTY,
    })
  }
  validateInteractiveOutput(args)
  const { start } = await import("../interactive/app")
  await start({ ...options, pick: continuation && !session && !args.last })
}
