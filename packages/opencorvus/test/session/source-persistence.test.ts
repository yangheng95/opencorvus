import { afterAll, describe, expect, test } from "bun:test"
import path from "node:path"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { MessageStore } from "../../src/session/message-store"
import { persistMessageSources } from "../../src/session/source-persistence"
import { fileSource, urlSource } from "../../src/tool/source"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterAll(resetMemoryDatabase)

describe("message source persistence", () => {
  test("persists URL and source-file evidence once with durable timeline identities", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "root", title: "Source persistence contract" })
        const created = Date.now()
        const message = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "build",
          time: { created },
          parentID: Identifier.ascending("message"),
          modelID: "source-test",
          providerID: "test",
          agent: "build",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        expect(message.role).toBe("assistant")
        if (message.role !== "assistant")
          throw new Error("Source persistence fixture requires its actual assistant message")
        const citedPath = path.join(project.path, "src", " example.ts ")
        const snippet = "  original matching line 中文😀\t  "
        const sources = [
          urlSource({ url: "https://example.com/source#fragment", title: "Web source", provider: "exa" }),
          fileSource({
            path: citedPath,
            title: "src/ example.ts ",
            snippet,
            origin: "attachment",
            range: { startLine: 4, endLine: 12 },
            provider: "opencorvus-read",
          }),
          fileSource({ path: citedPath, range: { startLine: 4, endLine: 4, startColumn: 9 }, provider: "opencorvus-search-code" }),
          fileSource({
            path: citedPath, title: "当班.ts", origin: "attachment", range: { startLine: 4, endLine: 12 },
            provider: "opencorvus-read",
          }),
          fileSource({ path: citedPath, title: "workspace label", range: { startLine: 4, endLine: 4, startColumn: 9 } }),
        ]
        const first = await persistMessageSources({ sessionID: session.id, messageID: message.id, sources })
        await persistMessageSources({ sessionID: session.id, messageID: message.id, sources })
        await Session.updateMessage({ ...message, time: { created, completed: created + 1 }, finish: "stop" })
        const persisted = (await MessageStore.parts(message.id)).filter((part) => part.type.startsWith("source-"))
        expect({
          createdTypes: first.map((part) => part.type),
          persisted: persisted.map((part) => ({
            type: part.type,
            orderKey: part.orderKey,
            sourceId: "sourceId" in part ? part.sourceId : "",
          })),
        }).toEqual({
          createdTypes: ["source-url", "source-file", "source-file", "source-file"],
          persisted: [
            { type: "source-url", orderKey: expect.any(String), sourceId: expect.any(String) },
            { type: "source-file", orderKey: expect.any(String), sourceId: expect.any(String) },
            { type: "source-file", orderKey: expect.any(String), sourceId: expect.any(String) },
            { type: "source-file", orderKey: expect.any(String), sourceId: expect.any(String) },
          ],
        })
        expect(persisted.find((part) => part.type === "source-file")).toMatchObject({
          path: citedPath,
          title: "src/ example.ts ",
          snippet,
          origin: "attachment",
          range: { startLine: 4, endLine: 12 },
        })
        expect(persisted[2]).toMatchObject({
          path: citedPath, title: path.basename(citedPath), range: { startLine: 4, endLine: 4, startColumn: 9 },
        })
        expect(persisted[3]).toMatchObject({
          path: citedPath, title: "当班.ts", origin: "attachment", range: { startLine: 4, endLine: 12 },
        })
      },
    })
  })
})
