import { afterEach, expect, test } from "bun:test"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { checks, conversation, target } from "../fixture/openai-computer"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("full access and an allow rule still require the user's invocation-scoped approval for all checks", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", permission_rules: { allow: ["computer_act"] } })
      const { assistant, session } = await conversation()
      const requests: PermissionAuthority.Request[] = []
      const denied: string[] = []
      const stop = Bus.subscribe(PermissionAuthority.Event.Asked, async ({ properties: request }) => {
        requests.push(request)
        await PermissionAuthority.reply({ requestID: request.id, decision: "allow_once", autoReply: true }).catch(
          (error) => denied.push(error.name),
        )
        await PermissionAuthority.replyUser({
          requestID: request.id,
          decision: requests.length === 1 ? "allow_once" : "deny",
          userInput: { surface: "panel", text: requests.length === 1 ? "Approve both" : "Deny" },
        })
      })
      const partID = Identifier.ascending("part")
      const invocation = (scope: "window" | "desktop") => ({
        projectID: Instance.project.id,
        sessionID: session.id,
        messageID: assistant.id,
        toolPartID: partID,
        toolCallID: "call_same",
        providerID: "computer_act",
        toolName: "computer_act",
        providerKind: "builtin" as const,
        args: {
          session_id: target.desktopSessionId,
          snapshot_id: target.observationId,
          pendingSafetyChecks: checks,
          actions: [
            { kind: "click", scope, delivery_mode: scope === "window" ? "background" : "foreground", x: 10, y: 12 },
          ],
        },
      })
      try {
        const approved = await PermissionAuthority.authorizeAndExecute(
          invocation("window"),
          async (acknowledgedSafetyChecks) => ({
            title: "Approval",
            output: "Approved",
            metadata: { acknowledgedSafetyChecks },
          }),
        )
        expect(approved.metadata.acknowledgedSafetyChecks).toEqual(checks)
        await expect(
          PermissionAuthority.authorizeAndExecute(invocation("desktop"), async () => "unexpected"),
        ).rejects.toMatchObject({ name: "PermissionRejectedError" })
        expect(requests.map((request) => [request.mode, request.choices])).toEqual([
          ["ask", ["allow_once", "deny"]],
          ["ask", ["allow_once", "deny"]],
        ])
        expect(requests[0]!.scope.resource).toMatchObject({
          projectId: Instance.project.id,
          sessionId: session.id,
          toolRequestId: partID,
          callId: "call_same",
          desktopSessionId: target.desktopSessionId,
          observationId: target.observationId,
          pendingSafetyChecks: checks,
          actions: [{ deliveryMode: "background" }],
        })
        expect(requests[1]!.scope.resource).toMatchObject({
          callId: "call_same",
          actions: [{ deliveryMode: "foreground" }],
        })
        expect(denied).toEqual(["PermissionRejectedError", "PermissionRejectedError"])
        const history = await PermissionAuthority.history()
        expect(history.find((row) => row.event_type === "allowed_once")).toMatchObject({
          request_id: requests[0]!.id,
          decision_scope: "invocation",
          metadata: { acknowledgedSafetyChecks: checks },
        })
        expect(history.find((row) => row.event_type === "denied")).toMatchObject({ request_id: requests[1]!.id })
      } finally {
        stop()
      }
    },
  })
})
