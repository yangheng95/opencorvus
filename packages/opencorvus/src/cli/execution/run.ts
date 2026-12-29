import { awaitWithAbort } from "../../util/abort"
import type { Readable } from "node:stream"
import { text as readText } from "node:stream/consumers"
import fuzzysort from "fuzzysort"
import { Identifier } from "../../id/id"
import { NotFoundError } from "../../storage/db"
import { ConfigCandidateValidationError } from "../../config/candidate-error"
import { parseModelReference } from "../../provider/model-ref"
import { ModelNotFoundError } from "../../provider/provider-declarations"
import { ProviderProtocolError } from "../../provider/protocol-resolver"
import { runRequest } from "../cmd/run-client"
import { resolveRunAgent } from "./agent"
import { ExitCode } from "../exit"
import { FormatError } from "../error"
import { runErrorObject, writeRunError } from "../run-error"
import { progress, type OutputOptions } from "../output/progress"
import { outputSchema, saveResult, finalResult } from "../output/result"
import { sanitize, renderMarkdown } from "../terminal/markdown"
import { capabilities } from "../terminal/capabilities"
import { joinTarget, withTarget, type Target } from "./target"
import { local } from "../interactive/i18n"
import { resolveReview, reviewSummary, type Review } from "./review"
import { validateSubmission, type Policy } from "./actions"
import { sessionAgent, sessionTitle, selectSession, type Selection } from "./session"
import { attachments, inspectAttachments, prepareInput, references } from "./attachments"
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
    review?: Review
    theme?: import("../terminal/theme").Profile
    requestId?: string
    maxTurns?: number
    appendSystemPrompt?: string
    timeout?: number
    startedAt?: number
    continuation?: boolean
  }

export async function readInput(stream: Readable, signal: AbortSignal) {
  signal.throwIfAborted()
  const cancel = () => stream.destroy(new Error(local("Interrupted", "已中断"), { cause: signal.reason }))
  signal.addEventListener("abort", cancel, { once: true })
  try {
    return await readText(stream)
  } finally {
    signal.removeEventListener("abort", cancel)
  }
}

function validateAutomation(args: Options) {
  validateSubmission(args.command, args.outputSchema)
  if (args.model !== undefined) parseModelReference(args.model)
  for (const [name, value] of [
    ["timeout", args.timeout],
    ["max-turns", args.maxTurns],
  ] as const)
    if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0 || value > 2147483647))
      throw new TypeError(
        "--" + name + local(" requires a positive integer up to 2147483647", " 需要不超过 2147483647 的正整数"),
      )
  if (args.requestId !== undefined && !Identifier.isCanonical("message", args.requestId))
    throw new TypeError(local("--request-id needs a message ID (msg_…)", "--request-id 需要消息标识（msg_…）"))
  if (
    args.appendSystemPrompt !== undefined &&
    (typeof args.appendSystemPrompt !== "string" || !args.appendSystemPrompt.trim())
  )
    throw new TypeError(local("--append-system-prompt needs text", "--append-system-prompt 需要文本"))
}

export async function validateModelSelection(target: Target, model: string, signal?: AbortSignal) {
  const { providerID, modelID } = parseModelReference(model)
  const catalog = await runRequest("provider.list", target.sdk.provider.list({}, { signal }))
  const conflict = catalog.issues?.find(
    (issue) =>
      (issue.code === "PROVIDER_PROTOCOL_UNSUPPORTED" || issue.code === "PROVIDER_PROTOCOL_AUTH_CONFLICT") &&
      issue.providerID === providerID &&
      issue.modelID === modelID,
  )
  if (conflict?.code === "PROVIDER_PROTOCOL_UNSUPPORTED" || conflict?.code === "PROVIDER_PROTOCOL_AUTH_CONFLICT") {
    throw new ProviderProtocolError(conflict.code, conflict.message)
  }
  const connected = new Set(catalog.connected)
  if (
    !connected.has(providerID) &&
    catalog.issues?.some((issue) => issue.phase === "auth.read" || issue.phase === "config.read")
  ) {
    return
  }
  const connectedProviders = new Map(
    catalog.all.filter((provider) => connected.has(provider.id)).map((provider) => [provider.id, provider]),
  )
  const provider = connectedProviders.get(providerID)
  if (!provider) {
    const suggestions = fuzzysort
      .go(providerID, [...connectedProviders.keys()], { limit: 3, threshold: -10000 })
      .map((match) => match.target)
    throw new ModelNotFoundError({ providerID, modelID, suggestions })
  }
  if (!(modelID in provider.models)) {
    const suggestions = fuzzysort
      .go(modelID, Object.keys(provider.models), { limit: 3, threshold: -10000 })
      .map((match) => match.target)
    throw new ModelNotFoundError({ providerID, modelID, suggestions })
  }
}

