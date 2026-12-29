import { captureApiAuthority, isApiAuthorityCurrent, onAuthChange } from "./api-state"
import type { MissionRecord } from "./mission"

export function captureMissionDeletion({
  missionID,
  directory,
  sessionID,
  title,
  displayTitle,
  projectLabel,
}: Pick<MissionRecord, "missionID" | "directory" | "sessionID" | "title"> & {
  displayTitle?: string
  projectLabel?: string
}) {
  return Object.freeze({
    authority: captureApiAuthority(),
    missionID,
    directory,
    sessionID,
    title,
    displayTitle: displayTitle?.trim() || title,
    projectLabel: projectLabel?.trim() || "",
  })
}

export type MissionDeletion = ReturnType<typeof captureMissionDeletion>

export async function confirmMissionDeletion(
  target: MissionDeletion,
  lifetime: AbortController,
  confirm: (signal: AbortSignal) => Promise<boolean>,
): Promise<boolean> {
  const current = () => !lifetime.signal.aborted && isApiAuthorityCurrent(target.authority)
  if (!current()) return false
  const unsubscribe = onAuthChange(() => {
    if (!current()) lifetime.abort()
  })
  try {
    return (await confirm(lifetime.signal)) && current()
  } finally {
    unsubscribe()
  }
}
