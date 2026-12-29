import { sessionExecution } from "@/application/execution"
import path from "path"
import { provideInitializedProjectExecution } from "../project/independent-project-execution"
import { Filesystem } from "@/util/filesystem"
import { ShellOutputAccumulator, shellMetadataOutput } from "@/shell/output"
import { ToolLiveMetadataSink } from "@/tool/live-metadata-sink"
import { materializeToolResultInlineAttachments } from "@/tool/result-attachment-materialization"
import z from "zod"
import { Identifier } from "../id/id"
import { Message } from "./message"
import { MessageStore } from "./message-store"
import { Database } from "@/storage/db"
import {
  assertSessionExecutionNotArchived,
  assertSessionExecutionNotArchivedInTransaction,
} from "./archive-target"
import { Session } from "."
import { Instance } from "../project/instance"
import { Snapshot } from "@/snapshot"
import { Plugin } from "../plugin"
import { defer } from "../util/defer"
import { ulid } from "ulid"
import { Shell } from "@/shell/shell"
import { shellResultOutput } from "@opencorvus-ai/util/shell-result"
import { PidGuard } from "@/shell/pid-guard"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { SessionPromptState } from "./prompt/state"
import { SessionStatus } from "./status"
import { publishSettledSessionTerminalStatusInCurrentProject } from "./status-publication"
import { ensureTaskMessageProtocolBridge } from "@/orchestrator/protocol/message-bridge"
import { gitCeilingEnvForWorktree } from "@/worktree/git-ceiling"
import { SessionContext } from "./context"
import { ConfigCandidateValidationError } from "@/config/candidate-error"
import { EffectiveConfig } from "@/config/effective"
import { PermissionAuthority } from "@/permission/authority"
import { PermissionPolicyRules } from "@/permission/policy-rules"
import { Sandbox } from "@/sandbox"
import { SessionRuntimeContractStore } from "./runtime-contract"
import { LocalEnvironment } from "@/config/local-environment"
import { sanitizeShellEnvironment, windowsShellInteropEnv } from "@/shell/environment"
import { prepareSandboxLaunch } from "@/shell/sandbox-launch"
import { DEFAULT_BASH_TIMEOUT_MS } from "@/shell/timeout"
import { createToolExecutionDeadline } from "@/tool/execution-deadline"
import { shellCommandAnalysis } from "@/permission/shell-scope"
import { resolveSessionExecutionAuthority, runtimeExecutionOwner } from "@/engine/task-session-lineage"
import { ProjectMemory } from "@/memory/project-memory"
import {
  currentRuntimeProcessOccurrence,
  observedProcessOccurrence,
  type RuntimeProcessOccurrenceInfo,
} from "@/runtime/process-occurrence"
import { executionInterruptionFailure } from "@/engine/execution-interruption"
import {
  failureOccurrenceAnchor,
  renderToolFailureCause,
  toolFailureCauseFromMessageError,
  toolFailureCauseFromUnknown,
  type ToolFailureCause,
} from "./tool-failure-cause"
import {
  ControlLeaseFenceLostError,
  acquireControlLease,
  assertControlLeaseInTransaction,
  releaseControlLeaseInTransaction,
  releaseControlLeaseOnErrorPath,
  renewControlLease,
} from "@/engine/control-lease"

export namespace SessionShell {
  const { log, state, startExclusive, finish } = SessionPromptState
  const PROCESS_OWNERSHIP_METADATA_KEY = "sessionShellProcessOwnership"
  const CHILD_PROCESS_OCCURRENCE_METADATA_KEY = "sessionShellChildProcessOccurrence"
  const SHELL_LEASE_MILLISECONDS = 30_000
  const SHELL_LEASE_RENEWAL_MILLISECONDS = 5_000
  export const TestHooks: {
    afterPromptOwnerAcquired?: (input: { sessionID: string }) => void | Promise<void>
  } = {}
  const RuntimeProcessOccurrence = z
    .object({
      pid: z.number().int().positive(),
      processInstanceID: z.string().min(1),
      occurrenceID: z.string().min(1),
    })
    .strict()
  const PersistedProcessOwner = z
    .object({
      version: z.literal(1),
      owner: RuntimeProcessOccurrence,
      leaseID: z.string().min(1),
      leaseOwnerOccurrenceID: z.string().min(1),
    })
    .strict()
  export type ProcessOwnership = z.infer<typeof PersistedProcessOwner> & {
    child?: RuntimeProcessOccurrenceInfo
  }

