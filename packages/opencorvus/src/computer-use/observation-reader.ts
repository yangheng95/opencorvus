import { observationCoverage, findWindow, sameFrame } from "./window-grounding"
import crypto, { randomUUID } from "node:crypto"
import { requireRuntimePackage } from "@/runtime/package-require"
import { observationGeometry, zoomRegion, type ComputerObservation } from "./geometry"
import { readModelImageDimensions } from "@/session/model-image-input"
import { Instance } from "@/project/instance"
import { AttachmentStore } from "@/storage/attachment-store"
import { windowKey, withPhysicalDesktop, type DesktopVersions } from "./desktop-coordination"
import {
  ComputerUseError,
  normalizeComputerError,
  type ComputerCaptureScope,
  type WindowId,
  type ComputerDiscoverParams,
  type ComputerObserveParams,
  type ComputerUseConfig,
  type DiscoveredWindow,
} from "./protocol"
import {
  assertDesktopCaptureAllowed,
  assertWindowAllowed,
  classifyWindowKind,
  computeWindowOcclusion,
  evaluateWindowPolicy,
  wrapUntrustedDesktopContent,
} from "./safety"
import { type ComputerBackend, type RawWindowRecord, type RawWindowState } from "./backend"

const WINDOW_CONTROL_SAMPLE_LIMIT = 120

// A screenshot-only first call has no snapshot yet. Its permission still
// belongs to exactly one lifetime of agent control, including across handoff.
export class ComputerControl extends AbortController {
  readonly id = randomUUID()
}

