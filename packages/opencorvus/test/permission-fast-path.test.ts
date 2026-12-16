import { afterEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Bus } from "../src/bus"
import { Config } from "../src/config/config"
import { resolveSessionExecutionAuthority } from "../src/engine/task-session-lineage"
import { readPermissionRequestFacts, validateCurrentPermissionLedger } from "../src/permission/ledger-facts"
import { PermissionAuthority } from "../src/permission/authority"
import { PermissionPolicyRules } from "../src/permission/policy-rules"
import { PermissionExecutionResultTable, PermissionLedgerTable } from "../src/permission/permission.sql"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { SessionEventLog } from "../src/session/event-log"
import { Database, eq } from "../src/storage/db"
import { BashTool } from "../src/tool/bash"
import { Tool } from "../src/tool/tool"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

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
  test("inline process admission belongs to one invocation across concurrent callers and reopening", async () => {
    await using project = await memoryDirectory()
    const receipt = path.join(project.path, "receipt.txt")
    await fs.writeFile(path.join(project.path, "record.cjs"), 'require("node:fs").appendFileSync("receipt.txt", "applied\\n")')
    const args = { command: `"${process.execPath.replaceAll("\\", "/")}" record.cjs`, description: "Record one invocation" }
    async function invoke(sessionID: string, callID: string) {
      const input = { ...invocation(sessionID, "record", args), toolName: "bash", toolCallID: callID }
      return PermissionAuthority.authorizeAndExecute(input, async () => {
        const result = await (await BashTool.init()).execute(args, {
          sessionID, messageID: input.messageID, callID, agent: "coding",
          abort: new AbortController().signal, messages: [], metadata() {},
          executionAuthority: await resolveSessionExecutionAuthority({
            sessionID, projectID: Instance.project.id, expected: { kind: "conversation" },
          }),
          executionSurface: Tool.executionSurface(["bash"], []),
        })
        return `exit ${result.metadata.exit}`
      }).catch(error => {
        if (error instanceof PermissionAuthority.StaleContinuationError) return error.name
        throw error
      })
    }
    const { sessionID, concurrent, replay, fresh } = await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Repeated local command" })
      const concurrent = await Promise.all([invoke(session.id, "call_a"), invoke(session.id, "call_a")])
      const replay = await invoke(session.id, "call_a")
      const fresh = await invoke(session.id, "call_b")
      return { sessionID: session.id, concurrent: concurrent.sort(), replay, fresh }
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "ask" })
      const reopened = await invoke(sessionID, "call_a")
      const ledger = (await PermissionAuthority.history()).map(row => row.event_type)
      Database.use(db => validateCurrentPermissionLedger(db))
      expect({ concurrent, replay, fresh, reopened, ledger, file: await fs.readFile(receipt, "utf8") }).toEqual({
        concurrent: ["StaleContinuationError", "exit 0"],
        replay: "StaleContinuationError",
        fresh: "exit 0",
        reopened: "StaleContinuationError",
        ledger: ["stale", "allowed_once", "requested", "stale", "allowed_once", "requested"],
        file: "applied\napplied\n",
      })
    } })
  }, 90_000)

  test.each(["configuration", "rule decision"] as const)("cancelling automatic admission during %s leaves the exact write available after reopen", async phase => {
    await using project = await memoryDirectory()
    const filePath = path.join(project.path, "receipt.txt")
    const write = async () => {
      await fs.appendFile(filePath, "recorded\n")
      return fs.readFile(filePath, "utf8")
    }
    const input = await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Cancelled before decision" })
      const call = { ...invocation(session.id, "prepare", { filePath, content: "recorded\n" }), toolName: "write" }
      const owner = new AbortController()
      const stop = new DOMException("Stop while resolving the current policy", "AbortError")
      if (phase === "rule decision") {
        await Config.updateProjectPatch({ permission_rules: { allow: ["Write"] } })
        const evaluate = PermissionPolicyRules.evaluatePermissionRules
        using decision = spyOn(PermissionPolicyRules, "evaluatePermissionRules").mockImplementation(async (...args) => {
          const result = await evaluate(...args)
          owner.abort(stop)
          return result
        })
        await expect(PermissionAuthority.authorizeAndExecute(call, write, owner.signal)).rejects.toBe(stop)
      } else {
        const pending = PermissionAuthority.authorizeAndExecute(call, write, owner.signal)
        owner.abort(stop)
        await expect(pending).rejects.toBe(stop)
      }
      return call
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory: project.path, fn: async () => {
      expect(await PermissionAuthority.authorizeAndExecute(input, write)).toBe("recorded\n")
      const history = await PermissionAuthority.history()
      expect(history.map(row => row.event_type)).toEqual(["stale", "allowed_once", "requested"])
      await expect(PermissionAuthority.authorizeAndExecute(input, write)).rejects.toMatchObject({
        name: "StaleContinuationError", requestID: history[0]!.request_id,
      })
      expect(await fs.readFile(filePath, "utf8")).toBe("recorded\n")
      Database.use(validateCurrentPermissionLedger)
    } })
  })

  test("a workspace write that fails after persisting remains retired for its exact invocation", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "workspace_auto" })
      const session = await Session.create({ kind: "assistant", title: "Interrupted write" })
      const filePath = path.join(project.path, "notes.txt")
      const input = { ...invocation(session.id, "workspace", { filePath, content: "draft" }), toolName: "write" }
      const failure = new Error("Interrupted after writing")
      await expect(PermissionAuthority.authorizeAndExecute(input, async () => {
        await fs.writeFile(filePath, "draft")
        throw failure
      })).rejects.toBe(failure)
      await fs.writeFile(filePath, "reviewed")
      const [retired] = await PermissionAuthority.history()
      await expect(PermissionAuthority.authorizeAndExecute(input, () => fs.writeFile(filePath, "draft")))
        .rejects.toMatchObject({ name: "StaleContinuationError", requestID: retired!.request_id })
      expect(await fs.readFile(filePath, "utf8")).toBe("reviewed")
      expect(Database.use(db => readPermissionRequestFacts(db, retired!.request_id))).toMatchObject({
        authority: { actor_id: "workspace-auto-policy" }, retirement: { id: retired!.id },
      })
      Database.use(db => validateCurrentPermissionLedger(db))
    } })
  })

  test("full_access non-MCP invocations commit one retired audit trail", async () => {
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
        expect(Database.use(db => readPermissionRequestFacts(db, history[0]!.request_id))).toMatchObject({
          decision: "allow_once", retirement: { id: history[0]!.id },
        })
        Database.use(db => validateCurrentPermissionLedger(db))
      },
    })
  })

  test("a matching allow uses the same policy owner for inline and protocol execution", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filePath = path.join(project.path, "policy.txt")
      const session = await Session.create({ kind: "assistant", title: "Policy precedence" })
      const replies: string[] = []
      const stop = Bus.subscribe(PermissionAuthority.Event.Replied, ({ properties }) => {
        replies.push(`${properties.actorID} ${properties.decision} ${properties.autoReply}`)
      })
      try {
        for (const mode of ["full_access", "ask"] as const) {
          await Config.updateProjectPatch({ permission_mode: mode, permission_rules: { allow: ["Write"] } })
          for (const providerKind of ["builtin", "mcp"] as const) {
            const label = `${mode}-${providerKind}`
            const input = {
              ...invocation(session.id, label, { filePath, content: label }),
              toolName: "write", providerKind,
              ...(providerKind === "mcp" ? { providerID: "local-writer", providerDigest: "local-writer-v1" } : {}),
            }
            await PermissionAuthority.authorizeAndExecute(input, async () => {
              await fs.appendFile(filePath, label + "\n")
              return label
            })
          }
        }
        const history = await PermissionAuthority.history()
        const decisions = SessionEventLog.list(session.id).filter(event => event.kind === "permission_decision")
        expect({
          file: await fs.readFile(filePath, "utf8"),
          actors: history.filter(row => row.event_type === "allowed_once").reverse().map(row => row.actor_id),
          events: decisions.map(({ payload }) => [payload.mode, payload.actor_id, payload.decision]),
          replies,
        }).toEqual({
          file: "full_access-builtin\nfull_access-mcp\nask-builtin\nask-mcp\n",
          actors: ["full-access-policy", "full-access-policy", "permission-rule-policy", "permission-rule-policy"],
          events: [
            ["full_access", "full-access-policy", "allow_once"], ["full_access", "full-access-policy", "allow_once"],
            ["ask", "permission-rule-policy", "allow_once"], ["ask", "permission-rule-policy", "allow_once"],
          ],
          replies: ["permission-rule-policy allow_once true", "permission-rule-policy allow_once true"],
        })
        Database.use(validateCurrentPermissionLedger)
      } finally {
        stop()
      }
    } })
  })

  test("ask mode with a static allow rule records the automatic decision and retirement", async () => {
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
          await expect(PermissionAuthority.authorizeAndExecute(input, async () => "second execution"))
            .rejects.toBeInstanceOf(PermissionAuthority.StaleContinuationError)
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
        expect(Database.use(db => readPermissionRequestFacts(db, history[0]!.request_id))).toMatchObject({
          decision: "allow_once", retirement: { id: history[0]!.id },
        })
        Database.use(db => validateCurrentPermissionLedger(db))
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
        const replied: unknown[] = []
        const stop = Bus.subscribe(PermissionAuthority.Event.Replied, ({ properties }) => replied.push(properties))
        try {
          await expect(
            PermissionAuthority.authorizeAndExecute(invocation(session.id, "fast-rule-deny"), async () => {
              return "unreachable"
            }),
          ).rejects.toBeInstanceOf(PermissionAuthority.RejectedError)
        } finally {
          stop()
        }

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
        Database.use(db => validateCurrentPermissionLedger(db))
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
        expect(Array.from(PermissionAuthority.approvedMessageContinuations(input), request => request.id))
          .toEqual([askedRequest!.id])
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
        Database.use(db => validateCurrentPermissionLedger(db))
      },
    })
  })
})
