import { batch, createSignal, type Accessor, type Setter } from "solid-js"
import type { SourceFileRange } from "@opencorvus-ai/sdk"
import { assertApiAuthorityCurrent, isApiAuthorityCurrent, type ApiAuthority } from "../api"
import type { StoredAttachmentReference } from "../attachment-reference"
import type { FileDocumentPosition } from "../../utils/file-reference"

export interface FileOperationScope {
  directory: string
  authority?: ApiAuthority
}

export interface FileEditorTarget extends FileOperationScope {
  attachment?: StoredAttachmentReference
  path: string
  range?: SourceFileRange
  markdownSection?: string
  htmlFragment?: string
  historyID?: string
  sourceAbsolutePath?: string
  displayName?: string
  documentPosition?: FileDocumentPosition
  previousDocument?: FileEditorTarget
}

export interface FileDocumentOrigin {
  target: FileEditorTarget
  position?: FileDocumentPosition
  fragment?: string
}

export interface OpenFileTab {
  readonly id: string
  readonly target: FileEditorTarget
}

export interface FileSaveReceipt {
  readonly resourceID: string
  readonly revision: string
}

export interface FileEditorNavigationOwner {
  getSavedSnapshot?: () => FileSaveReceipt | undefined
  confirmLeave: () => Promise<number | null>
  getRevision: () => number
  isBusy: () => boolean
  isDirty: () => boolean
  save?: () => Promise<boolean>
  getDraftText?: () => string | undefined
  referenceInChat?: () => void
  resourceID?: () => string | undefined
  previewPaths?: () => Iterable<string>
  requestDiskCheck?: (previewPaths?: readonly string[]) => void
}

export interface FileEditorCommitBoundary {
  isCurrent: () => boolean
  commit: () => void
}

export interface FileEditorCloseHandle {
  isCurrent: () => boolean
  commit: () => void
  release: () => void
}

export type FileEditorClosePreparation =
  | { status: "ready"; handle: FileEditorCloseHandle }
  | { status: "cancelled" | "superseded" | "busy" }

export class FileEditorAdmissionError extends DOMException {
  constructor(readonly reason: "cancelled" | "superseded" | "busy") {
    super(`File editor admission ${reason}`, "AbortError")
  }
}

export interface FileTabRegistry {
  openFileTabs: Accessor<OpenFileTab[]>
  setOpenFileTabs: Setter<OpenFileTab[]>
  activeFileTabID: Accessor<string | null>
  setActiveFileTabID: (tabID: string | null) => void
  fileTabByID: (tabID: string) => OpenFileTab | undefined
  fileTargetForTab: (tabID: string) => FileEditorTarget | null
  selectedFileTarget: Accessor<FileEditorTarget | null>
  fileEditorOwners: Accessor<ReadonlyMap<string, FileEditorNavigationOwner>>
  bumpFileWorkbenchRevision: () => void
}

export function isFileEditorNavigationBusy(state: {
  saving: boolean
  dirty: boolean
  resourceReady: boolean
  reloading: boolean
}): boolean {
  return state.saving || (state.dirty && (!state.resourceReady || state.reloading))
}

export function sameFileEditorResource(left: FileEditorTarget | null, right: FileEditorTarget | null): boolean {
  return (
    left?.path === right?.path &&
    left?.attachment?.url === right?.attachment?.url &&
    left?.directory === right?.directory &&
    left?.sourceAbsolutePath === right?.sourceAbsolutePath
  )
}

export function nextActiveFileTabAfterRemoval(
  current: readonly OpenFileTab[],
  removedIDs: ReadonlySet<string>,
  currentActiveID: string | null,
): string | null {
  const remaining = current.filter((tab) => !removedIDs.has(tab.id))
  if (remaining.length === 0) return null
  if (currentActiveID && remaining.some((tab) => tab.id === currentActiveID)) return currentActiveID
  const remainingIDs = new Set(remaining.map((tab) => tab.id))
  const activeIndex = current.findIndex((tab) => tab.id === currentActiveID)
  const previousTab =
    activeIndex < 0
      ? undefined
      : current
          .slice(0, activeIndex)
          .reverse()
          .find((tab) => remainingIDs.has(tab.id))
  const nextTab = current.slice(Math.max(0, activeIndex + 1)).find((tab) => remainingIDs.has(tab.id))
  return previousTab?.id ?? nextTab?.id ?? remaining[0]!.id
}

interface TabAdmissionSnapshot {
  readonly tabID: string
  readonly target: FileEditorTarget
  readonly owner: FileEditorNavigationOwner | undefined
  approvedRevision: number
}

export interface FileEditorRevealState {
  readonly revision: number
  readonly tabID: string | null
  readonly split: boolean
  readonly zipMember?: import("@opencorvus-ai/util/zip-archive").ZipMemberLocation
}

