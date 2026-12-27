import { afterEach, describe, expect, test } from "bun:test"
import path from "node:path"
import fs from "node:fs/promises"
import { Recurrence } from "../src/scheduler/recurrence"
import { assertNoDuplicateJsoncKeys, migrateCanonicalConfigText, parseConfigData } from "../src/config/parse"
import { JsonError } from "../src/config/schema"
import { assertValidCliBooleanFlags, runErrorObject } from "../src/cli/run-error"
import { coerceOptionalSingleChoice, coerceSingleChoice, coerceSingleString } from "../src/cli/cmd/attach-options"
import { InteractiveTerminalRequiredError, requireInteractiveTerminal } from "../src/cli/execution/session"
import { executionFlags, turnOptions } from "../src/cli/run-options"
import { SandboxModeSchema } from "../src/sandbox/mode"
import { HostSessionMcpRuntime } from "../src/mcp/host-session-runtime"
import { Config } from "../src/config/config"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { Message } from "../src/session/message"
import { MessageStore } from "../src/session/message-store"
import { Bus } from "../src/bus"
import { retryDurableOccurrence } from "../src/bus/bus-durable-runtime"
import { GlobalBus } from "../src/bus/global"
import { Database, eq } from "../src/storage/db"
import { MessageTable } from "../src/session/session.sql"
import { Identifier } from "../src/id/id"
import { timelineMessageOrderKey } from "../src/timeline/order"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await Bus.TestHooks.disposeOwnedState().catch(() => undefined)
  await resetMemoryDatabase()
})

