import { registerFixtureModel } from "./fixture/controlled-streaming-provider"
import { afterEach, expect, spyOn, test } from "bun:test"
import { rejectLocalStream } from "./fixture/rejected-local-stream"
import { Orchestrator, orchestratorUserText } from "@/orchestrator/agent"
import { renderUserRequestSection } from "@/intent/request-prompt"
import { AttachmentStore } from "@/storage/attachment-store"
import { Bus } from "@/bus"
import {
  TestHooks as TaskControlTestHooks,
  taskRootIngressDebugProjection,
  waitForIngressDeliveryHooksForTest,
} from "@/engine/task-root-ingress-delivery"
import { requireTask } from "@/engine/store"
import { EngineGit } from "@/engine/git"
import { readdir } from "node:fs/promises"
import { EngineGitProcess } from "@/engine/git-process"
import { composeRuntimeProfile, registerRuntimeProfile, unregisterRuntimeProfile } from "@/runtime/extension-host"
import { InstanceBootstrap } from "@/project/bootstrap"
import { Project } from "@/project/project"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import type { Provider as ProviderType } from "@/provider/provider"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { SessionProcessor } from "@/session/processor"
import { withPreparedProcessorStep } from "./fixture/prepared-stream"
import { SessionRuntimeContractStore } from "@/session/runtime-contract"
import { SessionPrompt } from "@/session/prompt"
import { EngineService } from "@/task-api"
import { Identifier } from "@/id/id"
import { Database } from "@/storage/db"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

const model = { providerID: "test", modelID: "orchestrator-initial-render" }

const expectedRoutineToolIDs = [
  "apply_patch",
  "artifact_read",
  "artifact_search",
  "artifact_select",
  "artifact_snapshot",
  "bash",
  "browser_act",
  "browser_eval",
  "browser_observe",
  "browser_preview",
  "browser_preview_capture",
  "browser_session",
  "cancel_subagent",
  "capability_search",
  "create_continuous_goal",
  "dispatch_agents",
  "edit",
  "external_code_search",
  "get_continuous_goal",
  "glob",
  "manage_task",
  "memory",
  "publish_interactive_artifact",
  "question",
  "read",
  "read_agent_message",
  "read_context",
  "read_task_message",
  "respond_agent_coordination",
  "scheduler_message",
  "search_code",
  "skill",
  "todo",
  "update_continuous_goal",
  "wait",
  "webfetch",
  "websearch",
  "write",
]

