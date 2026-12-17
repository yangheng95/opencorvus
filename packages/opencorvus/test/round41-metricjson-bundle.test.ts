import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import { DecisionLogBundle } from "@/decision-log/bundle"
import { createDecisionLog } from "@/decision-log"
import { Identifier } from "@/id/id"
import { canonicalMetricJSON } from "@/metrics/canonical-json"
import { Instance } from "@/project/instance"
import { Log } from "@/util/log"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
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

    // eslint-disable-next-line no-sparse-arrays
    const sparse = [1, , 3]
    expect(() => canonicalMetricJSON(sparse)).toThrow("Metric evidence contains a sparse array hole")

    for (const nonPlain of [new Date("2026-12-11T00:00:00.000Z"), new Map(), new Set(), /pattern/]) {
      expect(() => canonicalMetricJSON(nonPlain)).toThrow("Metric evidence contains a non-canonical value")
    }
  })
})

describe("Round 41: DecisionLogBundle UTF-8 byte telemetry", () => {
  test.each(["plain", "contract"] as const)("the %s decision summary counts intact text and keeps the complete document", kind => {
    const log = createDecisionLog(Identifier.ascending("task"))
    const heading = kind === "contract" ? "enum Phase\n- wait: " : ""
    const prefix = "文".repeat(599 - heading.length)
    const text = prefix + "🦉终"
    const value = kind === "contract"
      ? JSON.stringify({ kind: "enum", name: "Phase", variants: [{ value: "wait", meaning: text }] })
      : text
    log.append({ phase: "architect", key: kind, value, reason: "review" })
    expect(log.read()).toMatchObject([{ value }])
    expect(log.toFullDocument()).toContain(heading + text)
    expect(log.toPromptSection()).toContain(heading + prefix + "… [+3 chars truncated; full body in the task-scoped decision-log bundle]")
  })

  test("logs exact UTF-8 byte length rather than UTF-16 code-unit length for multibyte decision logs", async () => {
    await using project = await memoryProject()
    await Log.init({ print: false, dev: true, level: "INFO" })
    const taskID = Identifier.ascending("task")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        createDecisionLog(taskID).append({
          phase: "architect",
          key: "encoding",
          value: "中文决策记录与表情符号🧮",
          reason: "验证 UTF-8 字节计数而非 UTF-16 字符数",
        })
        const writtenPath = await DecisionLogBundle.write(project.path, taskID)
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
  })
})
