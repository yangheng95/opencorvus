import { afterEach, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { ensureMissionSession } from "@/mission/session"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { visibleChatSkillNames } from "@/session/loop"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

test("a one-message tail keeps the delegated launch references after later inputs", async () => {
  await using project = await memoryProject("reference-launch-history")
  const sessionID = await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await ensureMissionSession({
        missionID: "delegated-launch", defaultCwd: project.path, productPillar: "code", heldExpertSquadIDs: ["base"],
      })
      for (let i = 0; i <= 24; i++) {
        const messageID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: messageID, sessionID: session.id, role: "user", author: i ? "user" : "orchestrator",
            agent: "mission", time: { created: Date.now() }, model: { providerID: "test", modelID: "test" },
          },
          parts: [{
            id: Identifier.ascending("part"), sessionID: session.id, messageID, type: "text",
            text: i ? `@skill("later") Follow-up ${i}` : '@skill("review") @squad("base") Verify delivery',
          }],
        })
      }
      return session.id
    },
  })
  await Instance.disposeAll()
  Server.resetProjectRoutesAppForTest()
  await runOutsideInstanceContext(async () => {
    const response = await Server.App().request(`/session/${sessionID}/conversation?tail_limit=1`, {
      headers: { "x-opencorvus-directory": project.path },
    })
    expect(response.status).toBe(200)
    const { board, transcript, history } = await response.json()
    expect(board.composerReferences).toEqual({ skillNames: ["review"], missionSkillNames: [], expertSquadIDs: ["base"] })
    expect(transcript).toMatchObject([{ parts: [{ text: '@skill("later") Follow-up 24' }] }])
    expect(history).toMatchObject({ limit: 1, hasMore: true })
  })
})

test.each(["assistant", "mission"] as const)(
  "public %s hydration retains raw edited references and projects valid identities",
  async (kind) => {
    await using project = await memoryProject(`reference-decoding-${kind}`)
    const text = "原始输入 " + String.raw`@squad("\q") @skill("\u12") @skill(" review ") @skill("  ") @skill("review") @squad("base")`
    const saved = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session =
          kind === "mission"
            ? await ensureMissionSession({
                missionID: "reference-decoding",
                defaultCwd: project.path,
                productPillar: "code",
                heldExpertSquadIDs: ["base"],
              })
            : await Session.create({ kind, title: "Reference editing" })
        const messageID = Identifier.ascending("message"),
          partID = Identifier.ascending("part")
        await Session.persistMessage({
          info: {
            id: messageID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: kind,
            model: { providerID: "test", modelID: "test" },
            time: { created: Date.now() },
          },
          parts: [{ id: partID, sessionID: session.id, messageID, type: "text", text }],
        })
        const context = await Session.updatePart({
          id: Identifier.ascending("part"), sessionID: session.id, messageID,
          type: "text", kind: "context", text: 'Reference text: @skill("quoted-example")',
        })
        const messages = await Session.messages({ sessionID: session.id })
        return { sessionID: session.id, messageID, partID, context, messages }
      },
    })
    await Instance.disposeAll()
    Server.resetProjectRoutesAppForTest()
    const response = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${saved.sessionID}/conversation`, {
        headers: { "x-opencorvus-directory": project.path },
      }),
    )
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(visibleChatSkillNames(saved.messages)).toEqual(["review"])
    expect(body.board.composerReferences).toEqual({
      skillNames: ["review"],
      missionSkillNames: [],
      expertSquadIDs: ["base"],
    })
    expect(body.transcript).toMatchObject([
      {
        info: { id: saved.messageID, sessionID: saved.sessionID, role: "user", author: "user" },
        parts: [
          { id: saved.partID, type: "text", text },
          { id: saved.context.id, type: "text", kind: "context", text: 'Reference text: @skill("quoted-example")' },
        ],
      },
    ])
  },
)
