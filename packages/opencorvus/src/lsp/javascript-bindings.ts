import type { LspDiagnostic } from "./client"

// Bound synchronous parser work on the write path. Language servers still
// receive the full document, including large bundles and unsupported dialects.
export const MAX_BINDING_SOURCE_CHARS = 64 * 1024

export function supportsBindingDiagnostics(extension: string) {
  return extension === ".js" || extension === ".mjs" || extension === ".cjs"
}

export async function javascriptBindingDiagnostics(extension: string, content: string): Promise<LspDiagnostic[] | undefined> {
  if (!supportsBindingDiagnostics(extension) || content.length > MAX_BINDING_SOURCE_CHARS) return
  const [{ parse }, { analyze }] = await Promise.all([import("acorn"), import("eslint-scope")])
  const commonjs = extension === ".cjs"
  const sourceType = commonjs ? "script" : "module"
  const tree = parse(content, {
    ecmaVersion: "latest",
    sourceType,
    allowReturnOutsideFunction: commonjs,
    ranges: true,
    locations: true,
  })
  // Named exports link bindings without reading their values.
  const exports = new Set<object>()
  for (const item of tree.body) {
    if (item.type !== "ExportNamedDeclaration") continue
    for (const specifier of item.specifiers) exports.add(specifier.local)
  }
  const { scopes } = analyze(tree as Parameters<typeof analyze>[0], { ecmaVersion: 2026, sourceType, nodejsScope: commonjs })
  const diagnostics: LspDiagnostic[] = []
  for (const scope of scopes) {
    for (const ref of scope.references) {
      const variable = ref.resolved
      // Source order across scopes does not imply execution order. In
      // particular a closure may first run long after the declaration.
      if (ref.init || variable?.scope !== scope || variable.defs.length !== 1) continue
      const [def] = variable.defs
      if (def?.type !== "Variable" || (def.parent.kind !== "let" && def.parent.kind !== "const")) continue
      const id = ref.identifier
      if (exports.has(id) || !id.range || !id.loc || !def.name.range || !def.name.loc) continue
      const offset = id.range[0]
      const initializer = def.node.init?.range
      if (offset >= def.name.range[0] && !(initializer && offset >= initializer[0] && offset < initializer[1])) continue
      const { start, end } = id.loc
      const declaration = def.name.loc.start
      diagnostics.push({
        range: {
          start: { line: start.line - 1, character: start.column },
          end: { line: end.line - 1, character: end.column },
        },
        severity: 1,
        source: "JavaScript",
        code: "lexical-initialization",
        message: `Cannot access '${id.name}' before initialization (declared at ${declaration.line}:${declaration.column + 1}).`,
      })
    }
  }
  return diagnostics
}
