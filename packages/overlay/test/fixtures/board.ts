import type { VcsInfo } from "@opencorvus-ai/sdk"
import type { SessionBoard, TaskBoard } from "../../src/store/board.types"
import { testBoardTask } from "./timeline-order"

export function fixtureVcs(v: Partial<VcsInfo>): VcsInfo {
  return {
    initialized: true, clean: !v.dirty, dirty: false, hasRemote: false,
    ahead: 0, behind: 0, staged: 0, modified: 0, untracked: 0, conflicts: 0, ...v,
  }
}

export function sessionBoard(sessionID: string): SessionBoard {
  return {
    kind: "session", sessionID, status: "idle", changes: [],
    composerReferences: { expertSquadIDs: [], skillNames: [], missionSkillNames: [] },
  }
}

export function taskBoard(taskID: string, overrides: Partial<TaskBoard["task"]> = {}): TaskBoard {
  const task: TaskBoard["task"] = {
    ...testBoardTask(taskID, overrides.directory ?? "/project", overrides.time?.created ?? 1),
    packageRevisionBinding: {
      scope: "built_in", namespace: "builtin", id: "base", project_id: null,
      version: "1.0.0", package_digest: "a".repeat(64),
    },
    status: "running", ...overrides, id: taskID,
  }
  return {
    task, snapshotVersion: "one",
    executionProjection: { taskID, occurrences: [], total: 0, stopBoundaries: [] },
    sessionInvocationTopology: { taskID, nodes: [], edges: [], topLevelSessionIDs: [] },
    overview: {
      headline: task.title, summary: "", controls: { canCancel: false },
      nextStep: { kind: "message", title: "Follow up" },
    },
    brief: { content: "", updated_at: task.time.updated },
    processIncidents: [], artifacts: [], buildObservations: [], channels: [], interactions: [], goals: [],
  }
}
