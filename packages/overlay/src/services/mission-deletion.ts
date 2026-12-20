import { captureApiAuthority, isApiAuthorityCurrent, onAuthChange } from "./api-state"
import type { MissionRecord } from "./mission"

export function captureMissionDeletion({
  missionID,
  directory,
  sessionID,
  title,
}: Pick<MissionRecord, "missionID" | "directory" | "sessionID" | "title">) {
  return Object.freeze({ authority: captureApiAuthority(), missionID, directory, sessionID, title })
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
