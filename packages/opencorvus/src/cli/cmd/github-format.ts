import { local } from "../interactive/i18n"

// Parses GitHub remote URLs in various formats:
// - https://github.com/owner/repo.git
// - https://github.com/owner/repo
// - git@github.com:owner/repo.git
// - git@github.com:owner/repo
// - ssh://git@github.com/owner/repo.git
// - ssh://git@github.com/owner/repo
export function parseGitHubRemote(url: string): { owner: string; repo: string } | null {
  const match = url.match(/^(?:(?:https?|ssh):\/\/)?(?:git@)?github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/)
  if (!match) return null
  return { owner: match[1], repo: match[2] }
}

/**
 * Formats a PROMPT_TOO_LARGE error message with details about files in the prompt.
 * Content is base64 encoded, so we calculate original size by multiplying by 0.75.
 */
export function formatPromptTooLargeError(files: { filename: string; content: string }[]): string {
  const fileDetails =
    files.length > 0
      ? `\n\n${local("Files in prompt", "提示词中的文件")}\n${files.map((f) => `  - ${f.filename} (${((f.content.length * 0.75) / 1024).toFixed(0)} KB)`).join("\n")}`
      : ""
  return (
    "PROMPT_TOO_LARGE · " +
    local("The prompt exceeds the model's context limit.", "提示词超出模型的上下文上限。") +
    fileDetails
  )
}

export async function summarizeGitHubActionResponse(
  response: string,
  chat: (message: string, files: [], author: "github-action") => Promise<string>,
) {
  return await chat(`Summarize the following in less than 40 characters:\n\n${response}`, [], "github-action")
}
