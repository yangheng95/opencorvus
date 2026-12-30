import { ApiError, apiJson, apiRequest, captureApiAuthority, type ApiAuthority } from "./api"
import { bytesToArrayBuffer } from "../utils/binary"
import type {
  BrowserPreviewReadTaskEvidenceArtifactData,
  BrowserPreviewReadTaskEvidenceResponses,
  BrowserPreviewTaskTargetResponses,
  GlobalWebEmbedProbeResponses,
} from "@opencorvus-ai/sdk"
import { createSignal } from "solid-js"

export type BrowserPreviewTarget = BrowserPreviewTaskTargetResponses[200]
export type BrowserPreviewEvidence = BrowserPreviewReadTaskEvidenceResponses[200]
type BrowserPreviewViewport = BrowserPreviewTarget["viewports"][number]
export type BrowserPreviewViewportID = BrowserPreviewViewport["id"]
export type ComparisonImageRole = BrowserPreviewReadTaskEvidenceArtifactData["path"]["artifactName"]
type ComparisonProjection = NonNullable<BrowserPreviewTarget["latestComparisonEvidence"]>[number]
export type EvidenceChoice = { selectionKey: string } & (
  | { operationKind: "preview-capture"; evidenceID: string; viewportID: BrowserPreviewViewportID }
  | ({ operationKind: "reference-comparison" } & ComparisonProjection)
)

export function browserPreviewEvidenceChoices(target: BrowserPreviewTarget): EvidenceChoice[] {
  const choices: EvidenceChoice[] = []
  for (const { id: viewportID } of target.viewports) {
    const evidenceID = target.latestEvidenceIDs?.[viewportID]
    if (evidenceID) choices.push({
      operationKind: "preview-capture", viewportID, evidenceID,
      selectionKey: JSON.stringify([target.id, viewportID]),
    })
  }
  for (const comparison of target.latestComparisonEvidence ?? []) {
    // Keep a selected region through a newer result for that same revision.
    const { targetRevision, viewportID, stateID, regionID } = comparison
    choices.push({
      ...comparison, operationKind: "reference-comparison",
      selectionKey: JSON.stringify([target.id, targetRevision, viewportID, stateID, regionID]),
    })
  }
  return choices
}

export function matchesBrowserPreviewEvidence(choice: EvidenceChoice, evidence: BrowserPreviewEvidence) {
  if (evidence.id !== choice.evidenceID || evidence.viewportID !== choice.viewportID ||
      evidence.operationKind !== choice.operationKind) return false
  if (choice.operationKind === "preview-capture") return evidence.verificationLevel === "verification"
  // The server projects the unqualified state as the canonical "default" state.
  return evidence.regionID === choice.regionID && (evidence.stateID ?? "default") === choice.stateID &&
    evidence.status === choice.status
}

export type WebEmbedProbeResult = Omit<GlobalWebEmbedProbeResponses[200], "blockReason"> & {
  blockReason?: GlobalWebEmbedProbeResponses[200]["blockReason"] | "self-origin"
}

export function webCardReasonMessageKey(
  blockReason: WebEmbedProbeResult["blockReason"],
  webEmbedHostMode = false,
):
  | "browser_preview.web.unreachable_body"
  | "browser_preview.web.self_origin_body"
  | "browser_preview.web.self_origin_web_body"
  | "browser_preview.web.blocked_body" {
  if (blockReason === "unreachable") return "browser_preview.web.unreachable_body"
  if (blockReason === "self-origin") {
    return webEmbedHostMode
      ? "browser_preview.web.self_origin_web_body"
      : "browser_preview.web.self_origin_body"
  }
  return "browser_preview.web.blocked_body"
}

const [browserPreviewRevision, setBrowserPreviewRevision] = createSignal(0)
const [browserTabReopenRevisions, setBrowserTabReopenRevisions] = createSignal<Record<string, number>>({})
const latestBrowserPreviewSequenceByTask = new Map<string, number>()

export { browserPreviewRevision }

export function requestBrowserTabReprobeIfFailed(tabID: string): void {
  const id = tabID.trim()
  if (!id) return
  setBrowserTabReopenRevisions((current) => ({ ...current, [id]: (current[id] ?? 0) + 1 }))
}

export function browserTabReopenRevision(tabID: string): number {
  return browserTabReopenRevisions()[tabID] ?? 0
}

export function clearBrowserTabReopenRequest(tabID: string): void {
  setBrowserTabReopenRevisions((current) => {
    if (!Object.hasOwn(current, tabID)) return current
    const next = { ...current }
    delete next[tabID]
    return next
  })
}

