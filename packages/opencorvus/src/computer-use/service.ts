import { executeComputerAct } from "./act-execution"
import { randomUUID } from "node:crypto"
import type { ComputerTarget } from "@/provider/computer-tool"
import { Config } from "@/config/config"
import { createInstanceState } from "@/project/instance-state"
import { SessionEventLog } from "@/session/event-log"
import { builtinGuidance } from "@/skill/builtin-guidance"
import { withKeyedLock } from "@/util/lock"
import { withPhysicalDesktop } from "./desktop-coordination"
import { ComputerActParamsSchema, ComputerDiscoverParamsSchema, ComputerObserveParamsSchema, ComputerSessionParamsSchema, ComputerUseConfigSchema, ComputerUseError, DEFAULT_COMPUTER_USE_CONFIG, type ComputerActParams, type WindowId, type ComputerDiscoverParams, type ComputerObserveParams, type ComputerSessionParams, type ComputerUseConfig } from "./protocol"
import { ComputerHealthReport, NativeCuaComputerBackend, NativeSessionCleanupError, type ComputerBackend } from "./backend"
import { Log } from "@/util/log"
import { ComputerControl, type ComputerSessionEntry, type ComputerToolResult, invalidateObservations, discoverTargets, readObservation } from "./observation-reader"
const log = Log.create({ service: "computer-use" })
export interface ComputerOwnershipStatus {
  sessionId: string
  ownerSessionID: string
  ownership: "agent" | "human"
  effectiveScope: "window" | "desktop"
  desktopUnlocked: boolean
  driverVersion: string
  activeTarget?: { pid: number; windowId: WindowId; appName: string; title: string }
  desktopPreserved?: true
  freshObservationRequired?: true
}

async function resolveComputerConfig(override?: Config.Info): Promise<ComputerUseConfig> {
  const cfg = override ?? (await Config.get())
  const raw = cfg.computer
  if (raw === undefined) return { ...DEFAULT_COMPUTER_USE_CONFIG }
  return ComputerUseConfigSchema.parse(raw)
}

// The conversation owns its only published session and the native operations
// that must settle before that owner or its project can be released.
function destroyedSession(sessionId: string): ComputerToolResult {
  return {
    title: "Computer session destroyed",
    output: JSON.stringify({ session_id: sessionId, destroyed: true }, null, 2),
    metadata: { computer: { sessionId: sessionId, destroyed: true } },
  }
}

interface AttachedSession extends ComputerSessionEntry {
  readonly configuredScope: ComputerUseConfig["default_capture_scope"]
  readonly agentCursor: boolean
}

interface ComputerOwner {
  controller: AbortController
  operations: Map<Promise<unknown>, string | undefined>
  session?: AttachedSession
  cleanupID?: string
  closing?: Promise<void>
}

export class ComputerUseService {
  private readonly owners = new Map<string, ComputerOwner>()
  private readonly sessionLocks = new Map<string, Promise<unknown>>()
  private shutdown?: Promise<void>

  constructor(private readonly backend: ComputerBackend = new NativeCuaComputerBackend()) {}

  async health() {
    const result = await this.session("health-probe", { action: "health" })
    return ComputerHealthReport.parse(JSON.parse(result.output))
  }

  private async run<T>(
    ownerID: string,
    caller: AbortSignal | undefined,
    execute: (owner: ComputerOwner, signal: AbortSignal) => Promise<T>,
    targetSessionID?: string,
  ): Promise<T> {
    if (this.shutdown) throw new ComputerUseError("COMPUTER_RUN_REVOKED", "Computer service disposed.")
    caller?.throwIfAborted()
    let owner = this.owners.get(ownerID)
    if (!owner) {
      owner = { controller: new AbortController(), operations: new Map() }
      this.owners.set(ownerID, owner)
    }
    const lifetime = owner.controller.signal
    lifetime.throwIfAborted()
    const signal = caller ? AbortSignal.any([lifetime, caller]) : lifetime
    const operation = execute(owner, signal)
    owner.operations.set(operation, targetSessionID)
    try {
      return await operation
    } finally {
      owner.operations.delete(operation)
      if (!owner.session && !owner.cleanupID && !owner.closing && !owner.operations.size) this.owners.delete(ownerID)
    }
  }

