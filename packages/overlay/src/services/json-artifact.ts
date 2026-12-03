import type { InteractiveArtifactPayload } from "./interactive-artifact"
import { parseTree, printParseErrorCode, type Node, type ParseError } from "jsonc-parser"

type TreePayload = Extract<InteractiveArtifactPayload, { renderer: "tree@1" }>

/** Read JSON from source spans so numeric spelling and object members stay intact. */
export function jsonArtifactTree(title: string, source: string): TreePayload {
  const signatureLength = source.startsWith("\uFEFF") ? 1 : 0
  const text = source.slice(signatureLength)
  const errors: ParseError[] = []
  const root = parseTree(text, errors, {
    disallowComments: true,
    allowTrailingComma: false,
    allowEmptyContent: false,
  })
  if (errors.length) {
    const error = errors[0]
    throw new SyntaxError(`${printParseErrorCode(error.error)} at position ${error.offset + signatureLength}`)
  }
  if (!root) throw new SyntaxError(`ValueExpected at position ${signatureLength}`)
  const nodes: TreePayload["nodes"] = []
  const visit = (label: string, value: Node, parentID?: string): void => {
    const id = `json-${nodes.length}`
    const entries =
      value.type === "object"
        ? (value.children ?? []).map(
            (property) => [property.children![0].value as string, property.children![1]] as const,
          )
        : value.type === "array"
          ? (value.children ?? []).map((item, index) => [`[${index}]`, item] as const)
          : undefined
    const description = entries
      ? value.type === "array"
        ? entries.length
          ? "[…]"
          : "[]"
        : entries.length
          ? "{…}"
          : "{}"
      : value.type === "number"
        ? text.slice(value.offset, value.offset + value.length)
        : JSON.stringify(value.value)
    nodes.push({ id, label, ...(parentID ? { parentID } : {}), description })
    for (const [key, item] of entries ?? []) visit(key, item, id)
  }
  visit(title, root)
  return { schemaVersion: "1", renderer: "tree@1", title, nodes, defaultExpandedDepth: 2 }
}
