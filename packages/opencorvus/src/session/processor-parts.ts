import type { Message } from "./message"
import { Log } from "@/util/log"
import { ProviderError } from "@/provider/error"
import type { ToolPersistenceConvergenceFailure } from "./tool-failure-cause"

export const log = Log.create({ service: "session.processor" })

export class ProcessorLostPartsError extends Error {
  constructor(public readonly partIDs: string[]) {
    super(`SessionProcessor lost open tool parts: ${partIDs.join(", ")}`)
    this.name = "ProcessorLostPartsError"
  }
}

export class ProcessorUnsafeRetryError extends Error {
  constructor(
    public readonly attempt: number,
    public readonly partIDs: string[],
    public override readonly cause: unknown,
  ) {
    const causes: string[] = []
    const seen = new Set<Error>()
    let current = cause
    while (current !== undefined) {
      if (!(current instanceof Error)) {
        causes.push(String(current))
        break
      }
      if (seen.has(current)) {
        causes.push("[circular error cause]")
        break
      }
      seen.add(current)
      const code = Object.getOwnPropertyDescriptor(current, "code")?.value
      causes.push(`${current.name}: ${current.message}${typeof code === "string" ? ` (code=${code})` : ""}`)
      current = current.cause
    }
    const retryCause = ProviderError.redactSensitiveProviderText(causes.join(" <- "))
    super(
      `SessionProcessor cannot retry activity attempt ${attempt} inside the same assistant message after tool execution started. Created parts: ${partIDs.join(", ") || "(none)"}. Retry cause: ${retryCause}`,
    )
    this.name = "ProcessorUnsafeRetryError"
  }
}

export class ProcessorConvergenceError extends Error {
  constructor(public readonly evidence: ToolPersistenceConvergenceFailure) {
    super(
      `SessionProcessor could not persist the canonical failure on Tool parts: ${evidence.unconverged_part_ids.join(", ")}`,
    )
    this.name = "ProcessorConvergenceError"
  }
}

export type AssistantMessageSnapshot = {
  cost: number
  tokens: Message.Assistant["tokens"]
  billing?: Message.Assistant["billing"]
  finish?: Message.Assistant["finish"]
  error?: Message.Assistant["error"]
}

export function createPartPublisher(
  publish: (signal: AbortSignal) => Promise<void>,
  report?: (error: unknown) => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let active: Promise<void> | undefined
  let failure: unknown

  const schedule = (signal: AbortSignal) => {
    if (timer || signal.aborted || failure !== undefined) return
    const scheduled = setTimeout(async () => {
      // Later deltas can queue one batch while a slow subscriber holds the last.
      await active
      if (timer !== scheduled) return
      timer = undefined
      if (signal.aborted || failure !== undefined) return
      active = publish(signal).catch((error) => {
        if (signal.aborted && error === signal.reason) return
        if (report) report(error)
        else failure = error
      })
    }, 200)
    timer = scheduled
  }
  const join = async () => {
    await active
    if (failure !== undefined) throw failure
  }
  const settle = () => {
    if (timer) clearTimeout(timer)
    timer = undefined
    return join()
  }
  return { schedule, join, settle }
}

export type AttemptWriteScope = {
  createdPartIDs: Set<string>
  toolCallIDs: Set<string>
  toolExecutionStarted: boolean
  messageSnapshot: AssistantMessageSnapshot
}