  function ownershipMetadata(
    owner: RuntimeProcessOccurrenceInfo,
    lease: { leaseID: string; ownerOccurrenceID: string },
  ) {
    return PersistedProcessOwner.parse({
      version: 1,
      owner,
      leaseID: lease.leaseID,
      leaseOwnerOccurrenceID: lease.ownerOccurrenceID,
    })
  }

  export function processOwnershipMetadata(
    owner: RuntimeProcessOccurrenceInfo,
    lease: { leaseID: string; ownerOccurrenceID: string },
  ): Record<string, z.infer<typeof PersistedProcessOwner>> {
    return { [PROCESS_OWNERSHIP_METADATA_KEY]: ownershipMetadata(owner, lease) }
  }

  export function processChildOwnershipMetadata(
    child: RuntimeProcessOccurrenceInfo,
  ): Record<string, RuntimeProcessOccurrenceInfo> {
    return { [CHILD_PROCESS_OCCURRENCE_METADATA_KEY]: RuntimeProcessOccurrence.parse(child) }
  }

  export function leaseIDForPart(partID: string): string {
    return Identifier.deterministic("call", `session-shell-lease\0${partID}`)
  }

  export function processOwnership(part: Message.ToolPart): ProcessOwnership | undefined {
    const parsed = PersistedProcessOwner.safeParse(part.metadata?.[PROCESS_OWNERSHIP_METADATA_KEY])
    // Copies carry historical observations, never the original request's live child.
    if (!parsed.success || parsed.data.leaseID !== leaseIDForPart(part.id) ||
      parsed.data.leaseOwnerOccurrenceID !== part.callID) return undefined
    const child = RuntimeProcessOccurrence.safeParse(
      part.state.status === "running" ? part.state.metadata?.[CHILD_PROCESS_OCCURRENCE_METADATA_KEY] : undefined,
    )
    return child.success ? { ...parsed.data, child: child.data } : parsed.data
  }

  async function publishTerminal(message: Message.Assistant, failure?: ToolFailureCause): Promise<void> {
    const error = message.error?.data.message ?? (failure ? renderToolFailureCause(failure) : undefined)
    await publishSettledSessionTerminalStatusInCurrentProject({
      session: await Session.get(message.sessionID),
      inputMessageID: message.parentID,
      status: {
        type: "terminal",
        reason: Message.AbortedError.isInstance(message.error) || Message.AbortedError.isInstance(failure)
          ? "aborted"
          : message.error || failure ? "error" : "completed",
        ...(error ? { error } : {}),
        final_message_id: message.id,
      },
    })
  }

  async function settleOwnedTerminal(input: {
    message: Message.Assistant
    part: Message.ToolPart
    ownership: ProcessOwnership
    patchPart?: Message.PatchPart
  }): Promise<Message.WithParts> {
    let fencedAt = 0
    const settled = Session.updateMessageAndPartWithCommit(
      {
        info: input.message,
        part: input.part,
        ...(input.patchPart ? { extraParts: [input.patchPart] } : {}),
      },
      (db) => {
        fencedAt = Date.now()
        assertControlLeaseInTransaction(db, {
          target: "session_shell",
          targetID: input.part.id,
          leaseID: input.ownership.leaseID,
          ownerOccurrenceID: input.ownership.leaseOwnerOccurrenceID,
          now: fencedAt,
        })
      },
      (db) => {
        const released = releaseControlLeaseInTransaction(db, {
          target: "session_shell",
          targetID: input.part.id,
          leaseID: input.ownership.leaseID,
          ownerOccurrenceID: input.ownership.leaseOwnerOccurrenceID,
          now: fencedAt,
        })
        if (!released) throw new ControlLeaseFenceLostError(`Session shell ${input.part.id} lost its terminal lease`)
      },
    )
    await publishTerminal(input.message, input.part.state.status === "error" ? input.part.state.failure : undefined)
    return { info: settled.info, parts: [settled.part, ...settled.extraParts] }
  }

