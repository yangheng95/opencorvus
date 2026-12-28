import { afterEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { ControlMessage } from "@/control/message"
import { Identifier } from "@/id/id"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { MemoryInjection } from "@/memory/injection"
import { ProjectMemory } from "@/memory/project-memory"
import { ProjectMemoryOrganizer } from "@/memory/project-memory-organizer"
import { writeEnvelope, envelopeInTransaction } from "@/memory/project/document-store"
import { DocumentEnvelope } from "@/memory/project/contracts"
import { STAGE_ONE_SYSTEM_PROMPT, SessionRolloutMemory } from "@/memory/rollout-summary"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { Session } from "@/session"
import type { Message } from "@/session/message"
import { Database } from "@/storage/db"
import { controlledMemoryReply, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function writeProjectProviderOnlyConfig(
  directory: string,
  providerID: string,
  modelID: string,
  apiURL: string,
  extra?: Record<string, unknown>,
) {
  const configDir = path.join(directory, ".opencorvus")
  await fs.mkdir(configDir, { recursive: true })
  await fs.writeFile(
    path.join(configDir, "opencorvus.jsonc"),
    JSON.stringify({
      provider: {
        [providerID]: {
          name: "Local Memory Test Provider",
          api: apiURL,
          npm: "@ai-sdk/openai-compatible",
          options: { apiKey: "test-key" },
          models: {
            [modelID]: {
              id: modelID,
              name: "Local Memory Test Model",
              limit: { context: 128_000, input: 100_000, output: 12_000 },
              cost: { input: 0, output: 0 },
              capabilities: {
                toolcall: true,
                attachment: false,
                reasoning: false,
                temperature: true,
                input: { text: true, image: false, audio: false, video: false, pdf: false },
                output: { text: true, image: false, audio: false, video: false, pdf: false },
              },
            },
          },
        },
      },
      ...(extra ?? {}),
    }),
  )
}

function makeUserMessage(
  sessionID: string,
  text: string,
  model: { providerID: string; modelID: string },
  options?: { agent?: string; createdAt?: number },
): Message.WithParts {
  const id = Identifier.ascending("message")
  const info: Message.User = {
    id,
    sessionID,
    role: "user",
    author: "user",
    agent: options?.agent ?? "chat",
    model,
    time: { created: options?.createdAt ?? Date.now() },
    extra: ProjectMemory.userInputExtra({ surface: "test.conversation-model", literalText: text }),
  }
  const part: Message.TextPart = {
    id: Identifier.ascending("part"),
    sessionID,
    messageID: id,
    type: "text",
    text,
    kind: "user_content",
    source: "user",
  }
  return { info, parts: [part] }
}

function makeAssistantMessage(
  sessionID: string,
  parentID: string,
  directory: string,
  text: string,
  model: { providerID: string; modelID: string },
  createdAt: number,
): Message.WithParts {
  const id = Identifier.ascending("message")
  const info: Message.Assistant = {
    id,
    sessionID,
    parentID,
    role: "assistant",
    author: "assistant",
    agent: "chat",
    modelID: model.modelID,
    providerID: model.providerID,
    path: { cwd: directory, root: directory },
    cost: 0,
    tokens: { total: 120, input: 80, output: 40, reasoning: 0, cache: { read: 0, write: 0 } },
    finish: "stop",
    time: { created: createdAt, completed: createdAt + 40 },
  }
  const part: Message.TextPart = {
    id: Identifier.ascending("part"),
    sessionID,
    messageID: id,
    type: "text",
    text,
  }
  return { info, parts: [part] }
}

describe("Memory Organizer unified conversation model resolution and quiet unavailable contract", () => {
  test("organizes Project MEMORY.MD and extracts session rollouts from explicit per-message conversation model without top-level config.model", async () => {
    await using project = await memoryProject("explicit-message-model")
    const provider = startControlledStreamingProvider({
      autoRelease: true,
      memoryReply: () => {
        const latest = provider.requests.at(-1)?.body as { messages?: Array<{ role?: string; content?: unknown }> } | undefined
        const messages = latest?.messages ?? []
        if (
          messages.some(
            (message) =>
              message.role === "system" &&
              typeof message.content === "string" &&
              message.content.startsWith(STAGE_ONE_SYSTEM_PROMPT),
          )
        ) {
          return JSON.stringify({
            noop: false,
            slug: "explicit-model-handoff",
            title: "Explicit model handoff",
            outcome: "completed",
            handoffSummary: "Verified deployment uses the east vault.",
            rolloutSummary: "## Verified Changes & Evidence\n- East vault selected.",
            keywords: ["vault", "deployment"],
            pointers: ["deploy/east.json"],
            globalPreferenceSignals: [],
          })
        }
        return controlledMemoryReply(messages)
      },
    })
    try {
      const model = { providerID: "explicit-conv", modelID: "session-prompt-owner-model" }
      await writeProjectProviderOnlyConfig(project.path, model.providerID, model.modelID, provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const projectID = Instance.project.id
          const session = await Session.create({ kind: "assistant", title: "CLI explicit model session" })
          const now = Date.now() - 2_000
          const user = makeUserMessage(session.id, "Deploy artifacts to the east vault.", model, { createdAt: now })
          await Session.persistMessage(user)
          await Session.persistMessage(
            makeAssistantMessage(session.id, user.info.id, Instance.directory, "Confirmed east vault.", model, now + 50),
          )

          const organized = await ProjectMemoryOrganizer.run({ projectID })
          expect(organized).toMatchObject({ status: "idle", revision: 1, coveredOccurrenceIDs: [user.info.id] })
          expect(ProjectMemory.read(projectID)).toMatchObject({ status: "idle", revision: 1, pendingCount: 0 })

          const extracted = await SessionRolloutMemory.extractEligibleForProject({ projectID, minIdleMs: 0 })
          expect(extracted).toMatchObject({ claimed: 1, ready: 1, failed: 0 })
        },
      })
    } finally {
      await provider.server.stop(true)
    }
  }, 40_000)

  test("organizes Project MEMORY.MD using role-configured agent.<role>.model and persists control.message session overlay", async () => {
    await using project = await memoryProject("role-configured-model")
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      const model = { providerID: "role-conv", modelID: "session-prompt-owner-model" }
      await writeProjectProviderOnlyConfig(project.path, model.providerID, model.modelID, provider.apiURL, {
        agent: {
          chat: { model: `${model.providerID}/${model.modelID}` },
          control: { model: `${model.providerID}/${model.modelID}` },
        },
      })
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const projectID = Instance.project.id
          const chatSession = await Session.create({ kind: "assistant", title: "Role configured chat" })
          const chatInput = makeUserMessage(
            chatSession.id,
            "Keep production releases pinned to node 22.",
            { providerID: "stale-provider", modelID: "gone-model" },
            { agent: "chat" },
          )
          await Session.persistMessage(chatInput)

          const organized = await ProjectMemoryOrganizer.run({ projectID })
          expect(organized).toMatchObject({ status: "idle", revision: 1, coveredOccurrenceIDs: [chatInput.info.id] })

          const admitted = await ControlMessage.admit({
            surface: "panel",
            text: "Use weekly audit cadence for release notes.",
          })
          const persistedControl = await Session.get(admitted.control.info.id)
          expect(persistedControl.metadata?.configOverlay).toEqual({
            model: `${model.providerID}/${model.modelID}`,
          })
          const organizedControl = await ProjectMemoryOrganizer.run({ projectID })
          expect(organizedControl).toMatchObject({ status: "idle", revision: 2, coveredOccurrenceIDs: [admitted.inputID] })
        },
      })
    } finally {
      await provider.server.stop(true)
    }
  }, 40_000)

  test("organizes pending inputs from an older detached Session using a newer active Session model in the same Project", async () => {
    await using project = await memoryProject("detached-head-recovery")
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      const model = { providerID: "active-conv", modelID: "session-prompt-owner-model" }
      await writeProjectProviderOnlyConfig(project.path, model.providerID, model.modelID, provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const projectID = Instance.project.id
          const detachedSession = await Session.create({ kind: "assistant", title: "Old detached session" })
          const oldInput = makeUserMessage(
            detachedSession.id,
            "Archive audit manifests in the west vault.",
            { providerID: "removed-provider", modelID: "deleted-model" },
            { createdAt: Date.now() - 5_000 },
          )
          await Session.persistMessage(oldInput)

          const activeSession = await Session.create({
            kind: "assistant",
            title: "Current active conversation",
            metadata: { configOverlay: { model: `${model.providerID}/${model.modelID}` } },
          })
          expect(activeSession.metadata?.configOverlay).toEqual({ model: `${model.providerID}/${model.modelID}` })

          const organized = await ProjectMemoryOrganizer.run({ projectID })
          expect(organized).toMatchObject({ status: "idle", revision: 1, coveredOccurrenceIDs: [oldInput.info.id] })
          expect(ProjectMemory.read(projectID)).toMatchObject({
            status: "idle",
            revision: 1,
            pendingCount: 0,
            droppedPendingCount: 0,
          })
        },
      })
    } finally {
      await provider.server.stop(true)
    }
  }, 40_000)

  test("GlobalUserMemory resolves a globally runnable conversation session model when global top-level model is unset, while isolating project-private providers", async () => {
    await using project = await memoryProject("global-session-model")
    const provider = startControlledStreamingProvider({
      autoRelease: true,
      memoryReply: () =>
        JSON.stringify({
          baseRevision: 0,
          disposition: "organized",
          markdown: "## User Preferences\n- Reply concisely in Chinese.",
        }),
    })
    try {
      const globalModel = { providerID: "global-conv", modelID: "session-prompt-owner-model" }
      const globalProviderConfig = Config.Info.parse({
        provider: {
          [globalModel.providerID]: {
            name: "Global Test Provider",
            api: provider.apiURL,
            npm: "@ai-sdk/openai-compatible",
            options: { apiKey: "test-key" },
            models: {
              [globalModel.modelID]: {
                id: globalModel.modelID,
                name: "Global Test Model",
                limit: { context: 128_000, input: 100_000, output: 12_000 },
                cost: { input: 0, output: 0 },
                capabilities: {
                  toolcall: true,
                  attachment: false,
                  reasoning: false,
                  temperature: true,
                  input: { text: true, image: false, audio: false, video: false, pdf: false },
                  output: { text: true, image: false, audio: false, video: false, pdf: false },
                },
              },
            },
          },
        },
      })
      using _globalCfg = spyOn(Config, "getGlobal").mockResolvedValue(globalProviderConfig)

      await Instance.provide({
        directory: project.path,
        fn: async () => {
          // 1. A session using a project-private provider (not present in Config.getGlobal) cannot leak into global scope.
          const privateSession = await Session.create({
            kind: "assistant",
            title: "Project-private provider session",
            metadata: { configOverlay: { model: "project-private/model-x" } },
          })
          GlobalUserMemory.addNote({
            content: "Reply concisely in Chinese.",
            sourceProjectID: Instance.project.id,
            sourceSessionID: privateSession.id,
          })
          const isolated = await GlobalUserMemory.organize({ sessionID: privateSession.id })
          expect(isolated).toEqual({ status: "unavailable", revision: 0 })

          // 2. Once a conversation session uses a globally runnable model, global USER_MEMORY.MD organizes cleanly.
          const globalSession = await Session.create({
            kind: "assistant",
            title: "Globally runnable conversation",
            metadata: { configOverlay: { model: `${globalModel.providerID}/${globalModel.modelID}` } },
          })
          const settled = await GlobalUserMemory.organize({ sessionID: globalSession.id })
          expect(settled).toEqual({ status: "idle", revision: 1 })
          expect(GlobalUserMemory.read().content).toContain("Reply concisely in Chinese.")
        },
      })
    } finally {
      await provider.server.stop(true)
    }
  }, 40_000)

  test("omits legacy persisted unavailable notices from Project reads and prompt injection while keeping actionable capacity_reached notices", async () => {
    await using project = await memoryProject("quiet-unavailable-notice")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const session = await Session.create({ kind: "assistant", title: "Notice visibility check" })

        Database.immediateTransaction((db) => {
          const base = envelopeInTransaction(db, projectID)
          writeEnvelope(
            db,
            projectID,
            DocumentEnvelope.parse({
              ...base,
              status: "unavailable",
              notice: {
                status: "unavailable",
                message: "No `model` configured (session overlay or opencorvus.jsonc).",
                generation: "legacy-unavailable-gen",
                acknowledged: false,
              },
            }),
          )
        })

        expect(ProjectMemory.read(projectID)).toMatchObject({
          status: "unavailable",
          notice: undefined,
        })
        const httpRes = await Server.App().request("/experimental/project-memory", {
          headers: { "x-opencorvus-directory": project.path },
        })
        expect(httpRes.status).toBe(200)
        expect(await httpRes.json()).toMatchObject({
          status: "unavailable",
        })
        const promptWhenUnavailable = await MemoryInjection.systemPromptSection({
          projectID,
          sessionID: session.id,
          memoryToolAvailable: false,
          workspaceRoot: project.path,
          config: Config.Info.parse({}),
        })
        expect(promptWhenUnavailable).toBeNull()

        // Actionable capacity_reached notice stays visible on read and prompt injection.
        Database.immediateTransaction((db) => {
          ProjectMemory.setStatusInTransaction(db, {
            projectID,
            status: "capacity_reached",
            generation: "capacity-gen-1",
            message: "Proposed project memory exceeds the 10000 token limit.",
          })
        })
        expect(ProjectMemory.read(projectID)).toMatchObject({
          status: "capacity_reached",
          notice: {
            status: "capacity_reached",
            generation: "capacity-gen-1",
            acknowledged: false,
          },
        })
        const promptWhenFull = await MemoryInjection.systemPromptSection({
          projectID,
          sessionID: session.id,
          memoryToolAvailable: false,
          workspaceRoot: project.path,
          config: Config.Info.parse({}),
        })
        expect(promptWhenFull).toContain("Proposed project memory exceeds the 10000 token limit.")
      },
    })
  }, 20_000)
})
