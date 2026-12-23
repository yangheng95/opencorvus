import crypto, { randomUUID } from "node:crypto"
import type { ComputerTarget } from "@/provider/computer-tool"
import { sleepAbortable } from "@/util/abort"
import { requireRuntimePackage } from "@/runtime/package-require"
import { mapActionCoordinates, observationGeometry, zoomRegion, type ComputerObservation } from "./geometry"
import { readModelImageDimensions } from "@/session/model-image-input"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { AttachmentStore } from "@/storage/attachment-store"
import { SessionEventLog } from "@/session/event-log"
import { builtinGuidance } from "@/skill/builtin-guidance"
import { withKeyedLock } from "@/util/lock"
import { windowKey, withPhysicalDesktop, type DesktopVersions } from "./desktop-coordination"
import {
  ComputerActParamsSchema,
  ComputerDiscoverParamsSchema,
  ComputerObserveParamsSchema,
  ComputerSessionParamsSchema,
  ComputerUseConfigSchema,
  ComputerUseError,
  DEFAULT_COMPUTER_USE_CONFIG,
  normalizeComputerError,
  type ComputerActParams,
  type ComputerAction,
  type ComputerCaptureScope,
  type WindowId,
  validateDelivery,
  type ComputerDiscoverParams,
  type ComputerObserveParams,
  type ComputerSessionParams,
  type ComputerUseConfig,
  type DiscoveredWindow,
} from "./protocol"
import {
  assertDesktopCaptureAllowed,
  assertDesktopForegroundAllowed,
  assertDesktopPointAllowed,
  assertWindowAllowed,
  classifyWindowKind,
  computeWindowOcclusion,
  evaluateWindowPolicy,
  wrapUntrustedDesktopContent,
} from "./safety"
import { NativeCuaComputerBackend, NativeSessionCleanupError, type ComputerBackend, type RawWindowRecord, type RawWindowState } from "./backend"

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

type WindowObservation = Extract<ComputerObservation, { kind: "window" }>

const WINDOW_CONTROL_SAMPLE_LIMIT = 120

function observationCoverage(state: RawWindowState, request?: ComputerObserveParams) {
  // A driver can exhaust its own traversal budget even for an unbounded
  // request. A partial tree cannot establish the next diff's baseline.
  const partial = state.degraded || state.walk?.truncated || state.walk?.elements_complete === false
  if (!partial && !request?.query && !request?.max_elements && !request?.max_depth) return undefined
  return {
    ...state.walk,
    ...(request?.query ? {
      tree_query: request.query, elements_scope: "query_tree", sample_scope: "query_tree",
    } : {}),
    ...(request?.max_elements ? { max_nodes: request.max_elements } : {}),
    ...(request?.max_depth ? { max_depth: request.max_depth } : {}),
    ...(request?.timeout_ms ? { timeout_ms: request.timeout_ms } : {}),
    ...(state.degraded ? { degraded: true, degraded_reason: state.degradedReason } : {}),
  }
}

function bindWindowAction(action: ComputerAction, index: number, observation: WindowObservation): ComputerAction {
  if (action.kind === "launch_app" || ("scope" in action && action.scope === "desktop")) return action
  const observed = { pid: observation.target.pid, window_id: observation.target.windowId }
  const requested = {
    pid: action.pid ?? observed.pid,
    window_id: ("window_id" in action ? action.window_id : undefined) ?? observed.window_id,
  }
  if (requested.pid !== observed.pid || requested.window_id !== observed.window_id) {
    throw new ComputerUseError("STALE_OBSERVATION",
      `Action ${index + 1} targets another window. Observe that window before acting on it.`,
      { index, observed, requested })
  }
  if (action.kind === "close_app") return action
  if ("element_index" in action || "element_token" in action) {
    const { element_index, element_token, ...rest } = action
    if (element_index !== undefined || element_token !== undefined) {
      // A filtered result keeps the original, sparse indices. Only the
      // driver's token from this observation can address the control.
      const control = observation.elements.find((element) =>
        (element_token === undefined || element.element_token === element_token) &&
        (element_index === undefined || element.element_index === element_index)
      )
      if (typeof control?.element_token !== "string" || !control.element_token) {
        throw new ComputerUseError("STALE_OBSERVATION",
          `Action ${index + 1} references a control outside the current window snapshot. Observe again.`,
          { index, observed, snapshot_id: observation.snapshotId })
      }
      return { ...rest, ...requested, element_token: control.element_token }
    }
  }
  return { ...action, ...requested }
}

// A screenshot-only first call has no snapshot yet. Its permission still
// belongs to exactly one lifetime of agent control, including across handoff.
class ComputerControl extends AbortController {
  readonly id = randomUUID()
}

interface ComputerSessionEntry {
  sessionId: string
  ownerSessionID: string
  scope: ComputerCaptureScope | "desktop"
  driverVersion: string
  ownership: "agent" | "human"
  abortController: ComputerControl
  treeBaselines: Map<string, string>
  observation?: ComputerObservation
}

