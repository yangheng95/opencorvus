import { local } from "../interactive/i18n"
import { renderTool } from "../output/tools"
import { capabilities } from "../terminal/capabilities"
import { ExitCode } from "../exit"
import path from "path"
import { Octokit } from "@octokit/rest"
import { graphql } from "@octokit/graphql"
import * as core from "@actions/core"
import * as github from "@actions/github"
import type { Context } from "@actions/github/lib/context"
import type {
  IssueCommentEvent,
  IssuesEvent,
  PullRequestReviewCommentEvent,
  WorkflowDispatchEvent,
  WorkflowRunEvent,
  PullRequestEvent,
} from "@octokit/webhooks-types"
import { UI } from "../ui"
import { Instance } from "@/project/instance"
import { bootstrap } from "../bootstrap"
import { Session } from "../../session"
import { Identifier } from "../../id/id"
import { Provider } from "../../provider/provider"
import { Bus } from "../../bus"
import { Message } from "../../session/message"
import { SessionPrompt } from "@/session/prompt"
import { $ } from "bun"
import { formatPromptTooLargeError, summarizeGitHubActionResponse } from "./github-format"
import {
  SUPPORTED_EVENTS,
  USER_EVENTS,
  type UserEvent,
  REPO_EVENTS,
  type RepoEvent,
  COMMENT_EVENTS,
  type CommentEvent,
  PROMPT_REQUIRED_EVENTS,
  type PromptRequiredEvent,
  PROMPT_REQUIRED_EVENT_DESCRIPTIONS,
} from "./github-events"
import { extractResponseText, gitEnvironment } from "./github-execution-context"
import { githubBranches } from "./github-branches"
import { githubPublishing } from "./github-publishing"
import { githubQuery } from "./github-query"

