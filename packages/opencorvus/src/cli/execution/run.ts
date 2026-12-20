import type { Readable } from "node:stream"
import { text as readText } from "node:stream/consumers"
import { Identifier } from "../../id/id"
import { resolveRunAgent } from "./agent"
import { ExitCode } from "../exit"
import { FormatError } from "../error"
import { runErrorObject, writeRunError } from "../run-error"
import { progress, type OutputOptions } from "../output/progress"
import { outputSchema, saveResult, finalResult } from "../output/result"
import { sanitize, renderMarkdown } from "../terminal/markdown"
import { capabilities } from "../terminal/capabilities"
import { withTarget } from "./target"
import type { Policy } from "./actions"
import { selectSession, type Selection } from "./session"
import { attachments } from "./attachments"
import { stallTimeout, turn } from "./turn"

export type Options = Selection &
  Policy &
  OutputOptions & {
    words: string[]
    command?: string
    model?: string
    agent?: string
    variant?: string
    dir?: string
    attach?: string
    file?: string[]
    image?: string[]
    review?: string
    continuation?: boolean
  }

export async function readInput(stream: Readable, signal: AbortSignal) {
  signal.throwIfAborted()
  const cancel = () => stream.destroy(new Error("Interrupted", { cause: signal.reason }))
  signal.addEventListener("abort", cancel, { once: true })
  try {
    return await readText(stream)
  } finally {
    signal.removeEventListener("abort", cancel)
  }
}

export async function run(args: Options) {
  let sessionID: string | undefined
  const controller = new AbortController()
  const cancel = () => controller.abort({ name: "Interrupted", data: { message: "Interrupted", sessionID } })
  process.on("SIGINT", cancel)
  process.on("SIGTERM", cancel)
  try {
    if (args.continuation && !args.session && !args.last && !args.pick)
      throw new Error("Provide a session ID or --last")
    const schema = args.outputSchema ? await outputSchema(args.outputSchema) : undefined
    const agent = await resolveRunAgent(args.agent)
    const prompt =
      args.command && !args.review
        ? (await import("../../command")).Command.formatArguments(args.words)
        : args.words.join(" ")
    const piped = process.stdin.isTTY ? "" : await readInput(process.stdin, controller.signal)
    const text = [args.review, prompt, piped].filter(Boolean).join("\n")
    if (!args.continuation && !text.trim() && !args.file?.length && !args.image?.length && !args.command)
      throw new Error("You must provide a message, a file, or a command")
    controller.signal.throwIfAborted()
    const pending = await withTarget(args, async (initial) => {
      let title = args.title
      if (title === "") {
        const { deriveTitle, deriveFileTitle } = await import("../../title/derive")
        const { basename } = await import("node:path")
        title = text.trim() ? deriveTitle(text) : deriveFileTitle(basename(args.file?.[0] ?? args.image?.[0] ?? ""))
      }
      const ms = stallTimeout()
      const signal = ms ? AbortSignal.any([controller.signal, AbortSignal.timeout(ms)]) : controller.signal
      const { target, session } = await selectSession(initial, { ...args, title }, signal)
      sessionID = session.id
      if (args.continuation && !text.trim()) {
        return {
          kind: "session" as const,
          value:
            args.format === "json"
              ? JSON.stringify({ sessionID, directory: target.directory, title: session.title })
              : sessionID,
        }
      }
      const files = await attachments(target, args.file ?? [], args.image ?? [], controller.signal)
      const display = progress(sessionID, args)
      try {
        const reply = await turn(
          target.sdk,
          {
            sessionID,
            messageID: Identifier.ascending("message"),
            text,
            files,
            agent,
            model: args.model,
            variant: args.variant,
            command: args.command,
            format: schema?.format,
          },
          args,
          display.emit,
          controller.signal,
        )
        const result = finalResult(reply, schema)
        return { kind: "reply" as const, result, display, info: reply.info }
      } finally {
        display.clear()
      }
    })
    // Local targets settle their runtime and release ownership before publication.
    controller.signal.throwIfAborted()
    if (pending.kind === "session") {
      process.stdout.write(pending.value + "\n")
      return
    }
    const { result, display, info } = pending
    const serialized = schema ? JSON.stringify(result) : String(result)
    if (args.outputLastMessage) await saveResult(args.outputLastMessage, serialized)
    display.finish(info)
    if (args.format === "json") display.emit({ type: "result", messageID: info.id, result })
    else {
      const terminal = capabilities(process.stdout, args.color)
      const output = !schema && terminal.tty ? renderMarkdown(serialized, terminal) : serialized
      process.stdout.write(output + (output.endsWith("\n") ? "" : "\n"))
    }
  } catch (cause) {
    const error = runErrorObject(controller.signal.reason ?? cause)
    if (error.data.abortError)
      error.data.message = String(error.data.message) + " Abort failed: " + error.data.abortError
    if (args.format === "json") writeRunError(error, sessionID)
    else process.stderr.write(sanitize(FormatError(cause) ?? String(error.data.message ?? error.name)) + "\n")
    process.exitCode =
      error.name === "Interrupted"
        ? ExitCode.INTERRUPTED
        : error.name === "InteractionRequired"
          ? ExitCode.INTERACTION_REQUIRED
          : error.name.startsWith("StructuredOutput")
            ? ExitCode.STRUCTURED_OUTPUT_FAILED
            : ExitCode.FAILURE
  } finally {
    process.off("SIGINT", cancel)
    process.off("SIGTERM", cancel)
  }
}