  private async finishCleanup(owner: ComputerOwner) {
    const id = owner.cleanupID
    if (!id) return
    await this.backend.endSession(id)
    owner.cleanupID = undefined
  }

  private async end(owner: ComputerOwner, entry: ComputerSessionEntry, reason: string): Promise<void> {
    owner.cleanupID = entry.sessionId
    owner.session = undefined
    this.revoke(entry, reason)
    this.recordOwnershipEvent(entry, true)
    // The native driver cannot retract a dispatched call. Let it finish before
    // releasing its session, independently of operations on other desktops.
    const running = [...owner.operations].filter(([, target]) => target === entry.sessionId)
    await Promise.allSettled(running.map(([job]) => job))
    await this.finishCleanup(owner)
  }

  private assertEnabled(config: ComputerUseConfig): void {
    if (!config.enabled) {
      throw new ComputerUseError("COMPUTER_DISABLED", "Built-in Computer Use is disabled by config.computer.enabled.")
    }
  }

  private requireSession(ownerSessionID: string, sessionId: string): AttachedSession {
    const entry = this.owners.get(ownerSessionID)?.session
    if (!entry || entry.sessionId !== sessionId) {
      throw new ComputerUseError(
        "COMPUTER_SESSION_NOT_FOUND",
        `Computer session ${JSON.stringify(sessionId)} not found.`,
        {
          sessionId,
        },
      )
    }
    return entry
  }

  private assertAgentOwned(entry: ComputerSessionEntry): void {
    if (entry.ownership !== "agent") {
      throw new ComputerUseError(
        "COMPUTER_RUN_REVOKED",
        `Computer session ${entry.sessionId} is under human takeover. Wait for the user to return control, then observe fresh state.`,
        { sessionId: entry.sessionId },
      )
    }
  }

  // Capture the current control lifetime before any await. A handoff rotates
  // the controller, but must never grant the new lifetime to an older request.
  private operationSignal(entry: ComputerSessionEntry, caller?: AbortSignal): AbortSignal {
    this.assertAgentOwned(entry)
    const control = entry.abortController.signal
    return caller ? AbortSignal.any([control, caller]) : control
  }

  private revoke(entry: ComputerSessionEntry, message: string): void {
    entry.abortController.abort(new ComputerUseError("COMPUTER_RUN_REVOKED", message))
    invalidateObservations(entry)
  }

  private recordOwnershipEvent(entry: ComputerSessionEntry, retired = false): void {
    try {
      SessionEventLog.append({
        sessionID: entry.ownerSessionID,
        kind: "session_control",
        refID: `computer:${entry.sessionId}:${Date.now()}`,
        payload: {
          control: "computer_ownership_changed",
          computerSessionId: entry.sessionId,
          ownership: retired ? "destroyed" : entry.ownership,
          effectiveScope: entry.scope === "desktop" ? "desktop" : "window",
          desktopUnlocked: !retired && entry.scope === "desktop",
          freshObservationRequired: !entry.observation,
          ...(entry.observation?.kind === "window" ? { activeTarget: entry.observation.target } : {}),
        },
      })
    } catch (error) {
      log.warn("computer ownership event publication failed", {
        sessionID: entry.ownerSessionID,
        computerSessionId: entry.sessionId,
        error,
      })
    }
  }

  private toStatus(entry: ComputerSessionEntry, extras?: { desktopPreserved?: true }): ComputerOwnershipStatus {
    return {
      sessionId: entry.sessionId,
      ownerSessionID: entry.ownerSessionID,
      ownership: entry.ownership,
      effectiveScope: entry.scope === "desktop" ? "desktop" : "window",
      desktopUnlocked: entry.scope === "desktop",
      driverVersion: entry.driverVersion,
      ...(entry.observation?.kind === "window" ? { activeTarget: entry.observation.target } : {}),
      ...(extras?.desktopPreserved ? { desktopPreserved: true as const } : {}),
      ...(entry.ownership === "agent" && !entry.observation ? { freshObservationRequired: true as const } : {}),
    }
  }

  private toolStatus(entry: AttachedSession) {
    return { ...this.toStatus(entry), configuredScope: entry.configuredScope, agentCursor: entry.agentCursor }
  }

