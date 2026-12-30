import {
  ARTIFACT_SPACE_CATEGORIES,
  ArtifactSpaceOwnerKind,
  ArtifactSpaceSort,
  type ArtifactSpaceCategory,
  type ComposerIntent,
} from "@opencorvus-ai/transport-protocol"

export const ARTIFACT_SPACE_LAYOUTS = ["grid", "list"] as const
export type ArtifactSpaceLayout = (typeof ARTIFACT_SPACE_LAYOUTS)[number]

type SessionWorkspaceLocation =
  | { kind: "conversation"; sessionID: string; directory: string; experience: "chat" | "work" }
  | { kind: "mission"; sessionID: string; directory: string }

type SpaceWorkspaceLocation = {
  kind: "space"
  directory?: string
  category?: ArtifactSpaceCategory
  ownerKind?: ArtifactSpaceOwnerKind
  pinnedOnly?: boolean
  includeArchived?: boolean
  includeForkCopies?: boolean
  sort?: ArtifactSpaceSort
  layout?: ArtifactSpaceLayout
  entryID?: string
  search?: string
}

export type ClientWorkspaceLocation =
  | SessionWorkspaceLocation
  | SpaceWorkspaceLocation
  | { kind: "project"; directory: string }
  | { kind: "mission-board" }
  | {
      kind: "launcher"
      productPillar: "code" | "work"
      conversationTarget: "chat" | "mission"
    }
export type WorkspaceLocation = { kind: "task"; taskID: string } | ClientWorkspaceLocation

export class WorkspaceLocationError extends Error {
  override readonly name = "WorkspaceLocationError"
}

const LOCATION_PARAMS = [
  "taskID",
  "sessionID",
  "sessionKind",
  "directory",
  "experience",
  "launcher",
  "productPillar",
  "surface",
  "category",
  "owner",
  "pinned",
  "archived",
  "forks",
  "sort",
  "layout",
  "entryID",
  "q",
] as const
const UNSUPPORTED_TASK_PARAMS = ["task", "taskId", "task_id"]

function canonicalValue(params: URLSearchParams, name: string): string | undefined {
  const values = params.getAll(name)
  if (values.length === 0) return undefined
  if (values.length > 1) throw new WorkspaceLocationError(`Workspace location parameter "${name}" must appear once`)
  const value = values[0]?.trim()
  if (!value) throw new WorkspaceLocationError(`Workspace location parameter "${name}" must be non-empty`)
  return value
}

function canonicalBooleanFlag(params: URLSearchParams, name: string): boolean | undefined {
  const value = canonicalValue(params, name)
  if (value === undefined) return undefined
  if (value === "1" || value === "true") return true
  if (value === "0" || value === "false") return false
  throw new WorkspaceLocationError(`Unsupported Artifact Space flag "${name}=${value}"`)
}

