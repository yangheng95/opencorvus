import { expect, test } from "bun:test"
import { lexer, type Tokens } from "marked"
import {
  artifactCSV,
  artifactCopyKind,
  artifactExports,
  artifactExportFilenames,
  artifactFilename,
  assertSpreadsheetExportSize,
  SpreadsheetExportLimitError,
} from "../src/services/artifact-export"
import type { InteractiveArtifactPayload } from "../src/services/interactive-artifact"
import { formatArtifactSpaceQuoteForChat, formatPublishedArtifactQuote } from "../src/services/artifact-quote"

const base = { schemaVersion: "1" as const, title: "Acceptance" }

test("a diagram quote carries the published source and the exact producing artifact", () => {
  const source = "flowchart TD\n  A[复核] -->|不通过| B[排版]\n  B --> A"
  const locator = { kind: "interactive", sessionID: "ses_s", messageID: "msg_m", artifactID: "art_sheet", renderer: "diagram@1" } as const
  const quote = formatArtifactSpaceQuoteForChat({
    item: { title: base.title, locator, sourceKind: "interactive", sourceDownload: null },
    published: { ...base, renderer: locator.renderer, source },
  })
  expect(quote).toBe("`Acceptance` [art_sheet]\n\n`Acceptance.mmd`\n```plaintext\n" + source + "\n```")
})

test.each([
  ["application/octet-stream", "source.py", "text"],
  ["application/xml", "source.xml", "text"],
  ["application/schema+json", "source.json", "text"],
  ["application/javascript", "source.js", "text"],
  ["text/x-python", "source.py", "text"],
  ["application/json", "source.json", "text"],
  ["application/octet-stream", "日志 #14 [原件]+%20.jsonl", "text"],
  ["application/octet-stream", "记录 #15 [对照]+%20.NDJSON", "text"],
  ["application/jsonl", "original.data", "text"],
  ["application/x-ndjson; charset=utf-8", "original.data", "text"],
  ["image/svg+xml", "source.svg", "text"],
  ["image/png", "source.png", "filename"],
  ["application/pdf", "source.pdf", "filename"],
  ["application/octet-stream", "source.bin", "filename"],
] as const)("Declared %s/%s exports its original identity and %s copy kind", (mime, filename, kind) => {
  const source = { filename, mime, url: "/attachment/project/original" }
  const payload: InteractiveArtifactPayload = { ...base, renderer: "document@1", markdown: "# Original" }
  expect({ copy: artifactCopyKind(payload, [source]), exports: artifactExports(payload, [source]) }).toEqual({
    copy: kind, exports: [source, { filename: "Acceptance.md", mime: "text/markdown", text: "# Original" }],
  })
})

test("Copy metadata follows the first declared download and generated text", () => {
  const payload: InteractiveArtifactPayload = { ...base, renderer: "document@1", markdown: "# Original" }
  expect({
    generated: artifactCopyKind(payload),
    original: artifactCopyKind(payload, [{ filename: "original.py", mime: "application/octet-stream", url: "/original" }]),
    binary: artifactCopyKind(payload, [{ filename: "original.png", mime: "image/png", url: "/original" }]),
  }).toEqual({ generated: "text", original: "text", binary: "filename" })
})

test("Current workbook filename collections use the shared allocation", () => {
  expect(artifactExportFilenames(["Book - Data<raw.csv", "Book - Data>raw.csv", "Book - Data_raw (2).csv"])).toEqual([
    "Book - Data_raw.csv",
    "Book - Data_raw (3).csv",
    "Book - Data_raw (2).csv",
  ])
})

test("A workbook exceeding the CSV cell limit returns its explicit export error", () => {
  expect(() =>
    artifactExports({
      ...base,
      renderer: "spreadsheet@1",
      editable: true,
      sheets: [
        {
          id: "limit",
          name: "Limit",
          rowCount: 2100,
          columnCount: 1000,
          frozenRows: 0,
          frozenColumns: 0,
          cells: [
            { address: "A1", value: "First" },
            { address: "ALL2100", value: "Last" },
          ],
        },
      ],
    }),
  ).toThrow(SpreadsheetExportLimitError)
})

