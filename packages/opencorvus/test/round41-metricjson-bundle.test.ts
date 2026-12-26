import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import { buildArchitectUserPrompt } from "@/architect/agent"
import { projectArchitectInput } from "@/architect/input-projection"
import { Config } from "@/config/config"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Database } from "@/storage/db"
import { Tool } from "@/tool/tool"
import { ReadTool } from "@/tool/read"
import { requireTask } from "@/engine/store"
import { Session } from "@/session"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { architectDecisionSection } from "@/decision-log/bundle"
import { createDecisionLog } from "@/decision-log"
import { Identifier } from "@/id/id"
import { canonicalMetricJSON } from "@/metrics/canonical-json"
import { Instance } from "@/project/instance"
import { Log } from "@/util/log"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await resetMemoryDatabase()
})

describe("Round 41: canonicalMetricJSON cycle, sparse array, and plain object contract", () => {
  test("preserves shared non-cyclic DAG references, omits undefined fields, and sorts keys by code point", () => {
    const shared = { x: 1, omitted: undefined }
    expect(canonicalMetricJSON({ a: shared, B: shared })).toBe('{"B":{"x":1},"a":{"x":1}}')
  })

  test("rejects cyclic objects/arrays, sparse array holes, and non-plain objects", () => {
    const cyclicObj: Record<string, unknown> = { ok: true }
    cyclicObj.self = cyclicObj
    expect(() => canonicalMetricJSON(cyclicObj)).toThrow("Metric evidence contains a non-canonical circular value")

    const cyclicArr: unknown[] = []
    cyclicArr.push(cyclicArr)
    expect(() => canonicalMetricJSON(cyclicArr)).toThrow("Metric evidence contains a non-canonical circular value")

    const sparse = [1]
    sparse[2] = 3
    expect(() => canonicalMetricJSON(sparse)).toThrow("Metric evidence contains a sparse array hole")

    for (const nonPlain of [new Date("2026-12-11T00:00:00.000Z"), new Map(), new Set(), /pattern/]) {
      expect(() => canonicalMetricJSON(nonPlain)).toThrow("Metric evidence contains a non-canonical value")
    }
  })
})

describe("Round 41: DecisionLogBundle UTF-8 byte telemetry", () => {
  test("the architect can read the complete reason and recover a decision outside its inline window", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "full_access" })
        const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Decision evidence" })
        const worker = await Session.create({ kind: "architect", parentID: requireTask(taskID).session_id!, title: "Architect" })
        const log = createDecisionLog(taskID)
        for (let i = 0; i < 23; i++) {
          log.append({ phase: "requirements", key: `decision-${i}`, value: `choice-${i}`, reason: `reason-${i}` })
        }
        const recent = await architectDecisionSection(project.path, taskID)
        expect(recent.split("\n").filter(line => line.startsWith("- "))).toEqual(
          Array.from({ length: 20 }, (_, j) => `- **decision-${j + 3}**: choice-${j + 3} (reason-${j + 3})`),
        )
        const reason = "保留完整依据\n".repeat(920) + "最后的约束🦉"
        log.append({ phase: "architect", key: "layout", value: "compact", reason })
        await Database.awaitEffectIdle(10_000)
        Database.close()
        const projection = projectArchitectInput({ taskID, workScope: { kind: "task" }, instruction: "Plan", attachmentRefs: [] })
        const prompt = await buildArchitectUserPrompt(projection, "solution-architect")
        const paths = ProjectRuntimePaths.decisionLogPaths(project.path, taskID)
        const section = prompt.slice(prompt.indexOf("## Decision Log"), prompt.indexOf("Explore the codebase")).trim()
        expect(section.length).toBeLessThanOrEqual(5500)
        expect(section).toContain(`\`${paths.absolute}\``)
        expect(section).toContain("**layout**: compact")
        const full = await fs.readFile(paths.absolute, "utf8")
        expect(full).toContain("### decision-0\nchoice-0\n_Why: reason-0_")
        expect(full).toContain(reason)
        const loaded = await (await ReadTool.init()).execute({ filePath: paths.absolute, offset: 1, limit: 12 }, {
          sessionID: worker.id, agent: "solution-architect", messageID: Identifier.ascending("message"), messages: [],
          callID: Identifier.ascending("part"), abort: AbortSignal.timeout(30_000),
          executionSurface: Tool.executionSurface(["read"], []), metadata() {},
          executionAuthority: await resolveSessionExecutionAuthority({
            sessionID: worker.id, projectID: Instance.project.id, expected: { kind: "task", taskID },
          }),
        })
        expect(loaded.output).toContain("reason-0")
      },
    })
  }, 60_000)

  test.each(["plain", "contract"] as const)("the %s decision summary counts intact text and keeps the complete document", async kind => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: `Decision ${kind}` })
        const log = createDecisionLog(taskID)
        const heading = kind === "contract" ? "enum Phase\n- wait: " : ""
        const prefix = "文".repeat(599 - heading.length)
        const text = prefix + "🦉终"
        const value = kind === "contract"
          ? JSON.stringify({ kind: "enum", name: "Phase", variants: [{ value: "wait", meaning: text }] })
          : text
        log.append({ phase: "architect", key: kind, value, reason: "review" })
        expect(log.read()).toMatchObject([{ value }])
        const prompt = await architectDecisionSection(project.path, taskID)
        const document = await fs.readFile(ProjectRuntimePaths.decisionLogPaths(project.path, taskID).absolute, "utf8")
        expect(document).toContain(heading + text)
        expect(prompt).toContain(heading + prefix + "… [+3 chars truncated]")
      },
    })
  }, 30_000)

  test("logs exact UTF-8 byte length rather than UTF-16 code-unit length for multibyte decision logs", async () => {
    await using project = await memoryProject()
    await Log.init({ print: false, dev: true, level: "INFO" })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "UTF-8 decision log" })
        createDecisionLog(taskID).append({
          phase: "architect",
          key: "encoding",
          value: "中文决策记录与表情符号🧮",
          reason: "验证 UTF-8 字节计数而非 UTF-16 字符数",
        })
        await architectDecisionSection(project.path, taskID)
        const writtenPath = ProjectRuntimePaths.decisionLogPaths(project.path, taskID).absolute
        const body = await fs.readFile(writtenPath, "utf8")
        const expectedBytes = Buffer.byteLength(body, "utf8")
        expect(expectedBytes).toBeGreaterThan(body.length)

        await Log.flush()
        const records = (await Log.read({ lines: 200 })).lines
          .map((line) => {
            try {
              return JSON.parse(line) as { service?: string; message?: string; data?: { taskID?: string; bytes?: number } }
            } catch {
              return undefined
            }
          })
          .filter((record): record is NonNullable<typeof record> => Boolean(record))
        const entry = records.find(
          (record) =>
            record.service === "decision-log-bundle" &&
            record.message === "decision log bundle written" &&
            record.data?.taskID === taskID,
        )
        expect(entry?.data?.bytes).toBe(expectedBytes)
      },
    })
  }, 30_000)
})
