import {local} from "../../src/cli/interactive/i18n"
import { expect, test } from "bun:test"
import { t } from "../../src/cli/interactive/i18n"
import path from "node:path"
import { currentTestChildEnvironment } from "../fixture/current-test-child-environment"

// Transport fault injection complements the real server/provider checker.
// These cases validate client ownership and deliberately do not claim model E2E.
for (const scenario of [
  "empty-input",
  "session-stall",
  "permission-stall",
  "stream-closed",
  "stream-closed-after-submit",
  "reply-stall",
  "tool-progress",
  "old-occurrence",
  "human-error",
  "permission-current",
  "attach-approved",
  "attach-denied",
  "attach-cancelled",
  "attach-stall",
] as const) {
  test(`run transport: ${scenario}`, async () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined
    const sessionID = "ses_check"
    const attaching = scenario.startsWith("attach-")
    const order: string[] = []
    let currentPermission: Record<string, unknown> | undefined
    if (attaching) {
      currentPermission = {
        id: "per_old", sessionID, messageID: "msg_old", toolCallID: "call_old",
        toolName: "write", summary: "Finish editing the old draft",
      }
    }
    const conversationReads: string[] = []
    const staleSnapshot = Promise.withResolvers<void>()
    const interrupted = Promise.withResolvers<void>()
    let submittedID: string | undefined
    let abortedID: string | undefined
    const emit = (type: string, properties: unknown) =>
      controller?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type, properties })}\n\n`))
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === "/session" && request.method === "POST") {
          if (scenario === "session-stall") await Bun.sleep(2500)
          return Response.json({ id: sessionID })
        }
        if (url.pathname === `/session/${sessionID}`) {
          return Response.json({ id: sessionID, kind: "assistant", directory:process.cwd(), time:{updated:1} })
        }
        if (url.pathname === `/session/${sessionID}/abort` && request.method === "POST") {
          const body = await request.json() as { expectedInputMessageID: string }
          abortedID = body.expectedInputMessageID
          interrupted.resolve()
          return Response.json(abortedID === submittedID)
        }
        if (url.pathname === `/session/${sessionID}/conversation` && request.method === "GET") {
          conversationReads.push(url.searchParams.get("directory") ?? request.headers.get("x-opencorvus-directory") ?? "")
          if (scenario === "permission-stall") await Bun.sleep(2500)
          const snapshot = Response.json({
            pendingPermissions: currentPermission ? [currentPermission] : [],
            pendingQuestions: [],
            transcript: [],
            events: [],
          })
          if (scenario === "permission-current" && submittedID && !currentPermission) staleSnapshot.resolve()
          if (attaching && scenario !== "attach-stall") {
            // Settle the observed request while its snapshot is in transit.
            order.push("snapshot")
            const identity = { sessionID, requestID: "per_old" }
            currentPermission = undefined
            if (scenario === "attach-cancelled") {
              order.push("cancelled")
              emit("permission.terminated", { ...identity, status: "cancelled" })
            } else if (scenario === "attach-denied") {
              order.push("denied")
              emit("permission.replied", { ...identity, decision: "deny" })
            } else {
              order.push("allowed")
              emit("permission.replied", { ...identity, decision: "allow_once" })
              emit("message.updated", { info: { sessionID, id: "msg_peer", role: "assistant", time: { completed: 2 } } })
              setTimeout(() => {
                order.push("settled")
                emit("message.updated", { info: { sessionID, id: "msg_old", role: "assistant", time: { completed: 3 } } })
              }, 100)
            }
          }
          return snapshot
        }
        if (url.pathname === "/event")
          return new Response(
            new ReadableStream({
              start(stream) {
                if (scenario === "stream-closed") return stream.close()
                controller = stream
                if (attaching) order.push("connected")
                emit("server.connected", {})
              },
              cancel() {
                controller = undefined
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          )
        if (url.pathname === `/session/${sessionID}/message`) {
          order.push("submitted")
          const body = (await request.json()) as { messageID: string }
          submittedID = body.messageID
          const assistant = { id: "msg_current", sessionID, role:"assistant", parentID:body.messageID, time:{created:1} }
          emit("message.updated", { info:assistant })
          if (scenario === "permission-current") {
            emit("permission.asked", { id: "per_settled", sessionID, toolName: "write", summary: "Earlier pending observation" })
            await staleSnapshot.promise
            currentPermission = { id: "per_current", projectID: "project-contract", sessionID, messageID: assistant.id,
              toolCallID: "call-current", mode: "ask", policyRevision: "captured-policy", providerKind: "builtin",
              providerID: "builtin", providerDigest: "fixture-digest", toolName: "write", effectClass: "write_local",
              scopeVersion: "2", scope: { resource: { scope_type: "filesystem", paths: ["public.txt"] } },
              fingerprint: "captured-fingerprint", projectGrantEligible: false, choices: ["allow_once", "deny"],
              timeCreated: 1, summary: "Canonical pending scope" }
            emit("permission.asked", { ...currentPermission, summary: "Superseded display observation" })
            await interrupted.promise
            return Response.json({ name: "Interrupted", data: { message: "Input interrupted" } }, { status: 409 })
          }
          if (scenario === "stream-closed-after-submit") {
            controller?.close()
            controller = undefined
            await Bun.sleep(100)
          } else {
            emit("agent.execution.lifecycle", {
              sessionID,
              inputMessageID: "msg_previous",
              status: { type: "terminal", reason: "error" },
            })
            // Session errors do not identify an input occurrence. The response
            // to the exact submitted request is the failure authority.
            emit("session.error", { sessionID, error: { name: "OldError", data: { message: "previous occurrence" } } })
            if (scenario === "old-occurrence") {
              // Subscription started after the earlier reasoning part opened.
              emit("message.part.delta", {
                sessionID, messageID: "msg_previous", partID: "part_reason", partType: "reasoning",
                field: "text", delta: "check", value: "First check",
              })
              emit("message.part.delta", {
                sessionID, messageID: "msg_current", partID: "part_text", partType: "text",
                field: "text", delta: "current reply", value: "current reply",
              })
            }
            for (let index = 0; index < (scenario === "tool-progress" ? 8 : 1); index++) {
              emit("message.part.updated", {
                part: { id: "part_tool", sessionID, messageID:assistant.id, type: "tool", tool:"bash", callID:"call_stream",
                  state: { status: "running", input:{command:"build"},time:{start:1},metadata:{output_bytes:index+1} } },
              })
              await Bun.sleep(300)
            }
            emit("message.part.updated", {
              part: { id: "part_text", sessionID, messageID:assistant.id, type: "text", text: "current reply", time: { start: 1, end: 2 } },
            })
            emit("agent.execution.lifecycle", { sessionID, inputMessageID: body.messageID, status: { type: "idle" } })
            if (scenario === "reply-stall") await Bun.sleep(2500)
          }
          return Response.json({
            info: {
              ...assistant,
              time: { ...assistant.time, completed: 3 },
              ...(scenario === "human-error"
                ? { error: { name: "APIError", data: { message: "Provider returned HTTP 401" } } }
                : {}),
            },
            parts: [{id:"part_text",sessionID,messageID:assistant.id,type:"text",text:"current reply",time:{start:1,end:2}}],
          })
        }
        return Response.json({ name: "UnexpectedRoute", data: { message: url.pathname } }, { status: 400 })
      },
    })
    const child = Bun.spawn(
      [
        process.execPath,
        path.resolve(import.meta.dir, "../../src/index.ts"),
        "run",
        scenario === "empty-input" ? "   " : "hello",
        "--attach",
        server.url.origin,
        ...(attaching ? ["--session", sessionID] : []),
        ...(scenario === "permission-current" ? ["--dir", process.cwd()] : []),
        "--agent",
        "chat",
        "--format",
        scenario === "human-error" ? "default" : "json",
      ],
      {
        env: currentTestChildEnvironment({ OPENCORVUS_RUN_STALL_TIMEOUT_MS: "1000" }),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const timer = setTimeout(() => child.kill(), 30_000)
    try {
      const [exit, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      if (scenario === "human-error") {
        expect(exit).toBe(1)
        expect(stderr).toContain("Provider returned HTTP 401")
        return
      }
      const events = stdout
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line))
      // Exercise the additive streaming protocol while retaining exact legacy terminal rows.
      if (exit === 0) {
        expect(events.at(-1)).toMatchObject({type:"result",messageID:"msg_current",result:"current reply"})
        if (scenario === "stream-closed-after-submit") {
          expect(order).toEqual(["submitted"])
        } else {
          expect(events.find(e=>e.type==="tool_start").part).toMatchObject({id:"part_tool",tool:"bash"})
        }
        if (scenario === "tool-progress") expect(events.filter(e=>e.type==="tool_update")).toHaveLength(7)
      }
      const terminal = events.filter(e=>["permission_requested","text"].includes(e.type))
      if (scenario === "empty-input") {
        expect(exit).toBe(1)
        expect(events).toMatchObject([
          { type: "error", error: { name: "Error", data: { message: local("You must provide a message, a file, or a command", "请提供消息、文件或命令") } } },
        ])
      } else if (
        scenario === "session-stall" ||
        scenario === "permission-stall" || scenario === "attach-stall" ||
        scenario === "stream-closed" ||
        scenario === "reply-stall"
      ) {
        expect(exit, stderr).toBe(1)
        const errors = events.filter((event) => event.type === "error")
        expect(errors.length).toBe(1)
        if (scenario === "session-stall") expect(errors[0].error.name).toBe("TimeoutError")
        else if (scenario === "permission-stall" || scenario === "attach-stall" || scenario === "reply-stall")
          expect(errors[0].error.name).toBe("event_stream_stalled")
        else expect(errors[0].error.data.message).toBe(t("streamClosed"))
      } else if (attaching) {
        expect(exit, JSON.stringify({ order, events, stderr })).toBe(0)
        expect(order).toEqual(scenario === "attach-approved"
          ? ["connected", "snapshot", "allowed", "settled", "submitted"]
          : ["connected", "snapshot", scenario === "attach-denied" ? "denied" : "cancelled", "submitted"])
        expect(terminal).toMatchObject([
          { type: "permission_requested", permission: { requestID: "per_old" } },
          { type: "text", part: { text: "current reply" } },
        ])
      } else if (scenario === "old-occurrence") {
        expect(exit, stderr).toBe(0)
        expect(events.filter(e=>["text_delta","text"].includes(e.type))).toMatchObject([
          { type: "text_delta", messageID: "msg_current", partType: "text", delta: "current reply" },
          { type: "text", part: { text: "current reply" } },
        ])
      } else if (scenario === "permission-current") {
        expect(exit, stderr).toBe(3)
        const identity = { sessionID, requestID: "per_current", messageID: "msg_current", toolCallID: "call-current" }
        expect(terminal.map(event => event.permission)).toEqual([
          { ...identity, toolName: "write", summary: "Canonical pending scope" },
        ])
        expect(events.at(-1)).toMatchObject({
          type: "error",
          error: { name: "InteractionRequired", data: { ...identity, interruption: { outcome: "accepted" } } },
        })
        expect(submittedID).toEqual(expect.any(String))
        expect(abortedID).toBe(submittedID)
        expect(conversationReads).toEqual([process.cwd(), process.cwd(), process.cwd()])
      } else {
        expect(exit, stderr).toBe(0)
        expect(terminal.map((event) => ({ type: event.type, text: event.part.text }))).toEqual([
          { type: "text", text: "current reply" },
        ])
      }
    } finally {
      clearTimeout(timer)
      staleSnapshot.resolve()
      interrupted.resolve()
      if (child.exitCode === null) {
        child.kill()
        await child.exited
      }
      await server.stop(true)
    }
  }, 60_000)
}
