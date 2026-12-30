import { afterAll, afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Config } from "@/config/config"
import { ensureGitProjectMetadata } from "@/engine/git-project-metadata"
import { Instance } from "@/project/instance"
import { Vcs } from "@/project/vcs"
import { currentBranch } from "@/project/vcs-status"
import { Scheduler } from "@/scheduler"
import { Skill } from "@/skill/skill"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const tempDirectories: string[] = []

afterAll(async () => {
  await Promise.all(tempDirectories.map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

afterEach(async () => {
  await Instance.disposeAll()
  await Scheduler.disposeGlobal()
  await resetMemoryDatabase()
})

async function runGit(cwd: string, args: string[]) {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  if (exitCode !== 0) throw new Error(stderr.trim() || stdout.trim() || `git ${args.join(" ")} failed`)
  return stdout.trim()
}

describe("new chat latency optimization contracts", () => {
  test("ensureGitProjectMetadata resolves standalone repos, subdirectories, and linked worktrees via filesystem", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-git-meta-fast-"))
    tempDirectories.push(root)

    const repo = path.join(root, "repo")
    const subdir = path.join(repo, "nested", "dir")
    const worktree = path.join(root, "linked-worktree")
    const nonGit = path.join(root, "plain")
    const broken = path.join(root, "broken")
    await Promise.all([
      fs.mkdir(subdir, { recursive: true }),
      fs.mkdir(nonGit, { recursive: true }),
      fs.mkdir(broken, { recursive: true }),
    ])
    await fs.writeFile(path.join(broken, ".git"), "gitdir: does-not-exist\n", "utf8")

    await runGit(repo, ["init", "-b", "main"])
    await runGit(repo, ["config", "user.email", "test@opencorvus.local"])
    await runGit(repo, ["config", "user.name", "OpenCorvus Test"])
    await fs.writeFile(path.join(repo, "README.md"), "hello\n", "utf8")
    await runGit(repo, ["add", "README.md"])
    await runGit(repo, ["commit", "-m", "initial"])
    await runGit(repo, ["worktree", "add", "-b", "wt-branch", worktree])

    // Subdirectory call writes to repo's .git/info
    await ensureGitProjectMetadata(subdir)
    const excludePath = path.join(repo, ".git", "info", "exclude")
    const attributesPath = path.join(repo, ".git", "info", "attributes")
    expect(await fs.readFile(excludePath, "utf8")).toContain(".opencorvus/.r/\n")
    expect(await fs.readFile(attributesPath, "utf8")).toContain("*.pdf binary\n")

    // Linked worktree resolves to primary common .git/info and stays idempotent
    await fs.appendFile(excludePath, "# custom-user-rule\n", "utf8")
    await ensureGitProjectMetadata(worktree)
    const excludeAfter = await fs.readFile(excludePath, "utf8")
    expect(excludeAfter).toContain("# custom-user-rule\n")
    expect(excludeAfter.match(/\.opencorvus\/\.r\//g)?.length).toBe(1)

    // Non-git and broken .git directories complete cleanly
    await ensureGitProjectMetadata(nonGit)
    await ensureGitProjectMetadata(broken)
  })

  test("Vcs.currentBranch reads unborn HEAD, slash branches, detached HEAD, and linked worktree HEAD accurately", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-vcs-head-"))
    tempDirectories.push(root)

    const repo = path.join(root, "repo")
    const worktree = path.join(root, "wt")
    await fs.mkdir(repo, { recursive: true })
    await runGit(repo, ["init", "-b", "main"])
    await runGit(repo, ["config", "user.email", "test@opencorvus.local"])
    await runGit(repo, ["config", "user.name", "OpenCorvus Test"])

    // Unborn HEAD
    const unborn = await Instance.provide({ directory: repo, fn: () => currentBranch() })
    expect(unborn).toBe("main")
    expect(await Instance.provide({ directory: repo, fn: () => Vcs.branch() })).toBe("main")

    // Committed slash branch
    await fs.writeFile(path.join(repo, "file.txt"), "v1\n", "utf8")
    await runGit(repo, ["add", "file.txt"])
    await runGit(repo, ["commit", "-m", "init"])
    await runGit(repo, ["checkout", "-b", "feat/fast-chat"])
    const slashBranch = await Instance.provide({ directory: repo, fn: () => currentBranch() })
    expect(slashBranch).toBe("feat/fast-chat")

    // Linked worktree branch
    await runGit(repo, ["worktree", "add", "-b", "wt/iso", worktree])
    const worktreeBranch = await Instance.provide({ directory: worktree, fn: () => currentBranch() })
    expect(worktreeBranch).toBe("wt/iso")

    // Detached HEAD
    const commitHash = await runGit(repo, ["rev-parse", "HEAD"])
    await runGit(repo, ["checkout", "--detach", commitHash])
    const detached = await Instance.provide({ directory: repo, fn: () => currentBranch() })
    expect(detached).toBeUndefined()
  })

  test("Skill.globalSummaries caches clean reads and invalidates immediately on same-length SKILL.md and supporting file edits", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-skill-cache-"))
    tempDirectories.push(root)

    const skillDir = path.join(root, "fast-skill")
    const scriptDir = path.join(skillDir, "scripts")
    await fs.mkdir(scriptDir, { recursive: true })
    const skillFile = path.join(skillDir, "SKILL.md")
    const scriptFile = path.join(scriptDir, "helper.sh")

    const writeSkill = (desc: string) =>
      fs.writeFile(
        skillFile,
        `---\nname: fast-skill\ndescription: ${desc}\n---\nBody for ${desc}\n`,
        "utf8",
      )

    await writeSkill("alpha-desc")
    await fs.writeFile(scriptFile, "echo 1\n", "utf8")

    const previousGlobal = await Config.getGlobal()
    await Config.updateGlobalPatch({
      skills: {
        paths: [root],
      },
    })
    try {
      const first = await Skill.globalSummaries()
      expect(first.skills.find((s) => s.name === "fast-skill")?.description).toBe("alpha-desc")

      // Warm cache hit returns matching summary
      const second = await Skill.globalSummaries()
      expect(second.skills.find((s) => s.name === "fast-skill")?.description).toBe("alpha-desc")

      // Same-length edit to SKILL.md invalidates immediately
      await writeSkill("bravo-desc")
      const third = await Skill.globalSummaries()
      expect(third.skills.find((s) => s.name === "fast-skill")?.description).toBe("bravo-desc")

      // Verify localSkillFingerprint changes immediately when ONLY a supporting script changes with identical byte length
      await using project = await memoryProject()
      const fingerprintBefore = await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Skill.all()
          return (await Skill.state.peek(project.path))?.localFingerprint
        },
      })
      expect(typeof fingerprintBefore).toBe("string")

      await fs.writeFile(scriptFile, "echo 2\n", "utf8")
      const fingerprintAfter = await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Skill.all()
          return (await Skill.state.peek(project.path))?.localFingerprint
        },
      })
      expect(typeof fingerprintAfter).toBe("string")
      expect(fingerprintAfter).not.toBe(fingerprintBefore)
    } finally {
      await Config.updateGlobalPatch({
        skills: previousGlobal.skills ?? null,
      })
    }
  })

  test("Scheduler initialDelayMs defers start execution and cancels cleanly on disposeGlobal", async () => {
    let delayedRuns = 0
    const ran = Promise.withResolvers<void>()
    Scheduler.register({
      id: "test.deferred-initial-delay",
      interval: 60_000,
      runAtStart: true,
      initialDelayMs: 50,
      run: async () => {
        delayedRuns += 1
        ran.resolve()
      },
    })

    // Must not execute synchronously at registration time
    expect(delayedRuns).toBe(0)
    await ran.promise
    expect(delayedRuns).toBe(1)

    // A long-delayed task must cancel immediately when Scheduler disposes
    let longDelayRuns = 0
    Scheduler.register({
      id: "test.cancelled-initial-delay",
      interval: 60_000,
      runAtStart: true,
      initialDelayMs: 60_000,
      run: async () => {
        longDelayRuns += 1
      },
    })
    const startedDispose = performance.now()
    await Scheduler.disposeGlobal()
    expect(performance.now() - startedDispose).toBeLessThan(1_000)
    expect(longDelayRuns).toBe(0)
  })
})
