import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { AttachmentStore } from "@/storage/attachment-store"
import { inspectOfficeArtifact } from "@/work-artifact/office-document"
import { inspectOfficePackage } from "@/work-artifact/office-runtime-base"
import { prepareWorkArtifactRuntime } from "../../script/prepare-work-artifact-runtime"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

// Two-page python-docx upload with the default extended styles, bibliography and thumbnail.
const fixture = new URL("../fixture/work-artifact/night-handoff.docx", import.meta.url)
await prepareWorkArtifactRuntime()
afterAll(resetMemoryDatabase)

test("Word source inspection reads both pages of the uploaded handoff", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Night handoff" })
    const projectID = Instance.project.id
    const bytes = await fs.readFile(fixture)
    const source = await AttachmentStore.write(
      projectID, bytes, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "Handbook141.docx",
    )
    const inspected = await inspectOfficeArtifact({
      raw: { profile: "office.document@1", source_url: source.url },
      executionAuthority: { kind: "conversation", sessionID: session.id, projectID, directory: Instance.directory },
      abort: new AbortController().signal,
      extra: { projectID },
    })
    expect(inspected.content.data).toMatchObject({
      paragraphs: expect.arrayContaining([
        expect.objectContaining({ text: "Night crew at South. Collect the ledger and the keys." }),
        expect.objectContaining({ text: "Night crew at North. Recount the sealed bundles." }),
        expect.objectContaining({ text: "Night supervisor signs at closing." }),
      ]),
    })
    expect((await AttachmentStore.readVerifiedReference({ projectID, url: source.url })).bytes).toEqual(bytes)
  } })
}, 90_000)

test("the creation profile reports extended source styles on a delivery candidate", async () => {
  await expect(inspectOfficePackage(await fs.readFile(fixture), "docx")).rejects.toThrow(
    "unsupported create-only OOXML part: word/stylesWithEffects.xml",
  )
})
