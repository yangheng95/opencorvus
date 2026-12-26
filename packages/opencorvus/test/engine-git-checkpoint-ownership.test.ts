import { GitCheckpoint, baseline as baselineMetadata, result as resultMetadata } from "./fixture/git-checkpoint"
import { afterAll, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { EngineGit, ensureGitProjectMetadata } from "@/engine/git"
import { EngineGitProcess } from "@/engine/git-process"
import { ProjectGitLock } from "@/worktree/git-lock"
import { requireTask } from "@/engine/store"
import { updateTask } from "@/engine/state"
import { Instance } from "@/project/instance"
import { hostGit } from "@/util/git"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

async function git(directory: string, args: string[]) {
  const result = await hostGit(args, { cwd: directory })
  expect(result.exitCode).toBe(0)
  return result.stdout
}

async function userState(directory: string) {
  const index = (await git(directory, ["rev-parse", "--path-format=absolute", "--git-path", "index"])).toString().trim()
  return {
    head: (await git(directory, ["rev-parse", "HEAD"])).toString().trim(),
    ref: (await git(directory, ["symbolic-ref", "HEAD"])).toString().trim(),
    entries: (await git(directory, ["ls-files", "--stage", "-z"])).toString(),
    index: await fs.readFile(index),
    working: await fs.readFile(path.join(directory, "user.txt")),
  }
}

async function captured(directory: string, checkpoint: GitCheckpoint, contents: string) {
  expect(structuredClone(checkpoint)).toMatchObject({
    mode: "created_commit",
    commit: expect.any(String),
    checkpoint_ref: expect.stringMatching(/^refs\/opencorvus\/task-checkpoints\//),
    checkpoint_receipt: { outcome: "success" },
  })
  expect((await git(directory, ["rev-parse", checkpoint.checkpoint_ref])).toString().trim()).toBe(checkpoint.commit)
  expect((await git(directory, ["show", `${checkpoint.commit}:user.txt`])).toString()).toBe(contents)
}

test("baseline, acceptance and result retain exact snapshots with the user's staged and working state", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await fs.writeFile(path.join(project.path, ".gitignore"), "declared.log\n")
      await ensureGitProjectMetadata(project.path)
      await fs.writeFile(path.join(project.path, "user.txt"), "original\n")
      await git(project.path, ["add", ".gitattributes", ".gitignore", "user.txt"])
      await git(project.path, ["commit", "-m", "user predecessor"])
      await fs.writeFile(path.join(project.path, "user.txt"), "user staged\n")
      await git(project.path, ["add", "user.txt"])
      await fs.writeFile(path.join(project.path, "user.txt"), "baseline working\n")
      const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Private checkpoints" })
      const before = await userState(project.path)
      const prepared = await EngineGit.prepare(requireTask(taskID))
      expect(await userState(project.path)).toEqual(before)
      await captured(project.path, baselineMetadata.parse(prepared.task.metadata).git.baseline, "baseline working\n")
      await fs.writeFile(path.join(project.path, "user.txt"), "result working\n")
      await fs.writeFile(path.join(project.path, "declared.log"), "declared artifact\n")
      const expected = await userState(project.path)
      const accepted = await EngineGit.commitAcceptanceRound({
        task: requireTask(taskID),
        iteration: 1,
        verdict: { verdict: "accepted", summary: "Retain actual declared artifact", rejection_count: 0 },
        declaredChangedFiles: ["declared.log"],
      })
      expect(accepted.mode).toBe("created_commit")
      expect((await git(project.path, ["show", `${accepted.commit}:declared.log`])).toString()).toBe(
        "declared artifact\n",
      )
      expect(await userState(project.path)).toEqual(expected)
      const completed = await EngineGit.captureCheckpoint(requireTask(taskID), { finalMessageID: "msg_result" })
      const result = resultMetadata.parse(completed.task.metadata).git.result
      await captured(project.path, result, "result working\n")
      expect((await git(project.path, ["show", `${result.commit}:declared.log`])).toString()).toBe(
        "declared artifact\n",
      )
      expect(await userState(project.path)).toEqual(expected)
    },
  })
}, 120_000)

