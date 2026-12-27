import type { FileChange } from "./file-change"
import type { VcsFileStatusEntry } from "@opencorvus-ai/sdk/client"

/** Combined diffs describe the content as modified. Only the index knows it is unmerged. */
export function reviewedGitChanges(changes: readonly FileChange[], entries: ReadonlyMap<string, Pick<VcsFileStatusEntry, "conflicted">>) {
  const reviewed: FileChange[] = []
  const seen = new Set<string>()
  for (const change of changes) {
    const entry = entries.get(change.file)
    if (!entry) continue
    if (!entry.conflicted) {
      reviewed.push(change)
      continue
    }
    seen.add(change.file)
    reviewed.push({ ...change, status: "conflicted", gitPatch: undefined })
  }
  // Git may omit a combined patch if the result already matches one parent.
  for (const [file, entry] of entries) {
    if (entry.conflicted && !seen.has(file)) {
      reviewed.push({
        file, openPath: file, status: "conflicted", additions: null, deletions: null,
        evidence: { kind: "incomplete", reason: "path_only", receipts: [] },
      })
    }
  }
  return reviewed
}

export function bulkIndexPaths(rows: readonly { item: Pick<FileChange, "file" | "status"> }[]) {
  return rows.filter(row => row.item.status !== "conflicted").map(row => row.item.file)
}

export function conflictStageRequest(entry: { path: string; revision?: string | null; entryIdentity?: string | null }) {
  return {
    paths: [entry.path],
    resolveConflicts: true as const,
    expectedEntries: [{
      path: entry.path,
      expectedRevision: entry.revision ?? null,
      expectedEntryIdentity: entry.entryIdentity ?? null,
    }],
  }
}
