import fs from "node:fs/promises"
import path from "node:path"
import { Global } from "@/global"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { SessionEventLog } from "@/session/event-log"
import { MessageStore } from "@/session/message-store"
import { MessageTable } from "@/session/session.sql"
import { Database, and, desc, eq } from "@/storage/db"
import { sliceUtf16 } from "@/util/utf8"
import { FrictionCollector } from "./friction-collector"
import { GenomeRepository } from "./genome-repo"
import { RsiEvalCapsuleTable, RsiFrictionEventTable } from "./rsi.sql"
import { SkillCrystallizer } from "./skill-crystallizer"
import { rsiScopeKey, type RsiScope } from "./types"

export interface MaterializedTraceView {
  readonly rootDir: string
  readonly archiveCount: number
  readonly traceSessionCount: number
  readonly devCapsuleCount: number
  readonly sessionIDs: readonly string[]
  readonly archiveCommits: readonly string[]
  dispose(): Promise<void>
}

function serializeRecentRawMessagesJsonl(sessionID: string): string {
  const messages = Database.transaction((db) =>
    db
      .select()
      .from(MessageTable)
      .where(eq(MessageTable.session_id, sessionID))
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(40)
      .all()
      .reverse()
      .map((row) => MessageStore.fromRowInTransaction(db, row)),
  )

  const lines: string[] = []
  for (const msg of messages) {
    if (msg.info.role === "user") {
      const text = msg.parts
        .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text" && !("synthetic" in p && Boolean(p.synthetic)))
        .map((p) => p.text.trim())
        .filter(Boolean)
        .join("\n")
      if (text) {
        lines.push(
          JSON.stringify({
            role: "user",
            id: msg.info.id,
            text: sliceUtf16(sanitizeMemoryText(text), 0, 1200),
          }),
        )
      }
    } else if (msg.info.role === "assistant") {
      for (const part of msg.parts) {
        if (part.type === "tool") {
          const status = part.state.status
          lines.push(
            JSON.stringify({
              role: "tool",
              tool: part.tool,
              status,
              input: sliceUtf16(sanitizeMemoryText(JSON.stringify(part.state.input ?? {})), 0, 400),
              ...(status === "completed"
                ? { output: sliceUtf16(sanitizeMemoryText(String(part.state.output ?? "")), 0, 500) }
                : status === "error"
                  ? { error: sliceUtf16(sanitizeMemoryText(String(part.state.failure?.message ?? "")), 0, 500) }
                  : {}),
            }),
          )
        } else if (part.type === "text" && part.text.trim()) {
          lines.push(
            JSON.stringify({
              role: "assistant",
              id: msg.info.id,
              text: sliceUtf16(sanitizeMemoryText(part.text.trim()), 0, 800),
            }),
          )
        }
      }
    }
  }
  return lines.length > 0 ? `${lines.join("\n")}\n` : ""
}

export namespace TraceFilesystem {
  /**
   * Materialize a read-only `.rsi-view/` filesystem directory (Meta-Harness pattern) containing:
   * - `archive/<commit>/` (full generation metadata, git diff, and scores)
   * - `traces/friction_clusters.json` + `traces/<sessionID>/{timeline.jsonl,raw_messages.jsonl,scorecard.json}`
   * - `skills/telemetry.json`
   * - `eval_bank/dev/<id>.json` (STRICT INVARIANT: `anchor_holdout` and `ood_holdout` are physically excluded!)
   */
  export async function materialize(input: {
    scope: RsiScope
    projectID?: string | null
  }): Promise<MaterializedTraceView> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const rootDir = await Global.createTemporaryDirectory("opencorvus-rsi-view-")

    // 1. Archive lineage
    const generations = await GenomeRepository.listGenerations({
      scope: input.scope,
      projectID,
      limit: 12,
    })
    const archiveCommits: string[] = []
    for (const gen of generations) {
      const short = gen.commitSha.slice(0, 12)
      archiveCommits.push(short)
      const genDir = path.join(rootDir, "archive", short)
      await fs.mkdir(genDir, { recursive: true })
      await fs.writeFile(path.join(genDir, "generation.json"), `${JSON.stringify(gen, null, 2)}\n`, "utf8")
      const diff = await GenomeRepository.diffCommit({
        scope: input.scope,
        projectID,
        commitSha: gen.commitSha,
      }).catch(() => ({ diffText: "" }))
      await fs.writeFile(path.join(genDir, "diff.patch"), diff.diffText, "utf8")
    }

