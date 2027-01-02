import { parseFragment, type DefaultTreeAdapterMap } from "parse5"
import { externalUrl } from "./external-url"
import { markdownSections } from "./markdown-section"
import { deletedText, taskMarker } from "./quotation-selection"

type Node = string | {
  tag: string
  children: Node[]
  href?: string
  id?: string
  start?: number
  image?: { reference: string; alt: string }
}
type Source = { html: string; images?: readonly string[] }
const semantic = new Set("h1 h2 h3 h4 h5 h6 p ol ul li blockquote pre code table thead tbody tfoot tr th td strong em b i del s br hr a img".split(" "))
const heading = /^h[1-6]$/
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;")

export function documentOutputTree(blocks: readonly Source[]) {
  const headings: Exclude<Node, string>[] = []
  const images = new Map<string, string>()
  function rebuild(node: DefaultTreeAdapterMap["childNode"], block: Source): Node[] {
    if (node.nodeName === "#text" && "value" in node) return [node.value]
    if (!("tagName" in node) || node.namespaceURI !== "http://www.w3.org/1999/xhtml") return []
    const tag = node.tagName
    const attr = (name: string) => node.attrs.find(a => a.name === name)?.value
    if (tag === "input" && attr("type") === "checkbox") return [taskMarker(attr("checked") !== undefined)]
    const children = () => node.childNodes.flatMap(child => rebuild(child, block))
    if (tag === "button" && attr("data-image-preview-trigger") !== undefined)
      return node.childNodes.flatMap(child => "tagName" in child && child.tagName === "img" ? rebuild(child, block) : [])
    if (tag === "div" && attr("class") === "md-code-toolbar") return []
    const mathSource = attr("data-math-source")
    if (mathSource !== undefined) {
      return tag === "div"
        ? [{ tag: "p", children: [{ tag: "code", children: [mathSource] }] }]
        : [{ tag: "code", children: [mathSource] }]
    }
    if (tag === "span" || tag === "div") return children()
    if (!semantic.has(tag)) return []
    if (tag === "img") {
      const src = attr("src") ?? ""
      const reference = block.images ? block.images[Number(/^output-image-(\d+)$/.exec(src)?.[1]) - 1] ?? "" : src
      const alt = attr("alt") ?? ""
      images.set(reference, alt)
      return [{ tag, image: { reference, alt }, children: [] }]
    }
    const item: Exclude<Node, string> = { tag, children: children() }
    if (heading.test(tag)) headings.push(item)
    if (tag === "ol" && /^\d{1,9}$/.test(attr("start") ?? "")) item.start = Number(attr("start"))
    if (tag === "a") {
      const resource = attr("data-api-resource-url")
      if (resource && item.children.length === 1 && item.children[0] === resource) return []
      item.href = attr("href")
    }
    return [item]
  }
  const nodes = blocks.flatMap(block => parseFragment(block.html).childNodes.flatMap(node => rebuild(node, block)))
  const label = (node: Node): string => typeof node === "string" ? node : node.image?.alt ?? node.children.map(label).join("")
  const ids = new Set<string>()
  markdownSections(headings.map(label)).forEach(({ fragment }, index) => {
    if (fragment) {
      ids.add(fragment)
      headings[index].id = "section-" + fragment
    }
  })
  function link(href: string) {
    try {
      if (!href.startsWith("#")) return externalUrl(href).href
      const fragment = decodeURIComponent(href.slice(1))
      if (ids.has(fragment)) return "#section-" + encodeURIComponent(fragment)
    } catch { /* Keep only the visible label. */ }
  }
  function output(verified: ReadonlyMap<string, string>, altOnly = false) {
    function render(node: Node): string {
      if (typeof node === "string") return escape(node)
      const { tag, image } = node
      if (image) {
        if (altOnly) return escape(image.alt)
        const src = verified.get(image.reference)
        if (!src || !/^data:image\/(?:png|jpeg|webp);base64,[a-zA-Z0-9+/]+=*$/.test(src))
          throw new Error("unverified-image")
        return '<img src="' + src + '" alt="' + escape(image.alt) + '">'
      }
      const inner = node.children.map(render).join("")
      if (tag === "a") {
        const href = node.href && link(node.href)
        return href ? '<a href="' + escape(href) + '" rel="noopener noreferrer">' + inner + "</a>" : inner
      }
      if (tag === "br" || tag === "hr") return "<" + tag + ">"
      const attributes = node.id ? ' id="' + escape(node.id) + '"' : node.start !== undefined ? ' start="' + node.start + '"' : ""
      return "<" + tag + attributes + ">" + inner + "</" + tag + ">"
    }
    const text = nodes.map(n => typeof n === "string" && !n.trim() ? "" : plain(n)).join("").replace(/\n+$/, "")
    return { html: nodes.map(render).join(""), text }
  }
  return { images, output }
}

function plain(node: Node, depth = 0): string {
  if (typeof node === "string") return node.replace(/\s+/g, " ")
  const { tag, children } = node
  if (node.image) return node.image.alt
  if (tag === "br") return "\n"
  if (tag === "hr") return "\n---\n"
  if (tag === "pre") {
    const literal = (child: Node): string => typeof child === "string" ? child : child.children.map(literal).join("")
    return literal(node) + "\n\n"
  }
  const elements = children.filter(child => typeof child !== "string")
  if (tag === "tr") return elements.map(cell => plain(cell).trim()).join("\t") + "\n"
  if (["table", "thead", "tbody", "tfoot"].includes(tag)) return elements.map(n => plain(n)).join("") + (tag === "table" ? "\n" : "")
  if (tag === "ol" || tag === "ul") {
    const rows = elements.map((child, i) =>
      "  ".repeat(depth) + (tag === "ol" ? (i + (node.start ?? 1)) + ". " : "- ") + plain(child, depth + 1).trim())
    return (depth ? "\n" : "") + rows.join("\n") + "\n"
  }
  const inner = children.map(child => plain(child, depth)).join("")
  if (tag === "del" || tag === "s") return deletedText(inner)
  if (heading.test(tag)) return "#".repeat(Number(tag[1])) + " " + inner.trim() + "\n\n"
  if (tag === "blockquote") return inner.trim().split("\n").map(line => "> " + line).join("\n") + "\n\n"
  return tag === "p" ? inner.trim() + "\n\n" : inner
}

export function standaloneDocument(title: string, locale: string, body: { html: string }) {
  return `<!doctype html><html lang="${escape(locale)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; script-src 'none'">
<meta name="referrer" content="no-referrer"><title>${escape(title)}</title>
<style>
body{font:1rem/1.6 system-ui,sans-serif;margin:2em auto;max-width:74ch;padding:0 1em;overflow-wrap:anywhere}
h1,h2,h3,h4,h5,h6{line-height:1.25;break-after:avoid}
table{border-collapse:collapse;width:100%;table-layout:fixed}
th,td{padding:.4em;border:1px solid;vertical-align:top;overflow-wrap:anywhere}
pre,code{white-space:pre-wrap;overflow-wrap:anywhere}
blockquote{border-inline-start:.2em solid;padding-inline-start:1em;margin-inline:0}
img{max-width:100%;height:auto}
@media print{body{margin:0;max-width:none;padding:0}tr,img{break-inside:avoid}thead{display:table-header-group}p{orphans:3;widows:3}}
</style></head><body>${body.html}</body></html>`
}