export async function validateExecutionSubmissionPreflight(
  target: Target,
  input: { model?: string; variant?: string; command?: string; agent?: string },
  signal?: AbortSignal,
) {
  let commandModel: string | undefined
  let commandAgent: string | undefined
  if (input.command !== undefined) {
    const entries = await runRequest(
      "command.list",
      target.sdk.command.list(
        { catalog: "true" },
        { signal, headers: { "x-opencorvus-command-resolve": encodeURIComponent(input.command) } },
      ),
    )
    const matched = entries.find((entry) => entry.name === input.command) as
      | { name: string; model?: string; agent?: string }
      | undefined
    if (!matched) {
      throw new NotFoundError({ message: `Command not found: ${input.command}` })
    }
    commandModel = matched.model
    commandAgent = matched.agent
    if (input.variant !== undefined && input.model === undefined && commandModel === undefined && commandAgent === undefined) {
      const detailed = await runRequest("command.list", target.sdk.command.list({}, { signal }))
      const detailedMatch = detailed.find((entry) => entry.name === input.command) as
        | { model?: string; agent?: string }
        | undefined
      commandModel = detailedMatch?.model
      commandAgent = detailedMatch?.agent
    }
  }
  if (input.model !== undefined) {
    await validateModelSelection(target, input.model, signal)
  }
  if (input.variant === undefined) return
  const requestedVariant = input.variant.trim()
  if (!requestedVariant) {
    throw new ConfigCandidateValidationError({
      message: `prompt.variant: Variant ${JSON.stringify(input.variant)} must be a non-empty string`,
    })
  }
  const catalog = await runRequest("provider.list", target.sdk.provider.list({}, { signal }))
  const connected = new Set(catalog.connected)
  const connectedProviders = new Map(
    catalog.all.filter((provider) => connected.has(provider.id)).map((provider) => [provider.id, provider]),
  )
  let modelRef = input.model ?? commandModel
  if (!modelRef) {
    const config = await runRequest("config.get", target.sdk.config.get({}, { signal }))
    const effectiveAgent = input.agent ?? commandAgent ?? config.default_agent
    const agentConfig =
      effectiveAgent && config.agent && typeof config.agent === "object"
        ? (config.agent as Record<string, { model?: string } | undefined>)[effectiveAgent]
        : undefined
    modelRef = agentConfig?.model ?? config.model
  }
  let resolved: { providerID: string; modelID: string } | undefined
  if (modelRef) {
    resolved = parseModelReference(modelRef)
  } else {
    for (const [providerID, modelID] of Object.entries(catalog.default ?? {})) {
      if (connectedProviders.has(providerID) && modelID) {
        resolved = { providerID, modelID }
        break
      }
    }
  }
  if (!resolved) return
  const provider = connectedProviders.get(resolved.providerID)
  const modelInfo = provider?.models?.[resolved.modelID]
  if (!modelInfo) return
  const reasoning = Boolean(modelInfo.capabilities?.reasoning)
  const variants = (modelInfo.variants ?? {}) as Record<string, unknown>
  if (!reasoning || !Object.hasOwn(variants, requestedVariant)) {
    throw new ConfigCandidateValidationError({
      message: `prompt.variant: Variant "${requestedVariant}" is not available for ${resolved.providerID}/${resolved.modelID}`,
    })
  }
}

