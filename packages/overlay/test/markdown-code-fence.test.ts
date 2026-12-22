import { expect, test } from "bun:test"
import { installIconHtmlRenderer } from "../src/utils/icon-html"
import { setLocale } from "../src/utils/i18n"
import { renderMarkdown, resolveCodeFenceLanguage } from "../src/utils/markdown"
import { installRealOverlayI18n } from "./fixtures/i18n"

test("preserves declared fence language for unregistered languages while enabling hljs for registered ones", () => {
  expect(resolveCodeFenceLanguage("mermaid")).toEqual({
    displayLanguage: "mermaid",
    highlightLanguage: null,
  })
  expect(resolveCodeFenceLanguage("toml title=Cargo.toml")).toEqual({
    displayLanguage: "toml",
    highlightLanguage: null,
  })
  expect(resolveCodeFenceLanguage("ts")).toEqual({
    displayLanguage: "ts",
    highlightLanguage: "ts",
  })
  expect(resolveCodeFenceLanguage("   ")).toEqual({
    displayLanguage: "",
    highlightLanguage: null,
  })
})

test("renders unregistered fenced languages with declared label and escaped code body", async () => {
  installRealOverlayI18n()
  await setLocale("en-US")
  const restoreIcon = installIconHtmlRenderer((name) => `<svg data-icon="${name}"></svg>`)
  try {
    const mermaidHtml = renderMarkdown("```mermaid\nflowchart LR\n  A --> B\n```")
    expect(mermaidHtml).toContain('data-lang="mermaid"')
    expect(mermaidHtml).toContain('<span class="md-code-lang">mermaid</span>')
    expect(mermaidHtml).toContain('<pre><code class="">flowchart LR\n  A --&gt; B</code></pre>')

    const tsHtml = renderMarkdown("```ts\nconst x = 1\n```")
    expect(tsHtml).toContain('data-lang="ts"')
    expect(tsHtml).toContain('<code class="hljs language-ts">')
  } finally {
    restoreIcon()
  }
})
