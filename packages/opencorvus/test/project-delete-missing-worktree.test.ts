import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ensureGitProjectMetadata } from "@/engine/git"
import { Identifier } from "@/id/id"
import { deleteProject } from "@/project/delete"
import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { ProjectTable } from "@/project/project.sql"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Database, eq } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { Workspace } from "@/workspace/workspace"
import { Worktree } from "@/worktree"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function git(directory: string, args: string[]): Promise<string> {
  const child = Bun.spawn(["git", ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" })
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  if (exitCode !== 0) throw new Error(stderr.trim() || stdout.trim() || `git ${args.join(" ")} failed`)
  return stdout.trim()
}

async function freezeMetadata(directory: string): Promise<void> {
  await git(directory, ["config", "core.autocrlf", "true"])
  await ensureGitProjectMetadata(directory)
  await fs.writeFile(path.join(directory, "tracked.txt"), "fixture content\n")
  await git(directory, ["add", "tracked.txt"])
  await git(directory, ["commit", "-m", "freeze missing-worktree fixture"])
}

async function branchState(directory: string, branch: string): Promise<string> {
  try {
    return await git(directory, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`])
  } catch {
    return "missing"
  }
}

describe("Project deletion with missing unjournaled managed worktrees", () => {
  test("DELETE /project/current commits when a registered managed session sandbox was externally removed and pruned", async () => {
    await using project = await memoryProject()
    const managed = await Instance.provide({
      directory: project.path,
      fn: async () => {
        await freezeMetadata(project.path)
        const created = await Worktree.create({ name: `ses-missing-pruned-${Date.now()}` })
        await Instance.provide({
          directory: created.directory,
          fn: () => Session.create({ kind: "assistant", title: "Deleted sandbox session" }),
        })
        return created
      },
    })
    const current = Project.list().find((candidate) => candidate.worktree === project.path)
    if (!current) throw new Error("Project fixture was not registered")
    await Instance.disposeAll()

    // Simulate external deletion + git worktree prune leaving only the stale sandbox & Session row.
    await fs.rm(managed.directory, { recursive: true, force: true })
    await git(project.path, ["worktree", "prune"])

    const response = await Server.App().request(`/project/current?directory=${encodeURIComponent(project.path)}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        surface: "overlay.work_ledger",
        reason: "Delete Project after external sandbox removal",
      }),
    })

    expect({
      status: response.status,
      body: await response.json(),
      project: Project.get(current.id),
    }).toEqual({
      status: 200,
      body: expect.objectContaining({ ok: true, status: "committed", projectID: current.id }),
      project: undefined,
    })
  }, 180_000)

  test("deleteProject prunes a missing managed worktree registration, deletes merged owned branch, and preserves unmerged or unproven branches", async () => {
    await using project = await memoryProject()
    const setup = await Instance.provide({
      directory: project.path,
      fn: async () => {
        await freezeMetadata(project.path)
        const merged = await Worktree.create({ name: `missing-merged-${Date.now()}` })
        const unmerged = await Worktree.create({ name: `missing-unmerged-${Date.now()}` })
        await fs.writeFile(path.join(unmerged.directory, "unmerged.txt"), "keep this commit\n")
        await git(unmerged.directory, ["add", "unmerged.txt"])
        await git(unmerged.directory, ["commit", "-m", "unmerged commit"])
        const unmergedCommit = await git(unmerged.directory, ["rev-parse", "HEAD"])

        const unprovenDir = path.join(Worktree.worktreesRoot(project.path), `manual-unproven-${Date.now()}`)
        const unprovenBranch = `manual-unproven-${Date.now()}`
        await git(project.path, ["worktree", "add", "-b", unprovenBranch, unprovenDir, "HEAD"])
        const unprovenCommit = await git(unprovenDir, ["rev-parse", "HEAD"])
        await Project.addSandbox(Instance.project.id, unprovenDir)
        return { merged, unmerged, unmergedCommit, unprovenDir, unprovenBranch, unprovenCommit }
      },
    })
    const current = Project.list().find((candidate) => candidate.worktree === project.path)
    if (!current) throw new Error("Project fixture was not registered")
    await Instance.disposeAll()

    // Externally delete all three worktree directories without running git worktree prune.
    await fs.rm(setup.merged.directory, { recursive: true, force: true })
    await fs.rm(setup.unmerged.directory, { recursive: true, force: true })
    await fs.rm(setup.unprovenDir, { recursive: true, force: true })

    const result = await deleteProject(current, {
      actor: "user",
      source: "project.delete",
      surface: "api",
      requestID: "request_missing_prunable_worktrees",
      reason: "Retire missing prunable worktree registrations during Project deletion",
    })

    const remainingWorktrees = await Worktree.readRegistry(project.path)
    expect({
      result,
      project: Project.get(current.id),
      registeredWorktreeCount: remainingWorktrees.length,
      mergedBranch: await branchState(project.path, setup.merged.branch),
      unmergedBranch: await branchState(project.path, setup.unmerged.branch),
      unprovenBranch: await branchState(project.path, setup.unprovenBranch),
    }).toEqual({
      result: expect.objectContaining({ ok: true, status: "committed", projectID: current.id }),
      project: undefined,
      registeredWorktreeCount: 1,
      mergedBranch: "missing",
      unmergedBranch: setup.unmergedCommit,
      unprovenBranch: setup.unprovenCommit,
    })
  }, 180_000)

  test("DELETE /project/current commits when the entire primary Project directory and managed sandbox were deleted without recreating the folder", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await freezeMetadata(project.path)
        await Worktree.create({ name: `entire-project-gone-${Date.now()}` })
      },
    })
    const current = Project.list().find((candidate) => candidate.worktree === project.path)
    if (!current) throw new Error("Project fixture was not registered")
    await Instance.disposeAll()

    await fs.rm(project.path, { recursive: true, force: true })
    expect(await Filesystem.exists(project.path)).toBe(false)

    const response = await Server.App().request(`/project/current?directory=${encodeURIComponent(project.path)}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        surface: "overlay.work_ledger",
        reason: "Delete offline Project whose primary root and sandbox are gone",
      }),
    })

    expect({
      status: response.status,
      body: await response.json(),
      project: Project.get(current.id),
      directoryRecreated: await Filesystem.exists(project.path),
    }).toEqual({
      status: 200,
      body: expect.objectContaining({ ok: true, status: "committed", projectID: current.id }),
      project: undefined,
      directoryRecreated: false,
    })
  }, 180_000)

  test("deleteProject retires a missing unjournaled Workspace child and commits cleanly", async () => {
    await using project = await memoryProject()
    const workspace = await Instance.provide({
      directory: project.path,
      fn: async () => {
        await freezeMetadata(project.path)
        return Workspace.create({ id: Identifier.ascending("workspace"), projectID: Instance.project.id })
      },
    })
    const current = Project.list().find((candidate) => candidate.worktree === project.path)
    if (!current) throw new Error("Project fixture was not registered")
    await Instance.disposeAll()

    await fs.rm(workspace.config.directory, { recursive: true, force: true })

    const result = await deleteProject(current, {
      actor: "user",
      source: "project.delete",
      surface: "api",
      requestID: "request_missing_workspace_child",
      reason: "Retire missing Workspace child during Project deletion",
    })

    const remainingWorktrees = await Worktree.readRegistry(project.path)
    expect({
      result,
      project: Project.get(current.id),
      workspace: await Workspace.get(workspace.id),
      registeredWorktreeCount: remainingWorktrees.length,
      branch: workspace.branch ? await branchState(project.path, workspace.branch) : "missing",
    }).toEqual({
      result: expect.objectContaining({ ok: true, status: "committed", projectID: current.id }),
      project: undefined,
      workspace: undefined,
      registeredWorktreeCount: 1,
      branch: "missing",
    })
  }, 180_000)

  test("DELETE /project/current returns 409 ProjectDeletePendingError when a missing managed worktree is locked in Git or owned by another reclamation admission", async () => {
    await using project = await memoryProject()
    const managed = await Instance.provide({
      directory: project.path,
      fn: async () => {
        await freezeMetadata(project.path)
        return Worktree.create({ name: `locked-missing-${Date.now()}` })
      },
    })
    const current = Project.list().find((candidate) => candidate.worktree === project.path)
    if (!current) throw new Error("Project fixture was not registered")
    await Instance.disposeAll()

    await git(project.path, ["worktree", "lock", "--reason", "operator-held", managed.directory])
    await fs.rm(managed.directory, { recursive: true, force: true })

    const lockedResponse = await Server.App().request(`/project/current?directory=${encodeURIComponent(project.path)}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        surface: "overlay.work_ledger",
        reason: "Attempt deletion while missing worktree is locked",
      }),
    })
    expect({
      status: lockedResponse.status,
      body: await lockedResponse.json(),
      projectExists: Boolean(Project.get(current.id)),
    }).toEqual({
      status: 409,
      body: {
        name: "ProjectDeletePendingError",
        data: expect.objectContaining({
          projectID: current.id,
          stage: "runtime-settlement",
        }),
      },
      projectExists: true,
    })

    // Unlock Git worktree, then acquire an unrelated reclamation admission on the missing directory.
    await git(project.path, ["worktree", "unlock", managed.directory])
    const externalAdmission = await ProjectDirectoryAdmission.acquire({
      directory: managed.directory,
      operationID: `external-reclamation-${Date.now()}`,
      kind: "reclamation",
    })
    if (externalAdmission.outcome !== "acquired") throw new Error("Expected reclamation admission to be acquired")
    try {
      const fencedResponse = await Server.App().request(
        `/project/current?directory=${encodeURIComponent(project.path)}`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            surface: "overlay.work_ledger",
            reason: "Attempt deletion while another reclamation admission owns the missing worktree",
          }),
        },
      )
      expect({
        status: fencedResponse.status,
        body: await fencedResponse.json(),
        projectExists: Boolean(Project.get(current.id)),
        sandboxes: Database.use((db) =>
          db.select({ sandboxes: ProjectTable.sandboxes }).from(ProjectTable).where(eq(ProjectTable.id, current.id)).get(),
        )?.sandboxes,
      }).toEqual({
        status: 409,
        body: {
          name: "ProjectDeletePendingError",
          data: expect.objectContaining({
            projectID: current.id,
            stage: "runtime-settlement",
          }),
        },
        projectExists: true,
        sandboxes: [managed.directory],
      })
    } finally {
      ProjectDirectoryAdmission.settle(externalAdmission.token, () => undefined)
    }

    // Once unlocked and external admission settles, retry commits cleanly.
    const committedResponse = await Server.App().request(
      `/project/current?directory=${encodeURIComponent(project.path)}`,
      {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          surface: "overlay.work_ledger",
          reason: "Retry deletion after releasing lock and external admission",
        }),
      },
    )
    expect({
      status: committedResponse.status,
      body: await committedResponse.json(),
      project: Project.get(current.id),
    }).toEqual({
      status: 200,
      body: expect.objectContaining({ ok: true, status: "committed", projectID: current.id }),
      project: undefined,
    })
  }, 180_000)
})
