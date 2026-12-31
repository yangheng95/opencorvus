import { Log } from "@/util/log"
import * as publication from "./publication"
import { NamedError } from "@opencorvus-ai/util/error"
import { armDeadlineTimer } from "@/util/deadline-timer"
import { Bus } from "@/bus"
import { Instance, reenterActiveInstance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { Database } from "@/storage/db"
import { sessionExecution } from "@/application/execution"
import z from "zod"
import {
  findDuplicateQuestionOptionValue as _findDuplicateQuestionOptionValue,
  hasSelectableAnswer as _hasSelectableAnswer, QUESTION_UNAVAILABLE,
} from "./types"
import { type Answer, type Info, Request } from "./types"
import { Event, publicationFacts, type TerminalPublication } from "./publication"

const log = Log.create({ service: "question" })

type QuestionWaiter = {
  resolve: (answers: Answer[]) => void
  reject: (error: unknown) => void
  detachAbort?: () => void
}

export type PendingQuestion = {
  info: Request
  durableContinuation: boolean
  waiters: QuestionWaiter[]
  cancelTimer?: () => void
  detachAbort?: () => void
}

/**
 * Own the complete pending-question terminal boundary. Removing the entry
 * before invoking the terminal callback makes every competing path
 * (reply/reject/timeout/abort/dispose) exactly-once. Release both the timer
 * and the execution listener even when the terminal comes from another client.
 */
export function takePending(pending: Record<string, PendingQuestion>, requestID: string): PendingQuestion | undefined {
  const entry = Object.hasOwn(pending, requestID) ? pending[requestID] : undefined
  if (!entry) return
  entry.cancelTimer?.()
  entry.detachAbort?.()
  for (const waiter of entry.waiters) waiter.detachAbort?.()
  delete pending[requestID]
  return entry
}

// A durable action can outlive its current tool execution. Only that
// execution's waiter leaves on handoff. The task owns the question itself.
export function addWaiter(entry: PendingQuestion, waiter: QuestionWaiter, signal?: AbortSignal) {
  entry.waiters.push(waiter)
  if (!entry.durableContinuation || !signal) return
  const onAbort = () => {
    const index = entry.waiters.indexOf(waiter)
    if (index < 0) return
    entry.waiters.splice(index, 1)
    waiter.reject(signal.reason)
  }
  waiter.detachAbort = () => signal.removeEventListener("abort", onAbort)
  if (signal.aborted) onAbort()
  else signal.addEventListener("abort", onAbort, { once: true })
}

export function rejectWaiters(entry: PendingQuestion, error: unknown) {
  for (const waiter of entry.waiters) waiter.reject(error)
}

export function settlePublishedTerminal(entry: PendingQuestion, terminal: TerminalPublication) {
  switch (terminal.type) {
    case "question.replied":
      for (const waiter of entry.waiters) waiter.resolve(terminal.properties.answers)
      return
    case "question.rejected":
      rejectWaiters(entry, new RejectedError(terminal.properties))
      return
    case "question.expired":
      rejectWaiters(entry, new ExpiredError(terminal.properties))
      return
    case "question.abandoned":
      rejectWaiters(entry, new Error(`Question ${entry.info.id} was abandoned by infrastructure`))
  }
}

// A reply can commit before its publisher is interrupted. An in-memory
// waiter is not evidence that a new terminal occurrence is still allowed.
function settleIfCommitted(entry: PendingQuestion): boolean {
  const { terminal } = publicationFacts({
    projectID: Instance.project.id,
    sessionID: entry.info.sessionID,
    requestID: entry.info.id,
  })
  if (!terminal) return false
  settlePublishedTerminal(entry, terminal)
  return true
}

export const state = createInstanceState(
  async () => {
    Bus.ensureInitialized()
    const pending: Record<string, PendingQuestion> = Object.create(null)
    const projectID = Instance.project.id
    // Restore undecided tool-backed questions across Standalone, Mission, and
    // Task sessions from durable storage on instance initialization so
    // GET /question and POST /question/:id/{reply,reject} observe surviving
    // questions immediately after restart without races.
    const recoverable = Database.readSnapshot((db) =>
      publication.recoverableToolQuestions(db, { projectID }),
    )
    for (const { request } of recoverable) {
      if (Object.hasOwn(pending, request.id)) continue
      const entry: PendingQuestion = {
        info: request,
        durableContinuation: true,
        waiters: [],
      }
      pending[request.id] = entry
      armPending(pending, entry)
    }

    return {
      pending,
    }
  },
  async (s) => {
    // Cancel any pending question timers when the instance is disposed so that
    // late-firing automatic-expiry timers cannot bleed into the next test/run.
    // Preserve an already committed terminal for its physical waiters, as well
    // as durable continuations and standalone tool-backed questions that can
    // resume after restart.
    const projectID = Instance.project.id
    for (const id of Object.keys(s.pending)) {
      const entry = s.pending[id]
      if (!entry) continue
      if (
        !settleIfCommitted(entry) &&
        !entry.durableContinuation &&
        !publication.isRecoverableToolQuestion(projectID, entry.info)
      ) {
        await publishAbandoned(entry.info)
      }
      takePending(s.pending, id)
    }
  },
  "question",
)

export const QUESTION_MIN_TIMEOUT_MS = 1000

export function questionExpiryMs() {
  const raw = process.env.OPENCORVUS_QUESTION_TIMEOUT_MS
  if (raw === undefined) return 300_000
  const value = Number(raw)
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value <= 0 || !Number.isSafeInteger(Date.now() + value)) {
    throw new RangeError("OPENCORVUS_QUESTION_TIMEOUT_MS must be a finite positive integer in milliseconds")
  }
  return Math.max(value, QUESTION_MIN_TIMEOUT_MS)
}