export function shouldReprobeBrowserTabOnReopen(input: {
  webEmbedHostMode: boolean
  isLive: boolean
  probe: Pick<WebEmbedProbeResult, "embeddable" | "blockReason"> | undefined
}): boolean {
  return !input.isLive && input.webEmbedHostMode && Boolean(input.probe && !input.probe.embeddable)
}

export function bumpBrowserPreviewRevision(): void {
  setBrowserPreviewRevision((current) => current + 1)
}

export function clearBrowserPreviewRevisionCursors(): void {
  latestBrowserPreviewSequenceByTask.clear()
}

export function isBrowserPreviewUpdateEvent(event: unknown): boolean {
  if (!event || typeof event !== "object" || Array.isArray(event)) return false
  const candidate = event as { type?: unknown; source?: unknown }
  return (
    candidate.type === "task.updated" &&
    (candidate.source === "browser-preview.target" || candidate.source === "browser-preview.evidence")
  )
}

export function observeBrowserPreviewUpdateEvent(event: {
  taskID: string
  sequence: number
  source?: unknown
  type?: unknown
}): boolean {
  if (!isBrowserPreviewUpdateEvent(event)) {
    throw new Error("Browser Preview revision requires an exact domain event")
  }
  const taskID = String(event.taskID || "").trim()
  const sequence = Number(event.sequence)
  if (!taskID || !Number.isInteger(sequence) || sequence <= 0) {
    throw new Error("Browser Preview domain event requires taskID and a positive protocol sequence")
  }
  const current = latestBrowserPreviewSequenceByTask.get(taskID) ?? 0
  if (sequence <= current) return false
  latestBrowserPreviewSequenceByTask.set(taskID, sequence)
  bumpBrowserPreviewRevision()
  return true
}

function taskBrowserPreviewPath(taskID: string, directory: string, suffix = ""): string {
  const dir = directory.trim()
  if (!dir) throw new Error("browser preview service requires a task directory")
  const query = new URLSearchParams({ directory: dir })
  return `task/${encodeURIComponent(taskID)}/browser-preview${suffix}?${query.toString()}`
}

export async function loadTaskBrowserPreviewTarget(input: {
  taskID: string
  directory: string
  signal?: AbortSignal
  authority?: ApiAuthority
}): Promise<BrowserPreviewTarget> {
  return apiJson<BrowserPreviewTarget>(taskBrowserPreviewPath(input.taskID, input.directory), {
    signal: input.signal,
    authority: input.authority,
  })
}

export async function loadTaskBrowserPreviewEvidence(input: {
  taskID: string
  directory: string
  evidenceID: string
  signal?: AbortSignal
  authority?: ApiAuthority
}): Promise<BrowserPreviewEvidence> {
  return apiJson<BrowserPreviewEvidence>(
    taskBrowserPreviewPath(input.taskID, input.directory, `/evidence/${encodeURIComponent(input.evidenceID)}`),
    { signal: input.signal, authority: input.authority },
  )
}

export async function loadTaskBrowserPreviewEvidenceImageObjectUrl(input: {
  taskID: string
  directory: string
  evidenceID: string
  role: "capture" | ComparisonImageRole
  signal?: AbortSignal
  authority?: ApiAuthority
}): Promise<{ url: string; resourceUrl: string; authority: ApiAuthority }> {
  const authority = input.authority ?? captureApiAuthority()
  const resource = input.role === "capture" ? "capture.png" : `artifact/${input.role}`
  const path = taskBrowserPreviewPath(
    input.taskID,
    input.directory,
    `/evidence/${encodeURIComponent(input.evidenceID)}/${resource}`,
  )
  const method = "GET" as const
  const response = await apiRequest<Uint8Array>(path, {
    method,
    responseKind: "binary",
    signal: input.signal,
    authority,
  })
  if (!response.ok) throw new ApiError(response.status, path, response.body, response.headers, method)
  const contentType = response.headers["content-type"] || response.headers["Content-Type"] || "image/png"
  return {
    url: URL.createObjectURL(new Blob([bytesToArrayBuffer(response.body)], { type: contentType })),
    resourceUrl: `/${path}`,
    authority,
  }
}

export async function probeWebEmbedTarget(input: {
  url: string
  viewerOrigin?: string
  signal?: AbortSignal
  authority?: ApiAuthority
}): Promise<WebEmbedProbeResult> {
  const query = new URLSearchParams({ url: input.url })
  if (input.viewerOrigin) query.set("viewerOrigin", input.viewerOrigin)
  return apiJson<WebEmbedProbeResult>(`global/web-embed-probe?${query.toString()}`, {
    signal: input.signal,
    authority: input.authority,
  })
}
