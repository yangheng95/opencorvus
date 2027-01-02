import { afterAll, expect, test } from "bun:test"
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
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

test("Word inspection ties review comments to the original cells even when values repeat", async () => {
  const zip = new ZipWriter(new Uint8ArrayWriter())
  const add = (file: string, xml: string) => zip.add(file, new TextReader(xml))
  const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  const rels = "http://schemas.openxmlformats.org/package/2006/relationships"
  const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  const mime = "application/vnd.openxmlformats-officedocument.wordprocessingml"
  await add("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Override PartName="/word/document.xml" ContentType="${mime}.document.main+xml"/>
    <Override PartName="/word/comments.xml" ContentType="${mime}.comments+xml"/></Types>`)
  await add("_rels/.rels", `<Relationships xmlns="${rels}">
    <Relationship Id="rId1" Type="${office}/officeDocument" Target="word/document.xml"/></Relationships>`)
  await add("word/_rels/document.xml.rels", `<Relationships xmlns="${rels}">
    <Relationship Id="rId2" Type="${office}/comments" Target="comments.xml"/></Relationships>`)
  const row = (name: string, id: number) => `<w:tr>
    <w:tc><w:p><w:r><w:t>${name}</w:t></w:r></w:p></w:tc>
    <w:tc><w:p><w:commentRangeStart w:id="${id}"/><w:r><w:t>120</w:t></w:r>
    <w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r></w:p></w:tc></w:tr>`
  await add("word/document.xml", `<w:document xmlns:w="${word}"><w:body><w:tbl>
    <w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>
    ${row("East", 9)}${row("West", 3)}</w:tbl></w:body></w:document>`)
  await add("word/comments.xml", `<w:comments xmlns:w="${word}">
    <w:comment w:id="3" w:author="Lee"><w:p><w:r><w:t>Ship 142</w:t></w:r></w:p></w:comment>
    <w:comment w:id="9" w:author="Lin"><w:p><w:r><w:t>Ship 156</w:t></w:r></w:p></w:comment></w:comments>`)
  const bytes = await zip.close()
  await expect(inspectOfficePackage(bytes, "docx")).rejects.toThrow("unsupported create-only OOXML part: word/comments.xml")
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Dispatch" })
    const projectID = Instance.project.id
    const source = await AttachmentStore.write(projectID, bytes, `${mime}.document`, "Dispatch.docx")
    const inspected = await inspectOfficeArtifact({
      raw: { profile: "office.document@1", source_url: source.url },
      executionAuthority: { kind: "conversation", sessionID: session.id, projectID, directory: Instance.directory },
      abort: new AbortController().signal,
      extra: { projectID },
    })
    expect(inspected.content.data).toMatchObject({
      tables: [{ rows: [{ cells: ["East", "120"] }, { cells: ["West", "120"] }] }],
      comments: [
        { text: "Ship 142", format: { id: "3", author: "Lee", anchoredTo: "/body/tbl[1]/tr[2]/tc[2]/p[1]" } },
        { text: "Ship 156", format: { id: "9", author: "Lin", anchoredTo: "/body/tbl[1]/tr[1]/tc[2]/p[1]" } },
      ],
    })
  } })
}, 90_000)

test("the creation profile reports extended source styles on a delivery candidate", async () => {
  await expect(inspectOfficePackage(await fs.readFile(fixture), "docx")).rejects.toThrow(
    "unsupported create-only OOXML part: word/stylesWithEffects.xml",
  )
})
