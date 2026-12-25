import { afterEach, expect, spyOn, test } from "bun:test"
import { sessionExecution } from "@/application/execution"
import { Config } from "@/config/config"
import { PermissionAuthority } from "@/permission/authority"
import { appendEvent } from "@/permission/authority-ledger"
import { PermissionLedgerTable } from "@/permission/permission.sql"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { Identifier } from "@/id/id"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

async function invocation() {
  await Config.updateProjectPatch({ permission_mode: "full_access" })
  const session = await Session.create({ kind: "assistant", title: "Authorized effect" })
  return (id: string) => ({
    projectID: Instance.project.id, sessionID: session.id, messageID: "msg_" + id, toolCallID: "call_" + id,
    providerKind: "mcp" as const, providerID: "contract", providerDigest: "contract-v1", toolName: "record", args: { id },
  })
}

test("durable retirement wins before first start while completed effects replay their stored result", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const input = await invocation()
    using hook = PermissionAuthority.TestHooks.installAfterAuthorizationBeforeExecutionStart(request => {
      if (request.toolCallID === "call_retire") appendEvent(request, "stale", { reason: "Message concluded" })
    })
    await expect(PermissionAuthority.authorizeAndExecute(input("retire"), async () => "ran"))
      .rejects.toBeInstanceOf(PermissionAuthority.StaleContinuationError)
    expect(await PermissionAuthority.authorizeAndExecute(input("done"), async () => "first")).toBe("first")
    expect(await PermissionAuthority.authorizeAndExecute(input("done"), async () => "second")).toBe("first")
  } })
})

test("malformed approval is isolated and a subsequent request is recovered from the same project", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const input = await invocation()
    using hook = PermissionAuthority.TestHooks.installAfterAuthorizationBeforeExecutionStart(() => {
      throw new Error("paused before admission")
    })
    for (const name of ["broken", "ready"]) {
      await expect(PermissionAuthority.authorizeAndExecute(input(name), async () => name)).rejects.toThrow("paused before admission")
    }
    const malformed = (await PermissionAuthority.history()).find(row => row.tool_call_id === "call_broken")!
    Database.immediateTransaction(db => db.insert(PermissionLedgerTable).values({
      id: Identifier.ascending("permission"), request_id: malformed.request_id, event_type: "execution_started",
      attempt_id: "wrong-attempt", source_event_id: malformed.id, time_created: Date.now(),
    }).run())
    const execution = sessionExecution.get()
    const recovered: string[] = []
    using resume = spyOn(sessionExecution, "get").mockReturnValue({ ...execution, resumePermission: async request => {
      recovered.push(request.toolCallID)
      return "live"
    } })
    expect(await PermissionAuthority.resumeApprovedContinuations()).toEqual({ live: 1, retired: 0, resumed: 0, retryable: 1 })
    expect(recovered).toEqual(["call_ready"])
  } })
})
