import { NamedError } from "@opencorvus-ai/util/error"
import { armDeadlineTimer } from "@/util/deadline-timer"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { BusPublicationOutboxTable } from "@/bus/bus.sql"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Instance, reenterActiveInstance, type ProjectDeletionAdmission } from "@/project/instance"
import { Project } from "@/project/project"
import { createInstanceState } from "@/project/instance-state"
import { Database, NotFoundError, and, eq, sql } from "@/storage/db"
import { inArray } from "drizzle-orm"
import { Log } from "@/util/log"
import z from "zod"
import { values as objectValues } from "@/util/object"
import { Answer as _Answer, Expiry as _Expiry, Info as _Info, Option as _Option, Request as _Request, QUESTION_UNAVAILABLE } from "./types"
import type {
  Answer as _AnswerType,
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

  export const Event = {
    Asked: BusEvent.define("question.asked", Request),
    Replied: BusEvent.define(
      "question.replied",
      z.object({
        sessionID: z.string(),
        requestID: z.string(),
        answers: z.array(Answer),
        timeResolved: z.number().int().positive(),
        automatic: z.boolean().optional(),
        userInput: InteractionUserInput.optional(),
      }),
    ),
    Rejected: BusEvent.define(
      "question.rejected",
      z.object({
        sessionID: z.string(),
        requestID: z.string(),
        origin: z.literal("operator"),
        timeResolved: z.number().int().positive(),
        userInput: InteractionUserInput.optional(),
      }),
    ),
    Expired: BusEvent.define(
      "question.expired",
      z.object({
        sessionID: z.string(),
        requestID: z.string(),
        origin: z.literal("deadline"),
        timeExpires: z.number().int().positive(),
        timeResolved: z.number().int().positive(),
      }),
    ),
    Abandoned: BusEvent.define(
      "question.abandoned",
      z.object({
        sessionID: z.string(),
        requestID: z.string(),
        origin: z.literal("infrastructure"),
        timeResolved: z.number().int().positive(),
      }),
    ),
  }

  export type TerminalPublication =
    | { type: "question.replied"; occurrenceID: string; properties: z.output<typeof Event.Replied.properties> }
    | { type: "question.rejected"; occurrenceID: string; properties: z.output<typeof Event.Rejected.properties> }
    | { type: "question.expired"; occurrenceID: string; properties: z.output<typeof Event.Expired.properties> }
    | { type: "question.abandoned"; occurrenceID: string; properties: z.output<typeof Event.Abandoned.properties> }

  export type PublicationFacts = { request: Request; askedOccurrenceID: string; terminal?: TerminalPublication }

  /** Original publication identities for this exact admitted Session set. */
  export function publicationHistory(input: { projectID: string; sessionIDs: readonly string[] }): PublicationFacts[] {
    return publishedQuestions(input).map(({ facts }) => facts)
  }

  const terminalTypes = [Event.Replied.type, Event.Rejected.type, Event.Expired.type, Event.Abandoned.type]

  function parseTerminal(row: typeof BusPublicationOutboxTable.$inferSelect): TerminalPublication {
    const occurrenceID = row.occurrence_id
    switch (row.event_type) {
      case Event.Replied.type:
        return { type: Event.Replied.type, occurrenceID, properties: Event.Replied.properties.parse(row.properties) }
      case Event.Rejected.type:
        return { type: Event.Rejected.type, occurrenceID, properties: Event.Rejected.properties.parse(row.properties) }
      case Event.Expired.type:
        return { type: Event.Expired.type, occurrenceID, properties: Event.Expired.properties.parse(row.properties) }
      case Event.Abandoned.type:
        return { type: Event.Abandoned.type, occurrenceID, properties: Event.Abandoned.properties.parse(row.properties) }
      default:
        throw new Error(`Unsupported Question terminal event ${row.event_type}`)
    }
  }

  function publishedQuestions(input: { projectID: string; sessionIDs: readonly string[] }) {
    if (input.sessionIDs.length === 0) return []
    // One statement gives every request and terminal the same read boundary,
    // independent of event delivery order or the size of the Session tree.
    const rows = Database.use((db) =>
      db.select().from(BusPublicationOutboxTable).where(and(
        eq(BusPublicationOutboxTable.project_id, input.projectID),
        inArray(BusPublicationOutboxTable.event_type, [Event.Asked.type, ...terminalTypes]),
        sql`json_extract(${BusPublicationOutboxTable.properties}, '$.sessionID') IN (SELECT value FROM json_each(${JSON.stringify(input.sessionIDs)}))`,
      )).all(),
    )
    const asked: { facts: PublicationFacts; directory: string }[] = []
    const terminals = new Map<string, TerminalPublication>()
    const key = (sessionID: string, requestID: string) => `${sessionID}\0${requestID}`
    for (const row of rows) {
      if (row.event_type === Event.Asked.type) {
        const request = Request.parse(row.properties)
        asked.push({ facts: { request, askedOccurrenceID: row.occurrence_id }, directory: row.directory })
        continue
      }
      const terminal = parseTerminal(row)
      const { sessionID, requestID } = terminal.properties
      const id = key(sessionID, requestID)
      if (terminals.has(id)) throw new Error(`Question ${requestID} has conflicting terminal publication identities`)
      terminals.set(id, terminal)
    }
    for (const { facts } of asked) {
      const terminal = terminals.get(key(facts.request.sessionID, facts.request.id))
      if (terminal) facts.terminal = terminal
    }
    return asked
  }

  /** Read the original publication facts, including terminal-first delivery.
   * The physical waiter map is not an independent terminal authority. */
  export function publicationFacts(input: {
    projectID: string
    sessionID: string
    requestID: string
    askedOccurrenceID?: string
    terminalOccurrenceID?: string
  }): PublicationFacts {
    return Database.use((db) => {
      const asked = db
        .select()
        .from(BusPublicationOutboxTable)
        .where(
          input.askedOccurrenceID
            ? eq(BusPublicationOutboxTable.occurrence_id, input.askedOccurrenceID)
            : and(
                eq(BusPublicationOutboxTable.project_id, input.projectID),
                eq(BusPublicationOutboxTable.event_type, Event.Asked.type),
                sql`json_extract(${BusPublicationOutboxTable.properties}, '$.id') = ${input.requestID}`,
                sql`json_extract(${BusPublicationOutboxTable.properties}, '$.sessionID') = ${input.sessionID}`,
              ),
        )
        .limit(2)
        .all()
      if (asked.length !== 1)
        throw new Error(`Question ${input.requestID} requires one original Asked publication; found ${asked.length}`)
      const source = asked[0]!
      if (source.project_id !== input.projectID || source.event_type !== Event.Asked.type) {
        throw new Error(`Question ${input.requestID} Asked publication has a different Project or event owner`)
      }
      const request = Request.parse(source.properties)
      if (request.id !== input.requestID || request.sessionID !== input.sessionID) {
        throw new Error(`Question ${input.requestID} Asked publication has a different Request or Session owner`)
      }
      const terminals = db
        .select()
        .from(BusPublicationOutboxTable)
        .where(
          and(
            eq(BusPublicationOutboxTable.project_id, input.projectID),
            inArray(BusPublicationOutboxTable.event_type, terminalTypes),
            sql`json_extract(${BusPublicationOutboxTable.properties}, '$.requestID') = ${input.requestID}`,
            sql`json_extract(${BusPublicationOutboxTable.properties}, '$.sessionID') = ${input.sessionID}`,
          ),
        )
        .limit(2)
        .all()
      if (terminals.length > 1)
        throw new Error(`Question ${input.requestID} has conflicting terminal publication identities`)
      const row = terminals[0]
      if (!row) {
        if (input.terminalOccurrenceID)
          throw new Error(`Question ${input.requestID} terminal publication ${input.terminalOccurrenceID} is missing`)
        return { request, askedOccurrenceID: source.occurrence_id }
      }
      if (input.terminalOccurrenceID && row.occurrence_id !== input.terminalOccurrenceID) {
        throw new Error(`Question ${input.requestID} terminal publication differs from its actual occurrence`)
      }
      return { request, askedOccurrenceID: source.occurrence_id, terminal: parseTerminal(row) }
    })
  }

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
      for (const value of selected) {
        const option = question.options.find((candidate) => candidate.value === value)
        if (option) {
          if (option.disabled) {
            invalid(index + 1, `references unavailable option "${value}"`)
          }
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

  function armPending(pending: Record<string, PendingQuestion>, entry: PendingQuestion, signal?: AbortSignal) {
    const directory = Instance.directory
    const { id, sessionID, automatic, expiry } = entry.info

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
              rejectWaiters(entry, error)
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
        if (automatic) {
          const publication = Bus.publishOwnedExact(Event.Replied, {
            sessionID,
            requestID: id,
            answers: automatic.answers,
            timeResolved,
            automatic: true,
          }, terminalOccurrenceID(id))
          await publication.retry()
          for (const waiter of entry.waiters) waiter.resolve(automatic.answers)
          log.info("replied", { requestID: id, answerCount: automatic.answers.length, source: "automatic", outcome: "published" })
        } else if (expiry) {
          const terminal = { requestID: id, timeExpires: expiry.timeExpires, timeResolved }
          const publication = Bus.publishOwnedExact(Event.Expired, {
            sessionID,
            origin: expiry.origin,
            ...terminal,
          }, terminalOccurrenceID(id))
          await publication.retry()
          rejectWaiters(entry, new ExpiredError(terminal))
        }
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
    if (facts.request.timeCreated !== exact.timeCreated)
      throw new Error(`Question ${exact.id} restore changed its original creation time`)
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
    const automaticTimeout = input.automatic ? Math.max(input.automatic.timeoutMs, QUESTION_MIN_TIMEOUT_MS) : undefined
    if (input.automatic) validateAnswers(input.questions, input.automatic.answers, true)
    if (input.automatic && input.expiry !== undefined) {
      throw new Error(`Question ${id} cannot combine automatic answers with unanswered-question expiry`)
    }
    const existing = s.pending[id]
    const expireOnDeadline = existing
      ? existing.info.expiry !== undefined
      : input.expiry !== undefined
        ? input.expiry !== null
        : !input.automatic && input.expireOnDeadline !== false
    const timeout = Math.max(input.timeoutMs ?? input.expiry?.timeoutMs ?? questionExpiryMs(), QUESTION_MIN_TIMEOUT_MS)
    const timeCreated = existing?.info.timeCreated ?? input.timeCreated ?? Date.now()
    const expiry =
      existing?.info.expiry ??
      (input.expiry === null
        ? undefined
        : (input.expiry ??
          (expireOnDeadline
            ? { origin: "deadline" as const, timeoutMs: timeout, timeExpires: timeCreated + timeout }
            : undefined)))
    if (input.expiry) Expiry.parse(input.expiry)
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
    const s = await state()
    const pending = s.pending[input.requestID]
    if (!pending) {
      log.warn("reply for unknown request", { requestID: input.requestID })
      throw new NotFoundError({ message: `Question request not found: ${input.requestID}` })
    }
    validateAnswers(pending.info.questions, input.answers, false)
    const resolution = { requestID: input.requestID, answerCount: input.answers.length, source: "user" }
    const timeResolved = Date.now()
    let existing: PendingQuestion | undefined
    try {
      let publication: Bus.Publication | undefined
      if (input.userInput) {
        publication = Bus.publishOwnedExact(Event.Replied, {
          sessionID: pending.info.sessionID,
          requestID: pending.info.id,
          answers: input.answers,
          timeResolved,
          userInput: input.userInput,
        }, terminalOccurrenceID(pending.info.id))
        afterUserOutboxCommitForTest?.()
      } else {
        publication = Bus.publishOwnedExact(Event.Replied, {
          sessionID: pending.info.sessionID,
          requestID: pending.info.id,
          answers: input.answers,
          timeResolved,
        }, terminalOccurrenceID(pending.info.id))
      }
      // Do not claim the in-memory question until the user-authored terminal
      // occurrence is durably committed. A failed source transaction therefore
      // leaves the original waiter, deadline, and retry target intact.
      existing = takePending(s.pending, input.requestID)
      if (!existing) throw new Error(`Question request ${input.requestID} changed during reply commit`)
      if (publication) await publication.retry()
      for (const waiter of existing.waiters) waiter.resolve(input.answers)
      log.info("replied", { ...resolution, outcome: "published" })
    } catch (error) {
      log.warn("reply failed", { ...resolution, outcome: "failed" })
      if (existing) rejectWaiters(existing, error)
      throw error
    }
  }

  export async function reject(requestID: string, userInput?: InteractionUserInput): Promise<void> {
    const s = await state()
    const pending = s.pending[requestID]
    if (!pending) {
      log.warn("reject for unknown request", { requestID })
      throw new NotFoundError({ message: `Question request not found: ${requestID}` })
    }
    log.info("rejected", { requestID })
    const timeResolved = Date.now()
    let existing: PendingQuestion | undefined
    try {
      let publication: Bus.Publication | undefined
      if (userInput) {
        publication = Bus.publishOwnedExact(Event.Rejected, {
          sessionID: pending.info.sessionID,
          requestID: pending.info.id,
          origin: "operator",
          timeResolved,
          userInput,
        }, terminalOccurrenceID(pending.info.id))
        afterUserOutboxCommitForTest?.()
      } else {
        publication = Bus.publishOwnedExact(Event.Rejected, {
          sessionID: pending.info.sessionID,
          requestID: pending.info.id,
          origin: "operator",
          timeResolved,
        }, terminalOccurrenceID(pending.info.id))
      }
      existing = takePending(s.pending, requestID)
      if (!existing) throw new Error(`Question request ${requestID} changed during reject commit`)
      if (publication) await publication.retry()
      rejectWaiters(existing, new RejectedError({ requestID: existing.info.id, timeResolved }))
    } catch (error) {
      if (existing) rejectWaiters(existing, error)
      throw error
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

  /** End a stopped execution tree, including requests still awaiting recovery.
   * Only the original publication can identify a question without a live waiter. */
  export async function cancelPendingForSessions(input: {
    projectID: string
    sessionIDs: readonly string[]
    reason: string
    projectDeletionAdmission?: ProjectDeletionAdmission
  }): Promise<void> {
    const byDirectory = Map.groupBy(publishedQuestions(input), (item) => item.directory)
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
