import { createRevision } from "../utils/operation-revision"
import { formatErrorDetails } from "../utils/error-details"

export interface ProviderSaveIssue {
  stage?: string
  phase?: string
  providerID?: string
  resource?: string
  message: string
}

export interface ProviderSaveFollowup {
  phase: string
  run(): Promise<readonly ProviderSaveIssue[] | void>
}

/** A dispatched write belongs to its connection. Hiding the form only retires its UI receipt. */
export async function settleProviderSaveFollowups(
  operations: readonly ProviderSaveFollowup[],
  ownsTransaction: () => boolean,
): Promise<ProviderSaveIssue[]> {
  const issues: ProviderSaveIssue[] = []
  for (const operation of operations) {
    if (!ownsTransaction()) break
    try {
      const result = await operation.run()
      if (result) {
        for (const issue of result) {
          issues.push({
            ...issue,
            stage: operation.phase,
          })
        }
      }
    } catch (error) {
      issues.push({ stage: operation.phase, message: formatErrorDetails(error) })
    }
  }
  return issues
}

/** Saving one provider never consumes a newer edit, even if the text is identical. */
export function createProviderEdits() {
  const revisions = new Map<string, ReturnType<typeof createRevision>>()
  function revision(id: string) {
    let current = revisions.get(id)
    if (!current) revisions.set(id, current = createRevision())
    return current
  }
  return {
    edit: (id: string) => revision(id).advance(),
    capture(id: string) {
      const owner = revision(id)
      const submitted = owner.snapshot({})
      return () => revisions.get(id) === owner && owner.current(submitted.revision)
    },
    clear: () => revisions.clear(),
  }
}
