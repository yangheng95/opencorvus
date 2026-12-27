import { spawn } from "node:child_process"
import { once } from "node:events"
import { appendFileSync } from "node:fs"

export function classifyCIPaths(files: string[]): "docs" | "code" {
  for (const file of files) {
    if (file === "CHANGELOG.md" || /^packages\/web\/src\/content\/docs\/(?:[^/]+\/)*reference\/api\.mdx$/.test(file)) {
      return "code"
    }
    if (!/^(?:docs\/|specs\/).+\.md$/.test(file) && !/^[^/]+\.md$/.test(file)) return "code"
  }
  return "docs"
}

// Bound unfinished records as well as total memory. An oversized path
// conservatively selects all checks. Always drain Git to observe its exit.
export async function classifyGitDiff(chunks: AsyncIterable<string>): Promise<"docs" | "code"> {
  let partial = ""
  let scope: "docs" | "code" = "docs"
  for await (const chunk of chunks) {
    if (scope === "code") continue
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf("\0", start)
      const length = (end === -1 ? chunk.length : end) - start
      if (partial.length + length > 64 * 1024) {
        scope = "code"
        break
      }
      partial += chunk.slice(start, start + length)
      if (end === -1) break
      if (partial && classifyCIPaths([partial]) === "code") {
        scope = "code"
        break
      }
      partial = ""
      start = end + 1
    }
  }
  if (scope === "docs" && partial) throw new Error("Truncated Git diff path")
  return scope
}

export async function resolveCIScope(input: { event: string; base?: string; cwd?: string }): Promise<"docs" | "code"> {
  if (input.event === "workflow_dispatch" || !input.base || /^0+$/.test(input.base)) return "code"
  if (!/^[a-f0-9]{40}$/.test(input.base)) throw new Error("CI base must be an exact Git commit SHA")
  const range = input.event === "pull_request" ? `${input.base}...HEAD` : input.base
  const git = spawn(
    "git",
    ["diff", "--name-only", "--no-renames", "-z", range, ...(input.event === "pull_request" ? [] : ["HEAD"])],
    { cwd: input.cwd, stdio: ["ignore", "pipe", "inherit"] },
  )
  const [[code, signal], scope] = await Promise.all([
    once(git, "close"),
    classifyGitDiff(git.stdout.setEncoding("utf8")),
  ])
  if (code !== 0) throw new Error(`Git diff failed: ${signal ?? code}`)
  return scope
}

if (import.meta.main) {
  const scope = await resolveCIScope({
    event: process.env.GITHUB_EVENT_NAME ?? "workflow_dispatch",
    base: process.env.CI_BASE_SHA,
  })
  if (!process.env.GITHUB_OUTPUT) throw new Error("CI scope requires GITHUB_OUTPUT")
  appendFileSync(process.env.GITHUB_OUTPUT, `scope=${scope}\n`)
  console.log(`CI change scope: ${scope}`)
}
