import { local } from "../interactive/i18n"
import { $ } from "bun"
import { stageGitSourceEntries } from "@/util/git-source-stage"
import { gitSourceStatus } from "@/util/git-source-links"
import { type GitHubPullRequest } from "./github-events"

export function githubBranches(
  actionGit: (parts: TemplateStringsArray, ...values: (string | number | undefined)[]) => ReturnType<typeof $>,
  issueId: number | undefined,
  actor: string | undefined,
) {
  async function checkoutNewBranch(type: "issue" | "schedule" | "dispatch") {
    console.log(local("Checking out new branch...", "正在切换到新分支…"))
    const branch = generateBranchName(type)
    await actionGit`git checkout -b ${branch}`
    return branch
  }

  async function checkoutLocalBranch(pr: GitHubPullRequest) {
    console.log(local("Checking out local branch...", "正在切换到本地分支…"))

    const branch = pr.headRefName
    const depth = Math.max(pr.commits.totalCount, 20)

    await actionGit`git fetch origin --depth=${depth} ${branch}`
    await actionGit`git checkout ${branch}`
  }

  async function checkoutForkBranch(pr: GitHubPullRequest) {
    console.log(local("Checking out fork branch...", "正在切换到派生分支…"))

    const remoteBranch = pr.headRefName
    const localBranch = generateBranchName("pr")
    const depth = Math.max(pr.commits.totalCount, 20)

    await actionGit`git remote add fork https://github.com/${pr.headRepository.nameWithOwner}.git`
    await actionGit`git fetch fork --depth=${depth} ${remoteBranch}`
    await actionGit`git checkout -b ${localBranch} fork/${remoteBranch}`
    return localBranch
  }

  function generateBranchName(type: "issue" | "pr" | "schedule" | "dispatch") {
    const timestamp = new Date()
      .toISOString()
      .replace(/[:-]/g, "")
      .replace(/\.\d{3}Z/, "")
      .split("T")
      .join("")
    if (type === "schedule" || type === "dispatch") {
      const hex = crypto.randomUUID().slice(0, 6)
      return `opencorvus/${type}-${hex}-${timestamp}`
    }
    return `opencorvus/${type}${issueId}-${timestamp}`
  }

  async function pushToNewBranch(summary: string, branch: string, commit: boolean, isSchedule: boolean) {
    console.log(local("Pushing to new branch...", "正在推送到新分支…"))
    if (commit) {
      await stageGitSourceEntries({ cwd: process.cwd(), timeoutProfile: "default" })
      if (isSchedule) {
        // No co-author for scheduled events - the schedule is operating as the repo
        await actionGit`git commit -m "${summary}"`
      } else {
        await actionGit`git commit -m "${summary}

Co-authored-by: ${actor} <${actor}@users.noreply.github.com>"`
      }
    }
    await actionGit`git push -u origin ${branch}`
  }

  async function pushToLocalBranch(summary: string, commit: boolean) {
    console.log(local("Pushing to local branch...", "正在推送到本地分支…"))
    if (commit) {
      await stageGitSourceEntries({ cwd: process.cwd(), timeoutProfile: "default" })
      await actionGit`git commit -m "${summary}

Co-authored-by: ${actor} <${actor}@users.noreply.github.com>"`
    }
    await actionGit`git push`
  }

  async function pushToForkBranch(summary: string, pr: GitHubPullRequest, commit: boolean) {
    console.log(local("Pushing to fork branch...", "正在推送到派生分支…"))

    const remoteBranch = pr.headRefName

    if (commit) {
      await stageGitSourceEntries({ cwd: process.cwd(), timeoutProfile: "default" })
      await actionGit`git commit -m "${summary}

Co-authored-by: ${actor} <${actor}@users.noreply.github.com>"`
    }
    await actionGit`git push fork HEAD:${remoteBranch}`
  }

  async function branchIsDirty(originalHead: string, expectedBranch: string) {
    console.log(local("Checking if branch is dirty...", "正在检查分支改动…"))
    // Detect if the agent switched branches during chat (e.g. created
    // its own branch, committed, and possibly pushed/created a PR).
    const current = (await actionGit`git rev-parse --abbrev-ref HEAD`).stdout.toString().trim()
    if (current !== expectedBranch) {
      console.log(
        local(
          `Branch changed during chat: expected ${expectedBranch}, now on ${current}`,
          `对话期间分支从 ${expectedBranch} 变为 ${current}`,
        ),
      )
      return { dirty: true, uncommittedChanges: false, switched: true }
    }

    const ret = await gitSourceStatus({ cwd: process.cwd(), timeoutProfile: "default" })
    const status = ret.stdout.toString().trim()
    if (status.length > 0) {
      return { dirty: true, uncommittedChanges: true, switched: false }
    }
    const head = (await actionGit`git rev-parse HEAD`).stdout.toString().trim()
    return {
      dirty: head !== originalHead,
      uncommittedChanges: false,
      switched: false,
    }
  }

  return {
    checkoutNewBranch,
    checkoutLocalBranch,
    checkoutForkBranch,
    pushToNewBranch,
    pushToLocalBranch,
    pushToForkBranch,
    branchIsDirty,
  }
}