test("A live worksheet range exposes its exact sheet identity and export capacity", () => {
  expect.assertions(2)
  try {
    assertSpreadsheetExportSize("订单明细", 100000, 26)
  } catch (error) {
    expect(error).toBeInstanceOf(SpreadsheetExportLimitError)
    expect(error).toMatchObject({
      name: "SpreadsheetExportLimitError", sheetName: "订单明细", rowCount: 100000, columnCount: 26,
      cellCount: 2600000, maxCells: 2000000,
    })
  }
})

const mediaSource = {
  sha: "ad8d51e8c73773e89c4cfd92de5ac53ea04604410d4a2bae3173c9ede7a87d25",
  url: "/attachment/project/ad8d51e8c73773e89c4cfd92de5ac53ea04604410d4a2bae3173c9ede7a87d25.png",
  mime: "image/png",
  size: 10627,
}
const mediaReferences = [
  {
    filename: "图 #1 (& plan+.png",
    alt: "图 ] #1 &copy; *原文*",
    reference: "[图 \\] \\#1 \\&copy\\; \\*原文\\*](<%E5%9B%BE%20%231%20(%26%20plan%2B.png>)",
  },
  { filename: "photo #1.png", alt: "Photo", reference: "[Photo](<photo%20%231.png>)" },
  { filename: "literal%23.png", alt: "Original [23]", reference: "[Original \\[23\\]](<literal%2523.png>)" },
  { filename: "view(1).png", alt: "View", reference: "[View](<view(1).png>)" },
  { filename: "plain.png", alt: "line1\n\nline2", reference: "[line1&#10;&#10;line2](<plain.png>)" },
]

const secondMediaSource = {
  sha: "df46e50c23cb2a1650972b0125a60903ae7babc19826fc6497880261766cd88a",
  url: "/attachment/project/df46e50c23cb2a1650972b0125a60903ae7babc19826fc6497880261766cd88a.png",
  mime: "image/png",
  size: 4821,
}

test.each([
  { first: "plot.png", second: "plot.png", names: ["plot.png", "plot (2).png"] },
  { first: "plot.png", second: "Plot.PNG", names: ["plot.png", "Plot (2).PNG"] },
  { first: "p:lot.png", second: "p?lot.png", names: ["p_lot.png", "p_lot (2).png"] },
])("Notebook references use the final distinct names for $first and $second", ({ first, second, names }) => {
  const files = artifactExports({
    ...base,
    renderer: "notebook@1",
    cells: [
      {
        kind: "code",
        language: "plaintext",
        source: "original code",
        outputs: [
          { kind: "media", source: { ...mediaSource, filename: first }, alt: "Alpha" },
          { kind: "media", source: { ...secondMediaSource, filename: second }, alt: "Bravo" },
          { kind: "media", source: { ...mediaSource, filename: "alias.png" }, alt: "Repeat" },
        ],
      },
    ],
  })
  const file = files[0]!
  const notebook = JSON.parse("text" in file ? file.text : "")
  expect({
    references: notebook.cells[0].outputs.map(
      (output: { data: Record<string, string> }) => output.data["text/markdown"],
    ),
    files: files.slice(1),
  }).toEqual({
    references: [
      `![Alpha](<${encodeURIComponent(names[0]!)}>)`,
      `![Bravo](<${encodeURIComponent(names[1]!)}>)`,
      `![Repeat](<${encodeURIComponent(names[0]!)}>)`,
    ],
    files: [
      { filename: names[0], mime: mediaSource.mime, url: mediaSource.url },
      { filename: names[1], mime: secondMediaSource.mime, url: secondMediaSource.url },
    ],
  })
})

