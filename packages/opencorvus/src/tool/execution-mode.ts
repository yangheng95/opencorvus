import { InvalidToolResultControlError, toolResultControl } from "@/session/tool-result-control"

export type ToolExecutionMode = "ordinary" | "serialized" | "turn_control_exclusive"
type ToolExecutionModeResolver = (args: unknown) => ToolExecutionMode
// Receipt-dependent tools run after the ordinary batch has durably settled.
// Their invocation still takes the coordinator's serialized slot.
export type ToolExecutionModeDeclaration = ToolExecutionMode | ToolExecutionModeResolver | "after_siblings"

export const TOOL_SELF_COMMITTED_METADATA_KEY = "_tool_self_committed" as const

/** Owned by one invocation, including when its execution starts before stream completion. */
export class ToolResultDelivery {
  #pending: Array<() => void> = []

  onDelivered(publish: () => void) {
    this.#pending.push(publish)
  }

  delivered() {
    if (this.#pending.length === 0) return
    const failures: unknown[] = []
    for (const publish of this.#pending.splice(0)) {
      try {
        publish()
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, "Failed to publish tool result observations")
  }
}

interface ToolCoordinationMeta {
  executionMode?: ToolExecutionModeDeclaration
  decision?: ToolDecisionDeclaration
  repeatCallPolicy?: ToolRepeatCallPolicyResolver
  selfCommittedCompletion?: boolean
}

const coordinationMetaByTool = new WeakMap<object, ToolCoordinationMeta>()

function ensureCoordinationMeta(tool: object): ToolCoordinationMeta {
  let meta = coordinationMetaByTool.get(tool)
  if (!meta) {
    meta = {}
    coordinationMetaByTool.set(tool, meta)
  }
  return meta
}

export function bindToolExecutionMode<T extends object>(tool: T, declaration: ToolExecutionModeDeclaration): T {
  ensureCoordinationMeta(tool).executionMode = declaration
  return tool
}

export function toolExecutionModeOf(tool: object, args?: unknown): ToolExecutionMode {
  const declaration = coordinationMetaByTool.get(tool)?.executionMode
  if (declaration === "after_siblings") return "serialized"
  return typeof declaration === "function" ? declaration(args) : (declaration ?? "ordinary")
}

export function requiresSettledSiblings(tool: object): boolean {
  return coordinationMetaByTool.get(tool)?.executionMode === "after_siblings"
}

/**
 * How a Tool's completion enters the durable decision set of its assistant
 * turn. Declaring it lets the coordinator refuse a combination the reduction
 * would later have to treat as an integrity conflict.
 */
export type ToolDecisionDeclaration = {
  command: string
  /** Whether multiple sibling/sequential calls with the same `command` may coexist in one assistant turn. */
  allowMultipleSameCommand?: boolean
  /** Whether this call reserves a possible decision while it executes. */
  commits: (args: unknown) => boolean
  /** Resolve a potential decision from its actual successful Tool result. */
  completionCommits?: (args: unknown, result: unknown) => boolean
}

export function bindToolDecisionDeclaration<T extends object>(tool: T, declaration: ToolDecisionDeclaration): T {
  ensureCoordinationMeta(tool).decision = declaration
  return tool
}

export function toolDecisionDeclarationOf(tool: object): ToolDecisionDeclaration | undefined {
  return coordinationMetaByTool.get(tool)?.decision
}

export type ToolRepeatCallPolicy = Readonly<{
  softThreshold?: number
  hardThreshold?: number
  /** Canonical arguments for repeat comparison only. Execution retains the requested input. */
  comparisonInput?: Readonly<Record<string, unknown>>
  /** Observable progress of the resource, independent of elapsed time. */
  progressKey?: string
  /**
   * Select observed progress for comparison. Returning undefined means progress is unknown and resets the run.
   * Omit to use the runtime's default normalized output fingerprint; pass `null` to
   * explicitly disable raw-output diffing (e.g. when `progressKey` tracks state and
   * rendered output contains volatile wall-clock durations).
   */
  comparisonOutput?:
    | ((result: {
        readonly output: string
        readonly metadata: Readonly<Record<string, unknown>>
      }) => string | undefined)
    | null
  /**
   * When true, Tier-1 cross-step repetition skips execution instead of executing
   * and appending a post-execution advisory if the result remains unchanged.
   * Useful for expensive idempotent authoring tools (e.g. workbook generation).
   */
  skipOnSoftWarn?: boolean
  liveProcessPoll?: boolean
  softWarningMessage?: (count: number) => string
  hardBreakerMessage?: (count: number) => string
}>

export type ToolRepeatCallPolicyContext = Readonly<{
  sessionID: string
  toolName: string
  args: unknown
}>

export type ToolRepeatCallPolicyResolver = (
  context: ToolRepeatCallPolicyContext,
) => ToolRepeatCallPolicy | undefined

export function bindToolRepeatCallPolicy<T extends object>(tool: T, resolver: ToolRepeatCallPolicyResolver): T {
  ensureCoordinationMeta(tool).repeatCallPolicy = resolver
  return tool
}

export function toolRepeatCallPolicyOf(
  tool: object | undefined,
  context: ToolRepeatCallPolicyContext,
): ToolRepeatCallPolicy | undefined {
  if (!tool) return undefined
  return coordinationMetaByTool.get(tool)?.repeatCallPolicy?.(context)
}

/**
 * Mark a tool whose `execute()` commits its own completed `ToolPart` via CAS
 * before returning to `SessionProcessor` (e.g. monotonic capability reveal).
 * Enables generic replay-idempotent completion verification without hardcoding
 * tool names in the session processor.
 */
export function bindToolSelfCommittedCompletion<T extends object>(tool: T, selfCommitted = true): T {
  ensureCoordinationMeta(tool).selfCommittedCompletion = selfCommitted
  return tool
}

export function isSelfCommittedCompletionTool(tool: object | undefined): boolean {
  if (!tool) return false
  return coordinationMetaByTool.get(tool)?.selfCommittedCompletion === true
}

export function isSelfCommittedToolMetadata(metadata: Record<string, unknown> | undefined): boolean {
  return metadata?.[TOOL_SELF_COMMITTED_METADATA_KEY] === true
}

/** Carry all coordination bindings onto a wrapped Tool in one atomic copy. */
export function copyToolCoordinationBindings<T extends object>(from: object, to: T): T {
  const meta = coordinationMetaByTool.get(from)
  if (meta) {
    coordinationMetaByTool.set(to, { ...meta })
  }
  return to
}

export class ToolTurnExecutionConflictError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ToolTurnExecutionConflictError"
  }
}

