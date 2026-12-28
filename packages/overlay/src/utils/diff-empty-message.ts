import type { GitScope } from "../services/diff"
import type { FileChange } from "./file-change"

export function resolveDiffEmptyMessageKey(item: Pick<FileChange, "evidence" | "isText" | "before" | "after">, gitScope?: GitScope): string {
  if (item.evidence.kind === "incomplete") {
    if (item.evidence.reason === "path_only" && gitScope !== undefined) {
      return "diff.incomplete.vcs_diff_unavailable"
    }
    return `diff.incomplete.${item.evidence.reason}`
  }
  if (item.isText === false) return "diff.non_text"
  if (typeof item.before === "string" && typeof item.after === "string" && item.before === item.after) {
    return "diff.empty_unchanged"
  }
  return "diff.no_preview"
}
