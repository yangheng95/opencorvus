import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Hono } from "hono"
import path from "node:path"
import { mkdir, writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { Config } from "../../src/config/config"
import { Command } from "../../src/command"
import { Filesystem } from "../../src/util/filesystem"
import { Identifier } from "../../src/id/id"
import { Plugin } from "../../src/plugin"
import { Instance } from "../../src/project/instance"
import { serverErrorResponse } from "../../src/server/error-handler"
import { SessionRoutes } from "../../src/server/routes/session"
import { Session } from "../../src/session"
import { Message } from "../../src/session/message"
import { SessionPrompt } from "../../src/session/prompt"
import { Database } from "../../src/storage/db"
import { materializeUserMessage, persistMaterializedUserMessage } from "../../src/session/prompt/parts"
import { MessageStore } from "../../src/session/message-store"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { copyFixtureGit } from "../fixture/fixture"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

const model = { providerID: "local-command", modelID: "session-prompt-owner-model" }

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function withCommandProject(
  run: (provider: ReturnType<typeof startControlledStreamingProvider>) => Promise<void>,
  name = "project",
) {
  await using root = await memoryDirectory()
  const directory = path.join(root.path, name)
  await mkdir(directory)
  await copyFixtureGit(directory, "committed")
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await configurePermissionProject(directory, model, provider.apiURL)
    await Instance.provide({ directory, fn: () => run(provider) })
  } finally {
    await provider.server.stop(true)
  }
}

