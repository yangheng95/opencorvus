import { localeTag, t } from "../utils/i18n"
import {
  ProjectWorktreeDeleteReceipt,
  ProjectWorktreeList,
  type ProjectWorktreeInfo,
} from "@opencorvus-ai/transport-protocol"
import { apiJson, ApiAuthorityChangedError, captureApiAuthority, type ApiAuthority } from "./api"

export const PROJECT_WORKTREE_DELETE_TIMEOUT_MILLISECONDS = 15 * 60 * 1000

export type { ProjectWorktreeInfo }
type Target = Pick<ProjectWorktreeInfo, "directory" | "occurrenceID">
export type WorktreeRemoval = Target & { receipt: ProjectWorktreeDeleteReceipt }

export interface ProjectWorktreeDeleteFailure {
  directory: string
  error: string
}

export class ProjectWorktreeBulkDeleteError extends Error {
  readonly receipts: WorktreeRemoval[]
  get deleted() {
    return this.receipts.length
  }
  readonly failures: ProjectWorktreeDeleteFailure[]

  constructor(input: { receipts: WorktreeRemoval[]; failures: ProjectWorktreeDeleteFailure[] }) {
    const failureDetails = input.failures.map((failure) => `${failure.directory}: ${failure.error}`).join("\n")
    super(
      t("worktree.batch_error", {
        deleted: input.receipts.length.toLocaleString(localeTag()),
        failed: input.failures.length.toLocaleString(localeTag()),
        details: failureDetails,
      }),
    )
    this.name = "ProjectWorktreeBulkDeleteError"
    this.receipts = input.receipts
    this.failures = input.failures
  }
}

function projectWorktreesPath(projectDirectory: string): string {
  const directory = String(projectDirectory || "").trim()
  if (!directory) throw new Error("project/current/worktrees requires a project directory")
  return `project/current/worktrees?directory=${encodeURIComponent(directory)}`
}

export async function loadProjectWorktrees(
  projectDirectory: string,
  authority: ApiAuthority = captureApiAuthority(),
): Promise<ProjectWorktreeInfo[]> {
  return ProjectWorktreeList.parse(await apiJson<unknown>(projectWorktreesPath(projectDirectory), { authority }))
}

export async function deleteProjectWorktree(
  projectDirectory: string,
  { directory, occurrenceID }: Target,
  authority: ApiAuthority = captureApiAuthority(),
): Promise<ProjectWorktreeDeleteReceipt> {
  if (!projectDirectory.trim() || !directory.trim() || !occurrenceID) {
    throw new Error("Worktree removal requires a project directory and a selected occurrence")
  }
  const result = await apiJson<unknown>(
    `project/worktree/remove?directory=${encodeURIComponent(projectDirectory.trim())}`,
    {
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ directory, occurrenceID }),
      timeoutMilliseconds: PROJECT_WORKTREE_DELETE_TIMEOUT_MILLISECONDS,
    },
  )
  return ProjectWorktreeDeleteReceipt.parse(result)
}

export async function deleteProjectWorktrees(
  projectDirectory: string,
  targets: readonly Target[],
  authority: ApiAuthority = captureApiAuthority(),
  ownsSelection: () => boolean = () => true,
): Promise<WorktreeRemoval[]> {
  const failures: ProjectWorktreeDeleteFailure[] = []
  const receipts: WorktreeRemoval[] = []
  for (const { directory, occurrenceID } of targets) {
    if (!ownsSelection()) throw new ProjectWorktreeBulkDeleteError({ receipts, failures })
    try {
      const receipt = await deleteProjectWorktree(projectDirectory, { directory, occurrenceID }, authority)
      receipts.push({ directory, occurrenceID, receipt })
    } catch (error) {
      if (error instanceof ApiAuthorityChangedError) {
        const outcome = error.outcome
        if (outcome.phase === "response" && outcome.response.ok) {
          receipts.push({ directory, occurrenceID, receipt: ProjectWorktreeDeleteReceipt.parse(outcome.response.body) })
        }
        throw Object.assign(error, { receipts, failures })
      }
      failures.push({
        directory,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  if (failures.length > 0) throw new ProjectWorktreeBulkDeleteError({ receipts, failures })
  return receipts
}
