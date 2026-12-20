import type { Target } from "./target"
import { runRequest } from "../cmd/run-client"
import { local, number } from "../interactive/i18n"

type Selection = { uncommitted?: boolean; staged?: boolean; unstaged?: boolean; base?: string; commit?: string }
export function reviewTarget(args: Selection) {
  if (
    [args.uncommitted, args.staged, args.unstaged, args.base !== undefined, args.commit !== undefined].filter(Boolean)
      .length > 1
  )
    throw new Error(local("Choose one Git comparison", "请选择一种 Git 比较范围"))
  if (args.commit !== undefined || args.base !== undefined) {
    const kind = args.commit !== undefined ? ("commit" as const) : ("base" as const)
    const revision = args.commit ?? args.base!
    if (typeof revision !== "string" || !revision.trim())
      throw new Error(local("Supply a Git revision", "请指定 Git 版本"))
    return { kind, revision }
  }
  return { kind: args.staged ? ("staged" as const) : args.unstaged ? ("unstaged" as const) : ("uncommitted" as const) }
}
export type Review = ReturnType<typeof reviewTarget>
export async function resolveReview(target: Target, review: Review, signal: AbortSignal) {
  const { vcs } = target.sdk
  if (review.kind === "commit" || review.kind === "base") {
    return { ...review, ...(await runRequest("vcs.review", vcs.review(review, { signal }))) }
  }
  const files = await runRequest(
    "vcs.diff",
    vcs.diff({ mode: review.kind === "uncommitted" ? "git" : review.kind }, { signal }),
  )
  return {
    ...review,
    head: undefined,
    files: files.length,
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
  }
}
export function reviewSummary(r: Awaited<ReturnType<typeof resolveReview>>) {
  const labels = {
    staged: local("Staged", "已暂存"),
    unstaged: local("Unstaged", "未暂存"),
    uncommitted: local("Uncommitted", "未提交"),
    commit: local("Commit", "提交"),
    base: local("Branch", "分支"),
  }
  return [
    labels[r.kind],
    "base" in r && r.base,
    r.head,
    number(r.files) + local(" files", " 个文件"),
    "+" + number(r.additions),
    "-" + number(r.deletions),
  ]
    .filter(Boolean)
    .join(" · ")
}
