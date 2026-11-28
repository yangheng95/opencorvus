// PDF codec contracts only: this checker never opens or automates application UI.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs/promises"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const require = createRequire(import.meta.url)
const packageRoot = path.dirname(require.resolve("pdfjs-dist/package.json"))
const workers = [
  "build/pdf.worker.mjs",
  "build/pdf.worker.min.mjs",
  "legacy/build/pdf.worker.mjs",
  "legacy/build/pdf.worker.min.mjs",
]

if (process.argv[2] !== "--worker") {
  // PDF.js caches its in-process worker handler; each distribution needs a fresh process.
  for (const worker of workers) {
    const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--worker", worker], {
      stdio: "inherit",
    })
    if (result.error) throw result.error
    if (result.status !== 0) process.exit(result.status ?? 1)
  }
  process.exit(0)
}

const worker = process.argv[3]
assert.ok(workers.includes(worker), "Choose a supported PDF worker distribution")
const pdfjs = await import(pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.mjs")).href)
pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(packageRoot, worker)).href

function assemble(objects) {
  let text = "%PDF-1.7\n"
  const offsets = [0]
  for (const object of objects) {
    offsets.push(Buffer.byteLength(text, "latin1"))
    text += object
  }
  const start = Buffer.byteLength(text, "latin1")
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  text += offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`
  return new Uint8Array(Buffer.from(text, "latin1"))
}

function stream(id, data) {
  return `${id} 0 obj\n<< /Length ${Buffer.byteLength(data, "latin1")} >>\nstream\n${data}\nendstream\nendobj\n`
}

function sample(content, resources = "", extra = []) {
  return assemble([
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> ${resources} >> /Contents 6 0 R >>\nendobj\n`,
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    // A valid Type 3 glyph whose font mapping is U+0000. ActualText supplies its declared source.
    "5 0 obj\n<< /Type /Font /Subtype /Type3 /FontBBox [0 0 600 700] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g1 7 0 R >> /Encoding << /Differences [1 /g1] >> /FirstChar 1 /LastChar 1 /Widths [600] /ToUnicode 8 0 R >>\nendobj\n",
    stream(6, content),
    stream(7, "600 0 0 0 600 700 d1 0 0 600 700 re f"),
    stream(8, "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <01> <0000> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end"),
    ...extra,
  ])
}

const total = "BT /F1 20 Tf 10 100 Td (Total: ) Tj "
const span = (props, glyphs = "<01> Tj") =>
  `${total}/Span ${props} BDC /F2 20 Tf ${glyphs} EMC /F1 20 Tf ( EUR) Tj ET`
const form = "BT /F2 20 Tf 10 100 Td <01> Tj ET"
const cases = [
  ["digit", span("<</ActualText (7)>>"), "Total: 7 EUR"],
  ["UTF-16BE", span("<</ActualText <FEFF9875>>>"), "Total: 页 EUR"],
  ["PDFDocEncoding", span("<</ActualText <E9>>>"), "Total: é EUR"],
  ["outer sequence", span("<</ActualText (78)>>", "<01> Tj /Span <</ActualText (9)>> BDC <01> Tj EMC"), "Total: 78 EUR"],
  ["named property", span("/P0"), "Total: 7 EUR", "/Properties << /P0 << /ActualText (7) /MCID 7 >> >>"],
  ["declared radical", span("<</ActualText <FEFF2EDA>>>"), "Total: ⻚ EUR"],
  ["non-string property uses font mapping", span("<</ActualText 7>>"), "Total: \u0000 EUR"],
  ["ordinary span uses font mapping", span("<<>>"), "Total: \u0000 EUR"],
  ["empty replacement preserves surrounding spacing", span("<</ActualText ()>>"), "Total:  EUR"],
  ["multiple lines", span("<</ActualText (77)>>", "<01> Tj 0 -24 Td <01> Tj"), "Total: 77\n EUR"],
  ["text object scope", `${total}/Span <</ActualText (7)>> BDC /F2 20 Tf <01> Tj ET BT /F1 20 Tf 10 70 Td (EUR) Tj ET`, "Total: 7\nEUR"],
  ["Form inheritance", "/Span <</ActualText (78)>> BDC /X0 Do BT /F2 20 Tf 22 100 Td <01> Tj ET EMC", "78", "/XObject << /X0 9 0 R >>", [
    `9 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 200 200] /Resources << /Font << /F2 5 0 R >> >> /Length ${form.length} >>\nstream\n${form}\nendstream\nendobj\n`,
  ]],
]

const merge = (items) => items.map((item) =>
  typeof item.str === "string" ? item.str + (item.hasEOL ? "\n" : "") : "",
).join("")
let assertions = 0
for (const [label, content, expected, resources, extra] of cases) {
  const document = await pdfjs.getDocument({
    data: sample(content, resources, extra),
    standardFontDataUrl: path.join(packageRoot, "standard_fonts").replaceAll("\\", "/") + "/",
  }).promise
  try {
    const page = await document.getPage(1)
    for (const includeMarkedContent of [false, true]) {
      for (const disableNormalization of [false, true]) {
        const options = { includeMarkedContent, disableNormalization }
        const text = await page.getTextContent(options)
        assert.equal(merge(text.items), expected, `${worker}: ${label}`)
        assertions++
        if (label === "named property" && includeMarkedContent) {
          const marker = text.items.find((item) => item.type === "beginMarkedContentProps")
          assert.match(marker.id, /_mc7$/, "Named properties retain their declared marked-content identity")
          assertions++
        }
        if (label === "digit") {
          const replacement = text.items.find((item) => item.str === "7")
          assert.equal(replacement.width, 12, "Replacement keeps the original glyph advance")
          assert.equal(replacement.transform[5], 100, "Replacement keeps its baseline")
          assertions += 2
        }
        const reader = page.streamTextContent(options).getReader()
        const items = []
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          items.push(...value.items)
        }
        assert.equal(merge(items), expected, `${worker}: streamed ${label}`)
        assertions++
      }
    }
  } finally {
    await document.destroy()
  }
}

// An unchanged three-page deliverable from a real streamed model/OfficeCLI task.
// Its four /ActualText <FEFF9875> spans distinguish 页 from the font's shared ⻚ glyph.
const reference = new URL("../../../specs/artifacts/2026-11-29-pdf-unicode-export/original-preview.pdf", import.meta.url)
const document = await pdfjs.getDocument({ data: new Uint8Array(await fs.readFile(reference)) }).promise
try {
  const pages = []
  for (let page = 1; page <= document.numPages; page++) {
    pages.push(merge((await (await document.getPage(page)).getTextContent({ disableNormalization: true })).items))
  }
  assert.deepEqual(pages.map((text) => text.split("页").length - 1), [0, 0, 4])
  assertions++
  console.log(JSON.stringify({ status: "passed", worker, cases: cases.length, assertions, actualOriginalPages: pages.length }))
} finally {
  await document.destroy()
}
