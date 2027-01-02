import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { AttachmentStore } from "@/storage/attachment-store"
import { inspectPptxPackage, inspectWorkArtifactPresentation } from "@/work-artifact/presentation"
import { PPTX_MIME } from "@/work-artifact/presentation.schema"
import { prepareWorkArtifactRuntime } from "../../script/prepare-work-artifact-runtime"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

// A python-pptx handoff with its original presentation, view, print and thumbnail parts.
const fixture = new URL("../fixture/work-artifact/roadshow-handoff.pptx", import.meta.url)
await prepareWorkArtifactRuntime()
afterAll(resetMemoryDatabase)

test("PowerPoint inspection returns the uploaded table and the notes for their original slides", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Roadshow handoff" })
    const projectID = Instance.project.id
    const bytes = await fs.readFile(fixture)
    const source = await AttachmentStore.write(projectID, bytes, PPTX_MIME, "巡展交接.pptx")
    const result = await inspectWorkArtifactPresentation({
      raw: { profile: "office.presentation@1", source_url: source.url },
      executionAuthority: { kind: "conversation", sessionID: session.id, projectID, directory: Instance.directory },
      abort: new AbortController().signal,
      extra: { projectID },
    })
    expect(result.inspection.slideCount).toBe(3)
    expect(result.notes).toEqual([
      "",
      "签批 BH-26：柳岸在首报基础上追加 11 份。",
      "复核：石桥退回 9 份不发运。两站不得合箱。",
    ])
    expect(result.content.data).toMatchObject({
      results: [{
        children: [
          { type: "slide" },
          {
            type: "slide",
            children: [
              { text: expect.stringContaining("周三版") },
              { text: "分场登记" },
              { text: expect.stringContaining("发货单位") },
              {
                type: "table",
                children: [
                  { children: [{ text: "场站" }, { text: "首报" }] },
                  { children: [{ text: "柳岸" }, { text: "62" }] },
                  { children: [{ text: "石桥" }, { text: "73" }] },
                ],
              },
            ],
          },
          { type: "slide" },
        ],
      }],
    })
    expect((await AttachmentStore.readVerifiedReference({ projectID, url: source.url })).bytes).toEqual(bytes)
  } })
}, 90_000)

test("the presentation creation profile reports the source-only presentation properties", async () => {
  await expect(inspectPptxPackage(await fs.readFile(fixture))).rejects.toThrow(
    "unsupported create-only OOXML part: ppt/presProps.xml",
  )
}, 30_000)
