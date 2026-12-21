import { Identifier } from "@/id/id"
import { Memory } from "@/memory"
import { memoryQueryTerms } from "@/memory/search-text"
import { parseAcceptanceSpecs, renderSpecsAsText } from "@/acceptance/types"
import { Database, desc, eq } from "@/storage/db"
import type { EngineGoalTable } from "@/engine"
import type { TaskRow } from "@/engine/store"
import { WorkbenchBriefSnapshotTable } from "./workbench.sql"

const BRIEF_VERSION = "brief-v2"

export function compileBrief(task: TaskRow, goals: Array<typeof EngineGoalTable.$inferSelect>) {
  const goalUpdated = goals.reduce((max, item) => Math.max(max, item.time_updated), 0)
  const signature = [task.id, task.time_updated, goals.length, goalUpdated].join("|")
  const memory = recallMemory(task)
  const content = [
    "<assistant-brief>",
    `Task: ${task.title}`,
    `Request: ${task.request}`,
    [
      "Git workflow:",
      "- The workspace is auto-managed with git when needed.",
      "- A startup checkpoint is captured before the first execution run.",
      "- The orchestrator may record internal checkpoint commits automatically.",
      "- Do not create extra user-facing commits unless explicitly requested.",
      "- If you do create a commit, use a concise, meaningful message grounded in the task request and plan.",
    ].join("\n"),
    goals.length > 0
      ? "Goals:\n" +
        goals
          .map(
            (goal) =>
              `- ${goal.title} (acceptance:\n${renderSpecsAsText(parseAcceptanceSpecs(goal.acceptance_specs, `engine_goal(${goal.id}).acceptance_specs`))}${
                Array.isArray((goal.metadata as Record<string, unknown> | null | undefined)?.check_selector)
                  ? `; checks: ${(((goal.metadata as Record<string, unknown>).check_selector as unknown[]) ?? [])
                      .filter((item): item is string => typeof item === "string")
                      .join(", ")}`
                  : ""
              })`,
          )
          .join("\n")
      : "",
    memory.length > 0
      ? "Relevant memory:\n" +
        memory.map((item) => `- [${item.scope}] ${item.fileTitle}: ${Memory.passagePreview(item, 200)}`).join("\n")
      : "",
    "</assistant-brief>",
    "Use the brief above to align your work before executing the task.",
  ]
    .filter(Boolean)
    .join("\n\n")

  // Other sessions can change or remove a recalled passage without touching this task.
  const latest = (db: Database.TxOrDb) =>
    db
      .select()
      .from(WorkbenchBriefSnapshotTable)
      .where(eq(WorkbenchBriefSnapshotTable.task_id, task.id))
      .orderBy(desc(WorkbenchBriefSnapshotTable.time_created), desc(WorkbenchBriefSnapshotTable.id))
      .limit(1)
      .get()
  const snapshot = Database.use(latest)
  if (snapshot?.inputs?.signature === signature && snapshot.content === content) {
    return { content, updatedAt: snapshot.time_created, goals }
  }

  const now = Date.now()
  // Publish only after the read transaction ends. A peer that filled the
  // cache since this snapshot owns the newer observation.
  Database.effect(() => Database.immediateTransaction(db => {
    if (latest(db)?.id !== snapshot?.id) return
    db
      .insert(WorkbenchBriefSnapshotTable)
      .values({
        id: Identifier.ascending("brief"),
        task_id: task.id,
        content,
        inputs: {
          signature,
          template: BRIEF_VERSION,
          memory: memory.length,
        },
        time_created: now,
        time_updated: now,
      })
      .run()
  }))

  return {
    content,
    updatedAt: now,
    goals,
  }
}

function recallMemory(task: TaskRow) {
  const query = memoryQueryTerms([task.title, task.request].join(" "), "hyphenated")
    .filter((item) => item.length > 2)
    .slice(0, 6)
    .join(" ")
  if (!query) return []
  const primary = Memory.recall({
    query,
    projectId: task.project_id,
    limit: 5,
  })
  const requestLine = task.request.split("\n").find(Boolean)?.trim()
  if (!requestLine || requestLine === query) return primary
  const secondary = Memory.recall({
    query: requestLine.slice(0, 120),
    projectId: task.project_id,
    limit: 3,
  })
  const seen = new Set(primary.map((item) => item.fileId))
  for (const item of secondary) {
    if (!seen.has(item.fileId)) {
      primary.push(item)
      seen.add(item.fileId)
    }
  }
  return primary.slice(0, 8)
}