export interface ComputerToolResult {
  title: string
  output: string
  metadata: Record<string, unknown>
  attachments?: Array<{
    type: "file"
    mime: string
    filename?: string
    url: string
  }>
}

function findWindow(windows: RawWindowRecord[], target: WindowObservation["target"]) {
  return windows.find(w => w.pid === target.pid && w.window_id === target.windowId)
}

function sameFrame(observation: WindowObservation, window: RawWindowRecord) {
  return observation.bounds.width === window.bounds.width && observation.bounds.height === window.bounds.height &&
    observation.target.appName === window.app_name
}

function staleObservation(
  entry: ComputerSessionEntry, expected: ComputerObservation | undefined, supplied: string | undefined,
  versions: DesktopVersions, windows: RawWindowRecord[], message: string, details: Record<string, unknown> = {},
) {
  const current = entry.observation
  const key = (obs: ComputerObservation) => obs.kind === "desktop" ? "desktop" : windowKey(obs.target.pid, obs.target.windowId)
  const target = expected?.kind === "window" ? findWindow(windows, expected.target) : undefined
  const live = current?.kind === "window" ? findWindow(windows, current.target) : undefined
  const valid = current && current.sessionId === entry.sessionId && versions.current(key(current)) === current.version &&
    (current.kind === "desktop" || (live && sameFrame(current, live)))
  return new ComputerUseError("STALE_OBSERVATION", message, {
    ...details, sessionId: entry.sessionId, suppliedSnapshotId: supplied, expectedSnapshotId: expected?.snapshotId,
    expectedVersion: expected?.version ?? null, currentVersion: expected ? versions.current(key(expected)) ?? null : null,
    target: expected?.target, targetExists: expected?.kind === "window" ? Boolean(target) : null,
    expectedBounds: expected?.kind === "window" ? expected.bounds : undefined,
    currentBounds: target?.bounds, observationRequired: true,
    ...(valid ? { currentObservation: { snapshotId: current.snapshotId, version: current.version, target: current.target } } : {}),
    hint: expected?.kind === "window" && !target ? "Discover the target again, then observe it." :
      "Observe the intended target and check its state before submitting new actions.",
  })
}

async function resolveComputerConfig(override?: Config.Info): Promise<ComputerUseConfig> {
  const cfg = override ?? (await Config.get())
  const raw = cfg.computer
  if (raw === undefined) return { ...DEFAULT_COMPUTER_USE_CONFIG }
  return ComputerUseConfigSchema.parse(raw)
}

async function persistScreenshot(bytes: Buffer, signal: AbortSignal) {
  const image = readModelImageDimensions(bytes)
  if (!image) throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "Driver returned an unrecognized screenshot format.")
  const mime = `image/${image.format}`
  const ref = await AttachmentStore.write(Instance.project.id, bytes, mime, { generatedStem: "computer" }, signal)
  return {
    attachment: { type: "file" as const, mime: ref.mime, filename: ref.filename, url: ref.url },
    sha: ref.sha,
    width: image.width,
    height: image.height,
  }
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

interface ComputerOwner {
  controller: AbortController
  operations: Map<Promise<unknown>, string | undefined>
  session?: ComputerSessionEntry
  cleanupID?: string
  closing?: Promise<void>
}

export class ComputerUseService {
  private readonly owners = new Map<string, ComputerOwner>()
  private readonly sessionLocks = new Map<string, Promise<unknown>>()
  private shutdown?: Promise<void>

  constructor(private readonly backend: ComputerBackend = new NativeCuaComputerBackend()) {}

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

