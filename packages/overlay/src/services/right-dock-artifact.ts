import { createSignal } from "solid-js"
import {
  artifactReadLocatorKey,
  type ArtifactReadLocator as CanonicalArtifactReadLocator,
} from "@opencorvus-ai/plugin/artifact-read-locator-key"
import { captureApiAuthority, isApiAuthorityCurrent, onAuthChange, type ApiAuthority } from "./api-state"
import type { ArtifactReadLocator } from "./conversation-artifact"
import type { IconName } from "../components/ui/Icon"
import { projectDirectoryKey } from "../utils/project-directory"
import { randomUUID } from "../utils/random-id"

export type RightDockArtifactScope = {
  directory: string
  authority: ApiAuthority
}

export type RightDockTaskArtifactEntry = {
  kind: "task-resource"
  key: string
  tabID: string
  taskID: string
  title: string
  locator: ArtifactReadLocator
  scope: RightDockArtifactScope
  iconName: IconName
}

export type RightDockInteractiveArtifactEntry = {
  kind: "interactive"
  key: string
  tabID: string
  sessionID: string
  artifactID: string
  directory: string
  title: string
  part: unknown
  iconName: IconName
  authority: ApiAuthority
}

export type RightDockArtifactEntry = RightDockTaskArtifactEntry | RightDockInteractiveArtifactEntry

export interface RightDockArtifactPresenter {
  openTab: (tabID: string) => void
  closeTab: (tabID: string) => void
}

const [rightDockArtifacts, setRightDockArtifacts] = createSignal<RightDockArtifactEntry[]>([])
let presenter: RightDockArtifactPresenter | undefined

export { rightDockArtifacts }

export function registerRightDockArtifactPresenter(next: RightDockArtifactPresenter): () => void {
  presenter = next
  return () => {
    if (presenter === next) presenter = undefined
  }
}

export function taskArtifactRightDockKey(taskID: string, locator: ArtifactReadLocator): string {
  return `task:${taskID}:${artifactReadLocatorKey(locator as CanonicalArtifactReadLocator)}`
}

export function interactiveArtifactRightDockKey(sessionID: string, artifactID: string): string {
  return `interactive:${sessionID}:${artifactID}`
}

export function rightDockArtifactOwnedBy(entry: RightDockArtifactEntry, directory: string): boolean {
  const owner = entry.kind === "task-resource" ? entry.scope : entry
  return isApiAuthorityCurrent(owner.authority) && projectDirectoryKey(owner.directory) === projectDirectoryKey(directory)
}

export function rightDockArtifactByTabID(tabID: string): RightDockArtifactEntry | undefined {
  return rightDockArtifacts().find((entry) => entry.tabID === tabID)
}

export function pinnedInteractiveArtifactTabID(sessionID: string, artifactID: string, directory: string): string | undefined {
  if (!sessionID || !artifactID) return undefined
  const key = interactiveArtifactRightDockKey(sessionID, artifactID)
  return rightDockArtifacts().find((entry) =>
    entry.kind === "interactive" && entry.key === key && rightDockArtifactOwnedBy(entry, directory)
  )?.tabID
}

export function openTaskArtifactInRightDock(input: {
  taskID: string
  locator: ArtifactReadLocator
  title: string
  directory: string
  authority?: ApiAuthority
  iconName?: IconName
}): string {
  const authority = input.authority ?? captureApiAuthority()
  const key = taskArtifactRightDockKey(input.taskID, input.locator)
  if (!isApiAuthorityCurrent(authority)) return ""
  const existing = rightDockArtifacts().find((entry) => entry.key === key && rightDockArtifactOwnedBy(entry, input.directory))
  if (existing && existing.kind === "task-resource") {
    const nextEntry: RightDockTaskArtifactEntry = {
      ...existing,
      title: input.title || existing.title,
      locator: input.locator,
      scope: { directory: input.directory, authority },
      iconName: input.iconName ?? existing.iconName,
    }
    setRightDockArtifacts((current) => current.map((item) => (item.tabID === existing.tabID ? nextEntry : item)))
    presenter?.openTab(existing.tabID)
    return existing.tabID
  }
  const tabID = `artifact:${randomUUID()}`
  const created: RightDockTaskArtifactEntry = {
    kind: "task-resource",
    key,
    tabID,
    taskID: input.taskID,
    title: input.title,
    locator: input.locator,
    scope: { directory: input.directory, authority },
    iconName: input.iconName ?? "file-document",
  }
  setRightDockArtifacts((current) => [...current, created])
  presenter?.openTab(tabID)
  return tabID
}

export function openInteractiveArtifactInRightDock(input: {
  sessionID: string
  artifactID: string
  directory: string
  title: string
  part: unknown
  authority?: ApiAuthority
  iconName?: IconName
}): string {
  const authority = input.authority ?? captureApiAuthority()
  const key = interactiveArtifactRightDockKey(input.sessionID, input.artifactID)
  if (!isApiAuthorityCurrent(authority)) return ""
  const existing = rightDockArtifacts().find((entry) => entry.key === key && rightDockArtifactOwnedBy(entry, input.directory))
  if (existing && existing.kind === "interactive") {
    const nextEntry: RightDockInteractiveArtifactEntry = {
      ...existing,
      title: input.title || existing.title,
      part: input.part,
      directory: input.directory,
      authority,
      iconName: input.iconName ?? existing.iconName,
    }
    setRightDockArtifacts((current) => current.map((item) => (item.tabID === existing.tabID ? nextEntry : item)))
    presenter?.openTab(existing.tabID)
    return existing.tabID
  }
  const tabID = `artifact:${randomUUID()}`
  const created: RightDockInteractiveArtifactEntry = {
    kind: "interactive",
    key,
    tabID,
    sessionID: input.sessionID,
    artifactID: input.artifactID,
    directory: input.directory,
    title: input.title,
    part: input.part,
    iconName: input.iconName ?? "file-document",
    authority,
  }
  setRightDockArtifacts((current) => [...current, created])
  presenter?.openTab(tabID)
  return tabID
}

export function focusRightDockArtifactTab(tabID: string): void {
  if (!rightDockArtifactByTabID(tabID)) return
  presenter?.openTab(tabID)
}

export function requestCloseRightDockArtifactTab(tabID: string): void {
  if (!rightDockArtifactByTabID(tabID)) return
  if (presenter) {
    presenter.closeTab(tabID)
  } else {
    removeRightDockArtifactTab(tabID)
  }
}

export function removeRightDockArtifactTab(tabID: string): void {
  setRightDockArtifacts((current) => current.filter((entry) => entry.tabID !== tabID))
}

export function clearRightDockArtifacts(): void {
  setRightDockArtifacts([])
}

onAuthChange(() => {
  setRightDockArtifacts((current) =>
    current.filter((entry) => {
      const authority = entry.kind === "task-resource" ? entry.scope.authority : entry.authority
      return isApiAuthorityCurrent(authority)
    }),
  )
})