export function terminalOccurrenceID(requestID: string) {
  return `bus-occurrence:question-terminal:${requestID}`
}

export function assertSameQuestionRequest(existing: Request, next: Request) {
  if (existing.sessionID !== next.sessionID) {
    throw new Error(`Question request ${next.id} belongs to session ${existing.sessionID}, not ${next.sessionID}`)
  }
  if (existing.timeCreated !== next.timeCreated) {
    throw new Error(`Question ${next.id} replay changed its original creation time`)
  }
  if (JSON.stringify(existing.questions) !== JSON.stringify(next.questions)) {
    throw new Error(`Question request ${next.id} replay changed the question payload`)
  }
  if (JSON.stringify(existing.tool ?? null) !== JSON.stringify(next.tool ?? null)) {
    throw new Error(`Question request ${next.id} replay changed the tool binding`)
  }
  if (JSON.stringify(existing.automatic ?? null) !== JSON.stringify(next.automatic ?? null)) {
    throw new Error(`Question request ${next.id} replay changed the automatic answer contract`)
  }
  if (JSON.stringify(existing.expiry ?? null) !== JSON.stringify(next.expiry ?? null)) {
    throw new Error(`Question request ${next.id} replay changed the expiry contract`)
  }
}

export const AnswerValidationError = NamedError.create(
  "QuestionAnswerValidationError",
  z.object({ questionNumber: z.number().int().positive(), reason: z.string(), message: z.string() }).strict(),
)

export const RequestAbandonedError = NamedError.create(
  "QuestionRequestAbandonedError",
  z
    .object({
      requestID: z.string(),
      origin: z.literal("infrastructure"),
      timeResolved: z.number().int().positive(),
      message: z.string(),
    })
    .strict(),
)

export const AlreadyResolvedError = NamedError.create(
  "QuestionAlreadyResolvedError",
  z
    .object({
      requestID: z.string(),
      resolution: z.enum(["replied", "rejected"]),
      timeResolved: z.number().int().positive(),
      message: z.string(),
    })
    .strict(),
)

export function validateQuestions(questions: Info[]) {
  questions.forEach((question, index) => {
    const questionNumber = index + 1
    const duplicate = _findDuplicateQuestionOptionValue(question.options)
    if (duplicate) {
      const reason = `contains duplicate option value "${duplicate.value}"`
      throw new AnswerValidationError({
        questionNumber,
        reason,
        message: `Question ${questionNumber} ${reason}`,
      })
    }
    if (_hasSelectableAnswer(question)) return
    const reason = "must provide at least one enabled option when custom answers are disabled"
    throw new AnswerValidationError({
      questionNumber,
      reason,
      message: `Question ${questionNumber} ${reason}`,
    })
  })
}

