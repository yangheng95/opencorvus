import { transferForkDraft } from "../src/services/composer-draft-records"
import { launcherComposerIntent } from "../src/services/project-composer-preferences"
import { setSettingsStore, settingsStore } from "../src/store/settings"
import { turnForkDraft } from "../src/services/session-fork"
import { formatQuotation } from "../src/services/quotation"
import { useDraftRecord } from "./fixtures/draft-record"
import { describe, expect, test } from "bun:test"
import {
  composerDraftKey,
  composerDraftStore,
  composerDraftText,
  captureComposerDraftRevision,
  clearComposerDraftRevision,
  composerSubmission,
  forgetComposerSubmission,
  migrateLauncherDrafts,
  migrateComposerDraftRevisions,
  migrateProjectComposerDrafts,
  moveComposerDraft,
  nextComposerDraftRecords,
  otherLauncherDrafts,
  parseComposerDraftRecords,
  pruneComposerDraftRecords,
  relocateProjectLauncherDrafts,
  retryDraftPersistence,
  setComposerDraft,
  setComposerDraftAttachments,
  setComposerDraftIntent,
  settleAcceptedComposerDraft,
  sameComposerDraftRevision,
  takeLauncherDraft,
  workspaceComposerDraftKey,
} from "../src/services/composer-draft"

const seedDrafts = useDraftRecord()


