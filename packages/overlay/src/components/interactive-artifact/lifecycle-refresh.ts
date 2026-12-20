import { createRevision } from "../../utils/operation-revision"

/** Ordering belongs to the host view. Only a server receipt supplies the lifecycle timestamp. */
export function createLifecycleRefresh(owns: () => boolean) {
  const requests = createRevision()
  let updated = 0
  return async function refresh<T extends { timeUpdated: number }>(
    read: () => Promise<T>,
    accept: (artifact: T) => void,
    fail: (cause: unknown) => void,
  ) {
    const request = requests.advance()
    const current = () => requests.current(request) && owns()
    try {
      const artifact = await read()
      if (!current() || artifact.timeUpdated < updated) return
      accept(artifact)
      updated = artifact.timeUpdated
    } catch (error) {
      if (current()) fail(error)
    }
  }
}