export function workspaceLocationFromSearch(search: string): WorkspaceLocation | null {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search)
  for (const name of UNSUPPORTED_TASK_PARAMS) {
    if (params.has(name)) throw new WorkspaceLocationError(`Unsupported workspace location parameter "${name}"`)
  }
  const taskID = canonicalValue(params, "taskID")
  const sessionID = canonicalValue(params, "sessionID")
  const sessionKind = canonicalValue(params, "sessionKind")
  const directory = canonicalValue(params, "directory")
  const experience = canonicalValue(params, "experience")
  const launcher = canonicalValue(params, "launcher")
  const productPillar = canonicalValue(params, "productPillar")
  const surface = canonicalValue(params, "surface")
  const category = canonicalValue(params, "category")
  const owner = canonicalValue(params, "owner")
  const pinned = canonicalBooleanFlag(params, "pinned")
  const archived = canonicalBooleanFlag(params, "archived")
  const forks = canonicalBooleanFlag(params, "forks")
  const sort = canonicalValue(params, "sort")
  const layout = canonicalValue(params, "layout")
  const entryID = canonicalValue(params, "entryID")
  const q = canonicalValue(params, "q")
  const hasSpaceParams = Boolean(
    category ||
      owner ||
      pinned !== undefined ||
      archived !== undefined ||
      forks !== undefined ||
      sort ||
      layout ||
      entryID ||
      q,
  )
  if (surface || hasSpaceParams) {
    if (surface === "project") {
      if (!directory || taskID || sessionID || sessionKind || experience || launcher || productPillar || hasSpaceParams) {
        throw new WorkspaceLocationError("Project home requires only its directory")
      }
      return { kind: "project", directory }
    }
    if (surface === "mission-board") {
      if (taskID || sessionID || sessionKind || directory || experience || launcher || productPillar || hasSpaceParams) {
        throw new WorkspaceLocationError("Mission board location cannot be combined with other workspace parameters")
      }
      return { kind: "mission-board" }
    }
    if (surface !== "space") {
      throw new WorkspaceLocationError("Unsupported workspace surface location parameter")
    }
    if (taskID || sessionID || sessionKind || experience || launcher || productPillar) {
      throw new WorkspaceLocationError("Space location cannot be combined with conversation or task parameters")
    }
    if (category && !(ARTIFACT_SPACE_CATEGORIES as readonly string[]).includes(category)) {
      throw new WorkspaceLocationError(`Unsupported Artifact Space category "${category}"`)
    }
    const parsedOwner = owner ? ArtifactSpaceOwnerKind.safeParse(owner) : undefined
    if (parsedOwner && !parsedOwner.success) {
      throw new WorkspaceLocationError(`Unsupported Artifact Space owner "${owner}"`)
    }
    const parsedSort = sort ? ArtifactSpaceSort.safeParse(sort) : undefined
    if (parsedSort && !parsedSort.success) {
      throw new WorkspaceLocationError(`Unsupported Artifact Space sort "${sort}"`)
    }
    if (layout && !(ARTIFACT_SPACE_LAYOUTS as readonly string[]).includes(layout)) {
      throw new WorkspaceLocationError(`Unsupported Artifact Space layout "${layout}"`)
    }
    return {
      kind: "space",
      ...(directory ? { directory } : {}),
      ...(category ? { category: category as ArtifactSpaceCategory } : {}),
      ...(parsedOwner?.success ? { ownerKind: parsedOwner.data } : {}),
      ...(pinned ? { pinnedOnly: true } : {}),
      ...(archived ? { includeArchived: true } : {}),
      ...(forks ? { includeForkCopies: true } : {}),
      ...(parsedSort?.success && parsedSort.data !== "newest" ? { sort: parsedSort.data } : {}),
      ...(layout && layout !== "grid" ? { layout: layout as ArtifactSpaceLayout } : {}),
      ...(entryID ? { entryID } : {}),
      ...(q ? { search: q } : {}),
    }
  }
  if (launcher || productPillar) {
    if (taskID || sessionID || sessionKind || directory || experience) throw new WorkspaceLocationError("Launcher location must contain only its creation intent")
    if ((launcher === "chat" || launcher === "mission") && (productPillar === "code" || productPillar === "work")) {
      return { kind: "launcher", conversationTarget: launcher, productPillar }
    }
    throw new WorkspaceLocationError("Launcher location requires its declared creation intent")
  }
  if (taskID) {
    if (sessionID || sessionKind || directory || experience) {
      throw new WorkspaceLocationError("Task location must contain only its taskID")
    }
    return { kind: "task", taskID }
  }
  if (!sessionID) {
    if (sessionKind || directory || experience) throw new WorkspaceLocationError("Session location requires sessionID")
    return null
  }
  if (!directory) throw new WorkspaceLocationError("Session location requires directory")
  if (sessionKind === "conversation" && (experience === "chat" || experience === "work")) {
    return { kind: "conversation", sessionID, directory, experience }
  }
  if (sessionKind === "mission" && experience === undefined) return { kind: "mission", sessionID, directory }
  throw new WorkspaceLocationError("Session location requires its declared kind and conversation experience")
}

export function composerWorkspaceLocation(directory: string, intent: ComposerIntent): WorkspaceLocation {
  return directory.trim()
    ? { kind: "project", directory: directory.trim() }
    : { kind: "launcher", productPillar: intent.productPillar, conversationTarget: intent.conversationTarget }
}