export async function run(args: Options) {
  let sessionID: string | undefined
  const controller = new AbortController()
  let inputMessageID: string | undefined
  let interruption: import("./actions").Interruption | undefined
  let expectedInputMessageID: string | undefined
  let cleanup: "pending" | "settled" | "uncertain" | "failed" | undefined
  const cancel = () =>
    controller.abort({ name: "Interrupted", data: { message: local("Interrupted", "已中断"), sessionID } })
  process.on("SIGINT", cancel)
  process.on("SIGTERM", cancel)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    validateAutomation(args)
    if (args.resume !== undefined)
      args = {
        ...args,
        continuation: true,
        session: args.resume || undefined,
        pick: !args.resume && !!process.stdin.isTTY && !!process.stderr.isTTY,
      }
    const deadline = args.timeout && (args.startedAt ?? Date.now()) + args.timeout
    const expire = () => {
      const reason = {
        name: "TimeoutError",
        data: { message: local("Command timed out", "命令超时"), timeout: args.timeout, sessionID },
      }
      controller.abort(reason)
    }
    if (deadline) {
      if (Date.now() >= deadline) expire()
      else timer = setTimeout(expire, deadline - Date.now())
    }
    controller.signal.throwIfAborted()
    if (args.continuation && !args.session && !args.last && !args.pick)
      throw new Error(local("Provide a session ID or --last", "请提供会话标识或 --last"))
    const schema = args.outputSchema ? await awaitWithAbort(outputSchema(args.outputSchema), controller.signal) : undefined
    const agent = await resolveRunAgent(args.agent)
    const prompt =
      args.command && !args.review
        ? (await import("../../command")).Command.formatArguments(args.words)
        : args.words.join(" ")
    const piped = process.stdin.isTTY ? "" : await readInput(process.stdin, controller.signal)
    const text = [prompt, piped].filter(Boolean).join("\n")
    if (!args.continuation && !text.trim() && !args.file?.length && !args.image?.length && !args.command)
      throw new Error(local("You must provide a message, a file, or a command", "请提供消息、文件或命令"))
    controller.signal.throwIfAborted()
    const messageID = args.requestId ?? Identifier.ascending("message")
    inputMessageID = messageID
    cleanup = "pending"
    const pending = await joinTarget(
      withTarget(args, async (initial) => {
        const comparison = args.review && (await resolveReview(initial, args.review, controller.signal))
        const title = await sessionTitle(args, text)
        controller.signal.throwIfAborted()
        const ms = stallTimeout()
        const signal = ms ? AbortSignal.any([controller.signal, AbortSignal.timeout(ms)]) : controller.signal
        const continuationOnly =
          Boolean(args.continuation) && !text.trim() && !args.file?.length && !args.image?.length && !args.command
        const { target, session } = await selectSession(initial, { ...args, title, requestId: messageID }, signal,
          async candidate => {
            if (continuationOnly) return
            await validateExecutionSubmissionPreflight(
              candidate,
              { model: args.model, variant: args.variant, command: args.command, agent },
              signal,
            )
            await references(candidate, prompt)
            await inspectAttachments(candidate, args.file ?? [], args.image ?? [], signal)
          })
        sessionID = session.id
        const extra = continuationOnly ? [] : await attachments(target, args.file ?? [], args.image ?? [], signal)
        const prepared = continuationOnly ? undefined : await prepareInput(target, prompt, extra, piped)
        if (continuationOnly || !prepared) {
          return {
            kind: "session" as const,
            value:
              args.format === "json"
                ? JSON.stringify({ sessionID, directory: target.directory, title: session.title })
                : sessionID,
          }
        }
        if (comparison) {
          if (args.format === "json")
            process.stdout.write(
              JSON.stringify({ type: "review", sessionID, timestamp: Date.now(), comparison }) + "\n",
            )
          else if (!args.quiet) process.stderr.write(reviewSummary(comparison) + "\n")
        }
        const display = progress(sessionID, args)
        try {
          const reply = await turn(
            target.sdk,
            {
              sessionID,
              messageID,
              maxSteps: args.maxTurns,
              appendSystemPrompt: args.appendSystemPrompt,
              text: comparison ? JSON.stringify({ ...comparison, focus: prepared.text }) : prepared.text,
              files: prepared.files,
              agent: sessionAgent(session, agent),
              model: args.model,
              variant: args.variant,
              command: args.command,
              format: schema?.format,
            },
            args,
            display.emit,
            controller.signal,
            undefined,
            undefined,
            (receipt, expected) => {
              interruption = receipt
              expectedInputMessageID = expected
            },
          )
          const result = finalResult(reply, schema)
          const { summarizeSettledTurnUsage } = await import("@/session/turn-usage")
          const listed = await target.sdk.session.messages({ sessionID }, { signal: controller.signal, throwOnError: true })
          const settledUsage = summarizeSettledTurnUsage(listed.data, messageID, reply.info)
          return { kind: "reply" as const, result, display, info: reply.info, settledUsage }
        } finally {
          display.clear()
        }
      }, "runtime", { persistRegistration: false }),
      controller.signal,
      () => {
        cleanup = "uncertain"
        return controller.signal.reason
      },
    )
    cleanup = "settled"
    // Local targets settle their runtime and release ownership before publication.
    controller.signal.throwIfAborted()
    if (pending.kind === "session") {
      if (args.outputLastMessage) await saveResult(args.outputLastMessage, pending.value, controller.signal)
      process.stdout.write(pending.value + "\n")
      return
    }
    const { result, display, info, settledUsage } = pending
    const serialized = schema ? JSON.stringify(result) : String(result)
    if (args.outputLastMessage) await saveResult(args.outputLastMessage, serialized, controller.signal)
    const summary = display.finish(info, settledUsage)
    if (args.format === "json") display.emit({ type: "result", ...summary, inputMessageID, result })
    else {
      const terminal = capabilities(process.stdout, args.color)
      const output = !schema && terminal.tty ? renderMarkdown(serialized, terminal) : serialized
      process.stdout.write(output + (output.endsWith("\n") ? "" : "\n"))
    }
  } catch (cause) {
    const received = runErrorObject(cause)
    const error = received.data.interruption ? received : runErrorObject(controller.signal.reason ?? cause)
    if (error.name === "TimeoutError" && inputMessageID) {
      if (cleanup === "pending") cleanup = cause instanceof AggregateError ? "failed" : "settled"
      error.data = {
        ...error.data, sessionID, inputMessageID, expectedInputMessageID, cleanup,
        interruption: interruption ?? error.data.interruption ?? { outcome: cleanup === "uncertain" ? "uncertain" : "not_submitted" },
        ...(cleanup === "failed" && { cleanupError: received.data.message }),
      }
      if (cleanup === "uncertain" || interruption?.outcome === "uncertain") {
        error.data.message += local(" · settlement uncertain for ", " · 清理状态未确定 ") + inputMessageID
      }
    }
    if (error.name === "UICancelledError") return
    if (args.format === "json") writeRunError(error, sessionID)
    else
      process.stderr.write(
        sanitize(
          (error.data.interruption ? undefined : FormatError(controller.signal.reason ?? cause)) ??
            String(error.data.message ?? error.name),
        ) + "\n",
      )
    process.exitCode =
      error.name === "Interrupted" || error.name === "InterruptionDeclined" || error.name === "InterruptionFailed"
        ? ExitCode.INTERRUPTED
        : error.name === "InteractionRequired"
          ? ExitCode.INTERACTION_REQUIRED
          : error.name.startsWith("StructuredOutput")
            ? ExitCode.STRUCTURED_OUTPUT_FAILED
            : ExitCode.FAILURE
  } finally {
    if (timer) clearTimeout(timer)
    process.off("SIGINT", cancel)
    process.off("SIGTERM", cancel)
  }
}
