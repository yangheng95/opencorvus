import { expect, test } from "bun:test"
import { visibleComposerReferences } from "@opencorvus-ai/transport-protocol"
import { resolveComposerSubmitRoute } from "../src/services/composer-submit-route"

test("ordinary project drafts keep their selected conversation experience", () => {
  const refs = visibleComposerReferences('@skill("review") Please check these notes')
  for (const [productPillar, experience] of [["work", "work"], ["code", "chat"]] as const) {
    expect(resolveComposerSubmitRoute({ productPillar, conversationTarget: "chat" }, refs))
      .toEqual({ kind: "conversation", productPillar, experience })
  }
})

test("a selected Mission retains its pillar even before the first input", () => {
  for (const productPillar of ["work", "code"] as const) {
    expect(resolveComposerSubmitRoute({ productPillar, conversationTarget: "mission" }, visibleComposerReferences("")))
      .toMatchObject({ kind: "mission", productPillar, explicitMission: false })
  }
})

test("explicit Mission and squad references determine the same launch target from a conversation draft", () => {
  const intent = { productPillar: "work", conversationTarget: "chat" } as const
  expect(resolveComposerSubmitRoute(intent, visibleComposerReferences('@mission("audit") Check totals')))
    .toMatchObject({ kind: "mission", productPillar: "work", explicitMission: true })
  const refs = visibleComposerReferences('@squad("events") @squad("figures") @squad("events")')
  expect(resolveComposerSubmitRoute(intent, refs)).toEqual({
    kind: "mission",
    productPillar: "work",
    explicitMission: true,
    expertSquadIDs: ["events", "figures"],
  })
})