  async function settleCaughtExecutionFailure(input: {
    message: Message.Assistant
    part: Message.ToolPart
    ownership: ProcessOwnership
    error: unknown
    timeout?: { reason: DOMException; metadata?: Record<string, unknown> }
    patchPart?: Message.PatchPart
  }): Promise<Message.WithParts> {
    const now = Date.now()
    const error = Message.fromError(input.timeout?.reason ?? input.error, { providerID: input.message.providerID })
    const failureContext = {
      originSite: "SessionShell.shell",
      classification: "tool-execution" as const,
      data: {
        sessionID: input.message.sessionID,
        messageID: input.message.id,
        toolPartID: input.part.id,
        callID: input.part.callID,
      },
    }
    let completedAt = now
    let failedPart = input.part
    if (input.part.state.status === "pending" || input.part.state.status === "running") {
      const time = Message.completedToolTime(input.part.state.time.start, now)
      failedPart = {
        ...input.part,
        state: {
          status: "error",
          input: input.part.state.input,
          failure: Message.AbortedError.isInstance(error)
            ? toolFailureCauseFromMessageError({
                ...failureContext,
                error,
                occurrence: failureOccurrenceAnchor({ sessionID: input.message.sessionID, assistantMessageID: input.message.id, error }),
              })
            : toolFailureCauseFromUnknown({
                ...failureContext,
                error: input.timeout?.reason ?? input.error,
                kind: input.timeout ? "session-shell-timeout" : "session-shell-execution-failed",
              }),
          ...(input.timeout?.metadata && { metadata: input.timeout.metadata }),
          time,
        },
      }
      completedAt = time.end
    } else if (input.part.state.status === "completed" || input.part.state.status === "error") {
      completedAt = input.part.state.time.end
    }
    const failedMessage: Message.Assistant =
      input.message.time.completed === undefined
        ? {
            ...input.message,
            error,
            finish: "error",
            time: { ...input.message.time, completed: completedAt },
          }
        : input.message
    return settleOwnedTerminal({
      message: failedMessage,
      part: failedPart,
      ownership: input.ownership,
      patchPart: input.patchPart,
    })
  }

  function interruptedOccurrenceError(sessionID: string, assistantMessageID: string) {
    const interruption = new Error(
      `Previous process ended before Session ${sessionID} completed shell assistant ${assistantMessageID}`,
    )
    interruption.name = "ProcessExecutionInterruptedError"
    return interruption
  }

