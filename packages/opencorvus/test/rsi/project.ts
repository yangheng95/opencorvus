import { memoryDirectory } from "../fixture/memory"
import { copyFixtureGit, runFixtureGit } from "../fixture/fixture"
import { createGitCommitPlumbing } from "../../src/rsi/genome-repo"

export async function rsiProject(identity: string) {
  const project = await memoryDirectory()
  await copyFixtureGit(project.path, "unborn")
  const root = createGitCommitPlumbing({ repoDir: project.path, tree: new Map(), parentCommits: [], message: identity })
  await runFixtureGit(project.path, ["update-ref", "HEAD", root])
  return project
}
