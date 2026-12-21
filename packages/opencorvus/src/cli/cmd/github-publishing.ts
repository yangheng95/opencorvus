import { local } from "../interactive/i18n"
import { Octokit } from "@octokit/rest"
import { AGENT_USERNAME, AGENT_REACTION } from "./github-events"

export function githubPublishing(
  octoRest: Octokit,
  owner: string,
  repo: string,
  actor: string | undefined,
  issueId: number | undefined,
  triggerCommentId: number | undefined,
  runUrl: string,
) {
  async function assertRemoteBranchHasCommits(base: string, head: string) {
    const comparison = await withRetry(() =>
      octoRest.rest.repos.compareCommitsWithBasehead({
        owner,
        repo,
        basehead: `${base}...${head}`,
      }),
    )
    const aheadBy = comparison.data.ahead_by
    if (typeof aheadBy !== "number" || aheadBy <= 0) {
      throw new Error(local(`No commits between ${base} and ${head}`, `${base} 和 ${head} 之间没有提交`))
    }
  }

  async function assertPermissions() {
    // Only called for non-schedule events, so actor is defined
    console.log(local(`Asserting permissions for user ${actor}...`, `正在检查 ${actor} 的权限…`))

    let permission
    try {
      const response = await octoRest.repos.getCollaboratorPermissionLevel({
        owner,
        repo,
        username: actor!,
      })

      permission = response.data.permission
      console.log(local(`  permission: ${permission}`, `  权限 ${permission}`))
    } catch (error) {
      console.error(local(`Failed to check permissions: ${error}`, `权限检查失败 ${error}`))
      throw new Error(
        local(`Failed to check permissions for user ${actor}: ${error}`, `无法检查 ${actor} 的权限 ${error}`),
      )
    }

    if (!["admin", "write"].includes(permission))
      throw new Error(local(`User ${actor} does not have write permissions`, `用户 ${actor} 没有写权限`))
  }

  async function addReaction(commentType?: "issue" | "pr_review") {
    // Only called for non-schedule events, so triggerCommentId is defined
    console.log(local("Adding reaction...", "正在添加回应…"))
    if (triggerCommentId) {
      if (commentType === "pr_review") {
        return await octoRest.rest.reactions.createForPullRequestReviewComment({
          owner,
          repo,
          comment_id: triggerCommentId!,
          content: AGENT_REACTION,
        })
      }
      return await octoRest.rest.reactions.createForIssueComment({
        owner,
        repo,
        comment_id: triggerCommentId!,
        content: AGENT_REACTION,
      })
    }
    return await octoRest.rest.reactions.createForIssue({
      owner,
      repo,
      issue_number: issueId!,
      content: AGENT_REACTION,
    })
  }

  async function removeReaction(commentType?: "issue" | "pr_review") {
    // Only called for non-schedule events, so triggerCommentId is defined
    console.log(local("Removing reaction...", "正在移除回应…"))
    if (triggerCommentId) {
      if (commentType === "pr_review") {
        const reactions = await octoRest.rest.reactions.listForPullRequestReviewComment({
          owner,
          repo,
          comment_id: triggerCommentId!,
          content: AGENT_REACTION,
        })

        const eyesReaction = reactions.data.find((r) => r.user?.login === AGENT_USERNAME)
        if (!eyesReaction) return

        return await octoRest.rest.reactions.deleteForPullRequestComment({
          owner,
          repo,
          comment_id: triggerCommentId!,
          reaction_id: eyesReaction.id,
        })
      }

      const reactions = await octoRest.rest.reactions.listForIssueComment({
        owner,
        repo,
        comment_id: triggerCommentId!,
        content: AGENT_REACTION,
      })

      const eyesReaction = reactions.data.find((r) => r.user?.login === AGENT_USERNAME)
      if (!eyesReaction) return

      return await octoRest.rest.reactions.deleteForIssueComment({
        owner,
        repo,
        comment_id: triggerCommentId!,
        reaction_id: eyesReaction.id,
      })
    }

    const reactions = await octoRest.rest.reactions.listForIssue({
      owner,
      repo,
      issue_number: issueId!,
      content: AGENT_REACTION,
    })

    const eyesReaction = reactions.data.find((r) => r.user?.login === AGENT_USERNAME)
    if (!eyesReaction) return

    await octoRest.rest.reactions.deleteForIssue({
      owner,
      repo,
      issue_number: issueId!,
      reaction_id: eyesReaction.id,
    })
  }

  async function createComment(body: string) {
    // Only called for non-schedule events, so issueId is defined
    console.log(local("Creating comment...", "正在创建评论…"))
    return await octoRest.rest.issues.createComment({
      owner,
      repo,
      issue_number: issueId!,
      body,
    })
  }

  async function createPR(base: string, branch: string, title: string, body: string): Promise<number> {
    console.log(local("Creating pull request...", "正在创建拉取请求…"))

    const existing = await withRetry(() =>
      octoRest.rest.pulls.list({
        owner,
        repo,
        head: `${owner}:${branch}`,
        base,
        state: "open",
      }),
    )

    if (existing.data.length > 0) {
      console.log(
        local(
          `PR #${existing.data[0].number} already exists for branch ${branch}`,
          `分支 ${branch} 已有拉取请求 #${existing.data[0].number}`,
        ),
      )
      return existing.data[0].number
    }

    await assertRemoteBranchHasCommits(base, branch)

    const pr = await withRetry(() =>
      octoRest.rest.pulls.create({
        owner,
        repo,
        head: branch,
        base,
        title,
        body,
      }),
    )
    return pr.data.number
  }

  async function withRetry<T>(fn: () => Promise<T>, retries = 1, delayMs = 5000): Promise<T> {
    try {
      return await fn()
    } catch (e) {
      if (retries > 0) {
        console.log(local(`Retrying after ${delayMs}ms...`, `将在 ${delayMs} 毫秒后重试…`))
        await Bun.sleep(delayMs)
        return withRetry(fn, retries - 1, delayMs)
      }
      throw e
    }
  }

  function footer() {
    return `\n\n[github run](${runUrl})`
  }

  async function fetchRepo() {
    return await octoRest.rest.repos.get({ owner, repo })
  }

  return { assertPermissions, addReaction, removeReaction, createComment, createPR, footer, fetchRepo }
}