export function initialSelectionWorkspaceLocation(source: {
  kind: "task" | "session"
  id: string
  directory?: string
  sessionKind?: "conversation" | "mission"
  experience?: "chat" | "work"
}): WorkspaceLocation | null {
  const id = source.id.trim()
  if (!id) return null
  if (source.kind === "task") return { kind: "task", taskID: id }
  const directory = source.directory?.trim() || ""
  if (!directory) return null
  if (source.sessionKind === "mission") return { kind: "mission", sessionID: id, directory }
  if (source.sessionKind === "conversation" && (source.experience === "chat" || source.experience === "work")) {
    return { kind: "conversation", sessionID: id, directory, experience: source.experience }
  }
  return null
}

let replay: { destination?: string } | undefined

export function isApplyingWorkspaceHistoryNavigation(): boolean {
  return !!replay
}

export async function withWorkspaceHistoryNavigation<T>(fn: (owns: () => boolean) => Promise<T> | T): Promise<T> {
  const owner = {
    destination: typeof window === "undefined" ? undefined :
      workspaceLocationHref(workspaceLocationFromSearch(window.location.search), window.location.href),
  }
  replay = owner
  try {
    return await fn(() => replay === owner)
  } finally {
    if (replay === owner) replay = undefined
  }
}

export function workspaceLocationHref(location: WorkspaceLocation | null, baseHref: string): string {
  const url = new URL(baseHref)
  for (const name of [...LOCATION_PARAMS, ...UNSUPPORTED_TASK_PARAMS]) url.searchParams.delete(name)
  if (location?.kind === "task") url.searchParams.set("taskID", location.taskID)
  else if (location?.kind === "mission-board") {
    url.searchParams.set("surface", "mission-board")
  } else if (location?.kind === "project") {
    url.searchParams.set("surface", "project")
    url.searchParams.set("directory", location.directory)
  } else if (location?.kind === "space") {
    url.searchParams.set("surface", "space")
    if (location.directory) url.searchParams.set("directory", location.directory)
    if (location.category) url.searchParams.set("category", location.category)
    if (location.ownerKind) url.searchParams.set("owner", location.ownerKind)
    if (location.pinnedOnly) url.searchParams.set("pinned", "1")
    if (location.includeArchived) url.searchParams.set("archived", "1")
    if (location.includeForkCopies) url.searchParams.set("forks", "1")
    if (location.sort && location.sort !== "newest") url.searchParams.set("sort", location.sort)
    if (location.layout && location.layout !== "grid") url.searchParams.set("layout", location.layout)
    if (location.entryID) url.searchParams.set("entryID", location.entryID)
    if (location.search?.trim()) url.searchParams.set("q", location.search.trim())
  } else if (location?.kind === "launcher") {
    url.searchParams.set("launcher", location.conversationTarget)
    url.searchParams.set("productPillar", location.productPillar)
  } else if (location) {
    url.searchParams.set("sessionID", location.sessionID)
    url.searchParams.set("sessionKind", location.kind)
    url.searchParams.set("directory", location.directory)
    if (location.kind === "conversation") url.searchParams.set("experience", location.experience)
  }
  return url.href
}

/** The URL is the refresh input; History state is retained, never a selection cache. */
export function replaceWorkspaceLocation(location: WorkspaceLocation | null): void {
  if (typeof window === "undefined") return
  const href = workspaceLocationHref(location, window.location.href)
  if (href !== window.location.href) window.history.replaceState(window.history.state, "", href)
}

/** Push a distinct user-initiated surface or workspace navigation entry for Browser Back/Forward. */
export function pushWorkspaceLocation(location: WorkspaceLocation | null): void {
  if (typeof window === "undefined") return
  const href = workspaceLocationHref(location, window.location.href)
  const destination = replay?.destination
  if (href !== destination) replay = undefined
  if (href === window.location.href) return
  if (href === destination) {
    window.history.replaceState(window.history.state, "", href)
    return
  }
  window.history.pushState(window.history.state, "", href)
}
