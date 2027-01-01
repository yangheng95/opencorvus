import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { AttachmentStore } from "@/storage/attachment-store"
import { inspectOfficeArtifact } from "@/work-artifact/office-document"
import { inspectOfficePackage } from "@/work-artifact/office-runtime-base"
import { worksheetCommentIndex } from "@/work-artifact/worksheet-comments"
import { prepareWorkArtifactRuntime } from "../../script/prepare-work-artifact-runtime"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

// The XlsxWriter workbook from the three-sheet handoff. Sheet 2 references comments1,
// and the note belongs to a blank cell omitted from the native cell list.
const fixture = new URL("../fixture/work-artifact/noted-orders.xlsx", import.meta.url)
await prepareWorkArtifactRuntime()
afterAll(resetMemoryDatabase)

test("native source inspection keeps a blank cell's note with its actual worksheet and numeric facts", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Order reconciliation" })
    const projectID = Instance.project.id
    const bytes = await fs.readFile(fixture)
    const source = await AttachmentStore.write(
      projectID, bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "noted-orders.xlsx",
    )
    const inspected = await inspectOfficeArtifact({
      raw: { profile: "office.spreadsheet@1", source_url: source.url },
      executionAuthority: { kind: "conversation", sessionID: session.id, projectID, directory: Instance.directory },
      abort: new AbortController().signal,
      extra: { projectID },
    })
    expect(inspected.content.data).toMatchObject({
      sheets: [
        { name: "交班" },
        {
          name: "展台'甲 明细",
          comments: [{ address: "E4", author: "组委会", text: "退回数量还在复核，交班前不得按零核算。" }],
          cells: expect.arrayContaining([
            expect.objectContaining({ address: "A4", numericValue: 164, numberFormat: "00000" }),
            expect.objectContaining({ address: "E3", numericValue: 0 }),
            expect.objectContaining({ address: "G4", cachedValue: "待报" }),
            expect.objectContaining({ address: "G6", formula: "SUM(G2:G5)", cachedValue: "243.0", computedValue: "243" }),
          ]),
        },
        { name: "留样" },
      ],
    })
    expect((await AttachmentStore.readVerifiedReference({ projectID, url: source.url })).bytes).toEqual(bytes)
  } })
}, 90_000)

test("the creation profile reports the unsupported note drawing in a delivery candidate", async () => {
  await expect(inspectOfficePackage(await fs.readFile(fixture), "xlsx")).rejects.toThrow(
    "unsupported create-only OOXML part: xl/drawings/vmlDrawing1.vml",
  )
})

test("absolute sheet relationships preserve plain and formatted comments in document order", () => {
  const index = worksheetCommentIndex()
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  index.read("xl/worksheets/_rels/sheet3.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
    <Relationship Id="rel2" Type="${rel}/comments" Target="/xl/comments/comment1.xml"/>
    <Relationship Id="rel3" Type="${rel}/vmlDrawing" Target="/xl/drawings/commentsDrawing1.vml"/>
  </Relationships>`)
  index.read("xl/comments/comment1.xml", `<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
    <authors><author>接待</author><author>仓库</author></authors>
    <commentList>
      <comment ref="C5" authorId="1"><text><t>复核 &amp; 交班</t></text></comment>
      <comment ref="D5" authorId="0"><text><r><t>周六</t></r><r><t xml:space="preserve"> 正场</t></r></text></comment>
    </commentList>
  </comments>`)
  index.read("xl/drawings/commentsDrawing1.vml", `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:x="urn:schemas-microsoft-com:office:excel">
    <v:shape><x:ClientData ObjectType="Note"/></v:shape>
    <v:shape><x:ClientData ObjectType="Note"/></v:shape>
  </xml>`)
  expect(index.resolve("xl/worksheets/sheet3.xml")).toEqual([
    { address: "C5", author: "仓库", text: "复核 & 交班" },
    { address: "D5", author: "接待", text: "周六 正场" },
  ])
  index.finish()
})

test("a worksheet form control returns the unsupported drawing error", () => {
  const index = worksheetCommentIndex()
  expect(() => index.read("xl/drawings/vmlDrawing1.vml", `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:x="urn:schemas-microsoft-com:office:excel">
    <v:shape><x:ClientData ObjectType="Button"/></v:shape>
  </xml>`)).toThrow("Office worksheet drawing must contain only cell notes")
})