  private requireSession(ownerSessionID: string, sessionId: string): ComputerSessionEntry {
    const entry = this.owners.get(ownerSessionID)?.session
    if (!entry || entry.sessionId !== sessionId) {
      throw new ComputerUseError("COMPUTER_SESSION_NOT_FOUND", `Computer session ${JSON.stringify(sessionId)} not found.`, {
        sessionId,
      })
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
    this.invalidateObservations(entry)
  }

  private invalidateObservations(entry: ComputerSessionEntry): void {
    entry.observation = undefined
    entry.treeBaselines.clear()
  }

  private validateWindowObservation(
    entry: ComputerSessionEntry,
    target: RawWindowRecord | undefined,
    state: RawWindowState,
  ): void {
    // Some apps expose background controls even while minimized. An empty
    // filtered search in a visible window is also a legitimate result.
    if (state.elements.length || state.screenshotBase64 || !target || (target.is_on_screen && !target.minimized)) return
    this.invalidateObservations(entry)
    const visibility = target.minimized ? "minimized" : "off screen"
    throw new ComputerUseError(
      "COMPUTER_TARGET_OCCLUDED",
      `The target window is ${visibility}. No controls or screenshot were available. Observe it again when visible.`,
      { pid: target.pid, window_id: target.window_id, minimized: target.minimized, is_on_screen: target.is_on_screen },
    )
  }

  private recordOwnershipEvent(entry: ComputerSessionEntry): void {
    try {
      SessionEventLog.append({
        sessionID: entry.ownerSessionID,
        kind: "session_control",
        refID: `computer:${entry.sessionId}:${Date.now()}`,
        payload: {
          control: "computer_ownership_changed",
          computerSessionId: entry.sessionId,
          ownership: entry.ownership,
          effectiveScope: entry.scope === "desktop" ? "desktop" : "window",
          desktopUnlocked: entry.scope === "desktop",
          freshObservationRequired: !entry.observation,
          ...(entry.observation?.kind === "window" ? { activeTarget: entry.observation.target } : {}),
        },
      })
    } catch {}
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

  async session(
    ownerSessionID: string,
    input: ComputerSessionParams,
    options?: { config?: Config.Info; signal?: AbortSignal },
  ): Promise<ComputerToolResult> {
    const params = ComputerSessionParamsSchema.parse(input)
    const original = this.owners.get(ownerSessionID)?.session
    const sessionID = params.session_id ?? original?.sessionId
    const caller = params.action === "escalate_desktop" && original
      ? this.operationSignal(original, options?.signal)
      : options?.signal
    return this.run(ownerSessionID, caller, (owner, signal) =>
      withKeyedLock(this.sessionLocks, ownerSessionID, async () => {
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

        if (owner.cleanupID && (params.action === "attach" || (params.action === "destroy" && (!sessionID || owner.cleanupID === sessionID)))) {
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
            if (entry) control.throwIfAborted()
          }
          if (!entry) {
            const sessionId = `cs_${randomUUID()}`
            const started = await this.backend.startSession({
              sessionId,
              agentCursor: params.agent_cursor ?? config.agent_cursor,
            }).catch(error => {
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
              scope: params.capture_scope ?? config.default_capture_scope,
              driverVersion: started.driverVersion,
              ownership: "agent",
              abortController: new ComputerControl(),
              treeBaselines: new Map(),
            }
            owner.session = entry
            this.recordOwnershipEvent(entry)
          }
          this.assertAgentOwned(entry)
          const status = this.toStatus(entry)
          return {
            title: `Computer session attached (${status.effectiveScope})`,
            output: JSON.stringify({ ...status, instructions: builtinGuidance("computer-use") }, null, 2),
            metadata: { computer: status },
          }
        }

        if (params.action === "status" && params.session_id === undefined) {
          // Resolve the live owner under the same lock as attach and destroy.
          const sessions = owner.session ? [this.toStatus(owner.session)] : []
          return {
            title: "Computer session status",
            output: JSON.stringify({ sessions }, null, 2),
            metadata: { computer: { action: "status", count: sessions.length } },
          }
        }

        const id = sessionID ?? owner.session?.sessionId
        if (!id) {
          throw new ComputerUseError("COMPUTER_SESSION_NOT_FOUND", "No active Computer session for this conversation.")
        }
        const entry = this.requireSession(ownerSessionID, id)
        if (params.action === "status") {
          const status = this.toStatus(entry)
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
          if (entry.scope === "window") {
            throw new ComputerUseError("COMPUTER_DESKTOP_NOT_ESCALATED", "This session was attached with window-only capture scope.")
          }
          // PermissionAuthority has approved this invocation. Check the same
          // native lifetime under the owner lock before committing the scope.
          await this.backend.getSession(entry.sessionId)
          control.throwIfAborted()
          entry.scope = "desktop"
          this.recordOwnershipEvent(entry)
          const status = this.toStatus(entry)
          return {
            title: "Computer session escalated to desktop scope",
            output: JSON.stringify(status, null, 2),
            metadata: { computer: status },
          }
        }

        await this.end(owner, entry, "Computer session destroyed.")
        return destroyedSession(entry.sessionId)
      }, undefined, signal),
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
      const result = await this.discoverTargets(params, config, signal)
      signal.throwIfAborted()
      return result
    })
  }

  private async discoverTargets(params: ComputerDiscoverParams, config: ComputerUseConfig, signal: AbortSignal): Promise<ComputerToolResult> {

    if (params.action === "list_windows") {
      const rawWindows = await this.backend.listWindows({
        pid: params.pid,
        onScreenOnly: params.on_screen_only,
      })
      const windows: DiscoveredWindow[] = rawWindows.map((win) => {
        const policy = evaluateWindowPolicy({ pid: win.pid, appName: win.app_name, title: win.title }, config)
        return {
          ...win,
          window_kind: classifyWindowKind(win.app_name),
          ...(!policy.allowed
            ? {
                blocked_reason:
                  policy.code === "COMPUTER_SELF_CONTROL_FORBIDDEN"
                    ? ("self_control_protected" as const)
                    : ("sensitive_app_denied" as const),
              }
            : {}),
        }
      })
      return {
        title: `Discovered ${windows.length} windows`,
        output: JSON.stringify({ windows }, null, 2),
        metadata: { computer: { windowCount: windows.length } },
      }
    }

    if (params.action === "list_apps") {
      const apps = await this.backend.listApps()
      return {
        title: `Discovered ${apps.length} applications`,
        output: JSON.stringify({ apps }, null, 2),
        metadata: { computer: { appCount: apps.length } },
      }
    }

    // The native window API exposes a tree per target. Inspect only allowed
    // roots and keep this discovery read separate from actionable snapshots.
    const tree = await withPhysicalDesktop(signal, async () => {
      const roots = await this.backend.listWindows({ pid: params.pid, onScreenOnly: params.on_screen_only })
      const entries: Array<{ pid: number; window_id: WindowId; tree?: string; coverage?: RawWindowState["walk"]; error?: string }> = []
      for (const win of roots) {
        signal.throwIfAborted()
        if (!win.pid || !evaluateWindowPolicy({ pid: win.pid, appName: win.app_name, title: win.title }, config).allowed) continue
        const target = { pid: win.pid, window_id: win.window_id }
        try {
          const state = await this.backend.getWindowState({
            pid: win.pid, windowId: win.window_id, includeScreenshot: false, maxDepth: 1,
          })
          assertWindowAllowed({ pid: win.pid, appName: state.app_name || win.app_name, title: state.title || win.title }, config)
          entries.push({ ...target, tree: state.tree_markdown, coverage: state.walk })
        } catch (error) {
          entries.push({ ...target, error: normalizeComputerError(error).code })
        }
      }
      return entries
    })
    return {
      title: "Desktop accessibility overview",
      output: wrapUntrustedDesktopContent({
        appName: "desktop",
        kind: "desktop_tree",
        body: JSON.stringify(tree, null, 2),
      }),
      metadata: { computer: { mode: "desktop_tree" } },
    }
  }

  private async readObservation(
    entry: ComputerSessionEntry, params: ComputerObserveParams, config: ComputerUseConfig,
    versions: DesktopVersions, signal: AbortSignal,
  ) {
    const sessionId = entry.sessionId
    const started = performance.now()
    const publish = (
      observation: ComputerObservation, title: string, fields: Record<string, unknown>,
      stored?: Awaited<ReturnType<typeof persistScreenshot>>, body = "",
    ) => {
      signal.throwIfAborted()
      const screenshot = stored && {
        attachmentUrl: stored.attachment.url, sha: stored.sha, width: stored.width, height: stored.height,
        geometry: observation.geometry, captureId: observation.captureId, durationMs: Math.round(performance.now() - started),
      }
      const header = {
        session_id: sessionId, mode: params.mode, snapshot_id: observation.snapshotId, version: observation.version,
        ...fields, ...(screenshot ? { screenshot } : {}),
      }
      entry.observation = observation
      return { header, body, title, attachment: stored?.attachment, screenshot }
    }

    if (params.mode === "desktop") {
      if (entry.scope !== "desktop") throw new ComputerUseError(
        "COMPUTER_DESKTOP_NOT_ESCALATED", "Desktop observation requires explicit escalate_desktop.", { sessionId })
      const windows = await this.backend.listWindows({ onScreenOnly: false })
      signal.throwIfAborted()
      assertDesktopCaptureAllowed(windows.map(w => ({ ...w, window_kind: classifyWindowKind(w.app_name) })), config)
      const desktop = await this.backend.getDesktopState(sessionId)
      signal.throwIfAborted()
      const stored = await persistScreenshot(Buffer.from(desktop.screenshotBase64, "base64"), signal)
      const { width, height, sha } = stored
      const snapshotId = `csnap_${randomUUID()}`
      const observationDigest = crypto.createHash("sha256")
        .update(JSON.stringify([sessionId, desktop.display_id, snapshotId, width, height, sha])).digest("hex")
      const version = await versions.observe("desktop")
      return publish({
        sessionId, snapshotId, version, observationDigest, kind: "desktop", target: { displayId: desktop.display_id },
        geometry: observationGeometry(width, height), captureId: desktop.captureId,
      }, `Computer desktop observed (${width}x${height})`, {
        display_id: desktop.display_id, observation_digest: observationDigest, width, height,
      }, stored)
    }

    const { pid, window_id: windowId } = params
    if (!pid || windowId === undefined) throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "Window observation requires pid and window_id.")
    const windows = await this.backend.listWindows()
    signal.throwIfAborted()
    const discovered = windows.map(w => ({ ...w, window_kind: classifyWindowKind(w.app_name) }))
    const target = discovered.find(w => w.pid === pid && w.window_id === windowId)
    const prior = entry.observation
    const stale = (message: string) => staleObservation(entry, prior, params.snapshot_id, versions, windows, message)
    if (!target) {
      const error = stale("Window is no longer available.")
      if (prior?.kind === "window" && prior.target.pid === pid && prior.target.windowId === windowId) this.invalidateObservations(entry)
      throw error
    }
    assertWindowAllowed({ pid, appName: target.app_name, title: target.title }, config)
    const key = windowKey(pid, windowId)
    if (params.mode === "zoom") {
      if (!params.region) throw new ComputerUseError("COMPUTER_INPUT_OUT_OF_BOUNDS", "Zoom requires region.")
      if (prior?.kind !== "window" || prior.sessionId !== sessionId || prior.snapshotId !== params.snapshot_id ||
          !prior.geometry || !prior.original || prior.target.pid !== pid || prior.target.windowId !== windowId ||
          versions.current(key) !== prior.version || !sameFrame(prior, target)) {
        throw stale("Zoom requires the current screenshot snapshot_id for this window.")
      }
      const region = zoomRegion(prior.geometry, params.region)
      const { bytes } = await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, ...prior.original, signal })
      const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
      const cropped = await sharp(bytes).extract({ left: region.x, top: region.y, width: region.width, height: region.height }).png().toBuffer()
      const stored = await persistScreenshot(cropped, signal)
      const geometry = observationGeometry(prior.geometry.sourceWidth, prior.geometry.sourceHeight, region, stored)
      return publish({ ...prior, parentSnapshotId: prior.snapshotId, snapshotId: `zsnap_${randomUUID()}`, geometry },
        `Computer zoom (${stored.width}x${stored.height})`, {
          pid, window_id: windowId, parent_snapshot_id: prior.snapshotId, width: stored.width, height: stored.height,
        }, stored)
    }

    const since = params.diff && !params.query && !params.max_elements && !params.max_depth
      ? entry.treeBaselines.get(key) : undefined
    const state = await this.backend.getWindowState({
      sessionId, pid, windowId, since, includeScreenshot: params.include_screenshot,
      query: params.query, maxElements: params.max_elements, maxDepth: params.max_depth, timeoutMs: params.timeout_ms,
    }).catch(error => {
      if (!(error instanceof ComputerUseError) || error.code !== "STALE_OBSERVATION") throw error
      this.invalidateObservations(entry)
      throw stale(error.message)
    })
    signal.throwIfAborted()
    if (state.window_id !== windowId || state.pid !== pid) {
      this.invalidateObservations(entry)
      throw stale("The observed target changed.")
    }
    const appName = state.app_name || target.app_name
    const title = state.title || target.title
    assertWindowAllowed({ pid, appName, title }, config)
    this.validateWindowObservation(entry, target, state)
    if (params.include_screenshot && !state.screenshotBase64) {
      throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "Window observation omitted the requested screenshot.")
    }
    const coverage = observationCoverage(state, params)
    const unchanged = Boolean(since && !coverage && state.sinceStatus === "no_change")
    const incremental = Boolean(since && !coverage && state.sinceStatus === "diff")
    const kind = unchanged || incremental ? "diff" : "full"
    const content = unchanged ? "(no structural accessibility changes)" : incremental ? state.treeDiff : state.tree_markdown
    if (content === undefined) throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "Missing native tree diff.")
    const stored = state.screenshotBase64
      ? await persistScreenshot(Buffer.from(state.screenshotBase64, "base64"), signal) : undefined
    const version = await versions.observe(key)
    signal.throwIfAborted()
    if (coverage || !state.nativeSnapshotId) entry.treeBaselines.delete(key)
    else entry.treeBaselines.set(key, state.nativeSnapshotId)
    const elements = unchanged ? [] : state.elements.slice(0, WINDOW_CONTROL_SAMPLE_LIMIT)
    return publish({
      kind: "window", version, sessionId, snapshotId: `wsnap_${randomUUID()}`,
      target: { pid, windowId, appName, title }, bounds: target.bounds, elements: state.elements,
      ...(stored ? { geometry: observationGeometry(stored.width, stored.height),
        original: { url: stored.attachment.url, mime: stored.attachment.mime } } : {}),
    }, `Observed window ${appName} (${state.elements.length} controls)`, {
      snapshot_kind: kind, since_status: state.sinceStatus, pid, window_id: windowId, app_name: appName, title, window_kind: classifyWindowKind(appName),
      occlusion: computeWindowOcclusion(target, discovered), ...(coverage ? { coverage } : {}),
      element_count: state.elementCount, elements_sample: elements,
    }, stored, wrapUntrustedDesktopContent({ appName, pid, windowId, kind: `ax_${kind}`, body: content }))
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
    return this.run(ownerSessionID, control, (_, signal) => withPhysicalDesktop(signal, async versions => {
      const { title, header, body, attachment, screenshot } = await this.readObservation(entry, params, config, versions, signal)
      signal.throwIfAborted()
      return {
        title, output: JSON.stringify(header) + (body ? "\n\n" + body : ""),
        ...(attachment ? { attachments: [attachment] } : {}),
        metadata: { computer: { ...this.toStatus(entry), snapshotId: header.snapshot_id, version: header.version,
          ...(screenshot ? { screenshot } : {}), ...("occlusion" in header ? { occlusion: header.occlusion } : {}) } },
      }
    }), entry.sessionId)
  }

  /** Freeze the current target before the model request. Never rebind on approval or recovery. */
  nativeTarget(ownerSessionID: string): ComputerTarget | null {
    const entry = this.owners.get(ownerSessionID)?.session
    if (!entry || entry.ownership !== "agent") return null
    const observation = entry.observation
    if (!observation && entry.scope !== "desktop") return null
    return {
      desktopSessionId: entry.sessionId, controlId: entry.abortController.id, observationId: observation?.snapshotId ?? null,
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

    return this.run(ownerSessionID, control, (_, signal) => withPhysicalDesktop(signal, async (versions) => {
      const isDesktop = (action: ComputerAction) => "scope" in action && action.scope === "desktop"
      const hasDesktopAction = params.actions.some(isDesktop)
      const hasWindowAction = params.actions.some((action) => action.kind !== "launch_app" && !isDesktop(action))
      for (const action of params.actions) validateDelivery(action)
      if (hasDesktopAction && entry.scope !== "desktop") {
        throw new ComputerUseError("COMPUTER_DESKTOP_NOT_ESCALATED", "Desktop actions require explicit escalate_desktop.")
      }
      let windows = await this.backend.listWindows({ onScreenOnly: false })
      signal.throwIfAborted()
      const stale = (message: string, details?: Record<string, unknown>) =>
        staleObservation(entry, observation, params.snapshot_id, versions, windows, message, details)
      const target = hasWindowAction && observation?.kind === "window" ? observation.target : undefined
      const targetKey = target ? windowKey(target.pid, target.windowId) : undefined
      if (hasWindowAction && hasDesktopAction) throw stale("Window and desktop actions require separate observations.")
      const initialCapture = !observation && hasDesktopAction && params.actions.length === 1 &&
        params.actions[0]!.kind === "screenshot" && params.return_observe === "screenshot"
      if ((hasWindowAction || hasDesktopAction) && !initialCapture) {
        if (!observation || observation !== entry.observation || observation.sessionId !== entry.sessionId ||
            observation.kind !== (hasDesktopAction ? "desktop" : "window")) {
          throw stale("The current observation does not match this action group.")
        }
        if (versions.current(targetKey ?? "desktop") !== observation.version) {
          this.invalidateObservations(entry)
          throw stale("Another operation changed this target.")
        }
      }
      if (hasWindowAction && observation?.kind === "window" && observation.parentSnapshotId && !params.snapshot_id) {
        throw stale("Supply the zoom snapshot_id for coordinates in a crop.")
      }
      if (params.snapshot_id && params.snapshot_id !== observation?.snapshotId) throw stale("The supplied snapshot is stale.")
      if (params.observation_digest && (observation?.kind !== "desktop" || params.observation_digest !== observation.observationDigest)) {
        throw stale("The supplied desktop observation is stale.")
      }
      const actions = params.actions.map((action, index) => {
        if (action.kind === "launch_app" || !observation) return action
        try {
          if (observation.kind === "desktop" && ("pid" in action && action.pid !== undefined ||
              "window_id" in action && action.window_id !== undefined ||
              "element_index" in action && action.element_index !== undefined ||
              "element_token" in action && action.element_token !== undefined)) {
            throw new ComputerUseError("STALE_OBSERVATION", "Window controls require a window observation.", { index })
          }
          const bound = observation.kind === "window" ? bindWindowAction(action, index, observation) : action
          return mapActionCoordinates(bound, observation)
        } catch (error) {
          if (error instanceof ComputerUseError && error.code === "STALE_OBSERVATION") throw stale(error.message, error.details)
          throw error
        }
      })
      const validateTarget = (action: ComputerAction) => {
        if (action.kind === "launch_app") return assertWindowAllowed({ appName: action.app }, config)
        if (action.kind === "close_app") {
          const closingPid = observation?.kind === "window" ? observation.target.pid : action.pid
          if (closingPid !== undefined) {
            for (const sibling of windows) {
              if (sibling.pid !== closingPid) continue
              assertWindowAllowed({ pid: sibling.pid, appName: sibling.app_name, title: sibling.title }, config)
            }
          }
        }
        if (observation?.kind === "window") {
          const match = findWindow(windows, observation.target)
          if (!match || !sameFrame(observation, match)) {
            this.invalidateObservations(entry)
            throw stale("The observed window is no longer available or changed size.")
          }
          assertWindowAllowed({ pid: match.pid, appName: match.app_name, title: match.title }, config)
        } else if (isDesktop(action)) {
          const discovered = windows.map(w => ({ ...w, window_kind: classifyWindowKind(w.app_name) }))
          if ("x" in action && action.x !== undefined && action.y !== undefined) {
            assertDesktopPointAllowed({ x: action.x, y: action.y }, discovered, config)
          }
          if (action.kind === "drag") {
            assertDesktopPointAllowed(action.from, discovered, config)
            assertDesktopPointAllowed(action.to, discovered, config)
          }
          if (action.kind === "type_text" || action.kind === "press_key" || action.kind === "hotkey") {
            assertDesktopForegroundAllowed(discovered, config)
          }
          if (action.kind === "screenshot") {
            assertDesktopCaptureAllowed(discovered, config)
          }
        }
      }
      for (const action of actions) {
        validateDelivery(action)
        validateTarget(action)
      }
      const completed: Array<{ index: number; kind: ComputerAction["kind"]; detail: Record<string, unknown> }> = []
      let failed: { index: number; kind: ComputerAction["kind"]; code: string; message: string; details?: Record<string, unknown> } | undefined
      let deferredTerminalScreenshotIndex: number | undefined
      if (actions.some(action => action.kind !== "wait" && action.kind !== "screenshot")) await versions.dispatch({
        windows, desktop: hasDesktopAction, target: targetKey,
        closingPid: actions.some(action => action.kind === "close_app") ? target?.pid : undefined,
      })
      signal.throwIfAborted()
      entry.observation = undefined
      let remainingCaptureId = observation?.kind === "desktop" ? observation.captureId : undefined
      let lastActionCapture: Awaited<ReturnType<ComputerUseService["readObservation"]>> | undefined
      for (const [index, action] of actions.entries()) {
        try {
          if (index && !signal.aborted && action.kind !== "launch_app") {
            windows = await this.backend.listWindows({ onScreenOnly: false })
            signal.throwIfAborted()
            validateTarget(action)
          }
          signal.throwIfAborted()
          if (action.kind === "wait") {
            await sleepAbortable(1000, signal)
            signal.throwIfAborted()
            completed.push({ index, kind: action.kind, detail: { durationMs: 1000 } })
            continue
          }
          if (action.kind === "screenshot") {
            // The last capture is also the mandatory post-action observation.
            if (index === actions.length - 1 && params.return_observe === "screenshot") {
              deferredTerminalScreenshotIndex = index
              break
            }
            const capture = await this.readObservation(entry, {
              session_id: entry.sessionId, mode: hasDesktopAction ? "desktop" : "window",
              pid: target?.pid, window_id: target?.windowId, include_screenshot: true, diff: false,
            }, config, versions, signal)
            remainingCaptureId = hasDesktopAction ? capture.screenshot?.captureId : undefined
            lastActionCapture = capture
            entry.observation = undefined
            completed.push({
              index,
              kind: action.kind,
              detail: {
                snapshotId: capture.header.snapshot_id,
                ...(capture.screenshot ? { screenshot: capture.screenshot } : {}),
              },
            })
            continue
          }
          const consumesCaptureId =
            observation?.kind === "desktop" &&
            isDesktop(action) &&
            (action.kind === "click" || action.kind === "double_click" || action.kind === "right_click") &&
            !action.element_token
          const captureId = consumesCaptureId ? remainingCaptureId : undefined
          if (captureId) remainingCaptureId = undefined
          const detail = await this.backend.executeAction({
            sessionId: entry.sessionId, action,
            ...(observation?.kind === "desktop" && isDesktop(action)
              ? { displayId: observation.target.displayId, ...(captureId ? { captureId } : {}) } : {}),
          })
          completed.push({ index, kind: action.kind, detail })
          const actionRecord =
            detail.action && typeof detail.action === "object" && !Array.isArray(detail.action)
              ? (detail.action as Record<string, unknown>)
              : undefined
          const effect =
            typeof actionRecord?.effect === "string"
              ? actionRecord.effect
              : typeof detail.effect === "string"
                ? detail.effect
                : undefined
          const committed =
            typeof actionRecord?.committed === "string"
              ? actionRecord.committed
              : typeof detail.committed === "string"
                ? detail.committed
                : undefined
          const uncertainOutcome =
            effect === "Partial" ||
            effect === "Unverifiable" ||
            effect === "SuspectedNoop" ||
            committed === "NotCommitted"
          if (uncertainOutcome && index < actions.length - 1) {
            const next = actions[index + 1]!
            failed = {
              index: index + 1,
              kind: next.kind,
              code: "COMPUTER_OUTCOME_UNKNOWN",
              message: `Stopped batch before step ${index + 2} (${next.kind}) because step ${index + 1} (${action.kind}) reported an uncertain driver outcome (${effect ?? committed}). Observe fresh state before continuing.`,
              details: {
                previousStep: index,
                previousKind: action.kind,
                ...(effect ? { effect } : {}),
                ...(committed ? { committed } : {}),
              },
            }
            break
          }
        } catch (error) {
          const failure = signal.aborted && error === signal.reason
            ? new ComputerUseError("COMPUTER_RUN_REVOKED", "Control ended before dispatch.")
            : normalizeComputerError(error)
          const { code, message } = failure
          const details = code === "STALE_OBSERVATION" ? stale(message, failure.details).details : failure.details
          failed = { index, kind: action.kind, code, message, ...(Object.keys(details).length ? { details } : {}) }
          break
        }
      }

      let readback: Awaited<ReturnType<ComputerUseService["readObservation"]>> | undefined
      let postObserveError: { code: string; message: string } | undefined
      if (!signal.aborted && params.return_observe !== "none" && (target || hasDesktopAction)) {
        try {
          const result = await this.readObservation(entry, {
            session_id: entry.sessionId, mode: hasDesktopAction ? "desktop" : "window",
            pid: target?.pid, window_id: target?.windowId, include_screenshot: params.return_observe === "screenshot",
            diff: params.return_observe === "diff",
          }, config, versions, signal)
          signal.throwIfAborted()
          readback = result
        } catch (error) {
          if (!signal.aborted) {
            this.invalidateObservations(entry)
            const failure = normalizeComputerError(error)
            postObserveError = { code: failure.code, message: failure.message }
            if (deferredTerminalScreenshotIndex !== undefined && !failed) {
              failed = {
                index: deferredTerminalScreenshotIndex,
                kind: "screenshot",
                code: failure.code,
                message: failure.message,
                ...(Object.keys(failure.details).length ? { details: failure.details } : {}),
              }
            }
          }
        }
      }
      if (deferredTerminalScreenshotIndex !== undefined && !failed && !readback) {
        failed = {
          index: deferredTerminalScreenshotIndex,
          kind: "screenshot",
          code: signal.aborted ? "COMPUTER_RUN_REVOKED" : "COMPUTER_BACKEND_ERROR",
          message: signal.aborted ? "Control ended before screenshot capture." : "Requested screenshot capture did not complete.",
        }
      }
      const postObserveHeader = readback?.header
      if (!failed && postObserveHeader && deferredTerminalScreenshotIndex !== undefined && completed.length === deferredTerminalScreenshotIndex) {
        completed.push({
          index: deferredTerminalScreenshotIndex,
          kind: "screenshot",
          detail: {
            snapshotId: postObserveHeader.snapshot_id,
            ...(readback?.screenshot ? { screenshot: readback.screenshot } : {}),
          },
        })
      }
      const postObserveBody = readback?.body
      // When return_observe="screenshot" is requested, never mask a failed final
      // capture with an earlier intermediate screenshot from the same batch.
      const effectiveAttachment =
        params.return_observe === "screenshot"
          ? readback?.attachment
          : (readback?.attachment ?? lastActionCapture?.attachment)
      const effectiveScreenshot =
        params.return_observe === "screenshot"
          ? readback?.screenshot
          : (readback?.screenshot ?? lastActionCapture?.screenshot)
      const fencedClipboardBlocks: string[] = []
      const sanitizedCompleted = completed.map((step) => {
        if (step.kind !== "clipboard_read") return step
        const rawText =
          typeof step.detail.text === "string"
            ? step.detail.text
            : typeof step.detail.content === "string"
              ? step.detail.content
              : undefined
        if (rawText === undefined) return step
        const { text: _text, content: _content, ...rest } = step.detail
        fencedClipboardBlocks.push(
          wrapUntrustedDesktopContent({
            appName: "clipboard",
            kind: "clipboard_text",
            body: rawText,
          }),
        )
        return { ...step, detail: { ...rest, clipboard_fenced: true } }
      })
      const receipt = {
        ok: !failed,
        session_id: entry.sessionId,
        completed_actions: sanitizedCompleted,
        ...(failed ? { failed_action: failed } : {}),
        ...(postObserveHeader ? { observe: postObserveHeader } : {}),
        ...(postObserveError ? { observe_error: postObserveError } : {}),
      }
      const trailingBlocks = [...fencedClipboardBlocks, ...(postObserveBody ? [postObserveBody] : [])]
      const output = trailingBlocks.length
        ? `${JSON.stringify(receipt)}\n\n${trailingBlocks.join("\n\n")}`
        : JSON.stringify(receipt, null, 2)

      return {
        title: failed
          ? `Computer act failed at step ${failed.index + 1} (${failed.kind})`
          : `Computer act completed (${sanitizedCompleted.length} actions)`,
        output,
        ...(effectiveAttachment ? { attachments: [effectiveAttachment] } : {}),
        metadata: {
          ok: !failed,
          computer: {
            ...this.toStatus(entry),
            completedCount: sanitizedCompleted.length,
            completed_actions: sanitizedCompleted,
            ...(postObserveHeader ? { snapshotId: postObserveHeader.snapshot_id, version: postObserveHeader.version } : {}),
            ...(effectiveScreenshot ? { screenshot: effectiveScreenshot } : {}),
            ...(postObserveError ? { observeError: postObserveError } : {}),
            ...(failed ? { failed } : {}),
          },
        },
      }
    }), entry.sessionId)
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
    return [...this.owners.values()].flatMap(({ session }) => session ? [this.toStatus(session)] : [])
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
    owner.closing = Promise.allSettled(owner.operations.keys()).then(async () => {
      await this.finishCleanup(owner)
      this.owners.delete(ownerSessionID)
    }).finally(() => { owner.closing = undefined })
    return owner.closing
  }

  disposeAll(): Promise<void> {
    this.shutdown ??= this.releaseDriver().catch(error => { this.shutdown = undefined; throw error })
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