type WorkMode = Exclude<ToolExecutionMode, "turn_control_exclusive">
type WorkTicket = { kind?: WorkMode; grant: () => void }
type WorkspaceWork<T> = { mode: WorkMode; execute: () => Promise<T> }
type PrepareWork<T> = () => Promise<WorkspaceWork<T>>
type TurnDecision<T> = {
  command: string
  commits: boolean
  allowMultipleSameCommand?: boolean
  completionCommits?: (result: T) => boolean
}

export class ToolTurnExecutionCoordinator {
  #ordinary = 0
  #serialized = false
  readonly #queue: WorkTicket[] = []
  #exclusivePending = false
  #sealed = false
  #workSettled: Promise<void> = Promise.resolve()
  #resolveWorkSettled: (() => void) | undefined
  #decisionCommand: string | undefined
  #decisionAllowsMultiple = false
  readonly #pendingDecisions = new Map<symbol, { command: string; allowMultipleSameCommand: boolean }>()

  #markWorkActive() {
    if (this.#resolveWorkSettled === undefined) {
      this.#workSettled = new Promise<void>((resolve) => (this.#resolveWorkSettled = resolve))
    }
  }

  #drainQueue() {
    while (this.#queue.length > 0) {
      const head = this.#queue[0]!
      if (!head.kind) break
      if (head.kind === "ordinary") {
        if (this.#serialized) break
        this.#queue.shift()
        this.#ordinary++
        head.grant()
        continue
      }
      if (this.#serialized || this.#ordinary > 0) break
      this.#queue.shift()
      this.#serialized = true
      head.grant()
      break
    }
    if (this.#ordinary === 0 && !this.#serialized && this.#queue.length === 0) {
      this.#resolveWorkSettled?.()
      this.#resolveWorkSettled = undefined
    }
  }

  /**
   * An assistant turn is a persisted Message, not a Provider step.
   *
   * One coordinator is created per resolved Tool surface, and a surface is
   * resolved once per Provider step — but a Task-root assistant Message is
   * deterministic in its input Message and is retained across steps whenever a
   * step ended on tool calls. So the claim below used to reset every step while
   * the durable decision facts kept accumulating under one `assistantMessageID`,
   * and the reduction rejected exactly the combination this class exists to
   * refuse. Seeding from the receipts already on that Message restores the scope
   * the guard was written for, and does it from durable evidence, so a Turn that
   * resumes in a different process is guarded the same way.
   */
  constructor(input?: { committedDecision?: string; committedDecisionAllowsMultiple?: boolean }) {
    this.#decisionCommand = input?.committedDecision
    this.#decisionAllowsMultiple = Boolean(input?.committedDecision && input?.committedDecisionAllowsMultiple)
  }

  /** The decision this turn stands on, whether it was seeded from the Message's
   *  durable receipts or committed by a call on this surface. */
  get committedDecision(): string | undefined {
    return this.#decisionCommand
  }

  /**
   * Refuse a second, conflicting decision in one assistant turn.
   *
   * A turn admits either multiple calls of the same command when both the prior
   * decision and incoming declaration opt into `allowMultipleSameCommand`, or
   * exactly one single decision; anything else is refused while still callable.
   */
  #admitDecision(
    decision: { command: string; commits: boolean; allowMultipleSameCommand?: boolean } | undefined,
  ): symbol | undefined {
    if (!decision?.commits) return undefined
    const pendingFirst = this.#pendingDecisions.values().next().value
    const prior =
      this.#decisionCommand !== undefined
        ? { command: this.#decisionCommand, allowMultipleSameCommand: this.#decisionAllowsMultiple }
        : pendingFirst
    const incomingAllowsMultiple = decision.allowMultipleSameCommand === true
    if (
      prior !== undefined &&
      !(prior.allowMultipleSameCommand && incomingAllowsMultiple && prior.command === decision.command)
    ) {
      const expected = prior.allowMultipleSameCommand
        ? `another ${prior.command}, or no further decision Tool`
        : "no further decision Tool"
      throw new ToolTurnExecutionConflictError(
        `Decision Tool ${decision.command} cannot join an assistant turn that already committed ${prior.command}. ` +
          `Expected: ${expected}. Received: ${decision.command}. ` +
          `End this Turn without another decision — ${prior.command} is already recorded as its decision.`,
      )
    }
    const admission = Symbol(decision.command)
    this.#pendingDecisions.set(admission, {
      command: decision.command,
      allowMultipleSameCommand: incomingAllowsMultiple,
    })
    return admission
  }

  run<T>(
    mode: ToolExecutionMode,
    execute: () => Promise<T>,
    decision?: TurnDecision<T>,
  ): Promise<T> {
    return this.#coordinate({ mode, execute }, decision)
  }

  runPrepared<T>(prepare: PrepareWork<T>): Promise<T> {
    return this.#coordinate(prepare)
  }

  async #coordinate<T>(
    work: WorkspaceWork<T> | { mode: "turn_control_exclusive"; execute: () => Promise<T> } | PrepareWork<T>,
    decision?: TurnDecision<T>,
  ): Promise<T> {
    if (this.#sealed) {
      throw new ToolTurnExecutionConflictError("The assistant turn already committed an exclusive Tool result")
    }
    if (this.#exclusivePending) {
      throw new ToolTurnExecutionConflictError("An exclusive Tool occurrence is already pending in this assistant turn")
    }
    const admission = this.#admitDecision(decision)
    let acquired: ToolExecutionMode | undefined
    try {
      if (typeof work !== "function" && work.mode === "turn_control_exclusive") {
        this.#exclusivePending = true
        acquired = work.mode
        await this.#workSettled
      } else {
        this.#markWorkActive()
        if (
          typeof work !== "function" && !this.#queue.length && !this.#serialized &&
          (work.mode === "ordinary" || this.#ordinary === 0)
        ) {
          if (work.mode === "ordinary") this.#ordinary++
          else this.#serialized = true
        } else {
          // Reserve the original position before an asynchronous hook can change the access mode.
          const ready = Promise.withResolvers<void>()
          const ticket: WorkTicket = { grant: ready.resolve }
          this.#queue.push(ticket)
          if (typeof work === "function") {
            try {
              work = await work()
            } catch (error) {
              this.#queue.splice(this.#queue.indexOf(ticket), 1)
              throw error
            }
          }
          ticket.kind = work.mode
          this.#drainQueue()
          await ready.promise
        }
        acquired = work.mode
      }
      if (this.#sealed) {
        throw new ToolTurnExecutionConflictError(acquired === "turn_control_exclusive"
          ? "The assistant turn committed Tool control while exclusive work waited"
          : "The assistant turn already committed an exclusive Tool result")
      }
      const result = await work.execute()
      const metadata = result && typeof result === "object" ? (result as { metadata?: unknown }).metadata : undefined
      if (toolResultControl(metadata)) {
        this.#sealed = true
        if (acquired !== "turn_control_exclusive") {
          throw new ToolTurnExecutionConflictError(
            "A Tool that returns turn control must declare turn_control_exclusive execution",
          )
        }
      }
      if (decision?.commits && (!decision.completionCommits || decision.completionCommits(result))) {
        this.#decisionCommand = decision.command
        this.#decisionAllowsMultiple = decision.allowMultipleSameCommand === true
      }
      return result
    } catch (error) {
      if (error instanceof InvalidToolResultControlError && error.committedControl) this.#sealed = true
      throw error
    } finally {
      if (admission) this.#pendingDecisions.delete(admission)
      if (acquired === "turn_control_exclusive") this.#exclusivePending = false
      else {
        if (acquired === "ordinary") this.#ordinary--
        if (acquired === "serialized") this.#serialized = false
        this.#drainQueue()
      }
    }
  }
}