export function validateAnswers(questions: Info[], answers: Answer[], automatic: boolean) {
  const kind = automatic ? "Automatic" : "User"
  function invalid(questionNumber: number, reason: string): never {
    throw new AnswerValidationError({ questionNumber, reason, message: `${kind} answer ${questionNumber} ${reason}` })
  }
  if (answers.length !== questions.length) {
    invalid(Math.min(answers.length, questions.length) + 1, `must cover all ${questions.length} questions`)
  }
  questions.forEach((question, index) => {
    const selected = answers[index] ?? []
    if (selected.length === 0) {
      invalid(index + 1, "must select an enabled option")
    }
    const allowCustom = !automatic && question.custom !== false
    if (question.multiple !== true && !allowCustom && selected.length !== 1) {
      invalid(index + 1, "must select exactly one option")
    }
    let selectedOptions = 0
    let customAnswers = 0
    const seenOptions = new Set<string>()
    for (const value of selected) {
      if (typeof value !== "string") {
        if (!allowCustom) invalid(index + 1, "must select an enabled option")
        if (!value.literal.trim()) invalid(index + 1, "must provide a non-empty custom answer")
        if (!question.options.some((candidate) => candidate.value === value.literal)) {
          invalid(index + 1, "must use a string for custom text distinct from option values")
        }
        customAnswers += 1
        continue
      }
      const option = question.options.find((candidate) => candidate.value === value)
      if (option) {
        if (option.disabled) {
          invalid(index + 1, `references unavailable option "${value}"`)
        }
        if (seenOptions.has(option.value)) {
          invalid(index + 1, `selects duplicate option "${value}"`)
        }
        seenOptions.add(option.value)
        selectedOptions += 1
        continue
      }
      if (!allowCustom) {
        invalid(index + 1, `references unavailable option "${value}"`)
      }
      if (!value.trim()) {
        invalid(index + 1, "must provide a non-empty custom answer")
      }
      customAnswers += 1
    }
    if (question.multiple !== true && allowCustom) {
      if (selectedOptions > 1) {
        invalid(index + 1, "must select at most one option")
      }
      if (customAnswers > 1) {
        invalid(index + 1, "may include at most one custom answer")
      }
    }
  })
}

export function deadlinePublication(request: Request, timeResolved: number) {
  const { sessionID, id: requestID, automatic, expiry } = request
  const deadline = automatic ?? expiry
  if (!deadline || timeResolved < deadline.timeExpires) return
  const base = { sessionID, requestID, timeResolved }
  const terminal = { ...base, timeExpires: deadline.timeExpires }
  const slot = terminalOccurrenceID(requestID)
  const publication = automatic
    ? Bus.publishOwnedExactInTransaction(Event.Replied, { ...base, automatic: true, answers: automatic.answers }, slot)
    : Bus.publishOwnedExactInTransaction(Event.Expired, { ...terminal, origin: expiry!.origin }, slot)
  return { publication, terminal, timeResolved }
}

export function expiredDecision(requestID: string, timeExpires: number) {
  return new AnswerValidationError({
    questionNumber: 1, reason: "expired", message: `Question ${requestID} expired at ${timeExpires}`,
  })
}

export function armPending(pending: Record<string, PendingQuestion>, entry: PendingQuestion, signal?: AbortSignal) {
  const directory = Instance.directory
  const { id, automatic, expiry } = entry.info

  // Both timers and cancellation can outlive the request that created or
  // restored this question. Re-enter its active owner, never the abort caller.
  const deadline = automatic ?? expiry
  function finish(expiring: boolean) {
    void Database.runOutsideContext(() =>
      reenterActiveInstance({
        directory,
        admission: "identity",
        ifProjectClosing: "decline",
        fn: async () => {
          if (pending[id] !== entry) return true as const
          if (!expiring) {
            await abandonPending(pending, entry, signal?.reason)
            return true as const
          }
          const result = Database.immediateTransaction(() => {
            const terminal = publication.terminalAt(Instance.project.id, terminalOccurrenceID(id))
            if (terminal) return { terminal }
            const expired = deadlinePublication(entry.info, Date.now())
            if (expired) return { expired }
          })
          if (!result) {
            scheduleExpiry()
            return true as const
          }
          takePending(pending, id)
          if (result.terminal) {
            settlePublishedTerminal(entry, result.terminal)
            return true as const
          }
          const { expired } = result
          if (automatic) for (const waiter of entry.waiters) waiter.resolve(automatic.answers)
          else rejectWaiters(entry, new ExpiredError(expired.terminal))
          await expired.publication.retry()
          if (
            entry.waiters.length === 0 &&
            publication.hasSettledUnfinishedToolQuestion(Instance.project.id, entry.info)
          ) {
            const committed = publication.terminalAt(Instance.project.id, terminalOccurrenceID(id))
            if (committed && committed.type !== "question.abandoned") {
              await sessionExecution.get().resumeQuestion(entry.info, committed, { backgroundLoop: true })
            }
          }
          return true as const
        },
      }),
    ).then(
      (entered) => {
        // Project-deletion admission closure declines detached callbacks while
        // the deletion owner settles pending questions with its own authority.
        // Re-arm quietly in case preflight rolls back; takePending clears this
        // timer immediately once deletion settles the question.
        if (entered === undefined && pending[id] === entry) {
          entry.cancelTimer?.()
          entry.cancelTimer = armDeadlineTimer(Date.now() + 250, () => finish(expiring))
        }
      },
      () => {
        // Delivery can fail after the slot commits. Only an unresolved slot
        // still owns a timer, the original deadline and its physical waiters.
        if (pending[id] === entry) {
          entry.cancelTimer?.()
          entry.cancelTimer = armDeadlineTimer(Date.now() + 250, () => finish(expiring))
        }
        log.error("question terminal publication failed", { requestID: id, outcome: "failed" })
      },
    )
  }

  function scheduleExpiry() {
    if (deadline) entry.cancelTimer = armDeadlineTimer(deadline.timeExpires, () => finish(true))
  }
  scheduleExpiry()
  if (signal && !entry.durableContinuation) {
    const onAbort = () => finish(false)
    entry.detachAbort = () => signal.removeEventListener("abort", onAbort)
    if (signal.aborted) onAbort()
    else signal.addEventListener("abort", onAbort, { once: true })
  }
}

