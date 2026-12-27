import * as publication from "./publication"
import { NamedError } from "@opencorvus-ai/util/error"
import { armDeadlineTimer } from "@/util/deadline-timer"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Instance, reenterActiveInstance, type ProjectDeletionAdmission } from "@/project/instance"
import { Project } from "@/project/project"
import { createInstanceState } from "@/project/instance-state"
import { Database, NotFoundError } from "@/storage/db"
import { Log } from "@/util/log"
import z from "zod"
import { values as objectValues } from "@/util/object"
import {
  Answer as _Answer,
  AskInfo as _AskInfo,
  Expiry as _Expiry,
  findDuplicateQuestionOptionValue as _findDuplicateQuestionOptionValue,
  hasSelectableAnswer as _hasSelectableAnswer,
  Info as _Info,
  Option as _Option,
  Request as _Request,
  QUESTION_UNAVAILABLE,
} from "./types"
import type {
  Answer as _AnswerType,
  AskInfo as _AskInfoType,
  Expiry as _ExpiryType,
  Info as _InfoType,
  Option as _OptionType,
  Request as _RequestType,
} from "./types"
import { InteractionUserInput } from "@/memory/interaction-user-input"

export namespace Question {
  let afterUserOutboxCommitForTest: (() => void) | undefined

  export namespace TestHooks {
    export function failAfterNextUserOutboxCommit(error = new Error("injected post-commit interruption")): Disposable {
      if (afterUserOutboxCommitForTest) throw new Error("Question post-commit interruption hook is already installed")
      afterUserOutboxCommitForTest = () => {
        afterUserOutboxCommitForTest = undefined
        throw error
      }
      return {
        [Symbol.dispose]() {
          afterUserOutboxCommitForTest = undefined
        },
      }
    }
  }

  const log = Log.create({ service: "question" })

  export const Option = _Option
  export type Option = _OptionType

  export const Info = _Info
  export type Info = _InfoType

  export const AskInfo = _AskInfo
  export type AskInfo = _AskInfoType

  export const hasSelectableAnswer = _hasSelectableAnswer

  export const Request = _Request
  export type Request = _RequestType

  // Re-exported from ./types so schema-only consumers (engine/model) can
  // import directly without pulling in Bus/Instance. External callers using
  // the `Question.Answer` namespace form keep working unchanged.
  export const Answer = _Answer
  export type Answer = _AnswerType

  export const Expiry = _Expiry
  export type Expiry = _ExpiryType

  export const Reply = z.object({
    answers: z
      .array(Answer)
      .describe("User answers in order of questions (each answer is an array of selected option values)"),
  })
  export type Reply = z.infer<typeof Reply>

  export const Event = publication.Event
  export type TerminalPublication = publication.TerminalPublication
  export type PublicationFacts = publication.PublicationFacts
  export const publicationHistory = publication.publicationHistory
  export const publicationFacts = publication.publicationFacts

  type QuestionWaiter = {
    resolve: (answers: Answer[]) => void
    reject: (error: unknown) => void
    detachAbort?: () => void
  }

