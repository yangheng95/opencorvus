import { expect, test } from "bun:test"
import type { MarkdownRenderReply, MarkdownRenderRequest } from "../src/services/markdown-render"
import catalog from "../src/i18n/zh-CN.json"
import { documentOutputTree, standaloneDocument } from "../src/utils/document-output-tree"
import { documentHtmlFilename } from "../src/services/artifact-export"
import { projectWebResource } from "../src/utils/server-path"
import { lexMarkdown, renderMarkdownToken } from "../src/utils/markdown"
import { externalUrl } from "../src/utils/external-url"

test("one semantic document produces heading anchors, tasks, code and table text", () => {
  const tree = documentOutputTree([{ html: '<h2 id="x">Plan</h2><h2>Plan</h2><p><a href="#plan-1"><em>Next</em></a></p>' +
    '<ol start="3"><li><input type="checkbox" checked> Done</li><li><input type="checkbox"> Todo</li></ol>' +
    '<div class="md-code"><div class="md-code-toolbar">JS<button>Copy</button></div><pre><code><span>x</span>  &lt; y</code></pre></div>' +
    '<table><tbody><tr><td>A</td><td>B</td></tr></tbody></table>' }])
  expect(tree.output(new Map())).toEqual({
    html: '<h2 id="section-plan">Plan</h2><h2 id="section-plan-1">Plan</h2>' +
      '<p><a href="#section-plan-1" rel="noopener noreferrer"><em>Next</em></a></p>' +
      '<ol start="3"><li>[x] Done</li><li>[ ] Todo</li></ol><pre><code>x  &lt; y</code></pre>' +
      '<table><tbody><tr><td>A</td><td>B</td></tr></tbody></table>',
    text: "## Plan\n\n## Plan\n\nNext\n\n3. [x] Done\n4. [ ] Todo\nx  < y\n\nA\tB",
  })
})

test("rebuilds only approved content and canonical web links", () => {
  const tree = documentOutputTree([{ html: '<form>private</form><button>Open</button><script>run()</script><iframe>embed</iframe>' +
    '<p style="color:red" onclick="run()"><a href="javascript:run()">label</a> <a href="#">local</a> ' +
    '<a href="https://EXAMPLE.com">site</a><br><strong>End</strong></p>' }])
  expect(tree.output(new Map())).toEqual({
    html: '<p>label local <a href="https://example.com/" rel="noopener noreferrer">site</a><br><strong>End</strong></p>',
    text: "label local site\nEnd",
  })
  expect(() => externalUrl("file:///private")).toThrow("Only http(s)")
})

test("binds image ordinals to the authored resource and requires explicit alternative output", () => {
  const reference = "../figures/a%20b.png"
  const tree = documentOutputTree([{ html: '<p><button data-image-preview-trigger="true"><img src="output-image-1" alt="A &amp; B"></button></p>',
    images: [reference] }])
  expect([...tree.images]).toEqual([[reference, "A & B"]])
  expect(projectWebResource(reference, { directory: "D:/work", path: "notes/plan.md" })).toEqual({ path: "figures/a b.png", fragment: "" })
  expect(() => tree.output(new Map())).toThrow("unverified-image")
  expect(tree.output(new Map(), true)).toEqual({ html: "<p>A &amp; B</p>", text: "A & B" })
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lUMZRAAAAABJRU5ErkJggg=="
  const body = tree.output(new Map([[reference, png]]))
  expect(body).toEqual({ html: '<p><img src="' + png + '" alt="A &amp; B"></p>', text: "A & B" })
  expect(standaloneDocument("<Plan>", "zh-CN", body)).toContain("<title>&lt;Plan&gt;</title>")
  expect(documentHtmlFilename("A/B.md")).toBe("A_B.html")
})

test("the full document lexer preserves content beyond the fast preview limit", () => {
  const text = "a".repeat(120_001)
  const tokens = lexMarkdown(text + "\n\n# End", false)
  const blocks = tokens.filter(token => token.type !== "space").map(token => ({ html: renderMarkdownToken(token, false) }))
  const result = documentOutputTree(blocks).output(new Map())
  expect(result.text).toBe(text + "\n\n# End")
  expect(result.html).toContain("<p>" + text + "</p>")
})

test("the Markdown worker preserves image identities across full output batches", async () => {
  const worker = new Worker(new URL("../src/services/markdown-render.worker.ts", import.meta.url).href)
  try {
    const paragraphs = Array.from({ length: 18 }, (_, i) => "段落" + i)
    const request: MarkdownRenderRequest = {
      owner: 3, revision: 7, locale: "zh-CN", localeSeq: 2, catalog, copyIcon: "",
      document: true, output: true, streaming: false, deferCode: false, userInput: false,
      text: ["![图一](a.png)", ...paragraphs, "![图二](file:///blocked.png)"].join("\n\n"),
    }
    const blocks: { html: string; images?: string[] }[] = []
    const done = Promise.withResolvers<MarkdownRenderReply>()
    worker.onerror = event => done.reject(new Error(event.message))
    worker.onmessage = ({ data }: MessageEvent<MarkdownRenderReply>) => {
      if (data.error || data.start !== blocks.length) return done.reject(new Error(data.error || "missing-block"))
      for (const block of data.html) {
        if (typeof block === "string" || "code" in block) return done.reject(new Error("missing-document-metadata"))
        blocks.push(block)
      }
      if (data.done) done.resolve(data)
    }
    worker.postMessage(request)
    const reply = await done.promise
    expect([reply.owner, reply.revision, blocks.length]).toEqual([3, 7, 20])
    const tree = documentOutputTree(blocks)
    expect([...tree.images]).toEqual([["a.png", "图一"], ["file:///blocked.png", "图二"]])
    expect(tree.output(new Map(), true).text).toBe(["图一", ...paragraphs, "图二"].join("\n\n"))
  } finally {
    worker.terminate()
  }
}, 20_000)