export async function githubAttachments(prompt: string, appToken: string) {
  // Handle images
  const imgData: {
    filename: string
    mime: string
    content: string
    start: number
    end: number
    replacement: string
  }[] = []

  // Search for files
  // ie. <img alt="Image" src="https://github.com/user-attachments/assets/xxxx" />
  // ie. [api.json](https://github.com/user-attachments/files/21433810/api.json)
  // ie. ![Image](https://github.com/user-attachments/assets/xxxx)
  const mdMatches = prompt.matchAll(/!?\[.*?\]\((https:\/\/github\.com\/user-attachments\/[^)]+)\)/gi)
  const tagMatches = prompt.matchAll(/<img .*?src="(https:\/\/github\.com\/user-attachments\/[^"]+)" \/>/gi)
  const matches = [...mdMatches, ...tagMatches].sort((a, b) => a.index - b.index)

  let cursor = 0
  let text = ""
  for (const m of matches) {
    const tag = m[0]
    const url = m[1]
    if (m.index < cursor) continue
    const filename = path.basename(url)

    // Download image
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${appToken}`,
        Accept: "application/vnd.github.v3+json",
      },
    })
    if (!res.ok) {
      console.error(local(`Failed to download image: ${url}`, `图片下载失败 ${url}`))
      continue
    }

    // Replace img tag with file path, ie. @image.png
    const replacement = `@${filename}`
    text += prompt.slice(cursor, m.index)
    const start = text.length
    text += replacement
    cursor = m.index + tag.length

    const contentType = res.headers.get("content-type")
    imgData.push({
      filename,
      mime: contentType?.startsWith("image/") ? contentType : "text/plain",
      content: Buffer.from(await res.arrayBuffer()).toString("base64"),
      start,
      end: start + replacement.length,
      replacement,
    })
  }

  return { userPrompt: text + prompt.slice(cursor), promptFiles: imgData }
}

export async function runGithubAgent(args: { event?: string }) {
  await bootstrap(process.cwd(), async () => {
    const isMock = Boolean(args.event)

    const context = isMock ? (JSON.parse(args.event!) as Context) : github.context
    if (!SUPPORTED_EVENTS.includes(context.eventName as (typeof SUPPORTED_EVENTS)[number])) {
      core.setFailed(local(`Unsupported event type: ${context.eventName}`, `不支持的事件类型 ${context.eventName}`))
      process.exitCode = ExitCode.FAILURE
      return
    }

    // Determine event category for routing
    // USER_EVENTS: have actor, issueId, support reactions/comments
    // REPO_EVENTS: no actor/issueId, output to logs/PR only
    const isUserEvent = USER_EVENTS.includes(context.eventName as UserEvent)
    const isRepoEvent = REPO_EVENTS.includes(context.eventName as RepoEvent)
    const isCommentEvent = COMMENT_EVENTS.includes(context.eventName as CommentEvent)
    const isPromptRequiredEvent = PROMPT_REQUIRED_EVENTS.includes(context.eventName as PromptRequiredEvent)
    const isScheduleEvent = context.eventName === "schedule"
    const isWorkflowDispatchEvent = context.eventName === "workflow_dispatch"

    const { providerID, modelID } = normalizeModel()
    const variant = process.env["VARIANT"] || undefined
    const runId = normalizeRunId()
    const oidcBaseUrl = normalizeOidcBaseUrl()
    const { owner, repo } = context.repo
    // For repo events (schedule, workflow_dispatch), payload has no issue/comment data
    const payload = context.payload as
      | IssueCommentEvent
      | IssuesEvent
      | PullRequestReviewCommentEvent
      | WorkflowDispatchEvent
      | WorkflowRunEvent
      | PullRequestEvent
    const issueEvent = isIssueCommentEvent(payload) ? payload : undefined
    // workflow_dispatch has an actor (the user who triggered it), schedule does not
    const actor = isScheduleEvent ? undefined : context.actor

    const issueId = isRepoEvent
      ? undefined
      : context.eventName === "issue_comment" || context.eventName === "issues"
        ? (payload as IssueCommentEvent | IssuesEvent).issue.number
        : (payload as PullRequestEvent | PullRequestReviewCommentEvent).pull_request.number
    const runUrl = `/${owner}/${repo}/actions/runs/${runId}`
    let appToken: string
    let publication: ReturnType<typeof githubPublishing> | undefined
    // Only Git subprocesses receive the action identity. The runner and repo stay untouched.
    const actionGit = (parts: TemplateStringsArray, ...values: (string | number | undefined)[]) => {
      const command = $(parts, ...values)
      return isMock ? command : command.env(gitEnvironment(process.env, appToken))
    }
    let unsubscribe: (() => void) | undefined
    let session: Session.Info
    let exitCode: number = ExitCode.OK
    type PromptFiles = Awaited<ReturnType<typeof getUserPrompt>>["promptFiles"]
    const triggerCommentId = isCommentEvent
      ? (payload as IssueCommentEvent | PullRequestReviewCommentEvent).comment.id
      : undefined
    const commentType = isCommentEvent
      ? context.eventName === "pull_request_review_comment"
        ? "pr_review"
        : "issue"
      : undefined

    try {
      const actionToken = await getOidcToken()
      appToken = await exchangeForAppToken(actionToken)
      const octoRest = new Octokit({ auth: appToken })
      const octoGraph = graphql.defaults({
        headers: { authorization: `token ${appToken}` },
      })

      const {
        checkoutNewBranch,
        checkoutLocalBranch,
        checkoutForkBranch,
        pushToNewBranch,
        pushToLocalBranch,
        pushToForkBranch,
        branchIsDirty,
      } = githubBranches(actionGit, issueId, actor)
      publication = githubPublishing(octoRest, owner, repo, actor, issueId, triggerCommentId, runUrl)
      const { assertPermissions, addReaction, removeReaction, createComment, createPR, footer, fetchRepo } = publication
      const { fetchIssue, fetchPR, buildPromptDataForIssue, buildPromptDataForPR } = githubQuery(
        octoGraph,
        owner,
        repo,
        issueId,
        triggerCommentId,
      )
      const { userPrompt, promptFiles } = await getUserPrompt()
      // Skip permission check and reactions for repo events (no actor to check, no issue to react to)
      if (isUserEvent) {
        await assertPermissions()
        await addReaction(commentType)
      }

      // Setup opencorvus session
      const repoData = await fetchRepo()
      session = await Session.createNext({
        kind: "assistant",
        directory: Instance.directory,
        permission: [
          {
            permission: "question",
            action: "deny",
            pattern: "*",
          },
        ],
      })
      unsubscribe = subscribeSessionEvents()
      console.log(local("opencorvus session", "OpenCorvus 会话"), session.id)

      // Handle event types:
      // REPO_EVENTS (schedule, workflow_dispatch): no issue/PR context, output to logs/PR only
      // USER_EVENTS on PR (pull_request, pull_request_review_comment, issue_comment on PR): work on PR branch
      // USER_EVENTS on Issue (issue_comment on issue, issues): create new branch, may create PR
      if (isRepoEvent) {
        // Repo event - no issue/PR context, output goes to logs
        if (isWorkflowDispatchEvent && actor) {
          console.log(local(`Triggered by: ${actor}`, `触发者 ${actor}`))
        }
        const branchPrefix = isWorkflowDispatchEvent ? "dispatch" : "schedule"
        const branch = await checkoutNewBranch(branchPrefix)
        const head = (await actionGit`git rev-parse HEAD`).stdout.toString().trim()
        const response = await chat(userPrompt, promptFiles, isScheduleEvent ? "github-action" : "user")
        const { dirty, uncommittedChanges, switched } = await branchIsDirty(head, branch)
        if (switched) {
          // Agent switched branches (likely created its own branch/PR)
          console.log(
            local(
              "Agent managed its own branch, skipping infrastructure push/PR",
              "助手已自行管理分支，跳过推送和创建拉取请求",
            ),
          )
          console.log(local("Response:", "回复"), response)
        } else if (dirty) {
          const summary = await summarize(response)
          // workflow_dispatch has an actor for co-author attribution, schedule does not
          await pushToNewBranch(summary, branch, uncommittedChanges, isScheduleEvent)
          const triggerType = isWorkflowDispatchEvent ? "workflow_dispatch" : "scheduled workflow"
          const pr = await createPR(
            repoData.data.default_branch,
            branch,
            summary,
            `${response}\n\nTriggered by ${triggerType}${footer()}`,
          )
          console.log(local(`Created PR #${pr}`, `已创建拉取请求 #${pr}`))
        } else {
          console.log(local("Response:", "回复"), response)
        }
      } else if (
        ["pull_request", "pull_request_review_comment"].includes(context.eventName) ||
        issueEvent?.issue.pull_request
      ) {
        const prData = await fetchPR()
        // Local PR
        if (prData.headRepository.nameWithOwner === prData.baseRepository.nameWithOwner) {
          await checkoutLocalBranch(prData)
          const head = (await actionGit`git rev-parse HEAD`).stdout.toString().trim()
          const dataPrompt = buildPromptDataForPR(prData)
          const response = await chat(
            `${userPrompt}\n\n${dataPrompt}`,
            promptFiles,
            isScheduleEvent ? "github-action" : "user",
          )
          const { dirty, uncommittedChanges, switched } = await branchIsDirty(head, prData.headRefName)
          if (switched) {
            console.log(
              local("Agent managed its own branch, skipping infrastructure push", "助手已自行管理分支，跳过推送"),
            )
          }
          if (dirty && !switched) {
            const summary = await summarize(response)
            await pushToLocalBranch(summary, uncommittedChanges)
          }
          await createComment(`${response}${footer()}`)
          await removeReaction(commentType)
        }
        // Fork PR
        else {
          const forkBranch = await checkoutForkBranch(prData)
          const head = (await actionGit`git rev-parse HEAD`).stdout.toString().trim()
          const dataPrompt = buildPromptDataForPR(prData)
          const response = await chat(
            `${userPrompt}\n\n${dataPrompt}`,
            promptFiles,
            isScheduleEvent ? "github-action" : "user",
          )
          const { dirty, uncommittedChanges, switched } = await branchIsDirty(head, forkBranch)
          if (switched) {
            console.log(
              local("Agent managed its own branch, skipping infrastructure push", "助手已自行管理分支，跳过推送"),
            )
          }
          if (dirty && !switched) {
            const summary = await summarize(response)
            await pushToForkBranch(summary, prData, uncommittedChanges)
          }
          await createComment(`${response}${footer()}`)
          await removeReaction(commentType)
        }
      }
      // Issue
      else {
        const branch = await checkoutNewBranch("issue")
        const head = (await actionGit`git rev-parse HEAD`).stdout.toString().trim()
        const issueData = await fetchIssue()
        const dataPrompt = buildPromptDataForIssue(issueData)
        const response = await chat(
          `${userPrompt}\n\n${dataPrompt}`,
          promptFiles,
          isScheduleEvent ? "github-action" : "user",
        )
        const { dirty, uncommittedChanges, switched } = await branchIsDirty(head, branch)
        if (switched) {
          // Agent switched branches (likely created its own branch/PR).
          // Don't push the stale infrastructure branch — just comment.
          await createComment(`${response}${footer()}`)
          await removeReaction(commentType)
        } else if (dirty) {
          const summary = await summarize(response)
          await pushToNewBranch(summary, branch, uncommittedChanges, false)
          const pr = await createPR(
            repoData.data.default_branch,
            branch,
            summary,
            `${response}\n\nCloses #${issueId}${footer()}`,
          )
          await createComment(`Created PR #${pr}${footer()}`)
          await removeReaction(commentType)
        } else {
          await createComment(`${response}${footer()}`)
          await removeReaction(commentType)
        }
      }
    } catch (e) {
      exitCode = ExitCode.FAILURE
      console.error(e instanceof Error ? e.message : String(e))
      let msg = String(e)
      if (e instanceof $.ShellError) {
        msg = e.stderr.toString()
      } else if (e instanceof Error) {
        msg = e.message
      }
      if (isUserEvent && publication) {
        const { createComment, footer, removeReaction } = publication
        await createComment(`${msg}${footer()}`)
        await removeReaction(commentType)
      }
      core.setFailed(msg)
      // Also output the clean error message for the action to capture
      //core.setOutput("prepare_error", e.message);
    } finally {
      unsubscribe?.()
      await revokeAppToken()
    }
    process.exitCode = exitCode

    function normalizeModel() {
      const value = process.env["MODEL"]
      if (!value) throw new Error(local(`Environment variable "MODEL" is not set`, `未设置 MODEL 环境变量`))

      return Provider.parseModel(value)
    }

    function normalizeRunId() {
      const value = process.env["GITHUB_RUN_ID"]
      if (!value)
        throw new Error(local(`Environment variable "GITHUB_RUN_ID" is not set`, `未设置 GITHUB_RUN_ID 环境变量`))
      return value
    }

    function normalizeOidcBaseUrl(): string {
      const value = process.env["OIDC_BASE_URL"]
      if (!value) return "https://api.opencorvus.ai"
      return value.replace(/\/+$/, "")
    }

    function isIssueCommentEvent(
      event:
        | IssueCommentEvent
        | IssuesEvent
        | PullRequestReviewCommentEvent
        | WorkflowDispatchEvent
        | WorkflowRunEvent
        | PullRequestEvent,
    ): event is IssueCommentEvent {
      return "issue" in event && "comment" in event
    }

    function getReviewCommentContext() {
      if (context.eventName !== "pull_request_review_comment") {
        return null
      }

      const reviewPayload = payload as PullRequestReviewCommentEvent
      return {
        file: reviewPayload.comment.path,
        diffHunk: reviewPayload.comment.diff_hunk,
        line: reviewPayload.comment.line,
        originalLine: reviewPayload.comment.original_line,
        position: reviewPayload.comment.position,
        commitId: reviewPayload.comment.commit_id,
        originalCommitId: reviewPayload.comment.original_commit_id,
      }
    }

    async function getUserPrompt() {
      const customPrompt = process.env["PROMPT"]
      // For repo events and issues events, PROMPT is required since there's no comment to extract from
      if (isPromptRequiredEvent) {
        if (!customPrompt) {
          const eventType = PROMPT_REQUIRED_EVENT_DESCRIPTIONS[context.eventName as PromptRequiredEvent]
          throw new Error(
            local(`PROMPT input is required for ${eventType} events`, `${eventType} 事件需要 PROMPT 输入`),
          )
        }
        return { userPrompt: customPrompt, promptFiles: [] }
      }

      if (customPrompt) {
        return { userPrompt: customPrompt, promptFiles: [] }
      }

      const reviewContext = getReviewCommentContext()
      const mentions = (process.env["MENTIONS"] || "/opencorvus,/oc")
        .split(",")
        .map((m) => m.trim().toLowerCase())
        .filter(Boolean)
      const prompt = (() => {
        if (!isCommentEvent) {
          return "Review this pull request"
        }
        const body = (payload as IssueCommentEvent | PullRequestReviewCommentEvent).comment.body.trim()
        const bodyLower = body.toLowerCase()
        if (mentions.some((m) => bodyLower === m)) {
          if (reviewContext) {
            return `Review this code change and suggest improvements for the commented lines:\n\nFile: ${reviewContext.file}\nLines: ${reviewContext.line}\n\n${reviewContext.diffHunk}`
          }
          return "Summarize this thread"
        }
        if (mentions.some((m) => bodyLower.includes(m))) {
          if (reviewContext) {
            return `${body}\n\nContext: You are reviewing a comment on file "${reviewContext.file}" at line ${reviewContext.line}.\n\nDiff context:\n${reviewContext.diffHunk}`
          }
          return body
        }
        throw new Error(`Comments must mention ${mentions.map((m) => "`" + m + "`").join(" or ")}`)
      })()

      return githubAttachments(prompt, appToken)
    }

    function subscribeSessionEvents() {
      let text = ""
      return Bus.subscribe(Message.Event.PartUpdated, async (evt) => {
        if (evt.properties.part.sessionID !== session.id) return
        //if (evt.properties.part.messageID === messageID) return
        const part = evt.properties.part

        if (part.type === "tool" && (part.state.status === "completed" || part.state.status === "error")) {
          UI.println(renderTool(part, capabilities(process.stderr)))
        }

        if (part.type === "text") {
          text = part.text

          if (part.time?.end) {
            UI.empty()
            UI.println(UI.markdown(text))
            UI.empty()
            text = ""
            return
          }
        }
      })
    }

    async function summarize(response: string) {
      return await summarizeGitHubActionResponse(response, chat)
    }

    async function chat(message: string, files: PromptFiles, author: "user" | "github-action") {
      console.log(local("Sending message to opencorvus...", "正在发送消息…"))

      const result = await SessionPrompt.prompt({
        sessionID: session.id,
        author,
        byteMaterializationProjectID: session.projectID,
        messageID: Identifier.ascending("message"),
        variant,
        model: {
          providerID,
          modelID,
        },
        // agent is omitted - server will use default_agent from config or the built-in "coding" default.
        parts: [
          {
            id: Identifier.ascending("part"),
            type: "text",
            text: message,
          },
          ...files.flatMap((f) => [
            {
              id: Identifier.ascending("part"),
              type: "file" as const,
              mime: f.mime,
              url: `data:${f.mime};base64,${f.content}`,
              filename: f.filename,
              source: {
                type: "file" as const,
                text: {
                  value: f.replacement,
                  start: f.start,
                  end: f.end,
                },
                path: f.filename,
              },
            },
          ]),
        ],
      })

      // result should always be assistant just satisfying type checker
      if (result.info.role === "assistant" && result.info.error) {
        const err = result.info.error
        console.error(local("Agent error:", "助手错误"), err)

        if (err.name === "ContextOverflowError") {
          throw new Error(formatPromptTooLargeError(files))
        }

        const errorMsg = err.data?.message || ""
        throw new Error(`${err.name}: ${errorMsg}`)
      }

      const text = extractResponseText(result.parts)
      if (text) return text

      // No text part (tool-only or reasoning-only) - ask agent to summarize
      console.log(local("Requesting summary from agent...", "正在请求摘要…"))
      const summary = await SessionPrompt.prompt({
        sessionID: session.id,
        author: "github-action",
        byteMaterializationProjectID: session.projectID,
        messageID: Identifier.ascending("message"),
        variant,
        model: {
          providerID,
          modelID,
        },
        tools: { "*": false }, // Disable all tools to force text response
        parts: [
          {
            id: Identifier.ascending("part"),
            type: "text",
            text: "Summarize the actions (tool calls & reasoning) you did for the user in 1-2 sentences.",
          },
        ],
      })

      if (summary.info.role === "assistant" && summary.info.error) {
        const err = summary.info.error
        console.error(local("Summary agent error:", "摘要助手错误"), err)

        if (err.name === "ContextOverflowError") {
          throw new Error(formatPromptTooLargeError(files))
        }

        const errorMsg = err.data?.message || ""
        throw new Error(`${err.name}: ${errorMsg}`)
      }

      const summaryText = extractResponseText(summary.parts)
      if (!summaryText) {
        throw new Error(local("Failed to get summary from agent", "未能获取助手摘要"))
      }

      return summaryText
    }

    async function getOidcToken() {
      try {
        return await core.getIDToken("opencorvus-github-action")
      } catch (error) {
        console.error(
          local("Failed to get OIDC token:", "未能获取 OIDC 令牌"),
          error instanceof Error ? error.message : error,
        )
        throw new Error(
          "Could not fetch an OIDC token. Make sure to add `id-token: write` to your workflow permissions.",
        )
      }
    }

    async function exchangeForAppToken(token: string) {
      const response = await fetch(`${oidcBaseUrl}/exchange_github_app_token`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
      })

      if (!response.ok) {
        const responseJson = (await response.json()) as { error?: string }
        throw new Error(
          local(
            `App token exchange failed: ${response.status} ${response.statusText} - ${responseJson.error}`,
            `应用令牌交换失败 ${response.status} ${response.statusText} - ${responseJson.error}`,
          ),
        )
      }

      const responseJson = (await response.json()) as { token: string }
      return responseJson.token
    }

    async function revokeAppToken() {
      if (!appToken) return

      await fetch("https://api.github.com/installation/token", {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${appToken}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      })
    }
  })
}

export { gitEnvironment, extractResponseText } from "./github-execution-context"
export { installGithubAgent } from "./github-install"