test("Presentation references match both distinct companion downloads", () => {
  expect(
    artifactExports({
      ...base,
      renderer: "presentation@1",
      aspectRatio: "16:9",
      slides: [
        {
          id: "alpha",
          title: "Alpha",
          markdown: "Original alpha",
          image: { ...mediaSource, filename: "plot.png" },
          imageAlt: "Alpha",
          notes: "Alpha notes",
        },
        {
          id: "bravo",
          title: "Bravo",
          markdown: "Original bravo",
          image: { ...secondMediaSource, filename: "plot.png" },
          imageAlt: "Bravo",
          notes: "Bravo notes",
        },
      ],
    }),
  ).toEqual([
    {
      filename: "Acceptance.md",
      mime: "text/markdown",
      text: "# Alpha\n\nOriginal alpha\n\n![Alpha](<plot.png>)\n\n```text\nAlpha notes\n```\n\n---\n\n# Bravo\n\nOriginal bravo\n\n![Bravo](<plot%20(2).png>)\n\n```text\nBravo notes\n```",
    },
    { filename: "plot.png", mime: mediaSource.mime, url: mediaSource.url },
    { filename: "plot (2).png", mime: secondMediaSource.mime, url: secondMediaSource.url },
  ])
})

test.each([
  "Plain notes",
  "逐项核对备注：流水号是带前导零的记录身份。\n\t0007不是自动展示序号。\n原文 <核对> & \"确认\"。",
  "\n\n保留空行 Café / CAFÉ / Cafe\u0301\n\n\t引号\"、反斜线\\与+\n\n",
  "<div>原文 &copy;</div>\n# 原始标题\n**原始标点**\n[原文](file.md)",
  "```\n原文围栏\n`````\n尾行",
  "原文 `inline` 与 ```````` 长围栏\n~~~\n末行",
  " \t \n\t\n ",
])("Presentation Markdown serializes original notes as one literal text value: %j", (notes) => {
  const [file] = artifactExports({
    ...base,
    renderer: "presentation@1",
    aspectRatio: "16:9",
    slides: [{ id: "original", title: "Original slide", markdown: "**Authored Markdown**", notes }],
  })
  if (!file || !("text" in file)) throw new Error("Presentation Markdown export is unavailable")
  const tokens = lexer(file.text)
  expect(tokens.filter((token): token is Tokens.Code => token.type === "code").map((token) => ({ language: token.lang, text: token.text })))
    .toEqual([{ language: "text", text: notes }])
  expect(tokens.filter((token): token is Tokens.Paragraph => token.type === "paragraph").map((token) => token.text)).toEqual(["**Authored Markdown**"])
})

test("Media references retain the first canonical download name for a repeated URL", () => {
  const files = artifactExports(
    {
      ...base,
      renderer: "notebook@1",
      cells: [
        {
          kind: "code",
          language: "plaintext",
          source: "original code",
          outputs: [{ kind: "media", source: { ...mediaSource, filename: "alias.png" }, alt: "Original" }],
        },
      ],
    },
    [{ filename: "original.png", mime: mediaSource.mime, url: mediaSource.url }],
  )
  const notebook = JSON.parse("text" in files[1]! ? files[1].text : "")
  expect({
    original: files[0],
    count: files.length,
    reference: notebook.cells[0].outputs[0].data["text/markdown"],
  }).toEqual({
    original: { filename: "original.png", mime: mediaSource.mime, url: mediaSource.url },
    count: 2,
    reference: "![Original](<original.png>)",
  })
})

test("Export collision suffixes preserve names already declared by the delivery", () => {
  const files = artifactExports(
    {
      ...base,
      renderer: "notebook@1",
      cells: [
        {
          kind: "code",
          language: "plaintext",
          source: "original code",
          outputs: [
            { kind: "media", source: { ...mediaSource, filename: "plot.png" }, alt: "Alpha" },
            { kind: "media", source: { ...secondMediaSource, filename: "plot.png" }, alt: "Bravo" },
          ],
        },
      ],
    },
    [{ filename: "plot (2).png", mime: "image/png", url: "/resources/declared-plot.png" }],
  )
  expect(files.map((file) => file.filename)).toEqual(["plot (2).png", "Acceptance.ipynb", "plot.png", "plot (3).png"])
})

