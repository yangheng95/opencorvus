import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { GlobalBus } from "@/bus/global"
import { Instance } from "@/project/instance"
import { TerminalProfile } from "@/system-terminal/profile"
import { AgentTrace } from "@/trace"
import { Filesystem } from "@/util/filesystem"
import { Log } from "@/util/log"
import { WorktreeGC } from "@/worktree/gc"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("TerminalProfile boundary and prototype hardening", () => {
  test("accepts dotdot-prefixed project subdirectories while rejecting files, missing paths, and prototype profile IDs", async () => {
    await using project = await memoryProject()
    const dotdotSubdir = path.join(project.path, "..config")
    const regularFile = path.join(project.path, "plain.txt")
    const missingDir = path.join(project.path, "missing-subdir")
    await fs.mkdir(dotdotSubdir, { recursive: true })
    await fs.writeFile(regularFile, "not a directory")

    await Instance.provide({
      directory: project.path,
      init: () => TerminalProfile.ensureProjectDefaultProfile(),
      fn: async () => {
        const validated = await TerminalProfile.validateCwd(dotdotSubdir)
        expect(Filesystem.normalizeForCompare(validated)).toBe(
          Filesystem.normalizeForCompare(await fs.realpath(dotdotSubdir)),
        )

        const fileErr = await TerminalProfile.validateCwd(regularFile).catch((cause) => cause)
        expect(fileErr).toBeInstanceOf(TerminalProfile.ConfigError)
        expect(fileErr.data.message).toContain("Terminal cwd must be a directory")

        const missingErr = await TerminalProfile.validateCwd(missingDir).catch((cause) => cause)
        expect(missingErr).toBeInstanceOf(TerminalProfile.ConfigError)
        expect(missingErr.data.message).toContain("Terminal cwd does not exist or is inaccessible")

        for (const prototypeKey of ["toString", "constructor", "__proto__"]) {
          const resolveErr = await TerminalProfile.resolve(prototypeKey).catch((cause) => cause)
          expect(resolveErr).toBeInstanceOf(TerminalProfile.ConfigError)
          expect(resolveErr.data.message).toBe(`Unknown terminal profile: ${prototypeKey}`)
        }
      },
    })
  })

  test("trims SHELL whitespace when selecting generated POSIX terminal profiles", () => {
    const generated = TerminalProfile.createSystemTerminalProfilesForTest({
      platform: "linux",
      env: { SHELL: "  /opt/custom/bin/zsh  " },
      resolveCommand: (command) => command,
    })
    expect(generated?.profiles?.zsh?.command).toBe("/opt/custom/bin/zsh")
  })
})