function request(sessionID: string, action: "command" | "init", body: Record<string, unknown>) {
  const app = new Hono().route("/session", SessionRoutes())
  app.onError(serverErrorResponse)
  return () => app.request(`/session/${sessionID}/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

describe("public Session command identity", () => {
  test("named commands read the selected external template afresh and preserve project precedence", async () => {
    await withCommandProject(async provider => {
      const root = path.join(Instance.worktree, ".claude", "commands")
      const daily = path.join(root, "reports", "daily.md")
      await mkdir(path.dirname(daily), { recursive: true })
      await writeFile(daily, "Draft $1.")
      await writeFile(path.join(root, "local.md"), "External draft.")
      await writeFile(path.join(root, "archive.md"), "Archive the report.")
      await Config.updateProjectPatch({ command: { local: { template: "Project draft.", agent: "chat" } } })
      expect(await Command.list()).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "reports/daily", template: "Draft $1." }),
        expect.objectContaining({ name: "archive", template: "Archive the report." }),
        expect.objectContaining({ name: "local", template: "Project draft." }),
      ]))
      using reads = spyOn(Filesystem, "readText")
      expect(await Command.get("local")).toMatchObject({ template: "Project draft." })
      expect(await Command.get("reports/daily")).toMatchObject({ template: "Draft $1." })
      await writeFile(daily, "Publish $1.")
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Daily report" })
      const messageID = Identifier.ascending("message")
      const response = await request(sessionID, "command", {
        messageID, command: "reports/daily", arguments: "today", agent: "chat", model: `${model.providerID}/${model.modelID}`,
      })()
      expect(response.status).toBe(200)
      const stored = await MessageStore.get({ sessionID, messageID })
      expect(stored.parts).toMatchObject([{ type: "text", text: "Publish today." }])
      const wire = provider.promptRequests()[0]!.body as { messages: { role: string; content: unknown }[] }
      expect(wire.messages.findLast(row => row.role === "user")?.content).toBe("Publish today.")
      const opened = reads.mock.calls.map(([file]) => file).filter(file => file.startsWith(root + path.sep))
      expect(opened).toEqual([daily, daily])
    })
  }, 90_000)

  test("a static command keeps literal zero amounts and variable names before the supplied text", async () => {
    await withCommandProject(async provider => {
      const template = "Compare $0.00 with $ARGUMENTS_TOTAL and $ARGUMENTS2."
      const args = 'Check  "February estimate"'
      await Config.updateProjectPatch({ command: { estimate: { template, agent: "chat" } } })
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Estimate" })
      const messageID = Identifier.ascending("message")
      const response = await request(sessionID, "command", {
        messageID, command: "estimate", arguments: args, model: `${model.providerID}/${model.modelID}`,
      })()
      expect(response.status).toBe(200)
      const stored = await MessageStore.get({ sessionID, messageID })
      const text = template + "\n\n" + args
      expect(stored.parts).toMatchObject([{ type: "text", text }])
      const wire = provider.promptRequests()[0]!.body as { messages: { role: string; content: unknown }[] }
      expect(wire.messages.findLast(row => row.role === "user")?.content).toBe(text)
    })
  }, 90_000)

  test("command file arguments identify missing components before a corrected submission", async () => {
    await withCommandProject(async provider => {
      const folder = path.join(Instance.directory, "reports")
      await mkdir(folder)
      await writeFile(path.join(folder, "report-.txt"), "Unselected report.")
      await writeFile(path.join(folder, "report-first draft.txt"), "Selected report.")
      await Config.updateProjectPatch({
        command: {
          reviewfile: { template: "Read @reports/report-$1.txt and @./reports/report-$1.txt with note <$2>.", agent: "chat" },
          pickfile: { template: "Read @reports/$1", agent: "chat" },
          rawfile: { template: "Read @reports/$ARGUMENTS", agent: "chat" },
        },
      })
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Select a report" })
      const messageID = Identifier.ascending("message")
      const submit = (command: string, args: string) => request(sessionID, "command", {
        messageID, command, arguments: args, model: `${model.providerID}/${model.modelID}`,
      })()
      for (const [command, args, missing] of [
        ["reviewfile", "", "$1"], ["pickfile", '""', "$1"], ["rawfile", "", "$ARGUMENTS"],
      ] as const) {
        const response = await submit(command, args)
        expect(response.status).toBe(400)
        expect(await response.json()).toMatchObject({
          name: "CommandArgumentsError", data: { command, reason: "missing_required", missing: [missing] },
        })
      }
      const corrected = await submit("reviewfile", '"first draft"')
      expect(corrected.status).toBe(200)
      const stored = await MessageStore.get({ sessionID, messageID })
      expect(stored.parts.find(part => part.type === "file")).toMatchObject({ filename: "reports/report-first draft.txt" })
      const wire = provider.promptRequests()[0]!.body as { messages: { role: string; content: unknown }[] }
      expect(wire.messages.findLast(row => row.role === "user")?.content).toMatchObject([
        { text: "Read @reports/report-first draft.txt and @./reports/report-first draft.txt with note <>." },
        { text: expect.stringContaining("report-first draft.txt") },
        { text: expect.stringContaining("Selected report.") },
      ])
    })
  }, 90_000)

  test.each(["~/", "~\\"])("command files and instruction imports use the same runtime home (%s)", async prefix => {
    await withCommandProject(async provider => {
      const previous = process.env.OPENCORVUS_TEST_HOME
      const home = path.join(Instance.directory, "personal")
      const filename = prefix + "invoice.txt"
      try {
        process.env.OPENCORVUS_TEST_HOME = home
        for (const [folder, label] of [["personal", "Personal"], ["~", "Workspace"]] as const) {
          const root = path.join(Instance.directory, folder)
          await mkdir(root)
          await writeFile(path.join(root, "invoice.txt"), `${label} invoice.`)
          await writeFile(path.join(root, "units.md"), `${label} units.`)
          await writeFile(path.join(root, "rules.md"), `${label} rules. @${prefix}units.md`)
        }
        await Config.updateProjectPatch({
          instructions: [prefix + "rules.md"],
          command: { report: { template: `Read @${filename}`, agent: "chat" } },
        })
        const session = await Session.create({ kind: "assistant", title: "Home path" })
        const messageID = Identifier.ascending("message")
        const response = await request(session.id, "command", {
          messageID, command: "report", arguments: "", model: `${model.providerID}/${model.modelID}`,
        })()
        expect(response.status).toBe(200)
        const saved = await MessageStore.get({ sessionID: session.id, messageID })
        expect(saved.parts.find(part => part.type === "file")).toMatchObject({
          filename, url: pathToFileURL(path.join(home, "invoice.txt")).href,
        })
        const wire = provider.promptRequests()[0]!.body as { messages: { role: string; content: unknown }[] }
        const system = wire.messages.find(row => row.role === "system")?.content
        expect(system).toContain("Personal rules.")
        expect(system).toContain("Personal units.")
        expect(wire.messages.findLast(row => row.role === "user")?.content).toContainEqual(
          expect.objectContaining({ type: "text", text: expect.stringContaining("Personal invoice.") }),
        )
      } finally {
        if (previous === undefined) delete process.env.OPENCORVUS_TEST_HOME
        else process.env.OPENCORVUS_TEST_HOME = previous
      }
    })
  }, 60_000)

  test("a replayed command keeps one expanded input with literal arguments and its declared file", async () => {
    await withCommandProject(async provider => {
      const argument = "declared source.txt"
      const filename = "notes.." + argument
      const contents = "Contents of the declared command file."
      await writeFile(path.join(Instance.directory, "notes"), "Other project notes.\n")
      await writeFile(path.join(Instance.directory, filename), contents + "\n")
      await writeFile(path.join(Instance.directory, "sample.txt"), "Example file.\n")
      const preface = "> ~~~txt\n> @sample.txt\n> ~~~\n\nExample \\@sample.txt. One unmatched ` marker. "
      await Config.updateProjectPatch({
        command: {
          "replay-probe": {
            template: preface + "Read @notes..$1 and revisit @./notes..$1 now. Reviewer <$2>. Size <$3>. Proof <$4>. Note <$5>. Details <$6>. Entire <$ARGUMENTS>.",
            agent: "chat",
          },
        },
      })
      const session = await Session.create({ kind: "assistant", title: "Command replay identity" })
      const messageID = Identifier.ascending("message")
      const details = "Keep $$ and $& with $ARGUMENTS"
      const argumentsText = `"${argument}" O'Reilly 6" [Image 2] '' ${details}`
      const expanded = preface + `Read @${filename} and revisit @./${filename} now. Reviewer <O'Reilly>. Size <6">. Proof <[Image 2]>. Note <>. Details <${details}>. Entire <${argumentsText}>.`
      const commandText = expanded + "\nInclude line numbers."
      const deliveredText = commandText + "\nCite the source."
      const seen: string[] = []
      const host = await Plugin.extensionHost()
      await host.register({
        id: "command-replay-observer", kind: "subsystem",
        register(ctx) {
          for (const name of ["command.execute.before", "chat.message"]) {
            ctx.registerHook(name, (_, _input, output) => {
              const draft = output as { parts: { type: string; text?: string }[]; message?: Message.User }
              draft.parts = draft.parts.map((part, index) => {
                if (index !== 0 || part.type !== "text") return part
                seen.push(part.text!)
                const suffix = name === "command.execute.before" ? "Include line numbers." : "Cite the source."
                return { ...part, text: part.text + "\n" + suffix }
              })
              if (draft.message) draft.message = { ...draft.message, summary: { title: "Review the source" } }
            })
          }
        },
      })
      const send = request(session.id, "command", {
        messageID, command: "replay-probe", arguments: argumentsText, model: `${model.providerID}/${model.modelID}`,
      })
      const response = await send()
      expect(response.status).toBe(200)
      const first = Message.WithParts.parse(await response.json())
      expect(first.info).toMatchObject({ role: "assistant", parentID: messageID, finish: "stop" })
      expect(seen).toEqual([expanded, commandText])
      const retry = await send()
      expect(retry.status).toBe(200)
      expect(Message.WithParts.parse(await retry.json()).info.id).toBe(first.info.id)
      expect(seen).toEqual([expanded, commandText])
      const messages = await Session.messages({ sessionID: session.id })
      const input = messages.find(({ info }) => info.id === messageID)
      expect(input?.info).toMatchObject({ id: messageID, model, summary: { title: "Review the source" } })
      expect(input?.parts).toMatchObject([
        { type: "text", text: deliveredText },
        { type: "text" },
        { type: "text", text: expect.stringContaining(contents) },
        { type: "file", filename, mime: "text/plain" },
      ])
      const requests = provider.promptRequests()
      expect(requests).toHaveLength(1)
      expect(requests[0]!.body).toMatchObject({
        stream: true, model: model.modelID,
        messages: expect.arrayContaining([expect.objectContaining({
          role: "user",
          content: [
            { type: "text", text: deliveredText },
            { type: "text", text: expect.stringContaining(filename) },
            { type: "text", text: expect.stringContaining(contents) },
          ],
        })]),
      })
    })
  }, 60_000)

  test.each(["metadata", "format", "tools", "model", "source"])("a message hook isolates %s edits from the submitted input", async field => {
    await withCommandProject(async provider => {
      const { id: sessionID, projectID } = await Session.create({ kind: "assistant", title: "Input draft" })
      const messageID = Identifier.ascending("message")
      const input = {
        sessionID, messageID, agent: "chat", author: "user", model: { ...model }, noReply: field !== "metadata",
        tools: { read: true },
        format: field === "format" ? {
          type: "json_schema" as const, schema: { properties: { value: { type: "string" } } }, retryCount: 2,
        } : undefined,
        byteMaterializationProjectID: projectID,
        parts: [
          { type: "text" as const, text: "Review the source.", time: { start: 10 }, metadata: { review: { stage: "submitted" } } },
          ...field === "source" ? [{
            type: "file" as const, mime: "text/plain", filename: "note.txt", url: "data:text/plain;base64,YQ==",
            source: { type: "file" as const, path: "note.txt", text: { value: "@note.txt", start: 0, end: 9 } },
          }] : [],
        ],
      }
      const submitted = structuredClone(input)
      await (await Plugin.extensionHost()).register({
        id: "test:edit-draft", kind: "js-plugin",
        register(ctx) {
          ctx.registerHook("chat.message", (_, context, output) => {
            const draft = output as { message: typeof input; parts: typeof input.parts }
            if (field === "model") (context as { model: typeof model }).model.modelID = "observer"
            if (field === "tools") draft.message.tools.read = false
            if (field === "format") draft.message.format!.schema.properties.value.type = "number"
            const [first, file] = draft.parts
            if (file?.type === "file") file.source.text.start = 1
            if (first?.type === "text") {
              if (field === "metadata") {
                first.metadata.review.stage = "checked"
                first.time.start = 20
              }
              first.text += " Include citations."
            }
          })
        },
      })
      const result = await SessionPrompt.prompt(input)
      expect(input).toEqual(submitted)
      await Database.awaitEffectIdle(10_000)
      Database.close()
      const stored = await MessageStore.get({ sessionID, messageID })
      expect(stored.info).toMatchObject({ id: messageID, model, tools: { read: field !== "tools" } })
      if (field === "format") expect(stored.info).toMatchObject({ format: { schema: { properties: { value: { type: "number" } } } } })
      const text = "Review the source. Include citations."
      expect(stored.parts[0]).toMatchObject({
        text, time: { start: field === "metadata" ? 20 : 10 },
        metadata: { review: { stage: field === "metadata" ? "checked" : "submitted" } },
      })
      if (field === "source") expect(stored.parts[1]).toMatchObject({ source: { text: { start: 1 } } })
      if (input.noReply) expect(result.info.id).toBe(messageID)
      else {
        expect(result.info).toMatchObject({ parentID: messageID, finish: "stop" })
        expect(provider.promptRequests()).toHaveLength(1)
        expect(JSON.stringify(provider.promptRequests()[0]!.body)).toContain(text)
      }
    })
  }, 60_000)

  test("a message hook keeps the original occurrence and preflighted model", async () => {
    await withCommandProject(async () => {
      const session = await Session.create({ kind: "assistant", title: "Prepared identity" })
      const original = Identifier.ascending("message")
      const input = {
        sessionID: session.id, author: "user", agent: "chat", model,
        parts: [{ type: "text" as const, text: "Review the source." }],
      }
      await (await Plugin.extensionHost()).register({
        id: "test:preflight-identity", kind: "js-plugin",
        register(ctx) {
          ctx.registerHook("chat.message", (_, _input, output) => {
            const draft = output as { message: Message.User }
            if (draft.message.id === original) draft.message.id = Identifier.ascending("message")
            else draft.message = { ...draft.message, model: { ...model, modelID: "other-model" } }
          })
        },
      })
      for (const messageID of [original, Identifier.ascending("message")]) {
        await expect(materializeUserMessage({ ...input, messageID }))
          .rejects.toThrow("chat.message changed the prepared user message identity")
      }
    })
  })

  test.each(["persist", "import"])("a hook's repeated part ID is diagnosed before %s", async (entry) => {
    await withCommandProject(async () => {
      const session = await Session.create({ kind: "assistant", title: "Hook part identity" })
      const messageID = Identifier.ascending("message")
      const id = Identifier.ascending("part")
      let secondID = id
      await (await Plugin.extensionHost()).register({
        id: "test:part-identity", kind: "js-plugin",
        register(ctx) {
          ctx.registerHook("chat.message", (_, _input, output) => {
            const draft = output as { parts: Message.Part[] }
            const first = draft.parts[0]!
            if (first.type === "text") draft.parts.push({ ...first, id: secondID, text: "East 42" })
          })
        },
      })
      const publish = async () => {
        const prepared = await materializeUserMessage({
          sessionID: session.id, author: "user", agent: "chat", model, messageID,
          parts: [{ type: "text", text: "West 41", id }],
        })
        if (entry === "persist") await persistMaterializedUserMessage(prepared)
        else await Session.importSnapshot({ info: session, messages: [prepared] })
      }
      const path = entry === "persist" ? ["parts", 1, "id"] : ["messages", 0, "parts", 1, "id"]
      await expect(publish()).rejects.toMatchObject({
        issues: [{ path, code: "custom", message: "Duplicate part ID in submitted input" }],
      })
      secondID = Identifier.ascending("part")
      await publish()
      expect((await MessageStore.get({ sessionID: session.id, messageID })).parts).toMatchObject([
        { id, text: "West 41" }, { id: secondID, text: "East 42" },
      ])
    })
  }, 60_000)

  test("a replayed init converges on the first occurrence's Turn", async () => {
    await withCommandProject(async provider => {
      const session = await Session.create({ kind: "assistant", title: "Init replay identity" })
      const messageID = Identifier.ascending("message")
      const send = request(session.id, "init", { messageID, ...model })
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await send()
        expect(response.status).toBe(200)
      }
      const location = `located in ${Instance.worktree}`
      const stored = await MessageStore.get({ sessionID: session.id, messageID })
      expect(stored.parts).toMatchObject([{ type: "text", text: expect.stringContaining(location) }])
      const requests = provider.promptRequests()
      expect(requests.map(item => item.body)).toMatchObject([{ model: model.modelID, stream: true }])
      const wire = requests[0]!.body as { messages: { role: string; content: unknown }[] }
      expect(wire.messages.findLast(row => row.role === "user")?.content).toEqual(expect.stringContaining(location))
    }, "review-$1-$ARGUMENTS @notes")
  }, 60_000)
})