  export async function terminalizeInterruptedOccurrence(input: {
    sessionID: string
    assistantMessageID: string
  }): Promise<Message.WithParts> {
    const current = await MessageStore.get({ sessionID: input.sessionID, messageID: input.assistantMessageID })
    if (current.info.role !== "assistant") {
      throw new Error(`Interrupted shell Message ${input.assistantMessageID} is not an assistant`)
    }
    const shellParts = current.parts.filter(
      (part): part is Message.ToolPart => part.type === "tool" && part.tool === "bash",
    )
    const open = shellParts.filter((part) => part.state.status === "pending" || part.state.status === "running")
    const interruption = interruptedOccurrenceError(input.sessionID, input.assistantMessageID)
    if (open.length > 0) {
      let completedAt = current.info.time.created + 1
      for (const part of open) {
        const start = part.state.time.start
        const failedPart: Message.ToolPart = {
          ...part,
          state: {
            status: "error",
            input: part.state.input,
            failure: executionInterruptionFailure({
              sessionID: input.sessionID,
              messageID: current.info.id,
              toolPartID: part.id,
              toolCallID: part.callID,
              toolName: part.tool,
              error: interruption,
              originSite: "SessionShell.terminalizeInterruptedOccurrence",
            }),
            time: { start, end: start + 1 },
          },
        }
        await Session.updatePart(failedPart)
        completedAt = Math.max(completedAt, failedPart.state.status === "error" ? failedPart.state.time.end : start + 1)
      }
      if (current.info.time.completed === undefined) {
        const terminalMessage: Message.Assistant = {
          ...current.info,
          error: Message.fromError(interruption, { providerID: current.info.providerID }),
          finish: "error",
          time: { ...current.info.time, completed: completedAt },
        }
        await Session.updateMessage(terminalMessage)
      }
    } else if (current.info.time.completed === undefined) {
      const terminalEnds = shellParts.flatMap((part) =>
        part.state.status === "completed" || part.state.status === "error" ? [part.state.time.end] : [],
      )
      if (terminalEnds.length > 0 && shellParts.every((part) => part.state.status === "completed")) {
        const terminalMessage: Message.Assistant = {
          ...current.info,
          finish: "stop",
          time: { ...current.info.time, completed: Math.max(...terminalEnds) },
        }
        await Session.updateMessage(terminalMessage)
      } else {
        const terminalMessage: Message.Assistant = {
          ...current.info,
          error: Message.fromError(interruption, { providerID: current.info.providerID }),
          finish: "error",
          time: {
            ...current.info.time,
            completed: Math.max(current.info.time.created + 1, ...terminalEnds),
          },
        }
        await Session.updateMessage(terminalMessage)
      }
    }
    const settled = await MessageStore.get({ sessionID: input.sessionID, messageID: input.assistantMessageID })
    if (settled.info.role !== "assistant") throw new Error("Settled shell assistant required")
    const failure = settled.parts.flatMap(part => part.type === "tool" && part.state.status === "error" ? [part.state.failure] : [])[0]
    await publishTerminal(settled.info, failure)
    return settled
  }

  export const ShellInput = z.object({
    sessionID: Identifier.schema("session"),
    /** The caller-visible request occurrence: the input Message identity.
     *  Minted here only for internal callers that carry no replay contract. */
    messageID: Identifier.schema("message").optional(),
    agent: z.string(),
    model: z
      .object({
        providerID: z.string(),
        modelID: z.string(),
      })
      .optional(),
    command: z.string(),
    /** Caller-owned durable facts merged onto the input Message (never part
     *  of the public route schema). */
    extra: z.record(z.string(), z.any()).optional(),
  })
  export type ShellInput = z.infer<typeof ShellInput>
  export async function shell(input: ShellInput, timeoutMs = DEFAULT_BASH_TIMEOUT_MS) {
    const session = await Session.get(input.sessionID)
    return SessionContext.provide(session, () => provideInitializedProjectExecution({
      directory: session.directory,
      fn: () => executeShell(input, session, timeoutMs),
    }))
  }

