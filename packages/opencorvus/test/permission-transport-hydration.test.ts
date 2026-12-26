import { afterEach, expect, test } from "bun:test"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk/client"
import { Config } from "@/config/config"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { PermissionAuthority } from "@/permission/authority"
import { durablePendingPermissionsForSession } from "@/permission/pending-projection"
import { Instance } from "@/project/instance"
import { pendingPermissionSessionEvent } from "@/protocol/session-mirror"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { resetDatabase } from "./fixture/db"
import { memoryProject } from "./fixture/memory"
import { Database } from "@/storage/db"
import path from "node:path"

afterEach(async () => {
  await Instance.disposeAll()
  await resetDatabase()
})

async function pauseWrite(directory: string, suffix: string) {
  return Instance.provide({
    directory,
    fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "ask" })
      const session = await Session.create({ kind: "assistant", title: "Durable permission transport" })
      const toolCallID = `call_transport_${suffix}`
      const asked = Promise.withResolvers<PermissionAuthority.Request>()
      const stop = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => {
        if (properties.sessionID === session.id && properties.toolCallID === toolCallID) asked.resolve(properties)
      })
      try {
        const execution = PermissionAuthority.authorizeAndExecute({
          projectID: Instance.project.id,
          sessionID: session.id,
          messageID: `msg_transport_${suffix}`,
          toolCallID,
          providerKind: "builtin",
          providerID: "builtin",
          toolName: "write",
          args: { filePath: path.join(directory, "hydrated.txt"), content: "hydrated" },
        }, async () => "hydrated").catch(error => error)
        return { directory, request: await asked.promise, execution }
      } finally {
        stop()
      }
    },
  })
}

test("each Project hydrates its own pending requests after runtime and database release", async () => {
  await using one = await memoryProject("transport-one"), two = await memoryProject("transport-two")
  const owners = [await pauseWrite(one.path, "one"), await pauseWrite(two.path, "two")] as const
  expect(new Set(owners.map(owner => owner.request.projectID)).size).toBe(2)
  for (const { directory, request } of owners) {
    const pending = await Instance.provide({ directory, fn: () => PermissionAuthority.list() })
    expect(pending).toEqual([request])
  }
  await Instance.disposeAll()
  for (const owner of owners) {
    expect(await owner.execution).toBeInstanceOf(PermissionAuthority.PermissionPausedError)
  }
  await Database.awaitEffectIdle(10_000)
  Database.close()

  for (const { directory, request } of owners) {
    await Instance.provide({ directory, fn: async () => {
      const sdk = createOpenCorvusClient({
        baseUrl: "http://opencorvus.internal",
        directory,
        fetch: Object.assign(
          async (input: RequestInfo | URL, init?: RequestInit) => Server.App().fetch(new Request(input, init)),
          { preconnect: globalThis.fetch.preconnect },
        ),
      })
      const peer = owners[0].directory === directory ? owners[1] : owners[0]
      for (const requestID of [peer.request.id, Identifier.ascending("permission")]) {
        const reply = await sdk.permission.reply({ requestID, directory, decision: "deny", actorID: "operator" })
        expect(reply.response?.status).toBe(404)
        expect(reply.error).toMatchObject({ name: "NotFoundError" })
        await expect(PermissionAuthority.settleStale(requestID, "input changed"))
          .rejects.toMatchObject({ name: "NotFoundError" })
      }
      const listed = await sdk.permission.list({ directory }, { throwOnError: true })
      expect(listed.data).toEqual([request])
      expect(await PermissionAuthority.list()).toEqual([request])
      const hydrated = await durablePendingPermissionsForSession({ sdk, sessionID: request.sessionID, directory })
      expect(hydrated).toEqual([request])
      expect(pendingPermissionSessionEvent(hydrated[0]!)).toMatchObject({
        type: "permission.asked",
        summary: "Permission requested: write",
        payload: {
          id: request.id,
          sessionID: request.sessionID,
          toolCallID: request.toolCallID,
          channel: "assistant",
          resolvedRole: "assistant",
        },
      })
      const terminal = await PermissionAuthority.settleStale(request.id, "owner input changed")
      expect(terminal).toMatchObject({ request, decision: "deny" })
      expect(await PermissionAuthority.settleStale(request.id, "later input")).toEqual(terminal)
    } })
  }
}, 60_000)