test("Spreadsheet exports retain every sheet under distinct sanitized filenames", () => {
  const files = artifactExports({
    ...base,
    renderer: "spreadsheet@1",
    editable: false,
    sheets: ["Data:raw", "Data?raw", "Data_raw (2)"].map((name, index) => ({
      id: `sheet-${index}`,
      name,
      rowCount: 1,
      columnCount: 1,
      frozenRows: 0,
      frozenColumns: 0,
      cells: [{ address: "A1", value: index + 1 }],
    })),
  })
  expect(files).toEqual([
    { filename: "Acceptance - Data_raw.csv", mime: "text/csv;charset=utf-8", text: '"1"' },
    { filename: "Acceptance - Data_raw (3).csv", mime: "text/csv;charset=utf-8", text: '"2"' },
    { filename: "Acceptance - Data_raw (2).csv", mime: "text/csv;charset=utf-8", text: '"3"' },
  ])
})

test("Spreadsheet value exports preserve literal blanks and cached formula results", () => {
  expect(artifactExports({
    ...base,
    renderer: "spreadsheet@1",
    editable: true,
    sheets: [{
      id: "records",
      name: "Records",
      rowCount: 2,
      columnCount: 2,
      frozenRows: 0,
      frozenColumns: 0,
      cells: [
        { address: "A1", value: null },
        { address: "B1", value: "Double" },
        { address: "A2", value: 12.5 },
        { address: "B2", formula: "=A2*2", computed: 25 },
      ],
    }],
  })).toEqual([{ filename: "Acceptance - Records.csv", mime: "text/csv;charset=utf-8", text: '"","Double"\r\n"12.5","25"' }])
})

test.each(mediaReferences)(
  "Notebook image export preserves $filename and its plain label",
  ({ filename, alt, reference }) => {
    const files = artifactExports({
      ...base,
      renderer: "notebook@1",
      cells: [
        {
          kind: "code",
          language: "plaintext",
          source: "display only",
          outputs: [{ kind: "media", source: { ...mediaSource, filename }, alt }],
        },
      ],
    })
    const file = files[0]!
    const notebook = JSON.parse("text" in file ? file.text : "")
    expect({ media: notebook.cells[0].outputs, downloads: files.slice(1) }).toEqual({
      media: [{ output_type: "display_data", metadata: {}, data: { "text/markdown": `!${reference}` } }],
      downloads: [{ filename, mime: mediaSource.mime, url: mediaSource.url }],
    })
  },
)

test.each([
  ["image/png", "plot.png", "![Plot](<plot.png>)"],
  ["IMAGE/SVG+XML; charset=utf-8", "plot.svg", "![Plot](<plot.svg>)"],
  [" image/jpeg ", "plot.jpg", "![Plot](<plot.jpg>)"],
  ["audio/wav", "recording.wav", "[Plot](<recording.wav>)"],
  ["video/mp4", "recording.mp4", "[Plot](<recording.mp4>)"],
  ["application/pdf", "report.pdf", "[Plot](<report.pdf>)"],
  ["application/octet-stream", "original.bin", "[Plot](<original.bin>)"],
])("Notebook %s outputs use their declared media presentation and original companion", (mime, filename, reference) => {
  const files = artifactExports({
    ...base,
    renderer: "notebook@1",
    cells: [{ kind: "code", language: "python", source: "actual_source()", executionCount: 0,
      outputs: [{ kind: "media", source: { ...mediaSource, mime, filename }, alt: "Plot" }] }],
  })
  const notebook = JSON.parse("text" in files[0]! ? files[0].text : "")
  expect({ cell: notebook.cells[0], companions: files.slice(1) }).toEqual({
    cell: { id: "cell-0", cell_type: "code", metadata: { language: "python" }, source: "actual_source()", execution_count: 0,
      outputs: [{ output_type: "display_data", metadata: {}, data: { "text/markdown": reference } }] },
    companions: [{ filename, mime, url: mediaSource.url }],
  })
})

