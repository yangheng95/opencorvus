import { memoryDirectory } from "../fixture/memory"
import { copyFixtureGit, runFixtureGit } from "../fixture/fixture"
import { createGitCommitPlumbing } from "../../src/rsi/genome-repo"
import { ProjectTable } from "../../src/project/project.sql"
import { SessionEventTable, SessionTable } from "../../src/session/session.sql"
import { Database, sql } from "../../src/storage/db"
import type { PrefixMeasurement } from "../../src/rsi/invariant-verifier"

export function recordReplayPrefixes(
  db: Database.TxOrDb,
  runID: string,
  steps: (PrefixMeasurement & { agent?: string; cacheRatio?: number | null })[],
) {
  const directory = "/replay/" + runID
  db.insert(ProjectTable).values({ id: runID, worktree: directory, sandboxes: [], replay_run_id: runID }).run()
  const root = runID + "-root"
  const sessions: string[] = []
  for (const [i, step] of steps.entries()) {
    const id = i === 0 ? root : runID + "-" + i
    sessions.push(id)
    db.insert(SessionTable)
      .values({
        id, project_id: runID, directory, slug: id, title: id, version: "1", kind: "assistant", parent_id: i ? root : null,
      })
      .run()
    db.insert(SessionEventTable)
      .values({
        session_id: id, seq: 1, kind: "session_control", ref_id: id, time_created: i + 1,
        payload: { ...step, control_kind: "rsi_prefix" },
      })
      .run()
  }
  db.run(sql`UPDATE rsi_capsule_run SET session_id=${root} WHERE id=${runID}`)
  return sessions
}

export async function rsiProject(identity: string) {
  const project = await memoryDirectory()
  await copyFixtureGit(project.path, "unborn")
  const root = createGitCommitPlumbing({ repoDir: project.path, tree: new Map(), parentCommits: [], message: identity })
  await runFixtureGit(project.path, ["update-ref", "HEAD", root])
  return project
}