    // 2. Friction clusters & raw sanitized execution traces
    const tracesDir = path.join(rootDir, "traces")
    await fs.mkdir(tracesDir, { recursive: true })
    const clusters = FrictionCollector.listFrictionClusters({
      projectID: input.scope === "project" ? projectID : null,
      limit: 20,
    })
    await fs.writeFile(
      path.join(tracesDir, "friction_clusters.json"),
      `${JSON.stringify(clusters, null, 2)}\n`,
      "utf8",
    )

    const recentSessionIDs = Database.use((db) => {
      const rows = projectID
        ? db
            .select({ sessionID: RsiFrictionEventTable.session_id })
            .from(RsiFrictionEventTable)
            .where(eq(RsiFrictionEventTable.project_id, projectID))
            .orderBy(desc(RsiFrictionEventTable.time_created))
            .limit(12)
            .all()
        : db
            .select({ sessionID: RsiFrictionEventTable.session_id })
            .from(RsiFrictionEventTable)
            .orderBy(desc(RsiFrictionEventTable.time_created))
            .limit(12)
            .all()
      return [...new Set(rows.map((r) => r.sessionID))].slice(0, 6)
    })

    for (const sessionID of recentSessionIDs) {
      const sesDir = path.join(tracesDir, sessionID)
      await fs.mkdir(sesDir, { recursive: true })
      const events = SessionEventLog.list(sessionID)
      const scorecard = SessionEventLog.evaluateHarnessScorecard(sessionID, events)
      const timeline = SessionEventLog.projectTimeline(events)
      await fs.writeFile(path.join(sesDir, "scorecard.json"), `${JSON.stringify(scorecard, null, 2)}\n`, "utf8")
      const jsonl = timeline.entries
        .map((entry) =>
          JSON.stringify({
            ...entry,
            ...(entry.error ? { error: sanitizeMemoryText(entry.error) } : {}),
            label: sanitizeMemoryText(entry.label),
          }),
        )
        .join("\n")
      await fs.writeFile(path.join(sesDir, "timeline.jsonl"), `${jsonl}\n`, "utf8")
      await fs.writeFile(path.join(sesDir, "raw_messages.jsonl"), serializeRecentRawMessagesJsonl(sessionID), "utf8")
    }

    // 3. Skill telemetry
    const skillsDir = path.join(rootDir, "skills")
    await fs.mkdir(skillsDir, { recursive: true })
    const skills = SkillCrystallizer.listSkills({ projectID, includeArchived: false })
    await fs.writeFile(path.join(skillsDir, "telemetry.json"), `${JSON.stringify(skills, null, 2)}\n`, "utf8")

    // 4. Dev Eval Bank ONLY (strictly filter bucket === "hot"; physically exclude anchor_holdout & ood_holdout!)
    const devDir = path.join(rootDir, "eval_bank", "dev")
    await fs.mkdir(devDir, { recursive: true })
    const devCapsules = Database.use((db) =>
      db
        .select()
        .from(RsiEvalCapsuleTable)
        .where(and(eq(RsiEvalCapsuleTable.scope_key, scopeKey), eq(RsiEvalCapsuleTable.bucket, "hot")))
        .orderBy(desc(RsiEvalCapsuleTable.time_updated))
        .limit(20)
        .all(),
    )
    for (const cap of devCapsules) {
      await fs.writeFile(
        path.join(devDir, `${cap.id}.json`),
        `${JSON.stringify(
          {
            id: cap.id,
            fingerprint: cap.fingerprint,
            title: cap.title,
            taskPrompt: cap.task_prompt,
            oracle: cap.oracle,
          },
          null,
          2,
        )}\n`,
        "utf8",
      )
    }

    return {
      rootDir,
      archiveCount: generations.length,
      traceSessionCount: recentSessionIDs.length,
      devCapsuleCount: devCapsules.length,
      sessionIDs: recentSessionIDs,
      archiveCommits,
      async dispose() {
        await fs.rm(rootDir, { recursive: true, force: true })
      },
    }
  }
}
