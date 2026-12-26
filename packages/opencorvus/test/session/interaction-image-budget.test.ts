import { expect, test } from "bun:test"
import sharp from "sharp"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import type { Provider } from "@/provider/provider"
import { interactionScreenshots } from "@/session/attachment-index"
import { Message } from "@/session/message"
import { prepareModelToolImage, readModelImageDimensions } from "@/session/model-image-input"
import { RequestBudget } from "@/session/request-budget"
import { AttachmentStore } from "@/storage/attachment-store"
import { memoryProject } from "../fixture/memory"

const model = {
  id: "gpt-5", providerID: "openai",
  api: { id: "gpt-5", npm: "@ai-sdk/openai", protocol: "openai-responses", url: "https://api.openai.com/v1" },
  capabilities: { input: { text: true, image: true } }, options: {},
} as Provider.Model

test("a tall interactive canvas preserves its original edges and measured dimensions", async () => {
  const bytes = await sharp({ create: { width: 60, height: 12000, channels: 3, background: "blue" } })
    .extend({ left: 90, right: 90, background: "white" }).png().toBuffer()
  const images = await prepareModelToolImage({ source: "window", mime: "image/png", bytes, interactive: true })
  expect(images).toHaveLength(1)
  expect(images[0]!.bytes).toEqual(bytes)
  expect(images[0]!.dimensions).toEqual({ format: "png", width: 240, height: 12000 })
})

test("cross-turn projection keeps current desktop and tab canvases plus the newest historical evidence", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const sessionID = Identifier.ascending("session")
    const history: Message.WithParts[] = []
    const originals: { url: string; bytes: Buffer }[] = []
    for (const [index, surface] of ["computer","browser","computer","browser","browser","browser","browser"].entries()) {
      const bytes = await sharp({ create: { width: 15 + index, height: 250, channels: 3, background: "#992200" } })
        .extend({ left: 5, right: 5, background: "white" }).png().toBuffer()
      const ref = await AttachmentStore.write(projectID, bytes, "image/png", "capture.png")
      originals.push({ bytes, url: ref.url })
      const messageID = Identifier.ascending("message")
      const tool = surface + (index % 2 ? "_act" : "_observe")
      const facts = { sessionId: surface === "computer" ? "desktop-" + index : surface, tabId: surface === "browser" ? "active" : undefined,
        snapshotId: "snap" + index, screenshot: { attachmentUrl: ref.url, captureId: "capture" + index,
          geometry: { sourceWidth: 25 + index, sourceHeight: 250, presentedWidth: 25 + index, presentedHeight: 250,
            sourceRegion: { x: 0, y: 0, width: 25 + index, height: 250 } },
        } }
      const attachment = { ...ref, type: "file", messageID, sessionID, id: Identifier.ascending("part") }
      const metadata = index === 5 ? {
        interactionScreenshots: interactionScreenshots(tool, [attachment], { [surface]: facts }),
      } : { [surface]: facts }
      history.push(Message.WithParts.parse({
        info: { id: messageID, sessionID, parentID: Identifier.ascending("message"), role: "assistant",
          author: "chat", agent: "chat", time: { created: index + 1 }, modelID: model.id, providerID: model.providerID,
          path: { cwd: Instance.directory, root: Instance.worktree }, cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        },
        parts: [{ id: Identifier.ascending("part"), type: "tool", sessionID, messageID, tool: index === 5 ? "run_script" : tool,
          callID: "call" + index, state: { status: "completed", input: {}, title: "capture", output: "capture",
            metadata, attachments: [attachment], time: { start: 1, end: 2 } } }],
      }))
    }
    const { messages, toolResults } = await Message.toModelProjection(history, model)
    expect(RequestBudget.estimateModelMessagePayload(messages)).toMatchObject({ mediaCounts: { image: 4 }, mediaTokensEst: 6400 })
    expect(toolResults.size).toBe(7)
    for (const [index, { result }] of [...toolResults.values()].entries()) {
      const { bytes, url } = originals[index]!
      expect((await AttachmentStore.readVerifiedReference({ projectID, url, mime: "image/png" })).bytes).toEqual(bytes)
      if ([0, 1, 3].includes(index)) {
        if (result.output.type !== "text") throw new Error("Expected a historical attachment receipt")
        expect(JSON.parse(result.output.value.split("\n\n").at(-1)!)).toMatchObject({ screenshot: {
          delivery: "reference_only", reason: "historical_screenshot_budget", attachmentUrl: url,
          snapshotId: "snap" + index, locator: expect.stringMatching(/^attachment:/),
        } })
      } else {
        if (result.output.type !== "content") throw new Error("Expected a retained image")
        const [text, image] = result.output.value
        if (text?.type !== "text" || image?.type !== "file" || image.data.type !== "data" || typeof image.data.data !== "string") {
          throw new Error("Expected measured image evidence")
        }
        const sent = Buffer.from(image.data.data, "base64")
        expect(sent).toEqual(Buffer.from(bytes))
        const { width, height } = readModelImageDimensions(sent)!
        expect(text.text).toContain(JSON.stringify({ presentedWidth: width, presentedHeight: height }))
      }
    }
  } })
})