export interface ComputerSessionEntry {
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

export function staleObservation(
  entry: ComputerSessionEntry,
  expected: ComputerObservation | undefined,
  supplied: string | undefined,
  versions: DesktopVersions,
  windows: RawWindowRecord[],
  message: string,
  details: Record<string, unknown> = {},
) {
  const current = entry.observation
  const key = (obs: ComputerObservation) =>
    obs.kind === "desktop" ? "desktop" : windowKey(obs.target.pid, obs.target.windowId)
  const target = expected?.kind === "window" ? findWindow(windows, expected.target) : undefined
  const live = current?.kind === "window" ? findWindow(windows, current.target) : undefined
  const valid =
    current &&
    current.sessionId === entry.sessionId &&
    versions.current(key(current)) === current.version &&
    (current.kind === "desktop" || (live && sameFrame(current, live)))
  return new ComputerUseError("STALE_OBSERVATION", message, {
    ...details,
    sessionId: entry.sessionId,
    suppliedSnapshotId: supplied,
    expectedSnapshotId: expected?.snapshotId,
    expectedVersion: expected?.version ?? null,
    currentVersion: expected ? (versions.current(key(expected)) ?? null) : null,
    target: expected?.target,
    targetExists: expected?.kind === "window" ? Boolean(target) : null,
    expectedBounds: expected?.kind === "window" ? expected.bounds : undefined,
    currentBounds: target?.bounds,
    observationRequired: true,
    ...(valid
      ? { currentObservation: { snapshotId: current.snapshotId, version: current.version, target: current.target } }
      : {}),
    hint:
      expected?.kind === "window" && !target
        ? "Discover the target again, then observe it."
        : "Observe the intended target and check its state before submitting new actions.",
  })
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

export function invalidateObservations(entry: ComputerSessionEntry): void {
  entry.observation = undefined
  entry.treeBaselines.clear()
}

function validateWindowObservation(
  entry: ComputerSessionEntry,
  target: RawWindowRecord | undefined,
  state: RawWindowState,
): void {
  // Some apps expose background controls even while minimized. An empty
  // filtered search in a visible window is also a legitimate result.
  if (state.elements.length || state.screenshotBase64 || !target || (target.is_on_screen && !target.minimized)) return
  invalidateObservations(entry)
  const visibility = target.minimized ? "minimized" : "off screen"
  throw new ComputerUseError(
    "COMPUTER_TARGET_OCCLUDED",
    `The target window is ${visibility}. No controls or screenshot were available. Observe it again when visible.`,
    { pid: target.pid, window_id: target.window_id, minimized: target.minimized, is_on_screen: target.is_on_screen },
  )
}

export async function discoverTargets(
  backend: ComputerBackend,
  params: ComputerDiscoverParams,
  config: ComputerUseConfig,
  signal: AbortSignal,
): Promise<ComputerToolResult> {
  if (params.action === "list_windows") {
    const rawWindows = await backend.listWindows({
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
    const inventory = await backend.listApps()
    signal.throwIfAborted()
    const visible = params.on_screen_only
      ? new Set((await backend.listWindows({ pid: params.pid, onScreenOnly: true }))
          .filter(win => win.is_on_screen && !win.minimized && win.pid !== undefined)
          .map(win => win.pid))
      : undefined
    const apps = inventory.filter(app =>
      (params.pid === undefined || app.pid === params.pid) &&
      (!visible || (typeof app.pid === "number" && visible.has(app.pid))),
    )
    return {
      title: `Discovered ${apps.length} applications`,
      output: JSON.stringify({ apps }, null, 2),
      metadata: { computer: { appCount: apps.length } },
    }
  }

  // The native window API exposes a tree per target. Inspect only allowed
  // roots and keep this discovery read separate from actionable snapshots.
  const tree = await withPhysicalDesktop(signal, async () => {
    const roots = await backend.listWindows({ pid: params.pid, onScreenOnly: params.on_screen_only })
    const entries: Array<{
      pid: number
      window_id: WindowId
      tree?: string
      coverage?: RawWindowState["walk"]
      error?: string
    }> = []
    for (const win of roots) {
      signal.throwIfAborted()
      if (!win.pid || !evaluateWindowPolicy({ pid: win.pid, appName: win.app_name, title: win.title }, config).allowed)
        continue
      const target = { pid: win.pid, window_id: win.window_id }
      try {
        const state = await backend.getWindowState({
          pid: win.pid,
          windowId: win.window_id,
          includeScreenshot: false,
          maxDepth: 1,
        })
        assertWindowAllowed(
          { pid: win.pid, appName: state.app_name || win.app_name, title: state.title || win.title },
          config,
        )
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

export async function readObservation(
  backend: ComputerBackend,
  entry: ComputerSessionEntry,
  params: ComputerObserveParams,
  config: ComputerUseConfig,
  versions: DesktopVersions,
  signal: AbortSignal,
) {
  const sessionId = entry.sessionId
  const started = performance.now()
  const publish = (
    observation: ComputerObservation,
    title: string,
    fields: Record<string, unknown>,
    stored?: Awaited<ReturnType<typeof persistScreenshot>>,
    body = "",
  ) => {
    signal.throwIfAborted()
    const screenshot = stored && {
      attachmentUrl: stored.attachment.url,
      sha: stored.sha,
      width: stored.width,
      height: stored.height,
      geometry: observation.geometry,
      captureId: observation.captureId,
      durationMs: Math.round(performance.now() - started),
    }
    const header = {
      session_id: sessionId,
      mode: params.mode,
      snapshot_id: observation.snapshotId,
      version: observation.version,
      ...fields,
      ...(screenshot ? { screenshot } : {}),
    }
    entry.observation = observation
    return { header, body, title, attachment: stored?.attachment, screenshot }
  }

  if (params.mode === "desktop") {
    if (entry.scope !== "desktop")
      throw new ComputerUseError(
        "COMPUTER_DESKTOP_NOT_ESCALATED",
        "Desktop observation requires explicit escalate_desktop.",
        { sessionId },
      )
    const windows = await backend.listWindows({ onScreenOnly: false })
    signal.throwIfAborted()
    assertDesktopCaptureAllowed(
      windows.map((w) => ({ ...w, window_kind: classifyWindowKind(w.app_name) })),
      config,
    )
    const desktop = await backend.getDesktopState(sessionId)
    signal.throwIfAborted()
    const stored = await persistScreenshot(Buffer.from(desktop.screenshotBase64, "base64"), signal)
    const { width, height, sha } = stored
    const snapshotId = `csnap_${randomUUID()}`
    const observationDigest = crypto
      .createHash("sha256")
      .update(JSON.stringify([sessionId, desktop.display_id, snapshotId, width, height, sha]))
      .digest("hex")
    const version = await versions.observe("desktop")
    return publish(
      {
        sessionId,
        snapshotId,
        version,
        observationDigest,
        kind: "desktop",
        target: { displayId: desktop.display_id },
        geometry: observationGeometry(width, height),
        captureId: desktop.captureId,
      },
      `Computer desktop observed (${width}x${height})`,
      {
        display_id: desktop.display_id,
        observation_digest: observationDigest,
        width,
        height,
      },
      stored,
    )
  }

  const { pid, window_id: windowId } = params
  if (!pid || windowId === undefined)
    throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "Window observation requires pid and window_id.")
  const windows = await backend.listWindows()
  signal.throwIfAborted()
  const discovered = windows.map((w) => ({ ...w, window_kind: classifyWindowKind(w.app_name) }))
  const target = discovered.find((w) => w.pid === pid && w.window_id === windowId)
  const prior = entry.observation
  const stale = (message: string) => staleObservation(entry, prior, params.snapshot_id, versions, windows, message)
  if (!target) {
    const error = stale("Window is no longer available.")
    if (prior?.kind === "window" && prior.target.pid === pid && prior.target.windowId === windowId)
      invalidateObservations(entry)
    throw error
  }
  assertWindowAllowed({ pid, appName: target.app_name, title: target.title }, config)
  const key = windowKey(pid, windowId)
  if (params.mode === "zoom") {
    if (!params.region) throw new ComputerUseError("COMPUTER_INPUT_OUT_OF_BOUNDS", "Zoom requires region.")
    if (
      prior?.kind !== "window" ||
      prior.sessionId !== sessionId ||
      prior.snapshotId !== params.snapshot_id ||
      !prior.geometry ||
      !prior.original ||
      prior.target.pid !== pid ||
      prior.target.windowId !== windowId ||
      versions.current(key) !== prior.version ||
      !sameFrame(prior, target)
    ) {
      throw stale("Zoom requires the current screenshot snapshot_id for this window.")
    }
    const region = zoomRegion(prior.geometry, params.region)
    const { bytes } = await AttachmentStore.readVerifiedReference({
      projectID: Instance.project.id,
      ...prior.original,
      signal,
    })
    const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
    const cropped = await sharp(bytes)
      .extract({ left: region.x, top: region.y, width: region.width, height: region.height })
      .png()
      .toBuffer()
    const stored = await persistScreenshot(cropped, signal)
    const geometry = observationGeometry(prior.geometry.sourceWidth, prior.geometry.sourceHeight, region, stored)
    return publish(
      { ...prior, parentSnapshotId: prior.snapshotId, snapshotId: `zsnap_${randomUUID()}`, geometry },
      `Computer zoom (${stored.width}x${stored.height})`,
      {
        pid,
        window_id: windowId,
        parent_snapshot_id: prior.snapshotId,
        width: stored.width,
        height: stored.height,
      },
      stored,
    )
  }

  const since =
    params.diff && !params.query && !params.max_elements && !params.max_depth ? entry.treeBaselines.get(key) : undefined
  const state = await backend
    .getWindowState({
      sessionId,
      pid,
      windowId,
      since,
      includeScreenshot: params.include_screenshot,
      query: params.query,
      maxElements: params.max_elements,
      maxDepth: params.max_depth,
      timeoutMs: params.timeout_ms,
    })
    .catch((error) => {
      if (!(error instanceof ComputerUseError) || error.code !== "STALE_OBSERVATION") throw error
      invalidateObservations(entry)
      throw stale(error.message)
    })
  signal.throwIfAborted()
  if (state.window_id !== windowId || state.pid !== pid) {
    invalidateObservations(entry)
    throw stale("The observed target changed.")
  }
  const appName = state.app_name || target.app_name
  const title = state.title || target.title
  assertWindowAllowed({ pid, appName, title }, config)
  validateWindowObservation(entry, target, state)
  if (params.include_screenshot && !state.screenshotBase64) {
    throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "Window observation omitted the requested screenshot.")
  }
  const coverage = observationCoverage(state, params)
  const unchanged = Boolean(since && !coverage && state.sinceStatus === "no_change")
  const incremental = Boolean(since && !coverage && state.sinceStatus === "diff")
  const kind = unchanged || incremental ? "diff" : "full"
  const content = unchanged
    ? "(no structural accessibility changes)"
    : incremental
      ? state.treeDiff
      : state.tree_markdown
  if (content === undefined) throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "Missing native tree diff.")
  const stored = state.screenshotBase64
    ? await persistScreenshot(Buffer.from(state.screenshotBase64, "base64"), signal)
    : undefined
  const version = await versions.observe(key)
  signal.throwIfAborted()
  if (coverage || !state.nativeSnapshotId) entry.treeBaselines.delete(key)
  else entry.treeBaselines.set(key, state.nativeSnapshotId)
  const elements = unchanged ? [] : state.elements.slice(0, WINDOW_CONTROL_SAMPLE_LIMIT)
  return publish(
    {
      kind: "window",
      version,
      sessionId,
      snapshotId: `wsnap_${randomUUID()}`,
      target: { pid, windowId, appName, title },
      bounds: target.bounds,
      elements: state.elements,
      ...(stored
        ? {
            geometry: observationGeometry(stored.width, stored.height),
            original: { url: stored.attachment.url, mime: stored.attachment.mime },
          }
        : {}),
    },
    `Observed window ${appName} (${state.elements.length} controls)`,
    {
      snapshot_kind: kind,
      since_status: state.sinceStatus,
      pid,
      window_id: windowId,
      app_name: appName,
      title,
      window_kind: classifyWindowKind(appName),
      occlusion: computeWindowOcclusion(target, discovered),
      ...(coverage ? { coverage } : {}),
      element_count: state.elementCount,
      elements_sample: elements,
    },
    stored,
    wrapUntrustedDesktopContent({ appName, pid, windowId, kind: `ax_${kind}`, body: content }),
  )
}
