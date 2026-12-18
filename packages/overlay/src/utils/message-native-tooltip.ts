const SVG_NAMESPACE = "http://www.w3.org/2000/svg"

function isSvgTitle(node: Element): boolean {
  return node.namespaceURI === SVG_NAMESPACE && node.localName === "title"
}

function shouldKeepNativeTitle(element: Element): boolean {
  return element.tagName.toLowerCase() === "iframe"
}

/** Remove browser-native OS tooltip sources (`title` attributes on non-iframe
 * elements and SVG `<title>` nodes) inside a message subtree while preserving
 * `aria-label` and custom design-system tooltips. */
function stripNativeTooltipsInSubtree(root: Node): void {
  if (root.nodeType !== 1 && root.nodeType !== 11) return
  if (root.nodeType === 1) {
    const element = root as Element
    if (isSvgTitle(element)) {
      element.remove()
      return
    }
    if (!shouldKeepNativeTitle(element) && element.hasAttribute("title")) {
      element.removeAttribute("title")
    }
  }
  const container = root as ParentNode
  for (const element of Array.from(container.querySelectorAll("[title]"))) {
    if (!shouldKeepNativeTitle(element)) element.removeAttribute("title")
  }
  for (const svgTitle of Array.from(container.querySelectorAll("svg title"))) {
    if (isSvgTitle(svgTitle)) svgTitle.remove()
  }
}

/** Continuously suppress OS native tooltips within a conversation message
 * container, covering both rendered message components and third-party library
 * DOM (e.g. Mermaid SVG, CodeMirror, Vega, MapLibre, Xterm). */
export function suppressMessageNativeTooltips(container: HTMLElement): () => void {
  stripNativeTooltipsInSubtree(container)
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes") {
        const target = record.target
        if (target.nodeType === 1) {
          const element = target as Element
          if (!shouldKeepNativeTitle(element) && element.hasAttribute("title")) {
            element.removeAttribute("title")
          }
        }
        continue
      }
      for (const added of record.addedNodes) {
        stripNativeTooltipsInSubtree(added)
      }
    }
  })
  observer.observe(container, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["title"],
  })
  return () => observer.disconnect()
}
