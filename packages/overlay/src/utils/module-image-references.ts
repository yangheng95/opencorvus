import { parse } from "acorn"
import { simple } from "acorn-walk"
import { analyze } from "eslint-scope"

/** Only replace the literal argument. Keep the URL object and all its consumers intact. */
export function moduleImageReferences(source: string) {
  const tree = parse(source, { ecmaVersion: "latest", sourceType: "module", ranges: true })
  const { globalScope } = analyze(tree as Parameters<typeof analyze>[0], { ecmaVersion: 2026, sourceType: "module" })
  // Unresolved references are individual identifier nodes, so a local URL
  // binding in one function doesn't mask a browser URL used elsewhere.
  const constructors = new Set(globalScope.through.filter(ref => ref.identifier.name === "URL").map(ref => ref.identifier))
  const refs: { start: number; end: number; url: string }[] = []
  if (!constructors.size) return refs
  simple(tree, {
    NewExpression(node) {
      if (node.callee.type !== "Identifier" || !constructors.has(node.callee) || node.arguments.length !== 2) return
      const [value, base] = node.arguments
      if (base.type !== "MemberExpression" || base.computed || base.optional ||
          base.property.type !== "Identifier" || base.property.name !== "url" ||
          base.object.type !== "MetaProperty" || base.object.meta.name !== "import" ||
          base.object.property.name !== "meta") return
      const url = value.type === "Literal" ? value.value
        : value.type === "TemplateLiteral" && !value.expressions.length ? value.quasis[0]!.value.cooked
        : undefined
      if (typeof url !== "string") return
      refs.push({ start: value.start, end: value.end, url })
    },
  })
  return refs
}