describe("WorktreeGC retentionDays validation and abort propagation", () => {
  test("rejects negative, NaN, and infinite retentionDays with RangeError", async () => {
    for (const invalid of [-1, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      await expect(WorktreeGC.inspect({ retentionDays: invalid })).rejects.toThrow(RangeError)
    }
  })

  test("propagates AbortSignal abort reason in apply()", async () => {
    const controller = new AbortController()
    controller.abort(new Error("round38-gc-aborted"))
    await expect(WorktreeGC.apply({ candidates: [], preservations: [] }, { signal: controller.signal })).rejects.toThrow(
      "round38-gc-aborted",
    )
  })
})

describe("GlobalBus durableID validation, deterministic snapshots, and AggregateError logging", () => {
  test("rejects empty or whitespace-only durableID", () => {
    expect(() =>
      GlobalBus.on("event", () => undefined, { durableID: "   ", effect: "idempotent_by_occurrence" }),
    ).toThrow("Durable Bus subscription durableID must be non-empty")
  })

  test("surfaces underlying listener error details when emit() logs AggregateError failures", async () => {
    const marker = `round38-listener-boom-${crypto.randomUUID()}`
    const failingListener = (event: { payload: { type?: string } }) => {
      if (event.payload?.type === marker) {
        throw new Error(marker)
      }
    }
    GlobalBus.on("event", failingListener)
    try {
      const delivered = await GlobalBus.emit("event", { payload: { type: marker, properties: {} } })
      expect(delivered).toBe(true)
    } finally {
      GlobalBus.off("event", failingListener)
    }

    await Log.flush()
    const records = (await Log.read({ lines: 200 })).lines
      .map((line) => {
        try {
          return JSON.parse(line) as { service?: string; message?: string; data?: { error?: string } }
        } catch {
          return undefined
        }
      })
      .filter((record): record is NonNullable<typeof record> => Boolean(record))
    const warning = records.find(
      (record) => record.service === "global-bus" && record.message === "global bus listener failed" && record.data?.error?.includes(marker),
    )
    expect(warning?.data?.error).toContain("1 global bus listener(s) failed:")
    expect(warning?.data?.error).toContain(marker)
  })

  test("orders pending subscribers by deterministic code-point order in deliveryActivitySnapshot()", async () => {
    const occurrenceID = `round38-occ-${crypto.randomUUID()}`
    let entered = 0
    const bothEntered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const makeListener = () => async (event: { payload: { occurrenceID?: string } }) => {
      if (event.payload?.occurrenceID !== occurrenceID) return
      entered += 1
      if (entered === 2) bothEntered.resolve()
      await release.promise
    }
    const lower = makeListener()
    const upper = makeListener()
    GlobalBus.on("event", lower, { durableID: "round38.a.sub", effect: "idempotent_by_occurrence" })
    GlobalBus.on("event", upper, { durableID: "round38.B.sub", effect: "idempotent_by_occurrence" })
    try {
      const pendingEmit = GlobalBus.emitAndWait("event", { payload: { type: "round38.activity", properties: {}, occurrenceID } })
      await bothEntered.promise
      const snapshot = GlobalBus.deliveryActivitySnapshot(occurrenceID)
      expect(snapshot).toHaveLength(1)
      expect(snapshot[0]!.pending.map((item) => item.id)).toEqual(["round38.B.sub", "round38.a.sub"])
      release.resolve()
      await pendingEmit
    } finally {
      GlobalBus.off("event", lower)
      GlobalBus.off("event", upper)
    }
  })
})

describe("AgentTrace DAG serialization and attachment redaction", () => {
  test("preserves shared non-cyclic sibling objects without false circular markers and redacts data URLs", async () => {
    await using project = await memoryProject()
    const traceRoot = path.join(project.path, "round38-trace-root")
    const originalTraceDir = process.env.OPENCORVUS_AGENT_TRACE_DIR
    process.env.OPENCORVUS_AGENT_TRACE_DIR = traceRoot
    try {
      const taskID = `tsk_round38_${crypto.randomUUID().replaceAll("-", "")}`
      const sharedError = { reason: "stream_timeout", name: "TimeoutError" }
      const dataUrl = `data:image/png;base64,${"A".repeat(128)}`

      AgentTrace.recordAgentTurn({
        sessionID: `ses_round38_${crypto.randomUUID().replaceAll("-", "")}`,
        taskID,
        agentName: "round38-agent",
        kind: "agent_turn_failure",
        streamErrors: [sharedError, sharedError],
        error: dataUrl,
      })

      const events = AgentTrace.readTaskEvents(taskID)
      expect(events).toHaveLength(1)
      expect(events[0]!.payload?.streamErrors).toEqual([
        { reason: "stream_timeout", name: "TimeoutError" },
        { reason: "stream_timeout", name: "TimeoutError" },
      ])
      expect(events[0]!.payload?.error).toBe(`[redacted data URL, ${dataUrl.length} chars, data:image/png;base64]`)
    } finally {
      if (originalTraceDir === undefined) delete process.env.OPENCORVUS_AGENT_TRACE_DIR
      else process.env.OPENCORVUS_AGENT_TRACE_DIR = originalTraceDir
    }
  })
})
