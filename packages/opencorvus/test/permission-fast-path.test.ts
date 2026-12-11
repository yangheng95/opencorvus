import { afterEach, describe, expect, test } from "bun:test"
import { Bus } from "../src/bus"
import { Config } from "../src/config/config"
import { EngineControlActivationLeaseTable } from "../src/engine/engine.sql"
import { validateCurrentPermissionLedger } from "../src/permission/ledger-facts"
import { PermissionAuthority } from "../src/permission/authority"
import { PermissionExecutionResultTable, PermissionLedgerTable } from "../src/permission/permission.sql"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { Database, eq } from "../src/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function invocation(sessionID: string, call: string, args: Record<string, unknown> = { url: `https://example.test/${call}` }) {
  return {
    projectID: Instance.project.id,
    sessionID,
    messageID: `msg_${call}`,
    toolCallID: `call_${call}`,
    providerKind: "builtin" as const,
    providerID: "builtin",
    toolName: "webfetch",
    args,
  }
}

describe("permission fast/slow dual execution path", () => {
  test("full_access non-MCP invocations commit one lightweight retired audit trail without leases or result blobs", async () => {
    await using project = await memoryProject("perm-fast-full-access")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Fast full access" })
        const input = invocation(session.id, "fast-full-access")
        const result = await PermissionAuthority.authorizeAndExecute(input, async () => ({ output: "fast-result" }))
        expect(result).toEqual({ output: "fast-result" })

        const history = await PermissionAuthority.history()
        expect(history.map((row) => row.event_type)).toEqual(["stale", "allowed_once", "requested"])
        expect(history.find((row) => row.event_type === "allowed_once")).toMatchObject({
          actor_id: "full-access-policy",
          decision_scope: null,
        })
        expect(await PermissionAuthority.list()).toEqual([])
        expect(
          PermissionAuthority.approvedMessageContinuations({ sessionID: session.id, messageID: input.messageID }),
        ).toEqual([])
        expect(
          Database.use((db) =>
            db
              .select()
              .from(EngineControlActivationLeaseTable)
              .where(eq(EngineControlActivationLeaseTable.target, "effect"))
              .all(),
          ),
        ).toEqual([])
        expect(Database.use((db) => db.select().from(PermissionExecutionResultTable).all())).toEqual([])
        expect(() => Database.use((db) => validateCurrentPermissionLedger(db))).not.toThrow()
      },
    })
  })

  test("ask mode with a static allow rule takes the fast path with autoReply audit and zero effect leases", async () => {
    await using project = await memoryProject("perm-fast-rule-allow")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          permission_mode: "ask",
          permission_rules: { allow: ["WebFetch(domain:example.test)"] },
        })
        const session = await Session.create({ kind: "assistant", title: "Fast static allow rule" })
        const replied: unknown[] = []
        const stop = Bus.subscribe(PermissionAuthority.Event.Replied, ({ properties }) => replied.push(properties))
        try {
          const input = invocation(session.id, "fast-rule-allow")
          const result = await PermissionAuthority.authorizeAndExecute(input, async () => "rule-allowed")
          expect(result).toBe("rule-allowed")
        } finally {
          stop()
        }

        const history = await PermissionAuthority.history()
        expect(history.map((row) => row.event_type)).toEqual(["stale", "allowed_once", "requested"])
        expect(history.find((row) => row.event_type === "allowed_once")).toMatchObject({
          actor_id: "permission-rule-policy",
          decision_scope: "invocation",
        })
        expect(replied).toEqual([
          expect.objectContaining({
            sessionID: session.id,
            decision: "allow_once",
            actorID: "permission-rule-policy",
            autoReply: true,
          }),
        ])
        expect(
          Database.use((db) =>
            db
              .select()
              .from(EngineControlActivationLeaseTable)
              .where(eq(EngineControlActivationLeaseTable.target, "effect"))
              .all(),
          ),
        ).toEqual([])
        expect(Database.use((db) => db.select().from(PermissionExecutionResultTable).all())).toEqual([])
        expect(() => Database.use((db) => validateCurrentPermissionLedger(db))).not.toThrow()
      },
    })
  })

  test("static deny rule rejects in one atomic audit transaction without executing the tool", async () => {
    await using project = await memoryProject("perm-fast-rule-deny")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          permission_mode: "full_access",
          permission_rules: { deny: ["WebFetch(domain:example.test)"] },
        })
        const session = await Session.create({ kind: "assistant", title: "Fast static deny rule" })
        let executed = false
        const replied: unknown[] = []
        const stop = Bus.subscribe(PermissionAuthority.Event.Replied, ({ properties }) => replied.push(properties))
        try {
          await expect(
            PermissionAuthority.authorizeAndExecute(invocation(session.id, "fast-rule-deny"), async () => {
              executed = true
              return "unreachable"
            }),
          ).rejects.toBeInstanceOf(PermissionAuthority.RejectedError)
        } finally {
          stop()
        }

        expect(executed).toBe(false)
        const history = await PermissionAuthority.history()
        expect(history.map((row) => row.event_type)).toEqual(["denied", "requested"])
        expect(replied).toEqual([
          expect.objectContaining({
            sessionID: session.id,
            decision: "deny",
            actorID: "permission-rule-policy",
            autoReply: true,
          }),
        ])
        expect(() => Database.use((db) => validateCurrentPermissionLedger(db))).not.toThrow()
      },
    })
  })

  test("blocking ask rule overrides allow rule in ask mode and enters the full durable slow path with lease and result replay", async () => {
    await using project = await memoryProject("perm-slow-ask-override")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          permission_mode: "ask",
          permission_rules: {
            ask: ["WebFetch(domain:example.test)"],
            allow: ["WebFetch(domain:example.test)"],
          },
        })
        const session = await Session.create({ kind: "assistant", title: "Slow path ask override" })
        const input = invocation(session.id, "slow-ask-override")
        let askedRequest: PermissionAuthority.Request | undefined
        const stop = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => {
          askedRequest = properties
          void PermissionAuthority.reply({
            requestID: properties.id,
            decision: "allow_once",
            actorID: "operator",
            autoReply: false,
          })
        })
        let runs = 0
        try {
          const first = await PermissionAuthority.authorizeAndExecute(input, async () => {
            runs += 1
            return { output: "durable-slow-result" }
          })
          const replay = await PermissionAuthority.authorizeAndExecute(input, async () => {
            runs += 1
            return { output: "duplicate" }
          })
          expect(first).toEqual({ output: "durable-slow-result" })
          expect(replay).toEqual({ output: "durable-slow-result" })
          expect(runs).toBe(1)
        } finally {
          stop()
        }

        expect(askedRequest?.toolName).toBe("webfetch")
        const history = await PermissionAuthority.history()
        expect(history.map((row) => row.event_type)).toEqual([
          "execution_succeeded",
          "execution_started",
          "allowed_once",
          "requested",
        ])
        expect(Database.use((db) => db.select().from(PermissionExecutionResultTable).all())).toHaveLength(1)
        expect(
          Database.use((db) =>
            db
              .select()
              .from(PermissionLedgerTable)
              .where(eq(PermissionLedgerTable.event_type, "execution_started"))
              .all(),
          ),
        ).toHaveLength(1)
        expect(() => Database.use((db) => validateCurrentPermissionLedger(db))).not.toThrow()
      },
    })
  })
})