  async session(
    ownerSessionID: string,
    input: ComputerSessionParams,
    options?: { config?: Config.Info; signal?: AbortSignal },
  ): Promise<ComputerToolResult> {
    const params = ComputerSessionParamsSchema.parse(input)
    const original = this.owners.get(ownerSessionID)?.session
    const sessionID = params.session_id ?? original?.sessionId
    const caller =
      params.action === "escalate_desktop" && original
        ? this.operationSignal(original, options?.signal)
        : options?.signal
    return this.run(ownerSessionID, caller, (owner, signal) =>
      withKeyedLock(
        this.sessionLocks,
        ownerSessionID,
        async () => {
          const config = await resolveComputerConfig(options?.config)
          this.assertEnabled(config)
          signal.throwIfAborted()

          if (params.action === "health") {
            const report = await this.backend.healthReport()
            return {
              title: "Computer driver health report",
              output: JSON.stringify(report, null, 2),
              metadata: { computer: { health: report } },
            }
          }

          if (
            owner.cleanupID &&
            (params.action === "attach" ||
              (params.action === "destroy" && (!sessionID || owner.cleanupID === sessionID)))
          ) {
            const sessionId = owner.cleanupID
            await this.finishCleanup(owner)
            if (params.action === "destroy") return destroyedSession(sessionId)
          }
          if (params.action === "attach") {
            let entry = owner.session
            if (entry) {
              this.assertAgentOwned(entry)
              const control = this.operationSignal(entry, signal)
              try {
                await this.backend.getSession(entry.sessionId)
              } catch (error) {
                control.throwIfAborted()
                if (!(error instanceof ComputerUseError) || error.code !== "COMPUTER_SESSION_NOT_FOUND") throw error
                this.revoke(entry, "Native session ended.")
                owner.session = entry = undefined
              }
              if (entry) {
                control.throwIfAborted()
                if (
                  (params.session_id !== undefined && params.session_id !== entry.sessionId) ||
                  (params.capture_scope !== undefined && params.capture_scope !== entry.configuredScope) ||
                  (params.agent_cursor !== undefined && params.agent_cursor !== entry.agentCursor)
                ) {
                  throw new ComputerUseError(
                    "COMPUTER_SESSION_IDENTITY_MISMATCH",
                    "Attachment options conflict with the active session. Reuse its settings or destroy it before attaching with new settings.",
                    { ...this.toolStatus(entry), recoverable: true },
                  )
                }
              }
            }
            if (!entry) {
              const configuredScope = params.capture_scope ?? config.default_capture_scope
              const agentCursor = params.agent_cursor ?? config.agent_cursor
              const sessionId = `cs_${randomUUID()}`
              const started = await this.backend
                .startSession({
                  sessionId,
                  agentCursor,
                })
                .catch((error) => {
                  if (error instanceof NativeSessionCleanupError) owner.cleanupID = error.sessionId
                  throw error
                })
              if (signal.aborted) {
                owner.cleanupID = sessionId
                await this.finishCleanup(owner)
                signal.throwIfAborted()
              }
              entry = {
                sessionId,
                ownerSessionID,
                scope: configuredScope,
                configuredScope,
                agentCursor,
                driverVersion: started.driverVersion,
                ownership: "agent",
                abortController: new ComputerControl(),
                treeBaselines: new Map(),
              }
              owner.session = entry
              this.recordOwnershipEvent(entry)
            }
            this.assertAgentOwned(entry)
            const status = this.toolStatus(entry)
            return {
              title: `Computer session attached (${status.effectiveScope})`,
              output: JSON.stringify({ ...status, instructions: builtinGuidance("computer-use") }, null, 2),
              metadata: { computer: status },
            }
          }

          if (params.action === "status" && params.session_id === undefined) {
            // Resolve the live owner under the same lock as attach and destroy.
            const sessions = owner.session ? [this.toolStatus(owner.session)] : []
            return {
              title: "Computer session status",
              output: JSON.stringify({ sessions }, null, 2),
              metadata: { computer: { action: "status", count: sessions.length } },
            }
          }

          const id = sessionID ?? owner.session?.sessionId
          if (!id) {
            throw new ComputerUseError(
              "COMPUTER_SESSION_NOT_FOUND",
              "No active Computer session for this conversation.",
            )
          }
          const entry = this.requireSession(ownerSessionID, id)
          if (params.action === "status") {
            const status = this.toolStatus(entry)
            return {
              title: `Computer session status (${status.ownership})`,
              output: JSON.stringify(status, null, 2),
              metadata: { computer: status },
            }
          }

          if (params.action === "escalate_desktop") {
            const control = this.operationSignal(entry, signal)
            if (!params.reason) {
              throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "escalate_desktop requires an explicit `reason`.")
            }
            if (entry.configuredScope === "window") {
              throw new ComputerUseError(
                "COMPUTER_DESKTOP_NOT_ESCALATED",
                "This session was attached with window-only capture scope.",
              )
            }
            // PermissionAuthority has approved this invocation. Check the same
            // native lifetime under the owner lock before committing the scope.
            await this.backend.getSession(entry.sessionId)
            control.throwIfAborted()
            entry.scope = "desktop"
            this.recordOwnershipEvent(entry)
            const status = this.toolStatus(entry)
            return {
              title: "Computer session escalated to desktop scope",
              output: JSON.stringify(status, null, 2),
              metadata: { computer: status },
            }
          }

          await this.end(owner, entry, "Computer session destroyed.")
          return destroyedSession(entry.sessionId)
        },
        undefined,
        signal,
      ),
    )
  }

  async discover(
    ownerSessionID: string,
    input: ComputerDiscoverParams,
    options?: { config?: Config.Info; signal?: AbortSignal },
  ): Promise<ComputerToolResult> {
    const params = ComputerDiscoverParamsSchema.parse(input)
    return this.run(ownerSessionID, options?.signal, async (_, signal) => {
      const config = await resolveComputerConfig(options?.config)
      this.assertEnabled(config)
      signal.throwIfAborted()
      const result = await discoverTargets(this.backend, params, config, signal)
      signal.throwIfAborted()
      return result
    })
  }

  async observe(
    ownerSessionID: string,
    input: ComputerObserveParams,
    options?: { config?: Config.Info; signal?: AbortSignal },
  ): Promise<ComputerToolResult> {
    const params = ComputerObserveParamsSchema.parse(input)
    const entry = this.requireSession(ownerSessionID, params.session_id)
    const control = this.operationSignal(entry, options?.signal)
    const config = await resolveComputerConfig(options?.config)
    this.assertEnabled(config)
    return this.run(
      ownerSessionID,
      control,
      (_, signal) =>
        withPhysicalDesktop(signal, async (versions) => {
          const { title, header, body, attachment, screenshot } = await readObservation(
            this.backend,
            entry,
            params,
            config,
            versions,
            signal,
          )
          signal.throwIfAborted()
          return {
            title,
            output: JSON.stringify(header) + (body ? "\n\n" + body : ""),
            ...(attachment ? { attachments: [attachment] } : {}),
            metadata: {
              computer: {
                ...this.toStatus(entry),
                snapshotId: header.snapshot_id,
                version: header.version,
                ...(screenshot ? { screenshot } : {}),
                ...("occlusion" in header ? { occlusion: header.occlusion } : {}),
              },
            },
          }
        }),
      entry.sessionId,
    )
  }

  /** Freeze the current target before the model request. Never rebind on approval or recovery. */
  nativeTarget(ownerSessionID: string): ComputerTarget | null {
    const entry = this.owners.get(ownerSessionID)?.session
    if (!entry || entry.ownership !== "agent") return null
    const observation = entry.observation
    if (!observation && entry.scope !== "desktop") return null
    return {
      desktopSessionId: entry.sessionId,
      controlId: entry.abortController.id,
      observationId: observation?.snapshotId ?? null,
      scope: observation?.kind ?? "desktop",
      ...(observation?.kind === "window" ? { pid: observation.target.pid, windowId: observation.target.windowId } : {}),
    }
  }

  nativeOperationSignal(ownerSessionID: string, target: ComputerTarget, caller: AbortSignal) {
    const entry = this.requireSession(ownerSessionID, target.desktopSessionId)
    if (entry.abortController.id !== target.controlId) {
      throw new ComputerUseError("COMPUTER_RUN_REVOKED", "Desktop control changed during approval.")
    }
    const signal = this.operationSignal(entry, caller)
    if ((entry.observation?.snapshotId ?? null) !== target.observationId) {
      throw new ComputerUseError("STALE_OBSERVATION", "Approved computer observation changed before dispatch.")
    }
    return signal
  }

  async act(
    ownerSessionID: string,
    input: ComputerActParams,
    options?: { config?: Config.Info; signal?: AbortSignal },
  ): Promise<ComputerToolResult> {
    const params = ComputerActParamsSchema.parse(input)
    const entry = this.requireSession(ownerSessionID, params.session_id)
    const observation = entry.observation
    const control = this.operationSignal(entry, options?.signal)
    const config = await resolveComputerConfig(options?.config)
    this.assertEnabled(config)

    return this.run(
      ownerSessionID,
      control,
      (_, signal) =>
        executeComputerAct(this.backend, entry, observation, params, config, signal, () => this.toStatus(entry)),
      entry.sessionId,
    )
  }

  private resolveEntry(sessionOrOwnerID: string, computerID?: string): ComputerSessionEntry {
    const current = this.owners.get(sessionOrOwnerID)?.session
    if (computerID && current && current.sessionId !== computerID) {
      throw new ComputerUseError("COMPUTER_SESSION_IDENTITY_MISMATCH", "The computer session has been replaced.")
    }
    if (current) return current
    if (!computerID) {
      for (const owner of this.owners.values()) {
        if (owner.session?.sessionId === sessionOrOwnerID) return owner.session
      }
    }
    throw new ComputerUseError("COMPUTER_SESSION_NOT_FOUND", `No active Computer session for ${sessionOrOwnerID}.`)
  }

  listStatuses(): ComputerOwnershipStatus[] {
    return [...this.owners.values()].flatMap(({ session }) => (session ? [this.toStatus(session)] : []))
  }

  // Host / Overlay ownership routes
  statusForConversation(sessionOrOwnerID: string, computerID?: string): ComputerOwnershipStatus {
    return this.toStatus(this.resolveEntry(sessionOrOwnerID, computerID))
  }

  async takeover(sessionOrOwnerID: string, computerID?: string): Promise<ComputerOwnershipStatus> {
    const entry = this.resolveEntry(sessionOrOwnerID, computerID)
    entry.ownership = "human"
    this.revoke(entry, "Human took over desktop control.")
    this.recordOwnershipEvent(entry)
    return this.toStatus(entry, { desktopPreserved: true })
  }

  returnControl(sessionOrOwnerID: string, computerID?: string): ComputerOwnershipStatus {
    const entry = this.resolveEntry(sessionOrOwnerID, computerID)
    if (entry.ownership === "agent") {
      throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "Computer automation already owns the session.")
    }
    entry.ownership = "agent"
    entry.abortController = new ComputerControl()
    this.recordOwnershipEvent(entry)
    return this.toStatus(entry)
  }

  async disposeConversation(ownerSessionID: string): Promise<void> {
    const owner = this.owners.get(ownerSessionID)
    if (!owner) return
    if (owner.closing) return owner.closing
    const reason = "Computer conversation disposed."
    const entry = owner.session
    if (entry) owner.cleanupID = entry.sessionId
    owner.session = undefined
    owner.controller.abort(new ComputerUseError("COMPUTER_RUN_REVOKED", reason))
    if (entry) this.revoke(entry, reason)
    owner.closing = Promise.allSettled(owner.operations.keys())
      .then(async () => {
        await this.finishCleanup(owner)
        this.owners.delete(ownerSessionID)
      })
      .finally(() => {
        owner.closing = undefined
      })
    return owner.closing
  }

  disposeAll(): Promise<void> {
    this.shutdown ??= this.releaseDriver().catch((error) => {
      this.shutdown = undefined
      throw error
    })
    return this.shutdown
  }

  private async releaseDriver(): Promise<void> {
    const results = await Promise.allSettled([...this.owners.keys()].map((owner) => this.disposeConversation(owner)))
    const errors = results.filter((result) => result.status === "rejected").map((result) => result.reason)
    if (errors.length) throw new AggregateError(errors, "Failed to end computer sessions")
    await this.backend.dispose()
  }
}

export const getComputerUseService = createInstanceState(
  () => new ComputerUseService(),
  (service) => service.disposeAll(),
  "computer-use",
)
