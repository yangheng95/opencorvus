import { batch } from "solid-js"
import { onAuthChange } from "./api-state"
import { createStore, reconcile } from "solid-js/store"
import { loadMissions, type MissionRecord } from "./mission"
import { captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent } from "./api"

export type { MissionTask, MissionRecord } from "./mission"

export function missionTaskCounts(tasks: readonly Pick<MissionRecord["tasks"][number], "activityStatus" | "latestTurnFailed">[]) {
  let running = 0
  let failedTaskCount = 0
  let completedIdleCount = 0
  for (const task of tasks) {
    if (task.activityStatus === "running") running++
    if (task.latestTurnFailed === true) failedTaskCount++
    else if (task.activityStatus === "inactive") completedIdleCount++
  }
  return { running, failedTaskCount, completedIdleCount }
}

const MISSION_BOARD_PAGE_SIZE = 50

interface MissionBoardState {
  records: MissionRecord[]
  accepted: boolean
  acceptedListRevision: number
  loading: boolean
  error: { cause: unknown } | undefined
}

const [missionBoardStore, setMissionBoardStore] = createStore<MissionBoardState>({
  records: [],
  accepted: false,
  acceptedListRevision: 0,
  loading: false,
  error: undefined,
})

export { missionBoardStore }

export function missionDraftPending(sessionID: string, savedAtRevision: number): boolean {
  if (!missionBoardStore.accepted) return true
  const current = missionBoardStore.records.find(mission => mission.sessionID === sessionID)
  return current ? Boolean(current.pendingPrompt) : missionBoardStore.acceptedListRevision === savedAtRevision
}

export function resolvePendingMissionDraftReceipt<
  T extends {
    sessionID: string
    directory: string
    productPillar: MissionRecord["productPillar"]
    title: string
    savedAtRevision: number
  },
>(
  receipt: T,
  state: Pick<MissionBoardState, "accepted" | "acceptedListRevision" | "records"> = missionBoardStore,
): T | null {
  if (!state.accepted) return receipt
  const current = state.records.find((mission) => mission.sessionID === receipt.sessionID)
  if (!current) return state.acceptedListRevision === receipt.savedAtRevision ? receipt : null
  if (!current.pendingPrompt) return null
  return {
    ...receipt,
    title: current.title || receipt.title,
    directory: current.directory,
    productPillar: current.productPillar,
  }
}

let controller: AbortController | undefined
let loadSequence = 0

export function cancelMissionBoardLoad(connecting = false): void {
  loadSequence += 1
  controller?.abort()
  controller = undefined
  setMissionBoardStore({ loading: connecting, error: undefined })
}

onAuthChange(() => {
  if (controller) cancelMissionBoardLoad()
})

export function retireMissionBoardProjection(clear = true): void {
  batch(() => {
    cancelMissionBoardLoad()
    if (clear) setMissionBoardStore({ records: [], accepted: false })
  })
}

/** Only an idle, accepted board can supply the directory for a single owner's activity. */
export async function reloadMissionBoard(authority = captureApiAuthority(), sessionID?: string): Promise<boolean> {
  assertApiAuthorityCurrent(authority)
  const directory = sessionID && !controller && missionBoardStore.accepted && !missionBoardStore.error
    ? missionBoardStore.records.find(record => record.sessionID === sessionID)?.directory
    : undefined
  controller?.abort()
  const nextController = new AbortController()
  controller = nextController
  const sequence = ++loadSequence
  const owns = () => sequence === loadSequence && isApiAuthorityCurrent(authority)
  setMissionBoardStore("loading", true)
  try {
    const records = new Map<string, MissionRecord>()
    if (directory) {
      for (const record of missionBoardStore.records) {
        if (record.directory !== directory) records.set(record.sessionID, record)
      }
    }
    let cursor: { updated: number; sessionID: string } | undefined
    while (true) {
      const page = await loadMissions({
        authority,
        directory,
        limit: MISSION_BOARD_PAGE_SIZE,
        cursorUpdated: cursor?.updated,
        cursorSessionID: cursor?.sessionID,
        signal: nextController.signal,
      })
      if (!owns()) return false
      for (const mission of page) records.set(mission.sessionID, mission)
      if (page.length < MISSION_BOARD_PAGE_SIZE) break
      const last = page.at(-1)!
      cursor = { updated: last.updated, sessionID: last.sessionID }
    }
    const next = [...records.values()]
    // The global list orders equal timestamps by descending Session ID.
    if (directory) next.sort((a, b) => b.updated - a.updated || (a.sessionID < b.sessionID ? 1 : a.sessionID > b.sessionID ? -1 : 0))
    batch(() => {
      setMissionBoardStore("records", reconcile(next, { key: "sessionID" }))
      if (!directory) setMissionBoardStore("acceptedListRevision", revision => revision + 1)
      setMissionBoardStore({ accepted: true, error: undefined })
    })
    return true
  } catch (error) {
    if (owns() && !(error instanceof DOMException && error.name === "AbortError")) {
      setMissionBoardStore("error", { cause: error })
    }
    return false
  } finally {
    if (controller === nextController) {
      controller = undefined
      setMissionBoardStore("loading", false)
    }
  }
}
