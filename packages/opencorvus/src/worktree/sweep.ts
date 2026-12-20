import { outputText, canonical, mutateGit } from "./git-operations"
import path from "path"
import { ProjectGitLock } from "@/worktree/git-lock"
import fs from "fs/promises"

function failed(result: { stdout?: Uint8Array; stderr?: Uint8Array }) {
  return [outputText(result.stderr), outputText(result.stdout)].filter(Boolean).flatMap((chunk) =>
    chunk
      .split("\n")
      .map((line) => line.trim())
      .flatMap((line) => {
        const match = line.match(/^warning:\s+failed to remove\s+(.+):\s+/i)
        if (!match) return []
        const value = match[1]?.trim().replace(/^['"]|['"]$/g, "")
        if (!value) return []
        return [value]
      }),
  )
}

async function prune(root: string, entries: string[]) {
  const base = await canonical(root)
  await Promise.all(
    entries.map(async (entry) => {
      const target = await canonical(path.resolve(root, entry))
      if (target === base) return
      if (!target.startsWith(`${base}${path.sep}`)) return
      ProjectGitLock.requireOwned()
      await fs.rm(target, { recursive: true, force: true }).catch(() => undefined)
    }),
  )
}

export async function sweep(root: string) {
  const first = await mutateGit(["clean", "-ffdx"], { cwd: root, timeoutProfile: "default" })
  if (first.exitCode === 0) return first

  const entries = failed(first)
  if (!entries.length) return first

  await prune(root, entries)
  return mutateGit(["clean", "-ffdx"], { cwd: root, timeoutProfile: "default" })
}