function sameAnswers(left: readonly Answer[], right: readonly Answer[]): boolean {
  if (left.length !== right.length) return false
  return left.every(
    (answer, index) =>
      answer.length === right[index]!.length && answer.every((value, valueIndex) => {
        const other = right[index]![valueIndex]!
        return typeof value === "string" ? value === other : typeof other !== "string" && value.literal === other.literal
      }),
  )
}

export function compareDecision(requestID: string, terminal: TerminalPublication, answers?: Answer[]) {
  if (terminal.type === "question.replied") {
    if (answers && sameAnswers(terminal.properties.answers, answers)) return
    return new AlreadyResolvedError({
      requestID,
      resolution: "replied",
      timeResolved: terminal.properties.timeResolved,
      message: answers
        ? `Question ${requestID} was already answered with different answers`
        : `Question ${requestID} was already answered and cannot be rejected`,
    })
  }
  if (terminal.type === "question.rejected") {
    if (!answers) return
    return new AlreadyResolvedError({
      requestID,
      resolution: "rejected",
      timeResolved: terminal.properties.timeResolved,
      message: `Question ${requestID} was already rejected and cannot be answered`,
    })
  }
  if (terminal.type === "question.expired") return expiredDecision(requestID, terminal.properties.timeExpires)
  if (terminal.type === "question.abandoned") {
    return new RequestAbandonedError({
      requestID,
      origin: terminal.properties.origin,
      timeResolved: terminal.properties.timeResolved,
      message: `Question ${requestID} was abandoned by ${terminal.properties.origin} and can no longer be answered`,
    })
  }
}

export class UnavailableError extends Error {
  constructor() {
    super(
      "No user is connected. Your question remains unanswered. Explain what needs confirmation and leave " +
        "dependent decisions and deliverables pending. Complete only work that is independent of the answer.",
    )
    this.name = QUESTION_UNAVAILABLE
  }
}

export class RejectedError extends Error {
  readonly requestID?: string
  readonly origin = "operator" as const
  readonly timeResolved?: number

  constructor(input?: { requestID: string; timeResolved: number }) {
    super("The user dismissed this question")
    this.name = "QuestionRejectedError"
    this.requestID = input?.requestID
    this.timeResolved = input?.timeResolved
  }
}

export class ExpiredError extends Error {
  readonly timeExpires: number
  readonly timeResolved: number
  readonly requestID: string
  readonly origin = "deadline" as const

  constructor(input: { requestID: string; timeExpires: number; timeResolved: number }) {
    super("The automatic question deadline elapsed without an operator decision")
    this.name = "QuestionExpiredError"
    this.timeExpires = input.timeExpires
    this.timeResolved = input.timeResolved
    this.requestID = input.requestID
  }
}

export async function abandonPending(pending: Record<string, PendingQuestion>, existing: PendingQuestion, reason: unknown) {
  const { id, sessionID } = existing.info
  const slot = terminalOccurrenceID(id)
  const result = Database.immediateTransaction(() => {
    const terminal = publication.terminalAt(Instance.project.id, slot)
    if (terminal) return { terminal }
    return { receipt: Bus.publishOwnedExactInTransaction(Event.Abandoned, {
      sessionID, requestID: id, origin: "infrastructure", timeResolved: Date.now(),
    }, slot) }
  })
  takePending(pending, id)
  if (result.terminal) return settlePublishedTerminal(existing, result.terminal)
  rejectWaiters(existing, reason)
  await result.receipt.retry()
}

export async function publishAbandoned({ id, sessionID }: Request, owner?: { projectID: string; directory: string }) {
  log.warn("question abandoned by infrastructure", { requestID: id })
  const publication = Bus.publishOwnedExact(Event.Abandoned, {
    sessionID,
    requestID: id,
    origin: "infrastructure",
    timeResolved: Date.now(),
  }, terminalOccurrenceID(id), owner)
  await Bus.deliverIfActive(publication)
}
