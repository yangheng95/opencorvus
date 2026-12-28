import path from "node:path"
import z from "zod"
import { browserPreviewPortError, isBrowserPreviewTargetVisible } from "./liveness"
import {
  findRecentBrowserPreviewTargets,
  findBrowserPreviewTargetByID,
  type PersistedBrowserPreviewTarget,
} from "./persist"
import { BrowserPreviewComparisonEvidence, latestBrowserPreviewEvidence } from "./persist.read"
import { BrowserPreviewViewport, BrowserPreviewViewportID, normalizeBrowserPreviewViewports } from "./viewport"

export const BrowserPreviewCandidate = z.object({
  id: z.string(),
  url: z.string(),
  source: z.literal("engine-artifact"),
  selected: z.boolean(),
  timeUpdated: z.number(),
})

export type BrowserPreviewCandidate = z.infer<typeof BrowserPreviewCandidate>

export const BrowserPreviewTarget = z.object({
  id: z.string().optional(),
  taskID: z.string().optional(),
  latestComparisonEvidence: BrowserPreviewComparisonEvidence.array().optional()
    .describe("Latest reference comparison per target revision, viewport, state and region, including failed comparisons"),
  latestEvidenceIDs: z
    .object({
      desktop: z.string().optional(),
      tablet: z.string().optional(),
      mobile: z.string().optional(),
    })
    .optional(),
  kind: z.enum(["task-url", "missing", "failed"]),
  status: z.enum(["ready", "missing", "failed"]),
  projectRoot: z.string(),
  url: z.string().optional(),
  viewports: BrowserPreviewViewport.array(),
  diagnostics: z.string().array(),
  candidates: BrowserPreviewCandidate.array(),
  source: z.enum(["engine-artifact", "none"]),
})

export type BrowserPreviewTarget = z.infer<typeof BrowserPreviewTarget>

export async function resolveBrowserPreviewTarget(input: {
  projectRoot: string
  taskID: string
  signal?: AbortSignal
  isVisible?: (url: string) => Promise<boolean>
}): Promise<BrowserPreviewTarget> {
  input.signal?.throwIfAborted()
  const projectRoot = path.resolve(input.projectRoot)
  const taskID = input.taskID.trim()
  const persistedTargets = findRecentBrowserPreviewTargets(taskID)
  if (persistedTargets.length === 0) return missingBrowserPreviewTarget({ projectRoot, taskID })
  return resolvePersistedBrowserPreviewTarget(persistedTargets[0]!, persistedTargets, { ...input, projectRoot })
}

export async function resolvePersistedBrowserPreviewTargetByID(input: {
  projectRoot: string
  taskID: string
  targetID: string
  signal?: AbortSignal
}) {
  input.signal?.throwIfAborted()
  const selected = findBrowserPreviewTargetByID(input)
  if (!selected) return
  const recent = findRecentBrowserPreviewTargets(input.taskID, undefined, selected.id)
  const candidates = recent.some(item => item.id === selected.id) ? recent : [selected, ...recent]
  const target = await resolvePersistedBrowserPreviewTarget(selected, candidates, input)
  return { target, targetLocator: selected.locator }
}

async function resolvePersistedBrowserPreviewTarget(
  selected: PersistedBrowserPreviewTarget,
  candidates: PersistedBrowserPreviewTarget[],
  input: { projectRoot: string; signal?: AbortSignal; isVisible?: (url: string) => Promise<boolean> },
): Promise<BrowserPreviewTarget> {
  const { projectRoot, signal } = input
  const { id, taskID, url, viewports } = selected
  const evidence = await latestBrowserPreviewEvidence({
    projectRoot, taskID, targetID: id, targetLocator: selected.locator, viewports, signal,
  })
  const common = {
    projectRoot, taskID, id, url, viewports, ...evidence,
    candidates: browserPreviewCandidates(candidates, id),
  }
  const portError = browserPreviewPortError(url)
  if (portError || !(await isSelectedBrowserPreviewTargetVisible(selected, projectRoot, input.isVisible, signal))) {
    return {
      ...common,
      kind: "failed",
      status: "failed",
      source: selected.source,
      viewports: normalizeBrowserPreviewViewports(viewports),
      diagnostics: [portError ?? `Saved browser preview target is unreachable: ${url}`],
    }
  }
  return taskBrowserPreviewTarget({ ...common, diagnostics: [`Using task browser preview target ${id}.`] })
}

export function taskBrowserPreviewTarget(input: {
  projectRoot: string
  taskID: string
  id: string
  url: string
  viewports: BrowserPreviewViewport[]
  latestEvidenceIDs?: Partial<Record<BrowserPreviewViewportID, string>>
  latestComparisonEvidence?: BrowserPreviewTarget["latestComparisonEvidence"]
  diagnostics: string[]
  candidates?: BrowserPreviewCandidate[]
}): BrowserPreviewTarget {
  return {
    id: input.id,
    taskID: input.taskID,
    latestEvidenceIDs: input.latestEvidenceIDs,
    latestComparisonEvidence: input.latestComparisonEvidence,
    kind: "task-url",
    status: "ready",
    projectRoot: path.resolve(input.projectRoot),
    url: input.url,
    viewports: normalizeBrowserPreviewViewports(input.viewports),
    diagnostics: input.diagnostics,
    candidates: input.candidates ?? [],
    source: "engine-artifact",
  }
}

export function missingBrowserPreviewTarget(input: {
  projectRoot: string
  taskID: string
  diagnostics?: string[]
}): BrowserPreviewTarget {
  return {
    kind: "missing",
    status: "missing",
    projectRoot: path.resolve(input.projectRoot),
    taskID: input.taskID,
    viewports: [],
    diagnostics: input.diagnostics ?? ["No browser preview target saved for this task."],
    candidates: [],
    source: "none",
  }
}

async function isSelectedBrowserPreviewTargetVisible(
  target: PersistedBrowserPreviewTarget,
  projectRoot: string,
  isVisible: ((url: string) => Promise<boolean>) | undefined,
  signal?: AbortSignal,
): Promise<boolean> {
  const probe =
    isVisible ??
    ((url: string) => isBrowserPreviewTargetVisible({ url, taskID: target.taskID, cwd: projectRoot, signal }))
  return (await probe(target.url)) === true
}

function browserPreviewCandidates(
  targets: PersistedBrowserPreviewTarget[],
  selectedID: string,
): BrowserPreviewCandidate[] {
  return targets.map((target) => ({
    id: target.id,
    url: target.url,
    source: target.source,
    selected: target.id === selectedID,
    timeUpdated: target.timeUpdated,
  }))
}
