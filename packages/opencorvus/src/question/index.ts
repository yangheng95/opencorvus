import * as publication from "./publication"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Instance, type ProjectDeletionAdmission } from "@/project/instance"
import { runWithInitializedIndependentProject } from "@/project/independent-project-execution"
import { Filesystem } from "@/util/filesystem"
import { Project } from "@/project/project"
import { Database, NotFoundError } from "@/storage/db"
import { sessionExecution } from "@/application/execution"
import { Log } from "@/util/log"
import z from "zod"
import { values as objectValues } from "@/util/object"
import {
  Answer as _Answer, AskInfo as _AskInfo, Expiry as _Expiry, hasSelectableAnswer as _hasSelectableAnswer,
  Info as _Info, Option as _Option, Request as _Request,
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
import * as lifecycle from "./pending-lifecycle"
import {
  type PendingQuestion, takePending, addWaiter, rejectWaiters, settlePublishedTerminal, state,
  QUESTION_MIN_TIMEOUT_MS, questionExpiryMs, terminalOccurrenceID, assertSameQuestionRequest,
  validateQuestions, validateAnswers, deadlinePublication, expiredDecision, armPending, compareDecision,
  abandonPending, publishAbandoned,
} from "./pending-lifecycle"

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

  export const Reply = z
    .object({
      answers: z
        .array(Answer)
        .describe("User answers in question order, preserving selections and custom text"),
    })
    .strict()
  export type Reply = z.infer<typeof Reply>

  export const Event = publication.Event
  export type TerminalPublication = publication.TerminalPublication
  export type PublicationFacts = publication.PublicationFacts
  export const publicationHistory = publication.publicationHistory
  export const publicationFacts = publication.publicationFacts

  export import UnavailableError = lifecycle.UnavailableError
  export import RejectedError = lifecycle.RejectedError
  export import ExpiredError = lifecycle.ExpiredError
  export const AnswerValidationError = lifecycle.AnswerValidationError
  export const AlreadyResolvedError = lifecycle.AlreadyResolvedError
  export const RequestAbandonedError = lifecycle.RequestAbandonedError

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
    const existing = Object.hasOwn(s.pending, exact.id) ? s.pending[exact.id] : undefined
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
      answers: string[][]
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
    const existing = Object.hasOwn(s.pending, id) ? s.pending[id] : undefined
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

  async function decide(requestID: string, answers?: Answer[], userInput?: InteractionUserInput): Promise<void> {
    const { pending } = await state()
    if (!Object.hasOwn(pending, requestID)) {
      const callerProjectID = Instance.project.id
      const ownerDirectory = publication.askedOwnerDirectory(callerProjectID, requestID)
      if (ownerDirectory && Filesystem.resolve(ownerDirectory) !== Filesystem.resolve(Instance.directory)) {
        const runInOwner = async () => {
          if (Instance.project.id !== callerProjectID) {
            throw new NotFoundError({ message: `Question request not found: ${requestID}` })
          }
          await decideInCurrentInstance(requestID, answers, userInput)
          return true as const
        }
        const active = await Instance.tryProvideActive({
          directory: ownerDirectory,
          fn: runInOwner,
        })
        if (active) return
        await runWithInitializedIndependentProject({
          directory: ownerDirectory,
          fn: runInOwner,
        })
        return
      }
    }
    await decideInCurrentInstance(requestID, answers, userInput)
  }

  async function decideInCurrentInstance(requestID: string, answers?: Answer[], userInput?: InteractionUserInput) {
    const { pending } = await state()
    const slot = terminalOccurrenceID(requestID)
    const result = Database.immediateTransaction(() => {
      const committed = publication.terminalAt(Instance.project.id, slot)
      if (committed) return { committed, conflict: compareDecision(requestID, committed, answers) }
      const entry = Object.hasOwn(pending, requestID) ? pending[requestID] : undefined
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
      if (result.committed.type !== "question.abandoned") {
        const facts = publication.publicationFacts({
          projectID: Instance.project.id,
          sessionID: result.committed.properties.sessionID,
          requestID,
        })
        if (publication.hasSettledUnfinishedToolQuestion(Instance.project.id, facts.request)) {
          await sessionExecution.get().resumeQuestion(facts.request, result.committed, { backgroundLoop: true })
        }
      }
      return
    }
    const { entry } = result
    const { automatic } = entry.info
    if (!("terminal" in result) && userInput) afterUserOutboxCommitForTest?.()
    takePending(pending, requestID)
    if ("terminal" in result) {
      if (automatic) for (const waiter of entry.waiters) waiter.resolve(automatic.answers)
      else rejectWaiters(entry, new ExpiredError(result.terminal))
    } else if (answers) {
      for (const waiter of entry.waiters) waiter.resolve(answers)
    } else {
      rejectWaiters(entry, new RejectedError({ requestID, timeResolved: result.timeResolved }))
    }
    await result.publication.retry()
    if (
      entry.waiters.length === 0 &&
      publication.hasSettledUnfinishedToolQuestion(Instance.project.id, entry.info)
    ) {
      const committed = publication.terminalAt(Instance.project.id, slot)
      if (committed && committed.type !== "question.abandoned") {
        await sessionExecution.get().resumeQuestion(entry.info, committed, { backgroundLoop: true })
      }
    }
    if ("terminal" in result) throw expiredDecision(requestID, result.terminal.timeExpires)
  }

  /**
   * Restore any undecided recoverable `question` tool calls across Standalone,
   * Mission, and Task owners into pending state and finish settling any tool
   * calls whose reply/reject/expiry already committed before a crash.
   */
  export async function recoverToolQuestions(): Promise<{
    resumed: number
    live: number
    retryable: number
  }> {
    const projectID = Instance.project.id
    const outcome = { resumed: 0, live: 0, retryable: 0 }
    // Ensure instance state loads undecided tool questions and arms original timers.
    await state()
    const settled = Database.readSnapshot((db) =>
      publication.settledUnfinishedToolQuestions(db, { projectID }),
    )
    for (const { request, terminal } of settled) {
      if (terminal.type === "question.abandoned") continue
      try {
        const result = await sessionExecution.get().resumeQuestion(request, terminal, { backgroundLoop: true })
        if (result === "resumed") outcome.resumed++
        else if (result === "live") outcome.live++
      } catch (error) {
        outcome.retryable++
        log.error("tool question continuation recovery failed", {
          projectID,
          requestID: request.id,
          error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        })
      }
    }
    return outcome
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
            const entry = Object.hasOwn(pending, request.id) ? pending[request.id] : undefined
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
    const existing = Object.hasOwn(s.pending, id) ? s.pending[id] : undefined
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
    await abandonPending(s.pending, existing, input.error)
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

  export function formatAnsweredOutput(questions: Info[], answers: Answer[]): string {
    const lines = questions
      .map((question, index) => {
        const renderedAnswers = (answers[index] ?? []).map((answer) => {
          if (typeof answer !== "string") return JSON.stringify(answer.literal)
          const option = question.options.find((candidate) => candidate.value === answer)
          return option ? `${option.label} [${option.value}]` : JSON.stringify(answer)
        })
        return `"${question.question}" -> ${renderedAnswers.join(", ") || "(no answer)"}`
      })
      .join("\n")
    return `User answered:\n${lines}`
  }

  export function formatQuestionToolResult(
    questions: Info[],
    terminal: Exclude<TerminalPublication, { type: "question.abandoned" }>,
  ): {
    title: string
    output: string
    metadata: Record<string, unknown>
  } {
    const title = `Asked ${questions.length} question${questions.length > 1 ? "s" : ""}`
    if (terminal.type === "question.replied") {
      return {
        title,
        output: formatAnsweredOutput(questions, terminal.properties.answers),
        metadata: {
          status: "answered",
          answers: terminal.properties.answers,
        },
      }
    }
    if (terminal.type === "question.rejected") {
      return {
        title,
        output: "User dismissed the questions without answering. Decide how to proceed based on available context.",
        metadata: {
          status: "rejected",
          answers: null,
        },
      }
    }
    return {
      title,
      output:
        `The automatic question deadline elapsed at ${terminal.properties.timeExpires} without an operator decision. ` +
        "Continue from the available evidence by choosing a concrete repair action or an explicitly named wait.",
      metadata: {
        status: "expired",
        answers: null,
        requestID: terminal.properties.requestID,
        timeExpires: terminal.properties.timeExpires,
        timeResolved: terminal.properties.timeResolved,
      },
    }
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
      return { status: "answered", output: formatAnsweredOutput(input.questions, answers), answers }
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