  async function executeShell(input: ShellInput, session: Session.Info, timeoutMs: number) {
    assertSessionExecutionNotArchived(session, input.messageID ?? "shell")
    const { resolveSessionMessageIdentity, resolveSessionMessageModel } = await import("./message-identity")
    const layers = await EffectiveConfig.layers({ sessionID: input.sessionID })
    const config = await layers.effective()
    const identity = await resolveSessionMessageIdentity({ session, requestedAgentID: input.agent, config })
    const sandboxPolicy = Sandbox.resolvePolicy(Instance.directory, {
      config: config.sandbox,
      securityPreset: config.security_preset,
      cwd: Instance.directory,
    })
    if (config.security_preset === "read-only" || sandboxPolicy.mode === "read-only") {
      throw new ConfigCandidateValidationError({
        message: "Direct session shell execution is blocked while read-only security preset or read-only sandbox is active.",
      })
    }
    let requiresApproval = false
    if (config.permission_rules) {
      const ruleOutcome = await PermissionPolicyRules.evaluatePermissionRules(config.permission_rules, {
        toolName: "bash",
        args: { command: input.command },
        workspaceRoot: Instance.directory,
      })
      requiresApproval = ruleOutcome.decision === "ask"
      if (ruleOutcome.decision === "deny") {
        throw new ConfigCandidateValidationError({
          message: ruleOutcome.reason ?? "Direct session shell execution is denied by permission_rules.",
        })
      }
    }
    using _runtimeOperation = SessionRuntimeContractStore.claimOperation(
      input.sessionID,
      identity.runtimeContract,
      "session shell",
    )
    const executionAuthority = await resolveSessionExecutionAuthority({
      sessionID: input.sessionID,
      projectID: Instance.project.id,
      expected: runtimeExecutionOwner(identity.runtimeContract?.identity),
    })
    if (Filesystem.normalizeForCompare(executionAuthority.directory) !== Filesystem.normalizeForCompare(Instance.directory) ||
        Filesystem.normalizeForCompare(session.directory) !== Filesystem.normalizeForCompare(Instance.directory)) {
      throw new Error(`Session ${input.sessionID} execution directory differs from its Project context`)
    }
    const abort = await startExclusive(input.sessionID, session.directory)
    if (!abort) {
      throw new Session.BusyError(input.sessionID)
    }

    await using _ = defer(async () => {
      const callbacks = state()[input.sessionID]?.callbacks ?? []
      if (callbacks.length === 0) {
        await finish(input.sessionID, abort, session.directory)
      } else {
        const resume = sessionExecution.get().resumeShell
        SessionContext.provide(session, () => resume({ sessionID: input.sessionID, resume_existing: true })).catch(
          (error: unknown) => {
            log.error("session loop failed to resume after shell command", { sessionID: input.sessionID, error })
          },
        )
      }
    })
    await TestHooks.afterPromptOwnerAcquired?.({ sessionID: input.sessionID })

    const occurrence = await (async () => {
      using _runtimeIdentity = SessionRuntimeContractStore.claimMessageWrite(input.sessionID, identity.runtimeContract)
      const model = await resolveSessionMessageModel({ identity, config, layers }, input.model)
      const userMsg: Message.User = {
        id: input.messageID ?? Identifier.ascending("message"),
        sessionID: input.sessionID,
        author: "user",
        time: {
          created: Date.now(),
        },
        role: "user",
        agent: identity.agentID,
        model,
        extra: {
          ...ProjectMemory.userInputExtra({ surface: "session.shell", literalText: input.command }),
          ...input.extra,
        },
      }
      const userPart: Message.Part = {
        type: "text",
        id: Identifier.ascending("part"),
        messageID: userMsg.id,
        sessionID: input.sessionID,
        text: input.command,
      }
      const msg: Message.Assistant = {
        id: Identifier.ascending("message"),
        sessionID: input.sessionID,
        author: identity.agentID,
        parentID: userMsg.id,
        acceptedInputMessageIDs: [userMsg.id],
        agent: identity.agentID,
        cost: 0,
        path: {
          cwd: Instance.directory,
          root: Instance.worktree,
        },
        time: {
          created: Date.now(),
        },
        role: "assistant",
        tokens: {
          total: 0,
          input: 0,
          output: 0,
          reasoning: 0,
          cache: { read: 0, write: 0 },
        },
        modelID: model.modelID,
        providerID: model.providerID,
      }
      const processOwner = currentRuntimeProcessOccurrence()
      const partID = Identifier.ascending("part")
      const callID = ulid()
      const leaseID = leaseIDForPart(partID)
      const part = {
        type: "tool",
        id: partID,
        messageID: msg.id,
        sessionID: input.sessionID,
        tool: "bash",
        callID,
        metadata: processOwnershipMetadata(processOwner, { leaseID, ownerOccurrenceID: callID }),
        state: {
          status: "running",
          time: {
            start: Date.now(),
          },
          input: {
            command: input.command,
          },
        },
      } satisfies Message.ToolPart
      await Session.persistClaimedMessagePair({
        claim: { info: userMsg, parts: [userPart] },
        dependent: { info: msg, parts: [part] },
        commit: () => {
          Database.use((db) => assertSessionExecutionNotArchivedInTransaction(db, input.sessionID, userMsg.id))
          const acquired = acquireControlLease({
            target: "session_shell",
            targetID: part.id,
            ownerOccurrenceID: callID,
            leaseID,
            now: Date.now(),
            leaseMilliseconds: SHELL_LEASE_MILLISECONDS,
          })
          if (!acquired.acquired || acquired.lease.id !== leaseID) {
            throw new Error(`Session shell ${part.id} could not acquire its exact execution lease`)
          }
        },
      })
      return { msg, part }
    })()
    const { msg, part } = occurrence
    const ownership = processOwnership(part)
    if (!ownership) throw new Error(`Session shell ${part.id} is missing its persisted execution ownership`)
    const leaseAbort = new AbortController()
    const heartbeat = setInterval(() => {
      try {
        renewControlLease({
          target: "session_shell",
          targetID: part.id,
          leaseID: ownership.leaseID,
          ownerOccurrenceID: ownership.leaseOwnerOccurrenceID,
          leaseMilliseconds: SHELL_LEASE_MILLISECONDS,
        })
      } catch (error) {
        leaseAbort.abort(error)
      }
    }, SHELL_LEASE_RENEWAL_MILLISECONDS)
    heartbeat.unref?.()
    const executionAbort = AbortSignal.any([abort, leaseAbort.signal])
    let executionDeadline: ReturnType<typeof createToolExecutionDeadline> | undefined
    let outputMetadata: Record<string, unknown> | undefined
    let snapshotBefore: string | undefined
    let childSpawned = false
    const captureShellUncheckpointedPatch = async (): Promise<Message.PatchPart | undefined> => {
      if (!snapshotBefore || !childSpawned) return undefined
      try {
        const after = await Snapshot.trackRequired()
        const patch = await Snapshot.patch(snapshotBefore, after)
        Snapshot.assertPatchEvidenceIntegrity(patch)
        if (patch.files.length === 0) return undefined
        return {
          id: Identifier.ascending("part"),
          messageID: msg.id,
          sessionID: input.sessionID,
          type: "patch",
          hash: patch.hash,
          files: [],
          uncheckpointedFiles: patch.files,
        }
      } catch (error) {
        log.warn("session shell uncheckpointed snapshot patch capture failed", {
          sessionID: input.sessionID,
          partID: part.id,
          error: error instanceof Error ? error.message : String(error),
        })
        return undefined
      }
    }
    try {
      return await (async () => {
        SessionPromptState.beginExecutionOccurrence(input.sessionID, msg.parentID, abort)
        ensureTaskMessageProtocolBridge()
        await SessionStatus.set(input.sessionID, { type: "streaming" }, {
          promptGenerationOwner: abort,
          inputMessageID: msg.parentID,
        })
        const execute = async () => {
          const { shell: shellBin } = Shell.forPolicy(sandboxPolicy.mode)
          const shellName = (
            process.platform === "win32" ? path.win32.basename(shellBin, ".exe") : path.basename(shellBin)
          ).toLowerCase()

          const localEnvironment = await LocalEnvironment.projectShellCommand(input.command)
          const startupLines: Partial<Record<string, string[]>> = {
            zsh: [
              "[[ -f ~/.zshenv ]] && source ~/.zshenv >/dev/null 2>&1 || true",
              '[[ -f "${ZDOTDIR:-$HOME}/.zshrc" ]] && source "${ZDOTDIR:-$HOME}/.zshrc" >/dev/null 2>&1 || true',
            ],
            bash: [
              "shopt -s expand_aliases",
              "[[ -f ~/.bashrc ]] && source ~/.bashrc >/dev/null 2>&1 || true",
            ],
          }
          const supervisedCommand = [...(startupLines[shellName] ?? []), localEnvironment.command].join("\n")

          const cwd = Instance.directory
          const shellEnv = await Plugin.trigger(
            "shell.env",
            { cwd, sessionID: input.sessionID, callID: part.callID },
            { env: {} },
          )
          const guardEnv = await PidGuard.env(shellBin)
          const commandEnvironment = { ...process.env, ...shellEnv.env, ...localEnvironment.variables }
          const childEnv = sanitizeShellEnvironment(
            process.env,
            shellEnv.env,
            localEnvironment.variables,
            { TERM: "dumb" },
            windowsShellInteropEnv(shellBin, commandEnvironment),
            gitCeilingEnvForWorktree(cwd, commandEnvironment),
            guardEnv,
          )
          using deadline = createToolExecutionDeadline({
            signal: executionAbort,
            timeoutMs,
            settlementMs: ProcessSupervisor.TERMINATION_CLEANUP_TIMEOUT_MS,
          })
          executionDeadline = deadline
          const analysis = await shellCommandAnalysis(localEnvironment.command, { shell: shellBin }).catch(() => undefined)
          const launch = await prepareSandboxLaunch({
            policy: sandboxPolicy, shell: shellBin, cwd, command: supervisedCommand, childEnv, deadline,
            task: executionAuthority.kind === "task",
            parsedWriteRedirectTargets: analysis?.fileWriteRedirectTargets ?? [],
          })
          await using _networkLease = defer(launch.network.closeSandboxNetwork)
          const processOptions = {
            command: launch.effectiveCommand,
            terminateChildrenOnRootExit: true,
            shell: shellBin,
            owner: "session-shell:" + input.sessionID + ":" + msg.id,
            env: childEnv,
            windowsSandboxProfile: launch.sandboxWrapped?.windowsSandboxProfile,
          }
          deadline.refresh().throwIfAborted()
          let processProgressMetadata: Record<string, unknown> = {}
          const progress = new ToolLiveMetadataSink<Record<string, unknown>>(async (metadata) => {
            await Session.appendToolProgress({
              sessionID: part.sessionID, messageID: part.messageID, partID: part.id,
              metadata: { ...processProgressMetadata, ...metadata },
            })
          })
          const admitChild = async (handle: ProcessSupervisor.Handle) => {
            deadline.refresh().throwIfAborted()
            const childProcess = observedProcessOccurrence(handle.pid)
            if (!childProcess) {
              throw new Error(`Session shell ${part.id} could not establish its exact gated child occurrence`)
            }
            processProgressMetadata = processChildOwnershipMetadata(childProcess)
            const admitted = await Session.appendToolProgressWithCommit(
              {
                sessionID: part.sessionID,
                messageID: part.messageID,
                partID: part.id,
                metadata: processProgressMetadata,
              },
              (db) => {
                assertControlLeaseInTransaction(db, {
                  target: "session_shell",
                  targetID: part.id,
                  leaseID: ownership.leaseID,
                  ownerOccurrenceID: ownership.leaseOwnerOccurrenceID,
                  now: Date.now(),
                })
              },
            )
            if (!admitted.persisted) {
              throw new ControlLeaseFenceLostError(
                `Session shell ${part.id} could not publish its exact child before start admission`,
              )
            }
            childSpawned = true
            deadline.refresh().throwIfAborted()
          }
          snapshotBefore = await Snapshot.track().catch((error) => {
            log.warn("session shell snapshot tracking before execution failed", {
              sessionID: input.sessionID,
              partID: part.id,
              error: error instanceof Error ? error.message : String(error),
            })
            return undefined
          })
          deadline.refresh().throwIfAborted()
          const supervisor =
            executionAuthority.kind === "task"
              ? await ProcessSupervisor.spawnTaskShellGated(
                  { taskID: executionAuthority.taskID, cwd },
                  { ...processOptions, signal: deadline.signal },
                  admitChild,
                )
              : await ProcessSupervisor.spawnHostShellGated(
                  { ...processOptions, cwd, signal: deadline.signal },
                  admitChild,
                )

          const capturedOutput = new ShellOutputAccumulator()
          const append = (stream: "stdout" | "stderr", chunk: Buffer) => {
            if (!capturedOutput.append(stream, chunk)) return
            const sample = capturedOutput.takeProgress("")
            if (sample) progress.update(sample)
          }
          supervisor.stdout?.on("data", (chunk) => append("stdout", chunk))
          supervisor.stderr?.on("data", (chunk) => append("stderr", chunk))

          let terminationPromise: Promise<number> | undefined
          const terminationRequested = Promise.withResolvers<number>()
          const abortHandler = () => {
            const reason = deadline.timedOut ? "timeout" : leaseAbort.signal.aborted ? "lease loss" : "abort"
            terminationPromise = ProcessSupervisor.terminateAndWaitForExit(supervisor, `session shell ${reason}`)
            terminationRequested.resolve(terminationPromise)
          }

          deadline.signal.addEventListener("abort", abortHandler, { once: true })

          let exitCode: number | null = null
          const failures: unknown[] = []
          try {
            if (deadline.signal.aborted) abortHandler()
            exitCode = await Promise.race([supervisor.exited, terminationRequested.promise])
            if (terminationPromise) {
              exitCode = await terminationPromise
            }
          } catch (error) {
            failures.push(error)
          } finally {
            deadline.signal.removeEventListener("abort", abortHandler)
            try {
              await ProcessSupervisor.disposeAndWaitForExit(supervisor, "session shell")
            } catch (error) {
              failures.push(error)
            }
            capturedOutput.end()
            outputMetadata = { ...capturedOutput.metadata(""), exit: exitCode }
            progress.update(outputMetadata)
            await progress.closeDiagnostics(log, { sessionID: part.sessionID, callID: part.callID, tool: part.tool })
            if (leaseAbort.signal.aborted) failures.push(leaseAbort.signal.reason)
            if (failures.length > 0) {
              throw ProcessSupervisor.combineFailures("Session shell execution or disposal failed", failures)
            }
          }

          deadline.refresh().throwIfAborted()
          const { output, attachments } = await materializeToolResultInlineAttachments({
            projectID: session.projectID,
            owner: part,
            value: { output: shellResultOutput(capturedOutput.result, exitCode), attachments: [] as Message.FilePart[] },
          })
          deadline.refresh().throwIfAborted()
          const time = Message.completedToolTime(part.state.time.start)
          const completedPart: Message.ToolPart = {
            ...part,
            state: {
              status: "completed",
              time,
              input: part.state.input,
              title: "",
              metadata: {
                output: shellMetadataOutput(output),
                output_bytes: capturedOutput.outputBytes,
                exit: exitCode,
                description: "",
              },
              output,
              ...(attachments.length ? { attachments } : {}),
            },
          }
          const completedMessage: Message.Assistant = {
            ...msg,
            finish: "stop",
            time: { ...msg.time, completed: time.end },
          }
          const patchPart = await captureShellUncheckpointedPatch()
          return settleOwnedTerminal({ message: completedMessage, part: completedPart, ownership, patchPart })
        }
        if (!requiresApproval) return execute()
        return PermissionAuthority.authorizeAndExecute({
          projectID: session.projectID, sessionID: session.id, messageID: msg.id,
          toolPartID: part.id, toolCallID: part.callID, providerKind: "builtin",
          providerID: part.tool, toolName: part.tool, args: part.state.input,
        }, execute, executionAbort)
      })().catch(async (error) => {
        if (error instanceof ControlLeaseFenceLostError) {
          return terminalizeInterruptedOccurrence({ sessionID: msg.sessionID, assistantMessageID: msg.id })
        }
        try {
          const timeout = executionDeadline?.timedOut
            ? { reason: executionDeadline.timeoutReason, metadata: outputMetadata }
            : undefined
          const patchPart = await captureShellUncheckpointedPatch()
          return await settleCaughtExecutionFailure({ message: msg, part, ownership, error, timeout, patchPart })
        } catch (settlementError) {
          if (settlementError instanceof ControlLeaseFenceLostError) {
            return terminalizeInterruptedOccurrence({ sessionID: msg.sessionID, assistantMessageID: msg.id })
          }
          throw ProcessSupervisor.combineFailures("Session shell failure settlement failed", [error, settlementError])
        }
      })
    } finally {
      clearInterval(heartbeat)
      releaseControlLeaseOnErrorPath({
        target: "session_shell",
        targetID: part.id,
        leaseID: ownership.leaseID,
        ownerOccurrenceID: ownership.leaseOwnerOccurrenceID,
        now: Date.now(),
      })
    }
  }
}