describe("composer draft records", () => {
  test("a project draft restores its own launch mode until its submitted revision is accepted", async () => {
    const directory = "/screening"
    const serverUrl = "https://local.test"
    const key = workspaceComposerDraftKey("", "", directory)
    const chat = { productPillar: "work", conversationTarget: "chat" } as const
    const mission = { productPillar: "code", conversationTarget: "mission" } as const
    const previous = settingsStore.projectComposerIntents.map(entry => ({ ...entry }))
    try {
      setSettingsStore("projectComposerIntents", [{ serverUrl, directory, ...mission }])
      setComposerDraft(key, "Inventory", chat)
      const identity = await composerSubmission(key, "Inventory")
      const saved = captureComposerDraftRevision(key)!.entry
      seedDrafts(parseComposerDraftRecords(JSON.stringify({ [key]: saved })))
      expect(launcherComposerIntent(serverUrl, directory)).toEqual(chat)
      expect(await composerSubmission(key, "Inventory")).toEqual(identity)
      await settleAcceptedComposerDraft(captureComposerDraftRevision(key)!)
      expect(launcherComposerIntent(serverUrl, directory)).toEqual(mission)
    } finally {
      setSettingsStore("projectComposerIntents", previous)
    }
  })

  test("a global draft keeps its launch choice across page navigation and allocation of a project", async () => {
    const global = workspaceComposerDraftKey("", "", "")
    const project = workspaceComposerDraftKey("", "", "/allocated")
    const chat = { productPillar: "work", conversationTarget: "chat" } as const
    const mission = { productPillar: "code", conversationTarget: "mission" } as const
    setComposerDraft(global, "Count bookmarks", chat)
    await retryDraftPersistence()
    expect(launcherComposerIntent("local", "", mission)).toEqual(chat)
    moveComposerDraft(global, project)
    await retryDraftPersistence()
    expect(launcherComposerIntent("local", "/allocated", mission)).toEqual(chat)
    expect(launcherComposerIntent("local", "", mission)).toEqual(mission)
  })

  test("moving instructions to a Mission leaves the files in the author's chosen Chat mode", async () => {
    const source = workspaceComposerDraftKey("", "", "/venue", "first")
    const target = workspaceComposerDraftKey("", "", "/venue", "second")
    const chat = { productPillar: "work", conversationTarget: "chat" } as const
    const mission = { productPillar: "work", conversationTarget: "mission" } as const
    const file = { url: "/attachment/screens.tsv", filename: "screens.tsv", mime: "text/plain", kind: "file" as const }
    setComposerDraftAttachments(source, [file], undefined, chat)
    await retryDraftPersistence()
    expect(captureComposerDraftRevision(source)!.entry.intent).toEqual(chat)
    setComposerDraft(source, "Count screens", chat)
    const draft = captureComposerDraftRevision(source)!
    expect(await takeLauncherDraft(draft, target, mission)).toBe(true)
    expect(captureComposerDraftRevision(source)!.entry).toMatchObject({ intent: chat, attachments: [file] })
    expect(captureComposerDraftRevision(target)!.entry).toMatchObject({ intent: mission, text: "Count screens" })
    setComposerDraftIntent(target, chat)
    await retryDraftPersistence()
    expect(captureComposerDraftRevision(target)!.entry).toMatchObject({ intent: chat, text: "Count screens" })
  })

  test("an existing project request retains authored identities and original attachments during upgrade", () => {
    const key = workspaceComposerDraftKey("", "", "/venue", "first")
    const entry = {
      text: "Count screens", draftEpoch: "original", updated: 5,
      submission: { messageID: "msg_existing", text: "Count screens" },
      attachments: [{
        url: "/attachment/screens.tsv", filename: "screens.tsv", mime: "text/plain",
        kind: "file" as const, attachmentRevision: "file_1",
      }],
    }
    expect(migrateComposerDraftRevisions({ [key]: entry }, "second")[key]).toEqual(entry)
  })

  test("editing a command transfers its full invocation, manual uploads and separate quote as one draft", async () => {
    seedDrafts({})
    const literalText = `/dispatch b "第 2 场" ${"校对".repeat(150)}`
    const owner = { sessionID: "ses_source", messageID: "msg_command" }
    const quotation = { ...owner, text: "2 箱\n\n> 复核" }
    const template = "Dispatch @a.txt"
    const file = { ...owner, type: "file" as const, filename: "a.txt", mime: "text/plain", url: "/attachment/prj_a/a.txt" }
    const draft = turnForkDraft({
      info: {
        sessionID: owner.sessionID, id: owner.messageID, role: "user", author: "user", orderKey: "1",
        agent: "work", model: { providerID: "local", modelID: "test" }, time: { created: 1 },
        extra: { project_memory_user_input: { version: 1, surface: "session.command", literalText } },
      },
      parts: [
        { ...owner, id: "template", orderKey: "1", type: "text", text: template },
        { ...owner, id: "capture", orderKey: "2", type: "text", kind: "context", text: "Original material" },
        { ...file, id: "expanded", orderKey: "3" },
        { ...file, id: "manual", orderKey: "4", presentation: "attachment-index" },
        { ...file, id: "next", orderKey: "5", presentation: "attachment-index", filename: "b.txt" },
        { ...owner, id: "quote", orderKey: "6", type: "text", text: formatQuotation(quotation) },
      ],
    }, template, "D:/show")
    await transferForkDraft(undefined, "session:edit", draft.text, draft.attachments, draft.quotation)
    const record = composerDraftStore.drafts["session:edit"]!
    expect(record.text).toBe(literalText)
    expect(record.quotation).toEqual(quotation)
    expect(record.quotationEpoch).toEqual(expect.any(String))
    expect(record.attachments?.map(item => [item.filename, item.directory])).toEqual([
      ["a.txt", "D:/show"], ["b.txt", "D:/show"],
    ])
  })

  test("one fork receipt transfers the captured command to its new session", async () => {
    seedDrafts({ source: { text: "/fork next", draftEpoch: "one", updated: 1 } })
    const revision = captureComposerDraftRevision("source")!
    expect(await transferForkDraft(revision, "session:fork", " next ")).toBe(true)
    expect(Object.keys(composerDraftStore.drafts)).toEqual(["session:fork"])
    expect(composerDraftText("session:fork")).toBe("next")
  })

  test("a fork receipt preserves independent destination input and its source", async () => {
    const records = { source: { text: "/fork next", updated: 1 }, fork: { text: "mine", updated: 2 } }
    seedDrafts(records)
    await transferForkDraft(captureComposerDraftRevision("source"), "fork", "next")
    expect(composerDraftStore.drafts).toEqual(records)
  })

  test("a later author revision keeps ownership even for identical fork text", async () => {
    const first = { text: "/fork next", draftEpoch: "one", updated: 1 }
    seedDrafts({ source: first })
    const revision = captureComposerDraftRevision("source")!
    const newer = { source: { ...first, draftEpoch: "two" } }
    seedDrafts(newer)
    await transferForkDraft(revision, "fork", "next")
    expect(composerDraftStore.drafts).toEqual(newer)
  })

  test("Windows launcher drafts use the same project key for equivalent directory spellings", () => {
    const canonical = composerDraftKey("launcher", "new", "c:/projects/alpha", "page-a")
    expect([
      workspaceComposerDraftKey("", "", "C:\\Projects\\Alpha", "page-a"),
      workspaceComposerDraftKey("", "", "c:/projects/ALPHA/", "page-a"),
      workspaceComposerDraftKey("", "", "/projects/Alpha", "page-a"),
      workspaceComposerDraftKey("", "ses_project", "C:/Projects/Alpha"),
    ]).toEqual([
      canonical,
      canonical,
      composerDraftKey("launcher", "new", "/projects/Alpha", "page-a"),
      composerDraftKey("session", "ses_project"),
    ])
  })

  test("project conversion relocates whole drafts for every page with their original author revisions", async () => {
    const key = (directory: string, page = "a") => workspaceComposerDraftKey("", "", directory, page)
    const attachment = { url: "/attachment/p/sheet.csv", filename: "sheet.csv", mime: "text/csv", kind: "file" as const, attachmentRevision: "uploaded" }
    const first = {
      text: "Allocate", draftEpoch: "first", updated: 5, attachments: [attachment],
      model: "provider/model", variant: "high", submission: { messageID: "msg_first", text: "Allocate" },
    }
    const second = { text: "Check", updated: 4, quotationEpoch: "second", quotation: { sessionID: "ses_s", messageID: "msg_m", text: "quote" } }
    const other = {
      [key("")]: { text: "global", updated: 3 },
      [key("D:/tmp-2")]: { text: "neighbor", updated: 2 },
      [workspaceComposerDraftKey("", "ses_s", "D:/tmp")]: { text: "existing", updated: 1 },
    }
    seedDrafts({ ...other, [key("D:/tmp")]: first, [key("D:/tmp", "b:2")]: second })
    await relocateProjectLauncherDrafts("d:/TMP/", "D:/named project")
    expect(composerDraftStore.drafts).toEqual({
      ...other, [key("D:/named project")]: first, [key("D:/named project", "b:2")]: second,
    })
  })

  test("a reused directory retains its earlier draft separately from the promoted page", async () => {
    const from = workspaceComposerDraftKey("", "", "/tmp/source")
    const to = workspaceComposerDraftKey("", "", "/new")
    const current = { text: "current", updated: 3 }
    const previous = { text: "earlier", updated: 1 }
    seedDrafts({ [from]: current, [to]: previous })
    await relocateProjectLauncherDrafts("/tmp/source", "/new")
    expect(composerDraftStore.drafts[to]).toEqual(current)
    expect(otherLauncherDrafts(workspaceComposerDraftKey("", "", "/new", "third")).map(draft => draft.entry))
      .toEqual([current, previous])
  })

  test("upgrading global and project drafts retains the original author, quote and retry receipt", () => {
    const entry = {
      text: "Keep the last line.",
      quotation: { sessionID: "ses_ref", messageID: "msg_ref", text: "Quoted" },
      submission: { messageID: "msg_retry", text: "request" },
      updated: 500,
    }
    const global = { text: "Before project selection", updated: 300 }
    const reply = { text: "Continue here", updated: 400 }
    expect(migrateLauncherDrafts({
      [composerDraftKey("launcher", "new")]: global,
      [composerDraftKey("launcher", "new", "C:\\Projects\\Alpha")]: entry,
      [composerDraftKey("session", "ses_ref")]: reply,
    }, "page-a")).toEqual({
      [workspaceComposerDraftKey("", "", "", "page-a")]: global,
      [workspaceComposerDraftKey("", "", "c:/projects/alpha", "page-a")]: entry,
      [workspaceComposerDraftKey("", "ses_ref", "", "page-b")]: reply,
    })
  })

  test("two pages retain their own creation receipts and transfer only the selected unchanged draft", async () => {
    const first = workspaceComposerDraftKey("", "", "/Alpha", "page-a")
    const second = workspaceComposerDraftKey("", "", "/Alpha", "page-b")
    const empty = workspaceComposerDraftKey("", "", "/Alpha", "page-c")
    const other = workspaceComposerDraftKey("", "", "/alpha", "page-a")
    setComposerDraft(first, "First instruction")
    setComposerDraft(second, "Correction")
    setComposerDraft(other, "Independent project")
    const a = await composerSubmission(first, "same creation scope")
    const b = await composerSubmission(second, "same creation scope")
    expect(new Set([a.messageID, b.messageID]).size).toBe(2)
    expect(await composerSubmission(first, a.text)).toEqual(a)
    const choices = otherLauncherDrafts(empty)
    expect(choices.map((item) => item.entry.text).sort()).toEqual(["Correction", "First instruction"])
    setComposerDraft(first, "Revised instruction")
    const stale = choices.find((item) => item.key === first)!
    expect([await takeLauncherDraft(stale, empty), composerDraftText(first)]).toEqual([false, "Revised instruction"])
    const selected = choices.find((item) => item.key === second)!
    expect(await takeLauncherDraft(selected, empty)).toBe(true)
    expect(await composerSubmission(empty, b.text)).toEqual(b)
    expect([composerDraftText(empty), composerDraftText(first), composerDraftText(other)])
      .toEqual(["Correction", "Revised instruction", "Independent project"])
    expect(otherLauncherDrafts(second).map((item) => item.entry.text).sort()).toEqual(["Correction", "Revised instruction"])
  })

  test("the project draft upgrade retains different authored sections and quotation text in order", () => {
    const first = composerDraftKey("launcher", "new", "C:\\Projects\\Alpha")
    const later = composerDraftKey("launcher", "new", "C:/Projects/ALPHA")
    const independent = composerDraftKey("launcher", "new", "/projects/Alpha")
    const conversation = composerDraftKey("session", "ses_saved")
    const independentDraft = { text: "separate project", updated: 150 }
    const sessionDraft = { text: "saved conversation reply", updated: 200 }
    expect(migrateProjectComposerDrafts({
      [later]: { text: "second launcher draft", updated: 300 },
      [independent]: independentDraft,
      [first]: {
        text: "first launcher draft",
        quotation: { text: "the original reference", sessionID: "ses_ref", messageID: "msg_ref" },
        submission: { messageID: "msg_first", text: "first exact request" },
        updated: 100,
      },
      [conversation]: sessionDraft,
    })).toEqual({
      [composerDraftKey("launcher", "new", "c:/projects/alpha")]: {
        text: "> the original reference\n\nfirst launcher draft\n\nsecond launcher draft",
        updated: 300,
      },
      [independent]: independentDraft,
      [conversation]: sessionDraft,
    })
  })

  test("the project draft upgrade keeps a single complete draft and the latest equivalent author record", () => {
    const quote = { text: "reference", sessionID: "ses_ref", messageID: "msg_ref" }
    const alpha = {
      text: "alpha question",
      quotation: quote,
      submission: { messageID: "msg_alpha", text: "alpha request" },
      updated: 100,
    }
    const beta = {
      text: "beta question",
      quotation: quote,
      submission: { messageID: "msg_beta", text: "beta request" },
      updated: 300,
    }
    expect(migrateProjectComposerDrafts({
      [composerDraftKey("launcher", "new", "C:\\Alpha")]: alpha,
      [composerDraftKey("launcher", "new", "C:/BETA/")]: { ...beta, updated: 200 },
      [composerDraftKey("launcher", "new", "C:\\Beta")]: beta,
    })).toEqual({
      [composerDraftKey("launcher", "new", "c:/alpha")]: alpha,
      [composerDraftKey("launcher", "new", "c:/beta")]: beta,
    })
  })

  test("matches independent snapshots of the same complete author revision", () => {
    seedDrafts({ source: {
      text: "author question", updated: 100,
      quotation: { text: "exact reference", sessionID: "ses_source", messageID: "msg_source" },
      submission: { messageID: "msg_request", text: "submitted question" },
    } })
    const first = captureComposerDraftRevision("source")!
    const second = captureComposerDraftRevision("source")!
    expect(sameComposerDraftRevision(first, second)).toBe(true)
  })

  test("confirmed handoff retains the target question and consumes its unchanged source command", async () => {
    seedDrafts({ source: { text: "/side author question", updated: 100 } })
    const source = captureComposerDraftRevision("source")!
    setComposerDraft("side", "author question")
    expect(await clearComposerDraftRevision(source)).toBe(true)
    expect(composerDraftStore.drafts).toEqual({
      side: { text: "author question", updated: expect.any(Number), draftEpoch: expect.any(String) },
    })
  })

  test("confirmed handoff retains both the original target question and newer source input", async () => {
    seedDrafts({ source: { text: "/side original question", updated: 100 } })
    const source = captureComposerDraftRevision("source")!
    setComposerDraft("source", "new independent input")
    setComposerDraft("side", "original question")
    await clearComposerDraftRevision(source)
    expect(composerDraftStore.drafts).toEqual({
      source: { text: "new independent input", updated: expect.any(Number), draftEpoch: expect.any(String) },
      side: { text: "original question", updated: expect.any(Number), draftEpoch: expect.any(String) },
    })
  })

  test("consumes the acknowledged revision while retaining independent input", async () => {
    seedDrafts({ current: { text: "accepted input", updated: 100 }, other: { text: "later work", updated: 200 } })
    const revision = captureComposerDraftRevision("current")!
    expect(await clearComposerDraftRevision(revision)).toBe(true)
    expect(composerDraftStore.drafts).toEqual({ other: { text: "later work", updated: 200 } })
  })

  test("a late receipt preserves the current authored revision", async () => {
    seedDrafts({ current: { text: "first input", updated: 100 } })
    const revision = captureComposerDraftRevision("current")!
    seedDrafts({ current: { text: "new input", updated: 200 } })
    await clearComposerDraftRevision(revision)
    expect(composerDraftStore.drafts.current).toEqual({ text: "new input", updated: 200 })
  })

  test("a late receipt preserves an independently changed quotation", async () => {
    const first = { text: "first quote", sessionID: "ses_a", messageID: "msg_a" }
    const next = { text: "new quote", sessionID: "ses_b", messageID: "msg_b" }
    seedDrafts({ current: { text: "input", quotation: first, updated: 100 } })
    const revision = captureComposerDraftRevision("current")!
    seedDrafts({ current: { text: "input", updated: 100, quotation: next } })
    await clearComposerDraftRevision(revision)
    expect(composerDraftStore.drafts.current).toEqual({ text: "input", quotation: next, updated: 100 })
  })

  test("confirmed cancellation retires only the matching identity and preserves author content", () => {
    const quotation = { text: "source", sessionID: "ses_a", messageID: "msg_a" }
    seedDrafts({ current: { text: "author prose", quotation, submission: { messageID: "msg_pending", text: "request identity" }, updated: 100 } })
    forgetComposerSubmission("current", "msg_pending")
    expect(composerDraftStore.drafts.current).toEqual({ text: "author prose", quotation, updated: expect.any(Number) })
  })

  test("request identity survives serialization with author prose in its original field", async () => {
    seedDrafts({ current: { text: "author prose", updated: 100 } })
    const content = JSON.stringify({ parts: [{ type: "text", text: "author prose" }], model: { providerID: "openai", modelID: "gpt-6.1-sol" } })
    const submission = await composerSubmission("current", content)
    expect(await composerSubmission("current", content)).toEqual(submission)
    expect(parseComposerDraftRecords(JSON.stringify(composerDraftStore.drafts))).toEqual({ current: { text: "author prose", updated: expect.any(Number), submission } })
  })

  test("saves draft text under the task or mission key", () => {
    const key = composerDraftKey("task", "tsk_1")
    const records = nextComposerDraftRecords({
      records: {},
      key,
      text: "continue this task",
      updated: 100,
    })

    expect(records[key]).toEqual({ text: "continue this task", updated: 100 })
  })

  test("empty text clears the scoped draft", () => {
    const key = composerDraftKey("mission", "session", "ses_1")
    const records = nextComposerDraftRecords({
      records: { [key]: { text: "mission note", updated: 100 }, other: { text: "another conversation", updated: 90 } },
      key,
      text: "",
      updated: 200,
    })

    expect(records).toEqual({ other: { text: "another conversation", updated: 90 } })
  })

  test("retains the newest scoped drafts when trimming the cache", () => {
    const records = pruneComposerDraftRecords(
      {
        older: { text: "older", updated: 10 },
        newest: { text: "newest", updated: 30 },
        middle: { text: "middle", updated: 20 },
      },
      2,
    )

    expect(Object.keys(records)).toEqual(["newest", "middle"])
  })

  test("parses only persisted draft entries with text and timestamp", () => {
    const parsed = parseComposerDraftRecords(
      JSON.stringify({
        good: { text: "draft", updated: 100 },
        emptyObject: {},
        wrongText: { text: 1, updated: 100 },
        wrongUpdated: { text: "draft", updated: "now" },
      }),
    )

    expect(parsed).toEqual({ good: { text: "draft", updated: 100 } })
  })

  test("recovers a valid persisted record after corruption and accepts its exact revision", async () => {
    const empty = parseComposerDraftRecords("{not json")
    expect(empty).toEqual({})
    const key = composerDraftKey("session", "ses_recovered")
    const entry = { text: "Recovered input", updated: 120 }
    const recovered = nextComposerDraftRecords({ records: empty, key, ...entry })
    const parsed = parseComposerDraftRecords(JSON.stringify(recovered))
    expect(parsed).toEqual({ [key]: entry })
    seedDrafts(parsed)
    const revision = captureComposerDraftRevision(key)!
    expect(revision).toEqual({ key, entry })
    expect(await clearComposerDraftRevision(revision)).toBe(true)
    expect(composerDraftText(key)).toBe("")
  })

  test("transfers the latest launcher text and quotation to its allocated project scope", () => {
    const source = workspaceComposerDraftKey("", "", "")
    const target = workspaceComposerDraftKey("", "", "D:/allocated-project")
    const quotation = { text: "source material", sessionID: "ses_source", messageID: "msg_source" }
    const other = { text: "independent task input", updated: 90 }
    seedDrafts({
        [source]: {
          text: "latest recorded input",
          quotation,
          submission: { messageID: "msg_pending", text: "latest recorded input" },
          updated: 100,
        },
        other,
    })

    moveComposerDraft(` ${source} `, ` ${target} `)

    expect(composerDraftStore.drafts).toEqual({
      [target]: { text: "latest recorded input", quotation, updated: expect.any(Number) },
      other,
    })
  })

  test("transfers allocated project input to the new session scope", () => {
    const source = workspaceComposerDraftKey("", "", "D:/allocated-project")
    const target = workspaceComposerDraftKey("", "ses_created", "")
    seedDrafts({ [source]: { text: "session input", updated: 100 } })

    moveComposerDraft(source, target)

    expect(composerDraftStore.drafts).toEqual({
      [target]: { text: "session input", updated: expect.any(Number) },
    })
  })

  test("transfers quotation-only records to the admitted scope", () => {
    const quotation = { text: "selected material", sessionID: "ses_source", messageID: "msg_source" }
    seedDrafts({ source: { text: "", quotation, updated: 100 } })

    moveComposerDraft("source", "target")

    expect(composerDraftStore.drafts).toEqual({
      target: { text: "", quotation, updated: expect.any(Number) },
    })
  })

  test("retains independently authored source and destination records", () => {
    const source = { text: "launcher input", updated: 100 }
    const target = { text: "project input", updated: 200 }
    seedDrafts({ source, target })

    moveComposerDraft("source", "target")

    expect(composerDraftStore.drafts).toEqual({ source, target })
  })
})