  type PendingQuestion = {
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
  function takePending(pending: Record<string, PendingQuestion>, requestID: string): PendingQuestion | undefined {
    const entry = pending[requestID]
    if (!entry) return
    entry.cancelTimer?.()
    entry.detachAbort?.()
    for (const waiter of entry.waiters) waiter.detachAbort?.()
    delete pending[requestID]
    return entry
  }

  // A durable action can outlive its current tool execution. Only that
  // execution's waiter leaves on handoff. The task owns the question itself.
  function addWaiter(entry: PendingQuestion, waiter: QuestionWaiter, signal?: AbortSignal) {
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

  function rejectWaiters(entry: PendingQuestion, error: unknown) {
    for (const waiter of entry.waiters) waiter.reject(error)
  }

  function settlePublishedTerminal(entry: PendingQuestion, terminal: TerminalPublication) {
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

  const state = createInstanceState(
    async () => {
      const pending: Record<string, PendingQuestion> = {}

      return {
        pending,
      }
    },
    async (s) => {
      // Cancel any pending question timers when the instance is disposed so that
      // late-firing automatic-expiry timers cannot bleed into the next test/run.
      // Preserve an already committed terminal for its physical waiters. A newly
      // abandoned request keeps the existing shutdown policy: its caller has
      // abandoned the await, so disposal does not create another rejection.
      for (const id of Object.keys(s.pending)) {
        const entry = takePending(s.pending, id)
        if (!entry) continue
        if (settleIfCommitted(entry)) continue
        if (entry.durableContinuation) continue
        await publishAbandoned(entry.info)
      }
    },
    "question",
  )

  const QUESTION_MIN_TIMEOUT_MS = 1000

  function questionExpiryMs() {
    const raw = process.env.OPENCORVUS_QUESTION_TIMEOUT_MS
    if (raw === undefined) return 300_000
    const value = Number(raw)
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value <= 0 || !Number.isSafeInteger(Date.now() + value)) {
      throw new RangeError("OPENCORVUS_QUESTION_TIMEOUT_MS must be a finite positive integer in milliseconds")
    }
    return Math.max(value, QUESTION_MIN_TIMEOUT_MS)
  }

  function terminalOccurrenceID(requestID: string) {
    return `bus-occurrence:question-terminal:${requestID}`
  }

  function assertSameQuestionRequest(existing: Request, next: Request) {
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

  function validateQuestions(questions: Info[]) {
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

  function validateAnswers(questions: Info[], answers: Answer[], automatic: boolean) {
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

  function deadlinePublication(request: Request, timeResolved: number) {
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

  function expiredDecision(requestID: string, timeExpires: number) {
    return new AnswerValidationError({
      questionNumber: 1, reason: "expired", message: `Question ${requestID} expired at ${timeExpires}`,
    })
  }

  function armPending(pending: Record<string, PendingQuestion>, entry: PendingQuestion, signal?: AbortSignal) {
    const directory = Instance.directory
    const { id, automatic, expiry } = entry.info

    // Both timers and cancellation can outlive the request that created or
    // restored this question. Re-enter its active owner, never the abort caller.
    function finish(run: (timeResolved: number) => Promise<void>, expiring = false) {
      void Database.runOutsideContext(() =>
        reenterActiveInstance({
          directory,
          admission: "identity",
          fn: async () => {
            if (pending[id] !== entry) return
            const now = Date.now()
            if (expiring && deadline && now < deadline.timeExpires) {
              scheduleExpiry()
              return
            }
            takePending(pending, id)
            try {
              if (!settleIfCommitted(entry)) await run(now)
            } catch (error) {
              if (!settleIfCommitted(entry)) rejectWaiters(entry, error)
              throw error
            }
          },
        }),
      ).catch((error) => {
        if (pending[id] === entry) rejectWaiters(entry, error)
        log.error("question terminal publication failed", { requestID: id, outcome: "failed" })
      })
    }

    const deadline = automatic ?? expiry
    function scheduleExpiry() {
      if (!deadline) return
      entry.cancelTimer = armDeadlineTimer(deadline.timeExpires, () => finish(async (timeResolved) => {
        const result = Database.immediateTransaction(() => deadlinePublication(entry.info, timeResolved))
        if (!result) throw new Error(`Question ${id} deadline changed during publication`)
        await result.publication.retry()
        if (automatic) for (const waiter of entry.waiters) waiter.resolve(automatic.answers)
        else rejectWaiters(entry, new ExpiredError(result.terminal))
      }, true))
    }
    scheduleExpiry()
    if (signal && !entry.durableContinuation) {
      const onAbort = () => finish(() => abandonPending(entry, signal.reason))
      entry.detachAbort = () => signal.removeEventListener("abort", onAbort)
      if (signal.aborted) onAbort()
      else signal.addEventListener("abort", onAbort, { once: true })
    }
  }

  /** Restore the physical waiter/timer from the immutable Question input. No
   * second question.asked fact is emitted: the supplied Request is its owner. */
  export async function restore(request: Request): Promise<void> {
    const exact = Request.parse(request)
    const s = await state()
    const facts = publicationFacts({ projectID: Instance.project.id, sessionID: exact.sessionID, requestID: exact.id })
    assertSameQuestionRequest(facts.request, exact)
    if (facts.terminal) {
      const entry = takePending(s.pending, exact.id)
      if (entry) settlePublishedTerminal(entry, facts.terminal)
      return
    }
    const existing = s.pending[exact.id]
    if (existing) {
      assertSameQuestionRequest(existing.info, exact)
      return
    }
    s.pending[exact.id] = {
      info: exact,
      durableContinuation: true,
      waiters: [],
    }
    armPending(s.pending, s.pending[exact.id])
  }

  export async function ask(input: {
    sessionID: string
    questions: Info[]
    /** The execution owns an ordinary question, or just its waiter on a durable request. */
    signal?: AbortSignal
    requestID?: string
    tool?: { messageID: string; callID: string }
    /** Override automatic expiry in ms. Defaults to OPENCORVUS_QUESTION_TIMEOUT_MS (5min). */
    timeoutMs?: number
    /** Resolve with these real answers at the explicit deadline instead of rejecting. */
    automatic?: {
      timeoutMs: number
      answers: Answer[]
    }
    /** Exact durable unanswered-question deadline reused by recovery callers. */
    expiry?: Expiry | null
    /** Canonical config projection for a newly created ordinary question. */
    expireOnDeadline?: boolean
    /** Exact durable creation time reused by recovery callers. */
    timeCreated?: number
    /** Optional owner admission executed in the exact transaction that accepts
     * the durable question publication. */
    acceptanceEffects?: (db: Database.TxOrDb) => void
    /** Exact durable Bus occurrence for an owner-admitted question. */
    acceptanceOccurrenceID?: string
  }): Promise<Answer[]> {
    input.signal?.throwIfAborted()
    // Isolated executions have no operator. Preserve the actual tool attempt
    // without publishing a request that cannot be answered or inventing a reply.
    if (Project.isReplay(Instance.project.id)) throw new UnavailableError()
    const s = await state()
    input.signal?.throwIfAborted()
    const id = input.requestID ? Identifier.ascending("question", input.requestID) : Identifier.ascending("question")
    validateQuestions(input.questions)
    const automaticTimeout = input.automatic ? Math.max(input.automatic.timeoutMs, QUESTION_MIN_TIMEOUT_MS) : undefined
    if (input.automatic) validateAnswers(input.questions, input.automatic.answers, true)
    if (input.automatic && input.expiry !== undefined) {
      throw new Error(`Question ${id} cannot combine automatic answers with unanswered-question expiry`)
    }
    const existing = s.pending[id]
    const timeCreated = input.timeCreated !== undefined ? input.timeCreated : existing?.info.timeCreated ?? Date.now()
    const expiry = (() => {
      if (input.expiry !== undefined) return input.expiry === null ? undefined : Expiry.parse(input.expiry)
      if (existing) return existing.info.expiry
      if (input.automatic || input.expireOnDeadline === false) return undefined
      const timeoutMs = Math.max(input.timeoutMs ?? questionExpiryMs(), QUESTION_MIN_TIMEOUT_MS)
      return { origin: "deadline" as const, timeoutMs, timeExpires: timeCreated + timeoutMs }
    })()
    log.info("asking", {
      id,
      questions: input.questions.length,
      timeoutMs: automaticTimeout ?? expiry?.timeoutMs,
      automatic: input.automatic !== undefined,
    })

    return new Promise<Answer[]>((resolve, reject) => {
      const automatic = input.automatic
        ? {
            answers: input.automatic.answers,
            timeoutMs: automaticTimeout!,
            timeExpires: existing?.info.automatic?.timeExpires ?? Date.now() + automaticTimeout!,
          }
        : undefined
      // The live waiter and persisted Asked must share the schema's field
      // order and own a snapshot independent of later caller mutations.
      const info = Request.parse({
        id,
        sessionID: input.sessionID,
        timeCreated,
        questions: input.questions,
        tool: input.tool,
        automatic,
        expiry,
      })
      if (existing) {
        assertSameQuestionRequest(existing.info, info)
        addWaiter(existing, { resolve, reject }, input.signal)
        return
      }
      try {
        if (Boolean(input.acceptanceEffects) !== Boolean(input.acceptanceOccurrenceID)) {
          throw new Error(`Question ${id} owner admission requires both effect and exact occurrence identity`)
        }
        Database.immediateTransaction((db) => {
          input.acceptanceEffects?.(db)
          Database.effect(() => {
            const entry: PendingQuestion = {
              info,
              durableContinuation: input.requestID !== undefined,
              waiters: [],
            }
            s.pending[id] = entry
            addWaiter(entry, { resolve, reject }, input.signal)
            Database.runOutsideContext(() => armPending(s.pending, entry, input.signal))
          })
          if (input.acceptanceOccurrenceID)
            Bus.publishOwnedExactInTransaction(Event.Asked, info, input.acceptanceOccurrenceID)
          else Bus.publishOwnedInTransaction(Event.Asked, info)
        })
      } catch (error) {
        reject(error)
      }
    })
  }

  export async function reply(input: {
    requestID: string
    answers: Answer[]
    userInput?: InteractionUserInput
  }): Promise<void> {
    return decide(input.requestID, input.answers, input.userInput)
  }

  export async function reject(requestID: string, userInput?: InteractionUserInput): Promise<void> {
    return decide(requestID, undefined, userInput)
  }

  function sameAnswers(left: readonly Answer[], right: readonly Answer[]): boolean {
    if (left.length !== right.length) return false
    return left.every(
      (answer, index) =>
        answer.length === right[index]!.length && answer.every((value, valueIndex) => value === right[index]![valueIndex]),
    )
  }

  function compareDecision(requestID: string, terminal: TerminalPublication, answers?: Answer[]) {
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

  async function decide(requestID: string, answers?: Answer[], userInput?: InteractionUserInput) {
    const { pending } = await state()
    const slot = terminalOccurrenceID(requestID)
    const result = Database.immediateTransaction(() => {
      const committed = publication.terminalAt(Instance.project.id, slot)
      if (committed) return { committed, conflict: compareDecision(requestID, committed, answers) }
      const entry = pending[requestID]
      if (!entry) throw new NotFoundError({ message: `Question request not found: ${requestID}` })
      const { sessionID } = entry.info
      const timeResolved = Date.now()
      const base = { sessionID, requestID, timeResolved }
      const expired = deadlinePublication(entry.info, timeResolved)
      if (expired) return { entry, ...expired }
      if (answers) validateAnswers(entry.info.questions, answers, false)
      const decision = { ...base, ...(userInput && { userInput }) }
      const published = answers
        ? Bus.publishOwnedExactInTransaction(Event.Replied, { ...decision, answers }, slot)
        : Bus.publishOwnedExactInTransaction(Event.Rejected, { ...decision, origin: "operator" }, slot)
      return { entry, publication: published, timeResolved }
    })
    if (result.committed) {
      const survivor = takePending(pending, requestID)
      if (survivor) settlePublishedTerminal(survivor, result.committed)
      if (result.conflict) throw result.conflict
      return
    }
    const { entry } = result
    const { automatic } = entry.info
    if (!("terminal" in result) && userInput) afterUserOutboxCommitForTest?.()
    takePending(pending, requestID)
    try {
      await result.publication.retry()
    } catch (error) {
      // Subscriber delivery is retriable independently of the committed answer.
      if (!settleIfCommitted(entry)) rejectWaiters(entry, error)
      throw error
    }
    if ("terminal" in result) {
      if (automatic) for (const waiter of entry.waiters) waiter.resolve(automatic.answers)
      else rejectWaiters(entry, new ExpiredError(result.terminal))
      throw expiredDecision(requestID, result.terminal.timeExpires)
    }
    if (answers) for (const waiter of entry.waiters) waiter.resolve(answers)
    else rejectWaiters(entry, new RejectedError({ requestID, timeResolved: result.timeResolved }))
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

  /** End a stopped execution tree, including requests still awaiting recovery.
   * Only the original publication can identify a question without a live waiter. */
  export async function cancelPendingForSessions(input: {
    projectID: string
    sessionIDs: readonly string[]
    reason: string
    projectDeletionAdmission?: ProjectDeletionAdmission
  }): Promise<void> {
    const byDirectory = Map.groupBy(publication.publishedQuestions(input), (item) => item.directory)
    for (const [directory, questions] of byDirectory) {
      const active = await Instance.tryProvideActive({
        directory,
        admission: "identity",
        projectDeletionAdmission: input.projectDeletionAdmission,
        fn: async () => {
          if (Instance.project.id !== input.projectID) throw new Error(`Question owner changed for ${directory}`)
          const { pending } = await state()
          for (const { facts: { request, terminal } } of questions) {
            if (!terminal) {
              await abandon({ request, error: new Error(input.reason) })
              continue
            }
            // An interrupted reply can leave a waiter for an immutable result.
            const entry = pending[request.id]
            if (!entry) continue
            assertSameQuestionRequest(entry.info, request)
            takePending(pending, request.id)
            settlePublishedTerminal(entry, terminal)
          }
          return true
        },
      })
      if (active) continue
      // No local lease survived restart. Recheck each open slot after admission
      // yielded, then commit under its Asked owner without manufacturing a waiter.
      for (const { facts } of questions) {
        if (facts.terminal) continue
        const { request } = facts
        const latest = publicationFacts({
          projectID: input.projectID, sessionID: request.sessionID,
          requestID: request.id, askedOccurrenceID: facts.askedOccurrenceID,
        })
        if (!latest.terminal) await publishAbandoned(request, { projectID: input.projectID, directory })
      }
    }
  }

  export async function abandon(input: { requestID: string; error: unknown } | { request: Request; error: unknown }): Promise<void> {
    const s = await state()
    const id = "request" in input ? input.request.id : input.requestID
    const existing = s.pending[id]
    if ("request" in input) {
      const facts = publicationFacts({ projectID: Instance.project.id, sessionID: input.request.sessionID, requestID: id })
      assertSameQuestionRequest(facts.request, input.request)
      if (!existing) {
        if (!facts.terminal) await publishAbandoned(facts.request)
        return
      }
      assertSameQuestionRequest(existing.info, facts.request)
    }
    if (!existing) throw new NotFoundError({ message: `Question request not found: ${id}` })
    takePending(s.pending, id)
    try {
      if (!settleIfCommitted(existing)) await abandonPending(existing, input.error)
    } catch (error) {
      rejectWaiters(existing, error)
      throw error
    }
  }

  async function abandonPending(existing: PendingQuestion, reason: unknown) {
    await publishAbandoned(existing.info)
    rejectWaiters(existing, reason)
  }

  async function publishAbandoned({ id, sessionID }: Request, owner?: { projectID: string; directory: string }) {
    log.warn("question abandoned by infrastructure", { requestID: id })
    const publication = Bus.publishOwnedExact(Event.Abandoned, {
      sessionID,
      requestID: id,
      origin: "infrastructure",
      timeResolved: Date.now(),
    }, terminalOccurrenceID(id), owner)
    await Bus.deliverIfActive(publication)
  }

  export async function list() {
    return (await pendingSnapshotReader())()
  }

  /**
   * Capture the Project-scoped physical waiter set for a transport callback.
   * Each read projects its original durable Request and accepted terminal;
   * the waiter set is not a second terminal authority or a copied snapshot.
   */
  export async function pendingSnapshotReader(): Promise<() => Request[]> {
    const current = await state()
    const projectID = Instance.project.id
    return () =>
      objectValues(current.pending).flatMap((item) => {
        const facts = publicationFacts({ projectID, sessionID: item.info.sessionID, requestID: item.info.id })
        return facts.terminal ? [] : [facts.request]
      })
  }

  /**
   * Ask the user and return both the formatted LLM-facing summary and the raw
   * answers. Shared by the executor-side QuestionTool and the orchestrator's
   * `question` tool so both code paths render the same final string; the raw
   * `answers` are used by clients such as overlay to re-render the tool card.
   *
   * Explicit rejection and automatic deadline expiry are separate outcomes.
   * Both omit answers, while their status and model-visible text preserve the
   * exact operator or deadline provenance.
   */
  export async function askAndFormat(input: {
    sessionID: string
    questions: Info[]
    signal?: AbortSignal
    tool?: { messageID: string; callID: string }
    requestID?: string
    timeoutMs?: number
  }): Promise<
    | { status: "answered"; output: string; answers: Answer[] }
    | { status: "rejected"; output: string; answers: null; requestID: string }
    | {
        status: "expired"
        output: string
        answers: null
        requestID: string
        timeExpires: number
        timeResolved: number
      }
  > {
    try {
      const config = await Config.get()
      const answers = await ask({
        ...input,
        expireOnDeadline: config.experimental?.auto_question === true,
      })
      const lines = input.questions
        .map((question, index) => {
          const renderedAnswers = (answers[index] ?? []).map((answer) => {
            const option = question.options.find((candidate) => candidate.value === answer)
            return option ? `${option.label} [${option.value}]` : JSON.stringify(answer)
          })
          return `"${question.question}" -> ${renderedAnswers.join(", ") || "(no answer)"}`
        })
        .join("\n")
      return { status: "answered", output: `User answered:\n${lines}`, answers }
    } catch (err) {
      if (err instanceof RejectedError) {
        if (!err.requestID) throw err
        return {
          status: "rejected",
          output: "User dismissed the questions without answering. Decide how to proceed based on available context.",
          answers: null,
          requestID: err.requestID,
        }
      }
      if (err instanceof ExpiredError) {
        return {
          status: "expired",
          output:
            `The automatic question deadline elapsed at ${err.timeExpires} without an operator decision. ` +
            "Continue from the available evidence by choosing a concrete repair action or an explicitly named wait.",
          answers: null,
          requestID: err.requestID,
          timeExpires: err.timeExpires,
          timeResolved: err.timeResolved,
        }
      }
      throw err
    }
  }
}