test("initial baseline inspection holds the project lease and detects edits after task creation", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await ensureGitProjectMetadata(project.path)
      const file = path.join(project.path, "user.txt")
      await fs.writeFile(file, "original\n")
      const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Baseline inspection" })
      await fs.writeFile(file, "edited by user\n")
      const enumerate = EngineGitProcess.sourceSnapshotPaths
      const readers: string[] = []
      const observer = spyOn(EngineGitProcess, "sourceSnapshotPaths").mockImplementation(async directory => {
        readers.push(ProjectGitLock.requireOwned().owner.projectID)
        return enumerate(directory)
      })
      try {
        const result = await EngineGit.prepare(requireTask(taskID))
        expect(result.terminalFailure?.code).toBe("IMMUTABLE_CREATION_WORKSPACE_MISMATCH")
        expect(readers).toEqual([Instance.project.id, Instance.project.id])
        expect(await fs.readFile(file, "utf8")).toBe("edited by user\n")
      } finally {
        observer.mockRestore()
      }
    },
  })
}, 60_000)

test("parallel Tasks retain distinct checkpoint anchors within and across Projects", async () => {
  await using left = await memoryProject()
  await using right = await memoryProject()
  const refs = await Promise.all(
    [left, right].map((project, index) =>
      Instance.provide({
        directory: project.path,
        fn: async () => {
          await ensureGitProjectMetadata(project.path)
          await fs.writeFile(path.join(project.path, "user.txt"), `project ${index} baseline\n`)
          await git(project.path, ["add", ".gitattributes", ".gitignore", "user.txt"])
          await git(project.path, ["commit", "-m", "project predecessor"])
          const tasks = await Promise.all(
            [0, 1].map((member) =>
              createEngineGitCheckpointTask({
                projectPath: project.path,
                title: `Project ${index} Task ${member}`,
              }),
            ),
          )
          const before = await userState(project.path)
          const baselines = await Promise.all(tasks.map((taskID) => EngineGit.prepare(requireTask(taskID))))
          expect(await userState(project.path)).toEqual(before)
          await fs.writeFile(path.join(project.path, "user.txt"), `project ${index} result\n`)
          const expected = await userState(project.path)
          const results = await Promise.all(tasks.map((taskID) => EngineGit.captureCheckpoint(requireTask(taskID), { finalMessageID: "msg_result" })))
          expect(await userState(project.path)).toEqual(expected)
          const checkpoints = [
            ...baselines.map((row) => baselineMetadata.parse(row.task.metadata).git.baseline),
            ...results.map((row) => resultMetadata.parse(row.task.metadata).git.result),
          ]
          for (const [position, checkpoint] of checkpoints.entries()) {
            const contents = position < 2 ? `project ${index} baseline\n` : `project ${index} result\n`
            expect((await git(project.path, ["show", `${checkpoint.commit}:user.txt`])).toString()).toBe(contents)
            expect((await git(project.path, ["rev-parse", checkpoint.checkpoint_ref])).toString().trim()).toBe(
              checkpoint.commit,
            )
          }
          return checkpoints.map((checkpoint) => checkpoint.checkpoint_ref)
        },
      }),
    ),
  )
  expect(new Set(refs.flat()).size).toBe(8)
}, 180_000)

test("capturing a workspace result checkpoint retains readable evidence and the original user staging", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await ensureGitProjectMetadata(project.path)
      await fs.writeFile(path.join(project.path, "user.txt"), "original\n")
      await git(project.path, ["add", ".gitattributes", ".gitignore", "user.txt"])
      await git(project.path, ["commit", "-m", "checkpoint predecessor"])
      await fs.writeFile(path.join(project.path, "user.txt"), "user staged\n")
      await git(project.path, ["add", "user.txt"])
      await fs.writeFile(path.join(project.path, "user.txt"), "working result\n")
      const taskID = await createEngineGitCheckpointTask({
        projectPath: project.path,
        title: "Result snapshot",
      })
      await updateTask(requireTask(taskID), { metadata: { actor: "user" } }, "Establish actual fixture creator")
      const prepared = await EngineGit.prepare(requireTask(taskID))
      expect(baselineMetadata.parse(prepared.task.metadata).git.baseline.checkpoint_receipt.outcome).toBe("success")
      const before = await userState(project.path)
      await EngineGit.captureCheckpoint(requireTask(taskID), { finalMessageID: "msg_result" })
      const task = requireTask(taskID)
      expect(await userState(project.path)).toEqual(before)
      await captured(project.path, GitCheckpoint.parse(EngineGit.resultCheckpoint(task, "msg_result")), "working result\n")
    },
  })
}, 120_000)