test.each(mediaReferences)(
  "Presentation media export preserves $filename and its plain label",
  ({ filename, alt, reference }) => {
    expect(
      artifactExports({
        ...base,
        renderer: "presentation@1",
        aspectRatio: "16:9",
        slides: [
          {
            id: "slide1",
            title: "Slide",
            markdown: "Authored body",
            notes: "Original notes",
            image: { ...mediaSource, filename },
            imageAlt: alt,
          },
        ],
      }),
    ).toEqual([
      {
        filename: "Acceptance.md",
        mime: "text/markdown",
        text: `# Slide\n\nAuthored body\n\n!${reference}\n\n\`\`\`text\nOriginal notes\n\`\`\``,
      },
      { filename, mime: mediaSource.mime, url: mediaSource.url },
    ])
  },
)
test("documents and edited code export their actual text and useful filenames", () => {
  expect(artifactExports({ ...base, renderer: "document@1", markdown: "# Delivery\n\nReady" })).toEqual([
    { filename: "Acceptance.md", mime: "text/markdown", text: "# Delivery\n\nReady" },
  ])
  expect(
    artifactExports({
      ...base,
      renderer: "code@1",
      language: "python",
      filename: "demo.py",
      source: "print(42)",
      editable: true,
    }),
  ).toEqual([{ filename: "demo.py", mime: "text/plain", text: "print(42)" }])
  expect(artifactFilename("folder/ready:report.txt")).toBe("ready_report.txt")
})

test("CSV preserves multiline cells, quotes, numbers and literal formula-like text", () => {
  expect(artifactCSV([["a,b", 'say "hello"', "line1\nline2", -2, "=SUM(A1)", null]])).toBe(
    '"a,b","say ""hello""","line1\nline2","-2","\'=SUM(A1)",""',
  )
  const output = artifactExports({
    ...base,
    renderer: "table@1",
    columns: [{ id: "n", label: "Name", dataType: "string" }],
    rows: [{ n: "One" }],
  })[0]
  expect(output).toEqual({ filename: "Acceptance.csv", mime: "text/csv;charset=utf-8", text: '"Name"\r\n"One"' })
})

test("attachment exports retain their canonical bytes locator and name", () => {
  const source = {
    filename: "report.pdf",
    mime: "application/pdf",
    url: "/attachment/project/report.pdf",
    sha: "a".repeat(64),
    size: 400,
  }
  expect(artifactExports({ ...base, renderer: "file-preview@1", kind: "pdf", source })).toEqual([
    { filename: "report.pdf", mime: "application/pdf", url: source.url },
  ])
  const locator = { kind: "interactive", sessionID: "ses_s", messageID: "msg_m", artifactID: "art_doc", renderer: "file-preview@1" } as const
  expect(formatArtifactSpaceQuoteForChat({
    item: { title: base.title, locator, sourceKind: "interactive", sourceDownload: null },
    published: { ...base, renderer: locator.renderer, kind: "pdf", source },
  })).toEqual({ filename: source.filename, url: source.url })
  const original = {
    filename: "交接单.docx",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    url: "/attachment/prj_review/original.docx",
  }
  expect(formatPublishedArtifactQuote({
    id: locator.artifactID, sessionID: locator.sessionID, messageID: locator.messageID,
    timeCreated: 1, timeUpdated: 1,
    payload: { ...base, renderer: locator.renderer, kind: "pdf", source },
    downloads: [original],
  })).toEqual({ filename: original.filename, url: original.url })
})

