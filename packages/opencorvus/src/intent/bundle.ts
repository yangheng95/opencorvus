// The project audit copy is derived only from a committed Task. Creation and
// recovery ensure it before activation. A worker's execution root can differ.
import { Project } from "@/project/project"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Log } from "@/util/log"
import { Filesystem } from "@/util/filesystem"
import fs from "node:fs/promises"
import path from "node:path"
import { requireTask, type TaskRow } from "@/engine/store"

const log = Log.create({ service: "intent-bundle" })

export namespace IntentBundle {
  function renderRequest(input: TaskRow): string {
    const created = new Date(input.time_created).toISOString()
    const lines: string[] = []
    lines.push("---")
    lines.push(`taskID: ${input.id}`)
    lines.push(`projectID: ${input.project_id}`)
    if (input.source) lines.push(`source: ${input.source}`)
    lines.push(`createdAt: ${created}`)
    lines.push("---")
    lines.push("")
    lines.push("# Task request")
    lines.push("")
    lines.push(input.request.replace(/\r\n/g, "\n").trimEnd())
    lines.push("")

    if (input.attachments && input.attachments.length > 0) {
      lines.push("## Attachments")
      lines.push("")
      lines.push("| sha (short) | filename | mime | input kind | source | url |")
      lines.push("|---|---|---|---|---|---|")
      for (const att of input.attachments) {
        const shortSha = att.sha.slice(0, 12)
        lines.push(
          `| \`${shortSha}\` | ${att.filename ?? "—"} | ${att.mime} | ${att.intent ?? "—"} | ${att.source ?? "—"} | \`${att.url}\` |`,
        )
      }
      lines.push("")
    }

    return lines.join("\n")
  }

  export async function ensure(taskID: string): Promise<string> {
    const task = requireTask(taskID)
    const project = Project.get(task.project_id)
    if (!project) throw new Error(`IntentBundle.ensure: unknown project ${task.project_id}`)
    const abs = ProjectRuntimePaths.intentPaths(project.worktree, taskID).absolute
    const body = renderRequest(task)
    try {
      if ((await fs.readFile(abs, "utf8")) === body) return abs
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    await Filesystem.writeAtomic(abs, body)
    log.info("intent bundle written", {
      taskID,
      projectID: task.project_id,
      path: abs,
      bytes: Buffer.byteLength(body, "utf8"),
      attachments: task.attachments?.length ?? 0,
    })
    return abs
  }

  /** Remove only the derived intent directory after the owning Task row has
   * been durably retained away. */
  export async function removeProjection(input: { projectDirectory: string; taskID: string }): Promise<void> {
    const intent = ProjectRuntimePaths.intentPaths(input.projectDirectory, input.taskID).absolute
    await fs.rm(path.dirname(intent), {
      recursive: true,
      force: true,
    })
    log.info("intent bundle removed", { taskID: input.taskID, path: intent })
  }
}
