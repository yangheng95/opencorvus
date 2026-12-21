type GitHubAuthor = {
  login: string
  name?: string
}

type GitHubComment = {
  id: string
  databaseId: string
  body: string
  author: GitHubAuthor
  createdAt: string
}

type GitHubReviewComment = GitHubComment & {
  path: string
  line: number | null
}

type GitHubCommit = {
  oid: string
  message: string
  author: {
    name: string
    email: string
  }
}

type GitHubFile = {
  path: string
  additions: number
  deletions: number
  changeType: string
}

type GitHubReview = {
  id: string
  databaseId: string
  author: GitHubAuthor
  body: string
  state: string
  submittedAt: string
  comments: {
    nodes: GitHubReviewComment[]
  }
}

export type GitHubPullRequest = {
  title: string
  body: string
  author: GitHubAuthor
  baseRefName: string
  headRefName: string
  headRefOid: string
  createdAt: string
  additions: number
  deletions: number
  state: string
  baseRepository: {
    nameWithOwner: string
  }
  headRepository: {
    nameWithOwner: string
  }
  commits: {
    totalCount: number
    nodes: Array<{
      commit: GitHubCommit
    }>
  }
  files: {
    nodes: GitHubFile[]
  }
  comments: {
    nodes: GitHubComment[]
  }
  reviews: {
    nodes: GitHubReview[]
  }
}

export type GitHubIssue = {
  title: string
  body: string
  author: GitHubAuthor
  createdAt: string
  state: string
  comments: {
    nodes: GitHubComment[]
  }
}

export type PullRequestQueryResponse = {
  repository: {
    pullRequest: GitHubPullRequest
  }
}

export type IssueQueryResponse = {
  repository: {
    issue: GitHubIssue
  }
}

export const AGENT_USERNAME = "opencorvus-agent[bot]"
export const AGENT_REACTION = "eyes"
export const WORKFLOW_FILE = ".github/workflows/opencorvus.yml"

// Event categories for routing
// COMMENT_EVENTS: user events with a comment body that can contain an inline OpenCorvus command
// USER_EVENTS: triggered by user actions, have actor/issueId, support reactions/comments
// REPO_EVENTS: triggered by automation, no actor/issueId, output to logs/PR only
export const COMMENT_EVENTS = ["issue_comment", "pull_request_review_comment"] as const
export const REPO_EVENTS = ["schedule", "workflow_dispatch"] as const
export const PROMPT_REQUIRED_EVENTS = ["issues", ...REPO_EVENTS] as const
export const PROMPT_REQUIRED_EVENT_DESCRIPTIONS: Record<(typeof PROMPT_REQUIRED_EVENTS)[number], string> = {
  issues: "issues",
  schedule: "scheduled and workflow_dispatch",
  workflow_dispatch: "scheduled and workflow_dispatch",
}
export const USER_EVENTS = [...COMMENT_EVENTS, "issues", "pull_request"] as const
export const SUPPORTED_EVENTS = [...USER_EVENTS, ...REPO_EVENTS] as const

export type CommentEvent = (typeof COMMENT_EVENTS)[number]
export type PromptRequiredEvent = (typeof PROMPT_REQUIRED_EVENTS)[number]
export type UserEvent = (typeof USER_EVENTS)[number]
export type RepoEvent = (typeof REPO_EVENTS)[number]