export function createTabAdmission({ openFileTabs, fileEditorOwners, fileTargetForTab }: FileTabRegistry) {
  const [fileEditorReveal, setFileEditorReveal] = createSignal<FileEditorRevealState>({
    revision: 0,
    tabID: null,
    split: false,
  })
  const fileEditorRevealRevision = () => fileEditorReveal().revision

  const [blockedFileNavigation, setBlockedFileNavigation] = createSignal<{
    tabID: string
    target: FileEditorTarget
    authority: ApiAuthority
    revealRevision: number
  }>()

  let fileEditorNavigationGeneration = 0
  const [fileEditorAdmission, setFileEditorAdmission] = createSignal<{ phase: "preparing" | "reserved" }>()
  const approvedDestructiveDeleteTabs = new Map<string, ApiAuthority>()

  /**
   * Authorize specific dirty open tabs for a confirmed destructive delete so
   * `prepareFileTabsAdmission` skips the contradictory "Save and continue"
   * leave dialog while still reserving those tabs and closing them ONLY if
   * `DELETE /file/item` commits.
   */
  function approveDestructiveDeleteTabs(tabIDs: readonly string[], authority: ApiAuthority): () => void {
    for (const tabID of tabIDs) approvedDestructiveDeleteTabs.set(tabID, authority)
    return () => {
      for (const tabID of tabIDs) {
        if (approvedDestructiveDeleteTabs.get(tabID) === authority) {
          approvedDestructiveDeleteTabs.delete(tabID)
        }
      }
    }
  }
  const fileEditorAdmissionPhase = () => fileEditorAdmission()?.phase ?? "idle"
  const fileEditorReserved = () => fileEditorAdmissionPhase() === "reserved"

  function assertFileEditorAvailable(): void {
    if (fileEditorReserved()) throw new FileEditorAdmissionError("busy")
  }

  function fileEditorNavigationBlockedTabID(): string | null {
    const blocked = blockedFileNavigation()
    if (!blocked) return null
    const current = fileTargetForTab(blocked.tabID)
    if (
      current &&
      current === blocked.target &&
      blocked.revealRevision === fileEditorRevealRevision() &&
      isApiAuthorityCurrent(blocked.authority)
    ) {
      return blocked.tabID
    }
    return null
  }

  function fileEditorNavigationBlocked(): boolean {
    return fileEditorNavigationBlockedTabID() !== null
  }

  function clearBlockedFileNavigation(tabID?: string): void {
    const blocked = blockedFileNavigation()
    if (!blocked) return
    if (tabID === undefined || blocked.tabID === tabID) {
      setBlockedFileNavigation(undefined)
    }
  }

  async function prepareFileTabsAdmission(input: {
    affectedTabIDs: readonly string[]
    needsDecision: boolean
    apply: () => void
    authority: ApiAuthority
    boundary?: FileEditorCommitBoundary
    passive?: boolean
  }): Promise<FileEditorClosePreparation> {
    const { affectedTabIDs, needsDecision, apply, authority, boundary, passive } = input
    assertApiAuthorityCurrent(authority)
    if (fileEditorReserved()) return { status: "busy" }
    if (passive && fileEditorAdmission()) return { status: "superseded" }

    const generation = passive ? fileEditorNavigationGeneration : ++fileEditorNavigationGeneration
    const tabs = openFileTabs()
    const owners = fileEditorOwners()
    const snapshots: TabAdmissionSnapshot[] = []
    for (const tabID of affectedTabIDs) {
      const tab = tabs.find((item) => item.id === tabID)
      if (!tab) continue
      const owner = owners.get(tabID)
      if (owner?.isBusy()) return { status: "busy" }
      snapshots.push({ tabID, target: tab.target, owner, approvedRevision: owner?.getRevision() ?? 0 })
    }

    const preparation = passive ? undefined : ({ phase: "preparing" } as const)
    if (preparation) setFileEditorAdmission(preparation)

    const snapshotsCurrent = (): boolean => {
      const latestOwners = fileEditorOwners()
      for (const snap of snapshots) {
        const currentTarget = fileTargetForTab(snap.tabID)
        const currentOwner = latestOwners.get(snap.tabID)
        if (!sameFileEditorResource(snap.target, currentTarget)) return false
        if (currentOwner !== snap.owner) return false
        if (snap.owner && snap.owner.getRevision() !== snap.approvedRevision) return false
      }
      return true
    }

    try {
      for (const snap of snapshots) {
        const deleteApproved =
          approvedDestructiveDeleteTabs.get(snap.tabID) === authority && isApiAuthorityCurrent(authority)
        if (needsDecision && snap.owner && !deleteApproved) {
          const revision = await snap.owner.confirmLeave()
          assertApiAuthorityCurrent(authority)
          if (revision === null) return { status: "cancelled" }
          snap.approvedRevision = revision
        } else if (snap.owner) {
          snap.approvedRevision = snap.owner.getRevision()
        }
        if (
          generation !== fileEditorNavigationGeneration ||
          (preparation ? fileEditorAdmission() !== preparation : Boolean(fileEditorAdmission())) ||
          (boundary && !boundary.isCurrent()) ||
          !snapshotsCurrent()
        ) {
          return { status: "superseded" }
        }
      }

      for (const snap of snapshots) {
        if (snap.owner?.isBusy()) return { status: "busy" }
      }

      if (passive) {
        if (generation !== fileEditorNavigationGeneration || Boolean(fileEditorAdmission()) || (boundary && !boundary.isCurrent()) || !snapshotsCurrent()) {
          return { status: "superseded" }
        }
        let committed = false
        return {
          status: "ready",
          handle: {
            isCurrent: () =>
              !committed &&
              generation === fileEditorNavigationGeneration &&
              !fileEditorAdmission() &&
              snapshotsCurrent() &&
              isApiAuthorityCurrent(authority) &&
              (!boundary || boundary.isCurrent()),
            commit: () => {
              if (committed) return
              committed = true
              batch(() => {
                apply()
                boundary?.commit()
              })
            },
            release: () => {},
          },
        }
      }

      const reservation = { phase: "reserved" } as const
      setFileEditorAdmission(reservation)
      const release = () => {
        if (fileEditorAdmission() === reservation) setFileEditorAdmission(undefined)
      }
      return {
        status: "ready",
        handle: {
          isCurrent: () =>
            fileEditorAdmission() === reservation &&
            generation === fileEditorNavigationGeneration &&
            snapshotsCurrent() &&
            isApiAuthorityCurrent(authority) &&
            (!boundary || boundary.isCurrent()),
          commit: () => {
            if (fileEditorAdmission() !== reservation) return
            batch(() => {
              setBlockedFileNavigation(undefined)
              apply()
              try {
                boundary?.commit()
              } finally {
                release()
              }
            })
          },
          release,
        },
      }
    } finally {
      if (preparation && fileEditorAdmission() === preparation) setFileEditorAdmission(undefined)
    }
  }

  async function runTabAdmission(input: {
    affectedTabIDs: readonly string[]
    needsDecision: boolean
    apply: () => void
    authority: ApiAuthority
    boundary?: FileEditorCommitBoundary
    reveal?: boolean
    revealTarget?: () => { tabID: string | null; split?: boolean; zipMember?: FileEditorRevealState["zipMember"] } | null
    blockedTabID?: string
    passive?: boolean
  }): Promise<boolean> {
    const blockedID = input.blockedTabID
    const blockedTarget = blockedID ? fileTargetForTab(blockedID) : null
    const revealRevision = fileEditorRevealRevision()
    const result = await prepareFileTabsAdmission(input)
    if (result.status !== "ready") {
      if (
        result.status === "busy" &&
        blockedID &&
        blockedTarget &&
        fileTargetForTab(blockedID) === blockedTarget &&
        fileEditorRevealRevision() === revealRevision &&
        isApiAuthorityCurrent(input.authority)
      ) {
        setBlockedFileNavigation({
          tabID: blockedID,
          target: blockedTarget,
          authority: input.authority,
          revealRevision,
        })
      }
      return false
    }
    try {
      assertApiAuthorityCurrent(input.authority)
      if (!result.handle.isCurrent()) return false
      batch(() => {
        result.handle.commit()
        if (input.reveal) {
          const target = input.revealTarget?.()
          setFileEditorReveal((value) => ({
            revision: value.revision + 1,
            tabID: target ? target.tabID : null,
            split: Boolean(target?.split),
            zipMember: target?.zipMember,
          }))
        }
      })
      return true
    } finally {
      result.handle.release()
    }
  }

  function bumpFileEditorRevealRevision(target?: { tabID?: string | null; split?: boolean }): void {
    setFileEditorReveal((value) => ({
      revision: value.revision + 1,
      tabID: target?.tabID ?? null,
      split: Boolean(target?.split),
    }))
  }

  return {
    prepareFileTabsAdmission, runTabAdmission, assertFileEditorAvailable, fileEditorReserved,
    fileEditorAdmissionPhase, fileEditorReveal, fileEditorRevealRevision, bumpFileEditorRevealRevision,
    fileEditorNavigationBlockedTabID, fileEditorNavigationBlocked,
    clearBlockedFileNavigation, approveDestructiveDeleteTabs,
  }
}

export type TabAdmission = ReturnType<typeof createTabAdmission>