test("notebooks export a standard notebook with actual cells and outputs", () => {
  const [file] = artifactExports({
    ...base,
    renderer: "notebook@1",
    cells: [
      {
        kind: "code",
        language: "python",
        source: "print(2)",
        executionCount: 1,
        outputs: [{ kind: "text", text: "2\n" }],
      },
    ],
  })
  const notebook = JSON.parse("text" in file ? file.text : "")
  expect(file.filename).toBe("Acceptance.ipynb")
  expect(notebook).toEqual({
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {},
    cells: [
      {
        id: "cell-0",
        cell_type: "code",
        metadata: { language: "python" },
        source: "print(2)",
        execution_count: 1,
        outputs: [{ output_type: "display_data", metadata: {}, data: { "text/plain": "2\n" } }],
      },
    ],
  })
})

test("notebook exports preserve declared standard streams and rich display outputs", () => {
  const [file] = artifactExports({
    ...base,
    renderer: "notebook@1",
    cells: [
      {
        kind: "code",
        language: "python",
        source: "run_summary()",
        executionCount: 2,
        outputs: [
          { kind: "text", name: "stdout", text: "结果\n" },
          { kind: "text", name: "stderr", text: "诊断\n" },
          { kind: "text", text: "Display text" },
          { kind: "markdown", markdown: "**Summary**" },
        ],
      },
    ],
  })
  const notebook = JSON.parse("text" in file ? file.text : "")
  expect(notebook.cells[0]).toEqual({
    id: "cell-0",
    cell_type: "code",
    metadata: { language: "python" },
    source: "run_summary()",
    execution_count: 2,
    outputs: [
      { output_type: "stream", name: "stdout", text: "结果\n" },
      { output_type: "stream", name: "stderr", text: "诊断\n" },
      { output_type: "display_data", metadata: {}, data: { "text/plain": "Display text" } },
      { output_type: "display_data", metadata: {}, data: { "text/markdown": "**Summary**" } },
    ],
  })
})

test("MCP exports actual completed result text and data", () => {
  const payload = {
    ...base,
    renderer: "mcp-app@1",
    resource: {
      uri: "ui://reports/summary", html: "<main></main>", metadata: {},
      mimeType: "text/html;profile=mcp-app", sha: "a".repeat(64),
    },
    server: { id: "reports", authority: { kind: "configured" }, configDigest: "b".repeat(64) },
    tool: {
      name: "summary", definition: { name: "summary", inputSchema: { type: "object" } },
      lifecycle: {
        status: "completed",
        input: {},
        result: { content: [{ type: "text", text: "Ready\nTwo files" }], structuredContent: { count: 2 } },
      },
    },
  } satisfies InteractiveArtifactPayload
  expect(artifactExports(payload)).toEqual([
    { filename: "Acceptance.txt", mime: "text/plain", text: "Ready\nTwo files" },
    { filename: "Acceptance.json", mime: "application/json", text: '{\n  "count": 2\n}' },
  ])
})

test.each([
  ["plain Unicode", "就绪\nOpen source\n", "就绪\nOpen source\n"],
  ["SGR colors", "\u001b[32mReady\u001b[0m\n", "Ready\n"],
  ["BEL title", "\u001b]0;Project title\u0007Ready\n", "Ready\n"],
  ["ST title", "\u001b]0;Project title\u001b\\Ready\n", "Ready\n"],
  ["ST hyperlink", "\u001b]8;;https://example.com\u001b\\Open source\u001b]8;;\u001b\\\n", "Open source\n"],
  ["BEL hyperlink", "\u001b]8;;https://example.com\u0007开源\u001b]8;;\u0007\n", "开源\n"],
  ["8-bit CSI", "\u009b32mReady\u009b0m\n", "Ready\n"],
  ["empty transcript", "", ""],
])("terminal TXT exports the complete visible transcript for %s", (_name, output, text) => {
  expect(artifactExports({ ...base, renderer: "terminal@1", output, columns: 100, rows: 10 })).toEqual([
    { filename: "Acceptance.txt", mime: "text/plain", text },
  ])
})