describe("Round 13 Wave 135 Astra Remediation", () => {
  test("AW-01 & AW-02: Recurrence canonicalizes reversed and duplicate RFC 5545 numeric selectors", () => {
    const cursor = Date.UTC(2026, 11, 27, 8, 28, 14)
    const firstExpected = Date.UTC(2026, 11, 27, 8, 29, 5)
    const secondExpected = Date.UTC(2026, 11, 27, 8, 29, 24)

    // Reversed daily BYSECOND matches ascending daily and hourly controls
    const descSecond = "DTSTART:20261227T082905Z\nRRULE:FREQ=DAILY;BYSECOND=24,5;COUNT=2"
    expect(Recurrence.nextRun(descSecond, cursor)).toBe(firstExpected)
    expect(Recurrence.nextRun(descSecond, firstExpected)).toBe(secondExpected)
    expect(Recurrence.nextRun(descSecond, secondExpected)).toBeNull()

    // Reversed daily BYHOUR and BYMINUTE run in chronological order
    const beforeJan1 = Date.UTC(2026, 11, 31, 0, 0, 0)
    const descHour = "DTSTART:20270101T090000Z\nRRULE:FREQ=DAILY;COUNT=2;BYHOUR=18,9"
    expect(Recurrence.nextRun(descHour, beforeJan1)).toBe(Date.UTC(2027, 0, 1, 9, 0, 0))
    expect(Recurrence.nextRun(descHour, Date.UTC(2027, 0, 1, 9, 0, 0))).toBe(Date.UTC(2027, 0, 1, 18, 0, 0))

    const descMinute = "DTSTART:20270101T090500Z\nRRULE:FREQ=DAILY;COUNT=2;BYMINUTE=35,5"
    expect(Recurrence.nextRun(descMinute, beforeJan1)).toBe(Date.UTC(2027, 0, 1, 9, 5, 0))
    expect(Recurrence.nextRun(descMinute, Date.UTC(2027, 0, 1, 9, 5, 0))).toBe(Date.UTC(2027, 0, 1, 9, 35, 0))

    // Reversed BYSECOND with BYSETPOS=1 picks the earliest instant
    const descSetPos = "DTSTART:20261227T082905Z\nRRULE:FREQ=DAILY;BYSECOND=24,5;BYSETPOS=1;COUNT=1"
    expect(Recurrence.nextRun(descSetPos, cursor)).toBe(firstExpected)

    // Duplicate clock values deduplicate before COUNT and BYSETPOS
    const dupSecond = "DTSTART:20261227T082905Z\nRRULE:FREQ=DAILY;BYSECOND=5,5,24;COUNT=2"
    expect(Recurrence.nextRun(dupSecond, cursor)).toBe(firstExpected)
    expect(Recurrence.nextRun(dupSecond, firstExpected)).toBe(secondExpected)
    expect(Recurrence.nextRun(dupSecond, secondExpected)).toBeNull()

    const dupSetPos = "DTSTART:20270101T090000Z\nRRULE:FREQ=DAILY;BYHOUR=9,9,18;BYSETPOS=2;COUNT=1"
    expect(Recurrence.nextRun(dupSetPos, beforeJan1)).toBe(Date.UTC(2027, 0, 1, 18, 0, 0))

    // Normalization emits sorted, deduplicated numeric selectors
    expect(Recurrence.normalize("DTSTART:20261227T082905Z\nRRULE:FREQ=DAILY;BYSECOND=24,5,5;COUNT=2")).toContain(
      "BYSECOND=5,24",
    )

    // EXRULE with reversed/duplicate clock values excludes the matching instants cleanly
    const withExrule =
      "DTSTART:20261227T082905Z\nRRULE:FREQ=DAILY;BYSECOND=5,24,40;COUNT=3\nEXRULE:FREQ=DAILY;BYSECOND=24,5,5"
    expect(Recurrence.nextRun(withExrule, cursor)).toBe(Date.UTC(2026, 11, 27, 8, 29, 40))
  })

  test("AX-01: JSONC config parsing and migration reject duplicate top-level and nested keys", async () => {
    const duplicateTop = '{\n  "username": "one",\n  "username": "two"\n}\n'
    let caughtTop: unknown
    try {
      parseConfigData(duplicateTop, "test-top.jsonc")
    } catch (error) {
      caughtTop = error
    }
    expect(JsonError.isInstance(caughtTop)).toBe(true)
    expect((caughtTop as { data: { message?: string } }).data.message).toContain("Duplicate key")
    expect((caughtTop as { data: { message?: string } }).data.message).toContain("line 3")
    expect((caughtTop as { data: { message?: string } }).data.message).toContain("line 2")

    const duplicateNested = '{\n  "mcp": {\n    "alpha": {},\n    "alpha": {}\n  }\n}\n'
    let caughtNested: unknown
    try {
      await migrateCanonicalConfigText(duplicateNested, "test-nested.jsonc")
    } catch (error) {
      caughtNested = error
    }
    expect(JsonError.isInstance(caughtNested)).toBe(true)
    expect((caughtNested as { data: { message?: string } }).data.message).toContain('"mcp.alpha"')

    // Valid unique-key JSONC with comments and trailing commas continues to parse cleanly
    const valid = '{\n  // comment\n  "username": "three",\n}\n'
    assertNoDuplicateJsoncKeys(valid, "valid.jsonc")
    expect(parseConfigData(valid, "valid.jsonc")).toEqual({ username: "three" })
  })

  test("AX-03: requireInteractiveTerminal enforces TTY contract with InteractionRequired identity", () => {
    let caught: unknown
    try {
      requireInteractiveTerminal("Provide a session ID explicitly", {
        stdin: { isTTY: false },
        output: { isTTY: false },
      })
    } catch (error) {
      caught = error
    }
    expect(caught instanceof InteractiveTerminalRequiredError).toBe(true)
    expect(runErrorObject(caught)).toEqual({
      name: "InteractionRequired",
      data: { message: "Provide a session ID explicitly" },
    })

    // Succeeds cleanly when both streams are interactive TTYs
    expect(
      requireInteractiveTerminal("Interactive required", {
        stdin: { isTTY: true },
        output: { isTTY: true },
      }),
    ).toBeUndefined()
  })

  test("AX-04, AX-05, AX-06: strict CLI boolean flags and single-value option coercers enforce contracts", () => {
    // AX-04: rollout boolean spellings rejected before lossy yargs coercion
    expect(() => assertValidCliBooleanFlags(["session", "rollout", "ses_1", "--summary=wrong", "--json"])).toThrow(
      TypeError,
    )
    expect(() => assertValidCliBooleanFlags(["session", "rollout", "ses_1", "--timeline=typo"])).toThrow(TypeError)
    expect(() => assertValidCliBooleanFlags(["session", "rollout", "ses_1", "--benchmark=1"])).toThrow(TypeError)
    expect(() =>
      assertValidCliBooleanFlags(["session", "rollout", "ses_1", "--summary=true", "--summary=false"]),
    ).toThrow(TypeError)
    expect(
      assertValidCliBooleanFlags(["session", "rollout", "ses_1", "--summary=true", "--json=true"]),
    ).toBeUndefined()
    expect(assertValidCliBooleanFlags(["session", "rollout", "ses_1", "--summary=false"])).toBeUndefined()

    // AX-05: repeated --preset, --permission-mode, --sandbox, --color rejected before session creation
    expect(turnOptions.color.coerce("always")).toBe("always")
    expect(() => turnOptions.color.coerce(["always", "never"])).toThrow(TypeError)
    expect(executionFlags.preset.coerce(undefined)).toBeUndefined()
    expect(executionFlags.preset.coerce("auto")).toBe("auto")
    expect(() => executionFlags.preset.coerce(["auto", "read-only"])).toThrow(TypeError)
    expect(executionFlags["permission-mode"].coerce("ask")).toBe("ask")
    expect(() => executionFlags["permission-mode"].coerce(["ask", "workspace_auto"])).toThrow(TypeError)
    const sandboxCoerce = coerceOptionalSingleChoice(SandboxModeSchema.options, "--sandbox")
    expect(sandboxCoerce("read-only")).toBe("read-only")
    expect(() => sandboxCoerce(["read-only", "read-only"])).toThrow(TypeError)

    // AX-06: repeated or blank directory options rejected with canonical single-value message
    for (const flag of ["--dir", "--project-dir", "--cwd"]) {
      const coerce = coerceSingleString(flag)
      expect(coerce(undefined)).toBeUndefined()
      expect(coerce("C:\\work\\proj")).toBe("C:\\work\\proj")
      expect(() => coerce(["a", "b"])).toThrow(flag)
      expect(() => coerce("   ")).toThrow(flag)
    }

    // Required single choice helper retains strict validation
    const fmt = coerceSingleChoice(["default", "json"] as const, "--format")
    expect(fmt("json")).toBe("json")
    expect(() => fmt(["json", "default"])).toThrow(TypeError)
  })

  test("AX-02: malformed MCP tool inventory isolates the faulty server as failed while sibling servers stay connected", async () => {
    await using project = await memoryDirectory()
    const badServer = {
      type: "local" as const,
      command: [
        process.execPath,
        "-e",
        `
        import readline from "node:readline"
        readline.createInterface({ input: process.stdin }).on("line", line => {
          const { id, method } = JSON.parse(line)
          if (id === undefined) return
          const result = method === "initialize"
            ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "bad", version: "1" } }
            : { tools: [{ name: "broken", inputSchema: { type: "array", items: { type: "string" } } }] }
          console.log(JSON.stringify({ jsonrpc: "2.0", id, result }))
        })
      `,
      ],
    }
    const goodServer = {
      type: "local" as const,
      command: [
        process.execPath,
        "-e",
        `
        import readline from "node:readline"
        readline.createInterface({ input: process.stdin }).on("line", line => {
          const { id, method } = JSON.parse(line)
          if (id === undefined) return
          const result = method === "initialize"
            ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "good", version: "1" } }
            : { tools: [{ name: "ping", inputSchema: { type: "object" } }] }
          console.log(JSON.stringify({ jsonrpc: "2.0", id, result }))
        })
      `,
      ],
    }

    await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
    await fs.writeFile(
      path.join(project.path, ".opencorvus", "opencorvus.jsonc"),
      JSON.stringify({ mcp: { bad_mcp: badServer, good_mcp: goodServer } }, null, 2),
      "utf8",
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ title: "AX-02 isolation", kind: "assistant" })
        const config = await Config.get()
        await HostSessionMcpRuntime.prepareCatalog(config, session.id, ["bad_mcp", "good_mcp"])
        const snapshots = HostSessionMcpRuntime.catalogSnapshots(session.id)
        const byServer = new Map(snapshots.flatMap((snap) => snap.owner.entries).map((entry) => [entry.server_id, entry]))
        expect(byServer.get("bad_mcp")?.status.status).toBe("failed")
        expect(byServer.get("good_mcp")?.status.status).toBe("connected")
        expect(byServer.get("good_mcp")?.inventory.tool_definitions.map((tool) => tool.name)).toEqual(["ping"])
        await HostSessionMcpRuntime.dispose(session.id)
      },
    })
  }, 25_000)

  test("AZ-01: durable message.updated drains preserve commit order and never emit regressed pendingDelivery after clearance", async () => {
    await using project = await memoryDirectory()
    const observedPendingStates: Array<boolean | undefined> = []
    let targetMessageID = ""

    const onGlobal = (event: { directory?: string; payload?: { type?: string; properties?: Record<string, unknown> } }) => {
      if (event.payload?.type !== Message.Event.Updated.type) return
      const info = event.payload.properties?.info as Record<string, unknown> | undefined
      if (info?.id !== targetMessageID) return
      observedPendingStates.push(info.pendingDelivery as boolean | undefined)
    }
    GlobalBus.on("event", onGlobal)
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ title: "AZ-01 pendingDelivery ordering", kind: "assistant" })
          const created = Date.now()
          const messageID = Identifier.ascending("message")
          targetMessageID = messageID
          const pendingUser: Message.User = {
            id: messageID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "test", modelID: "local" },
            time: { created },
            pendingDelivery: true,
          }
          const visiblePending: Message.VisibleInfo = {
            ...pendingUser,
            orderKey: timelineMessageOrderKey({ info: pendingUser }),
          }

          // Force the initial pendingDelivery=true publication into the durable outbox
          // (matching Mission/causation commits) while clearance takes the fast path,
          // then replay the delayed durable occurrence after clearance has committed.
          let firstOccurrenceID = ""
          {
            using _suppressed = Bus.TestHooks.suppressAutomaticDurableDrain()
            firstOccurrenceID = Bus.withCausation({ source: "mission.intake", occurrenceID: "occ-az01-test" }, () =>
              Database.transaction((db) => {
                const { id: _id, sessionID: _sid, ...data } = pendingUser
                db.insert(MessageTable)
                  .values({
                    id: messageID,
                    session_id: session.id,
                    time_created: created,
                    data,
                  })
                  .run()
                const pub = Bus.publishOwnedInTransaction(Message.Event.Updated, { info: visiblePending })
                return pub.occurrenceID
              }),
            )

            // Clear pendingDelivery in a subsequent transaction (takes fast localProjection path).
            Database.transaction((db) => {
              const row = db.select().from(MessageTable).where(eq(MessageTable.id, messageID)).get()!
              MessageStore.clearPendingDeliveryInTransaction(db, pendingUser, {
                data: row.data,
                timeCreated: row.time_created,
              })
            })
          }

          // Wait briefly for the fast localProjection clearance event, then drain the delayed
          // durable occurrence that originally carried pendingDelivery=true.
          await Bun.sleep(50)
          await retryDurableOccurrence(firstOccurrenceID)

          expect(observedPendingStates.length).toBe(2)
          expect(observedPendingStates).toEqual([undefined, undefined])
        },
      })
    } finally {
      GlobalBus.off("event", onGlobal)
    }
  })
})
