import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Identifier } from "@/id/id"
import { Project } from "@/project/project"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Server } from "@/server/server"
import { tmpdir } from "./fixture/fixture"
import { resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

async function discover(root: string) {
  const previous = process.env.OPENCORVUS_PROJECT_DIR
  process.env.OPENCORVUS_PROJECT_DIR = root
  try {
    const response = await Server.App().request("/global/projects/discover")
    return { status: response.status, body: await response.json() }
  } finally {
    if (previous === undefined) delete process.env.OPENCORVUS_PROJECT_DIR
    else process.env.OPENCORVUS_PROJECT_DIR = previous
  }
}

function registeredEntry(project: Project.Info) {
  return {
    id: project.id,
    directory: project.worktree,
    name: project.name ?? path.basename(project.worktree),
    marker: path.join(project.worktree, ".opencorvus"),
  }
}

test("launch discovery returns registered projects together with the launch project and its direct child", async () => {
  await using registered = await tmpdir()
  await using launch = await tmpdir()
  const { project } = await Project.fromDirectory(registered.path)
  const child = path.join(launch.path, "child")
  await fs.mkdir(path.join(launch.path, ".opencorvus"))
  await fs.mkdir(path.join(child, ".opencorvus"), { recursive: true })
  expect(await discover(launch.path)).toEqual({
    status: 200,
    body: {
      root: launch.path,
      defaultDirectory: launch.path,
      projects: [
        registeredEntry(project),
        { directory: launch.path, name: path.basename(launch.path), marker: path.join(launch.path, ".opencorvus") },
        { directory: child, name: "child", marker: path.join(child, ".opencorvus") },
      ],
    },
  })
})

test("managed worktrees retain their launch and sandbox identities under one selectable primary project", async () => {
  await using primary = await tmpdir()
  await using external = await tmpdir()
  const { project } = await Project.fromDirectory(primary.path)
  const scoped = ProjectRuntimePaths.worktreeDir(primary.path, Identifier.ascending("task"), Identifier.ascending("session"))
  const unscoped = path.join(ProjectRuntimePaths.worktreesRoot(primary.path), "review")
  for (const directory of [scoped, unscoped, external.path]) {
    await fs.mkdir(path.join(directory, ".opencorvus"), { recursive: true })
    await Project.addSandbox(project.id, directory)
  }
  const projects = [registeredEntry(project), registeredEntry({ ...project, worktree: external.path })]
  for (const root of [primary.path, scoped, unscoped, path.dirname(unscoped), external.path]) {
    expect(await discover(root)).toEqual({ status: 200, body: { root, defaultDirectory: root, projects } })
  }
  await fs.rm(scoped, { recursive: true })
  expect(await discover(scoped)).toEqual({ status: 200, body: { root: scoped, defaultDirectory: "", projects } })
  for (const directory of [scoped, unscoped, external.path]) {
    expect(Project.findByRegisteredDirectory(directory)).toMatchObject({ directory, project: { id: project.id } })
  }
})

test.each(["missing", "file"] as const)("%s launch root returns the registered inventory and a directory-free default", async (kind) => {
  await using registered = await tmpdir()
  await using launch = await tmpdir()
  const { project } = await Project.fromDirectory(registered.path)
  const root = path.join(launch.path, kind)
  if (kind === "file") await fs.writeFile(root, "The authored launch path is now a regular file.")
  expect(await discover(root)).toEqual({
    status: 200,
    body: { root, defaultDirectory: "", projects: [registeredEntry(project)] },
  })
})
