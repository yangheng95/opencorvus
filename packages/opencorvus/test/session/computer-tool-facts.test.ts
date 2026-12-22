import { afterEach, expect, spyOn, test } from "bun:test"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Bus } from "@/bus"
import { NativeCuaComputerBackend } from "@/computer-use/backend"
import { getComputerUseService } from "@/computer-use/service"
import { Config } from "@/config/config"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { localComputer } from "@/runtime/tool-pipeline"
import { MessageStore } from "@/session/message-store"
import { SessionProcessor } from "@/session/processor"
import { resolveTestCapabilityTools } from "../fixture/capability-occurrence"
import { mockPreparedStream } from "../fixture/mock-prepared-stream"
import { checks, conversation, model, pixels, startComputerStream } from "../fixture/openai-computer"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test.each(["approve", "deny", "readback failure", "takeover before approval"])(
  "native processor batch through authority and desktop service: %s",
  async (decision) => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = await Config.get()
        const agent = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("coding", { config }))
        const { user, assistant, session } = await conversation()
        const abort = new AbortController().signal
        const processor = SessionProcessor.create({ assistantMessage: assistant, sessionID: session.id, model, abort })
        const service = getComputerUseService()
        const backend = NativeCuaComputerBackend.prototype
        using start = spyOn(backend, "startSession").mockResolvedValue({ driverVersion: "0.84.1" })
        using verify = spyOn(backend, "getSession").mockResolvedValue(undefined)
        using end = spyOn(backend, "endSession").mockResolvedValue(undefined)
        using windows = spyOn(backend, "listWindows").mockResolvedValue([])
        using desktop = spyOn(backend, "getDesktopState").mockResolvedValue({
          display_id: "primary",
          captureId: "capture-1",
          screenshotBase64: pixels.toString("base64"),
        })
        if (decision === "readback failure") desktop.mockRejectedValue(new Error("Screen capture interrupted"))
        await service.session(session.id, { action: "attach" })
        await service.session(session.id, { action: "escalate_desktop", reason: "no_window_target" })
        const { tools } = await resolveTestCapabilityTools({
          config,
          model,
          session,
          assistant,
          processor,
          agent,
          agentID: "coding",
          messages: [],
          activeLocalRefs: ["computer_act"],
        })
        expect(tools.computer_act).toMatchObject({ type: "provider", id: "openai.computer" })
        expect(localComputer(tools.computer_act)?.target).toMatchObject({ scope: "desktop", observationId: null })
        using stream = mockPreparedStream(
          async (input) =>
            startComputerStream(input.messages, [{ type: "screenshot" }], input.tools, input.prepareStep).stream,
        )
        const stop = Bus.subscribe(PermissionAuthority.Event.Asked, async ({ properties }) => {
          if (decision === "takeover before approval") {
            await service.takeover(session.id)
            service.returnControl(session.id)
          }
          await PermissionAuthority.replyUser({
            requestID: properties.id,
            decision: decision === "deny" ? "deny" : "allow_once",
            userInput: { surface: "panel", text: decision === "deny" ? "Deny" : "Approve both" },
          })
        })
        try {
          await processor.process({
            user,
            model,
            sessionID: session.id,
            config,
            agentID: "coding",
            agent,
            abort,
            tools,
            messages: [{ role: "user", content: "Observe" }],
            system: [],
          })
          const message = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
          const part = message.parts.find((p) => p.type === "tool" && p.tool === "computer_act")
          if (!part) throw new Error(JSON.stringify(assistant.error))
          if (decision !== "approve") {
            if (decision === "takeover before approval") {
              expect(part).toMatchObject({
                state: { failure: { data: { canonical_error_metadata: { code: "COMPUTER_RUN_REVOKED" } } } },
              })
            }
            expect(part).toMatchObject({
              callID: "call_01",
              metadata: { computerBinding: { itemId: "cu_01" } },
              state: {
                status: "error",
                failure: { name: decision === "deny" ? "PermissionRejectedError" : "ComputerUseError" },
              },
            })
            expect((await PermissionAuthority.history()).map((row) => row.event_type)).toContain(
              decision === "deny" ? "denied" : "execution_failed",
            )
            return
          }
          expect(part).toMatchObject({
            callID: "call_01",
            tool: "computer_act",
            metadata: {
              openai: { itemId: "cu_01" },
              computerBinding: {
                callId: "call_01",
                itemId: "cu_01",
                protocol: "openai-responses.computer.v1",
                providerToolId: "openai.computer",
              },
            },
            state: {
              status: "completed",
              input: { pendingSafetyChecks: checks },
              attachments: [{ mime: "image/png" }],
              metadata: {
                acknowledgedSafetyChecks: checks,
                computer: {
                  completedCount: 1,
                  screenshot: { captureId: "capture-1", geometry: { presentedWidth: 48, presentedHeight: 32 } },
                },
              },
            },
          })
          expect((await PermissionAuthority.history()).map((row) => row.event_type)).toContain("execution_succeeded")
        } finally {
          stop()
          await service.disposeConversation(session.id)
        }
      },
    })
  },
)
