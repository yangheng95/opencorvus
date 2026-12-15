import parseSrcset from "@prettier/parse-srcset"
import parseCss from "css-tree/parser"
import walkCss from "css-tree/walker"

export type AssetSyntax = "stylesheet" | "declarations" | "srcset"

type AssetReference = {
  start: number
  end: number
  kind: "image" | "style"
  url: string
  urlFunction?: boolean
}

/** Offsets belong to the decoded value. Leave descriptors and media choices to the browser. */
export function projectAssetReferences(value: string, syntax: AssetSyntax): AssetReference[] {
  if (syntax === "srcset") {
    if (!value.trim()) return []
    return parseSrcset(value).map(({ source }) => ({
      start: source.startOffset,
      end: source.startOffset + source.value.length,
      kind: "image",
      url: source.value,
    }))
  }

  const references: AssetReference[] = []
  const tree = parseCss(value, {
    context: syntax === "declarations" ? "declarationList" : "stylesheet",
    positions: true,
    parseCustomProperty: true,
  })
  walkCss(tree, function (node) {
    if ((node.type !== "Url" && node.type !== "String") || !node.loc) return
    const rule = this.atrule
    const imported = rule?.name.toLowerCase() === "import" &&
      rule.prelude?.type === "AtrulePrelude" && rule.prelude.children.first === node
    const call = this.function?.name.toLowerCase()
    if (node.type === "String" && !imported && call !== "image-set" && call !== "-webkit-image-set") return
    // The parsed value has CSS escapes decoded. Its offsets still refer to
    // the authored string or the entire url(...) expression.
    references.push({
      start: node.loc.start.offset,
      end: node.loc.end.offset,
      kind: imported ? "style" : "image",
      url: node.value,
      urlFunction: node.type === "Url",
    })
  })
  return references
}