function providerModel(): ProviderType.Model {
  return {
    id: model.modelID,
    providerID: model.providerID,
    name: "Orchestrator initial render test",
    limit: { context: 1_000_000, input: 900_000, output: 4_096 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: false,
      temperature: true,
      interleaved: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    api: { id: model.modelID, url: "https://orchestrator-render.test.invalid", npm: "@ai-sdk/anthropic" },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-08-15",
  } as ProviderType.Model
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function assertInitialTaskRender(streamCase: "normal" | "helper-and-primary") {
  const originalRequest = "Create one renderable Orchestrator conversation"
  using _durableDrain = streamCase === "normal" ? Bus.TestHooks.suppressAutomaticDurableDrain() : undefined
  await using project = await memoryDirectory()
  await registerFixtureModel(project.path, model)
  // Exercise ingress independently of repository creation and Git preparation.
  using repository = spyOn(Project, "isGitRepo").mockImplementation(directory => directory === project.path)
  using sources = spyOn(EngineGitProcess, "sourceSnapshotPaths").mockImplementation(async directory =>
    (await readdir(directory, { withFileTypes: true })).filter(file => file.isFile()).map(file => file.name))
  const previous = process.env.OPENCORVUS_RUNTIME_PROFILE
  const profile = registerRuntimeProfile(composeRuntimeProfile({
    id: "initial-task-ingress", base: "studio-full", features: { fileWatcher: false, vcs: false },
  }))
  using restoreProfile = { [Symbol.dispose]() {
    if (previous === undefined) delete process.env.OPENCORVUS_RUNTIME_PROFILE
    else process.env.OPENCORVUS_RUNTIME_PROFILE = previous
    unregisterRuntimeProfile(profile.id)
  } }
  process.env.OPENCORVUS_RUNTIME_PROFILE = profile.id
  await Instance.provide({
    directory: project.path,
    init: InstanceBootstrap,
    fn: async () => {
      const attachment = await AttachmentStore.write(Instance.project.id, Buffer.from("Actual creator input 🙂\n", "utf8"),
        "text/plain", "creator-input.txt")
      using _runner = TaskControlTestHooks.replaceTaskIngressRunner({
        runner: async (input) =>
          await Orchestrator.processTask(
            input.taskID,
            input.event,
            input.signal,
            input.wakeID,
            input.activationID,
            input.predecessorID,
          ).then((finalMessageID) => ({ finalMessageID })),
      })
      const providerSpy = spyOn(Provider, "getModel").mockResolvedValue(providerModel())
      const gitPrepareSpy = spyOn(EngineGit, "prepare").mockImplementation(async (task) => ({ task }))
      let observed:
        | {
            sessionID: string
            userMessages: Message.WithParts[]
            runtimeTaskID: string | undefined
          }
        | undefined
      const assistantMessageIDs: string[] = []
      const retainAssistantOnToolContinuation: boolean[] = []
      const providerToolRequests: Array<{ toolIDs: string[]; toolChoice: "auto" | "required" | "none" | object }> = []
      const promptSystemAudits: Array<{ countMatch: boolean; runtimeLabels: string[] }> = []
      const stableRequestContexts: boolean[] = []
      const runtimeAttachmentInventories: boolean[] = []
      const atomicCreatorCuts: Array<{ creatorID: string; controlIDs: string[] }> = []
      let providerSteps = 0
      const unsubscribeCreated = Bus.subscribe(Message.Event.Created, async (event) => {
        const info = event.properties.info
        if (info.role !== "user" || info.agent !== "orchestrator" || info.author !== "user") return
        const creatorExtra = info.extra as { orchestrator_control_ingress?: unknown } | undefined
        if (creatorExtra?.orchestrator_control_ingress) return
        const visible = await Session.messages({ sessionID: info.sessionID })
        atomicCreatorCuts.push({
          creatorID: info.id,
          controlIDs: visible
            .filter(
              (item) =>
                item.info.role === "user" &&
                Boolean(
                  (item.info.extra as { orchestrator_control_ingress?: unknown } | undefined)
                    ?.orchestrator_control_ingress,
                ),
            )
            .map((item) => item.info.id),
        })
      })
      const processorSpy = spyOn(SessionProcessor as {
        create(input: Parameters<typeof SessionProcessor.create>[0]): Pick<SessionProcessor.Info, "message" | "process" | "partFromToolCall">
      }, "create").mockImplementation((input) => {
        const assistant = input.assistantMessage
        assistantMessageIDs.push(assistant.id)
        retainAssistantOnToolContinuation.push(input.retainAssistantOnToolContinuation === true)
        return {
          message: assistant,
          partFromToolCall() {
            return undefined
          },
          process: withPreparedProcessorStep(async (processInput) => {
            providerSteps += 1
            const taskID = SessionRuntimeContractStore.get(assistant.sessionID)?.identity.taskID
            if (!taskID) throw new Error("Actual Orchestrator runtime Task identity required")
            const requestContext = renderUserRequestSection({ heading: "## Task Request Provenance", request: originalRequest })
            const labeledSystem = processInput.system
            stableRequestContexts.push(
              labeledSystem.some(
                (part, index) =>
                  processInput.systemLabels?.[index] === "runtime:orchestrator-wake-and-capabilities" &&
                  part.includes(requestContext),
              ),
            )
            runtimeAttachmentInventories.push(
              labeledSystem.some(
                (part, index) =>
                  processInput.systemLabels?.[index] === "runtime:orchestrator-attachment-inventory" &&
                  part.includes(attachment.url) &&
                  part.includes("creator-input.txt"),
              ),
            )
            if (providerSteps === 1 && streamCase === "helper-and-primary") {
              for (const agentID of ["memory", "orchestrator"])
                expect(await rejectLocalStream({
                  sessionID: assistant.sessionID,
                  agentID,
                  requestID: agentID + "-occurrence",
                  model: providerModel(),
                })).toMatchObject({
                  streamRequest: { requestID: agentID + "-occurrence", agentID, apiModelID: "local-wire-model" },
                  error: { name: "APIError", data: { message: agentID + " local rejection" } },
                })
            }
            providerToolRequests.push({
              toolIDs: Object.keys(processInput.tools).sort(),
              toolChoice: processInput.toolChoice ?? "auto",
            })
            promptSystemAudits.push({
              countMatch: labeledSystem.length === processInput.systemLabels?.length,
              runtimeLabels: (processInput.systemLabels ?? []).filter((label) => label.startsWith("runtime:")),
            })
            const messages = await Session.messages({ sessionID: assistant.sessionID })
            observed = {
              sessionID: assistant.sessionID,
              userMessages: messages.filter((item) => item.info.role === "user"),
              runtimeTaskID: SessionRuntimeContractStore.get(assistant.sessionID)?.identity.taskID,
            }
            await Session.updatePart({
              id: Identifier.ascending("part"),
              sessionID: assistant.sessionID,
              messageID: assistant.id,
              type: "text",
              text: "The Task is visible and the delivery evidence is available.",
            })
            await Session.updatePart({
              id: Identifier.ascending("part"),
              sessionID: assistant.sessionID,
              messageID: assistant.id,
              type: "step-finish",
              reason: "stop",
              cost: 0,
              tokens: { total: 1, input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            })
            assistant.finish = "stop"
            assistant.time.completed = Date.now()
            await Session.updateMessage(assistant)
            return "stop"
          }),
        }
      })

      try {
        const taskID = await EngineService.createTask(
          {
            requestID: `initial-render-${Identifier.ascending("artifact")}`,
            title: "Renderable initial Task",
            request: originalRequest,
            attachments: [{ url: attachment.url, mime: attachment.mime, filename: attachment.filename }],
            productPillar: "work",
            model: `${model.providerID}/${model.modelID}`,
            promptProfile: "base",
          },
          { actor: "user" },
        )
        await waitForIngressDeliveryHooksForTest()
        await Database.awaitEffectIdle(30_000)
        await Bus.resumeDurablePublications()
        await Bus.TestHooks.disposeOwnedState()

        const task = requireTask(taskID)
        const child = (await Session.children(task.session_id!)).find((session) => session.kind === "orchestrator")
        expect(child).toBeDefined()
        const messages = await Session.messages({ sessionID: child!.id })
        const ingressDebug = taskRootIngressDebugProjection(taskID)
        expect({
          taskActivity: task.activity_status,
          providerSteps,
          assistantMessageIDs,
          retainAssistantOnToolContinuation,
          providerToolRequests,
          promptSystemAudits,
          ingressDebug: ingressDebug.map((entry) => ({
            activationCount: entry.activationIDs.length,
            semanticAttemptCount: entry.semanticAttemptIDs.length,
            state: entry.projection.state,
          })),
          observed: {
            sessionID: observed?.sessionID,
            runtimeTaskID: observed?.runtimeTaskID,
            userRoles: observed?.userMessages.map((item) => item.info.author),
          },
          persisted: messages.map((item) => ({
            id: item.info.id,
            parentID: item.info.role === "assistant" ? item.info.parentID : undefined,
            role: item.info.role,
            author: item.info.author,
            parts: item.parts.length,
          })),
        }).toEqual({
          taskActivity: "inactive",
          providerSteps: 1,
          assistantMessageIDs: [expect.any(String)],
          retainAssistantOnToolContinuation: [true],
          providerToolRequests: [
            { toolIDs: expectedRoutineToolIDs, toolChoice: "auto" },
          ],
          promptSystemAudits: [
            {
              countMatch: true,
              runtimeLabels: [
                "runtime:orchestrator-instructions",
                "runtime:orchestrator-wake-and-capabilities",
                "runtime:orchestrator-live-task-baseline",
                "runtime:orchestrator-live-task-delta",
                "runtime:orchestrator-current-ingress",
                "runtime:orchestrator-attachment-inventory",
                "runtime:orchestrator-current-task-execution",
              ],
            },
          ],
          ingressDebug: [{ activationCount: 1, semanticAttemptCount: 1, state: "resolved" }],
          observed: {
            sessionID: child!.id,
            runtimeTaskID: taskID,
            userRoles: ["user", "orchestrator"],
          },
          persisted: [
            expect.objectContaining({ role: "user", author: "user", parts: 1 }),
            expect.objectContaining({ role: "user", author: "orchestrator", parts: 1 }),
            expect.objectContaining({ role: "assistant", author: "orchestrator", parts: 2 }),
          ],
        })
        const [creator, control, assistant] = messages
        expect({ author: creator!.info.author, role: creator!.info.role,
          text: creator!.parts.filter((part) => part.type === "text").map((part) => part.text) }).toEqual({
          author: "user", role: "user", text: [originalRequest],
        })
        expect(assistant?.parts.flatMap((part) => part.type === "text" ? [part.text] : []))
          .toEqual(["The Task is visible and the delivery evidence is available."])
        expect(stableRequestContexts).toEqual([true])
        expect(runtimeAttachmentInventories).toEqual([true])
        expect(task.attachments).toEqual([{ sha: attachment.sha, url: attachment.url, mime: attachment.mime,
          size: attachment.size, filename: attachment.filename, intent: "task_input", source: "user-upload" }])
        expect({
          atomicCreatorCuts,
          creatorBeforeControl: creator!.info.time.created < control!.info.time.created,
          assistantParentID: assistant!.info.role === "assistant" ? assistant!.info.parentID : undefined,
          controlID: control!.info.id,
        }).toEqual({
          atomicCreatorCuts: [{ creatorID: creator!.info.id, controlIDs: [control!.info.id] }],
          creatorBeforeControl: true,
          assistantParentID: control!.info.id,
          controlID: control!.info.id,
        })
        await SessionPrompt.waitForFinish(child!.id, project.path)
      } finally {
        unsubscribeCreated()
        await Database.awaitEffectIdle(30_000)
        gitPrepareSpy.mockRestore()
        processorSpy.mockRestore()
        providerSpy.mockRestore()
      }
    },
  })
  await waitForIngressDeliveryHooksForTest()
  await Instance.disposeAll()
  await Database.awaitEffectIdle(30_000)
}

test.each(["normal", "helper-and-primary"] as const)(
  "a fresh typed Task ingress installs runtime authority before creator and control Messages (%s)",
  assertInitialTaskRender,
  60_000,
)

test.each([
  ["empty", ""],
  ["Unicode", "请保留🙂与é\n第二行"],
  ["whitespace", " \t\r\n  "],
])("creator body preserves exact %s Task request", (_label, request) => {
  expect(orchestratorUserText({ request })).toBe(request)
})
