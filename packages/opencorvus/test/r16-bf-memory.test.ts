import { afterEach, expect, spyOn, test } from "bun:test"
import { isUserTextPart } from "@opencorvus-ai/util/conversation-history"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { Config } from "@/config/config"
import { Database } from "@/storage/db"
import { Instance } from "@/project/instance"
import { ProjectTable } from "@/project/project.sql"
import { ProjectIdentityConvergence } from "@/project/identity-convergence"
import { ProjectMemory } from "@/memory/project-memory"
import { ProjectMemoryOrganizer } from "@/memory/project-memory-organizer"
import { envelopeInTransaction, writeEnvelope } from "@/memory/project/document-store"
import { insertEntry } from "@/memory/project-memory-entry"
import { inboxRows } from "@/memory/project/inbox"
import { collectWelcomeEvidence } from "@/memory/welcome/evidence"
import { resolveSuggestionScope, welcomePolicy } from "@/memory/welcome/scope"
import { getMissionSessionByDirectory } from "@/mission/session"
import { Identifier } from "@/id/id"
import { MCP } from "@/mcp"
import { Session } from "@/session"
import { SessionTable } from "@/session/session.sql"
import { materializeUserMessage, persistMaterializedUserMessage } from "@/session/prompt/parts"
import { effectiveAcpSelection } from "@/acp/agent-options"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("resource context retains its origin after persistence beside the operator input", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Resource" })
    const uri = "demo://notes"
    const resource = spyOn(MCP, "readResource").mockResolvedValue({ contents: [{ uri, text: "external evidence" }] })
    try {
      const draft = await materializeUserMessage({
        sessionID: session.id, author: "user", agent: "coding", model: { providerID: "test", modelID: "test" },
        parts: [{ type: "text", text: "Check these notes" }, {
          type: "file", url: uri, filename: "notes", mime: "text/plain",
          source: { type: "resource", clientName: "demo", uri, text: { value: "notes", start: 0, end: 5 } },
        }],
      })
      await persistMaterializedUserMessage(draft)
      const parts = (await Session.messages({ sessionID: session.id }))[0]!.parts
      expect(parts.flatMap(part => isUserTextPart(part) ? [part.text] : [])).toEqual(["Check these notes"])
      expect(parts.slice(1)).toMatchObject([
        { kind: "context", source: "system", metadata: { synthetic: true } },
        { kind: "context", source: "system", metadata: { synthetic: true }, text: "external evidence" },
      ])
    } finally { resource.mockRestore() }
  } })
})

test("one directory with two Project identities resolves each Mission and rekeys its memory", async () => {
  await using project = await memoryProject()
  const ids = ["a", "b"].map(() => "project_" + crypto.randomUUID())
  const [target, source] = ids
  const now = Date.now()
  Database.immediateTransaction(db => {
    for (const id of ids) {
      db.insert(ProjectTable).values({
        id, worktree: project.path, generation: crypto.randomUUID(), sandboxes: [], time_created: now, time_updated: now,
      }).run()
    }
    const sessionID = Identifier.ascending("session")
    db.insert(SessionTable).values({
      id: sessionID, project_id: source, slug: "work", version: "1", kind: "mission", directory: project.path, title: "Private Project title",
      metadata: { mission: { id: "work", channelKey: "mission:work", cwd: project.path, productPillar: "code", visibleExpertSquadIDs: ["base"] } },
      time_created: now, time_updated: now,
    }).run()
    const envelope = envelopeInTransaction(db, source)
    writeEnvelope(db, source, { ...envelope, markdown: "Original memory\n", revision: 3, tokenCount: 4 })
    insertEntry(db, {
      version: 1, projectID: source, sessionID, ownerKind: "conversation", ownerID: sessionID,
      ownerNameAtCapture: "Memory", surface: "test", text: "new input", timeCreated: now,
      occurrenceID: "entry", occurrenceKind: "message", attachments: [], context: [],
    })
  })
  const lookup = (projectID: string) => getMissionSessionByDirectory({ projectID, missionID: "work", directory: project.path })
  expect(await lookup(source)).toMatchObject({ projectID: source, title: "Private Project title" })
  await expect(lookup(target)).rejects.toMatchObject({ name: "NotFoundError" })
  const global = resolveSuggestionScope()
  expect(collectWelcomeEvidence(global, "en-US", await welcomePolicy(global))).toMatchObject({ hasPersonalizationSignal: false })
  await ProjectIdentityConvergence.converge({ worktree: project.path, canonicalProjectID: target })
  expect(await lookup(target)).toMatchObject({ projectID: target })
  expect(ProjectMemory.read(target)).toMatchObject({ revision: 3, content: "Original memory\n", pendingCount: 1 })
  Database.immediateTransaction(db => {
    expect(inboxRows(db, target).map(row => row.entry.projectID)).toEqual([target])
    ProjectMemory.beginOrganizerAttemptInTransaction(db, { projectID: target, leaseID: "next", expectedRevision: 3 })
    expect(ProjectMemory.commitOrganizationInTransaction(db, {
      projectID: target, leaseID: "next", baseRevision: 3, coveredOccurrenceIDs: ["entry"], markdown: "Updated",
    })).toMatchObject({ revision: 4, coveredOccurrenceIDs: ["entry"] })
  })
})

test("the current memory policy suspends capture and preserves pending work across disablement", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const session = await Session.create({ kind: "assistant", title: "Keep" })
    await Config.updateProjectPatch({ experimental: { memory: { enabled: false } } })
    const capture = () => Database.immediateTransaction(db => ProjectMemory.captureOccurrenceInTransaction(db, {
      projectID, sessionID: session.id, occurrenceKind: "interaction_reply", occurrenceID: "reply",
      surface: "test", timeCreated: Date.now(), text: "input",
    }))
    expect(capture()).toMatchObject({ classification: "disabled" })
    expect(await ProjectMemoryOrganizer.run()).toMatchObject({ status: "disabled", revision: 0 })
    await Config.updateProjectPatch({ experimental: { memory: { enabled: true } } })
    await Config.get()
    expect(capture()).toMatchObject({ classification: "user_input", occurrenceID: "reply" })
    await Config.updateProjectPatch({ experimental: { memory: { enabled: false } } })
    expect(await ProjectMemoryOrganizer.run()).toMatchObject({ status: "disabled" })
    expect(ProjectMemory.pending(projectID).map(entry => entry.occurrenceID)).toEqual(["reply"])
  } })
})

test("ACP uses the active role model and variant until an explicit selection", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id } = await Session.create({ kind: "assistant", title: "Selection" })
    await Config.updateProjectPatch({
      model: "local/base", small_model: "local/base", enabled_providers: ["local"],
      agent: { coding: { model: "local/role", variant: "deep" } },
      provider: { local: {
        npm: "@ai-sdk/openai-compatible", api: "http://127.0.0.1:1/v1",
        models: Object.fromEntries(["base", "role", "choice"].map(name => [name, {
          name, reasoning: true, variants: { deep: { reasoningEffort: "high" }, brief: { reasoningEffort: "low" } },
          limit: { context: 100000, output: 1000 },
        }])),
      } },
    })
    const state = { id, cwd: project.path, modeId: "coding" }
    expect(await effectiveAcpSelection(state)).toEqual({ model: { providerID: "local", modelID: "role" }, variant: "deep" })
    const explicit = { model: { providerID: "local", modelID: "choice" }, variant: "brief" }
    expect(await effectiveAcpSelection({ ...state, ...explicit })).toEqual(explicit)
  } })
})
