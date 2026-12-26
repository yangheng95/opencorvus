import type { InteractiveArtifactPayload } from "./interactive-artifact"
import { parseTree, printParseErrorCode, type Node, type ParseError } from "jsonc-parser"

type TreePayload = Extract<InteractiveArtifactPayload, { renderer: "tree@1" }>

export type JsonSourceValue =
  | { type: "object" | "array"; entries: [string, JsonSourceValue][]; source: string }
  | { type: "number" | "string" | "boolean" | "null"; value: string | boolean | null; source: string }

/** Object entries are ordered occurrences, including repeated names. Numbers never pass through Number. */
export function parseJsonSource(source: string): JsonSourceValue {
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
  function read(node: Node): JsonSourceValue {
    const source = text.slice(node.offset, node.offset + node.length)
    switch (node.type) {
      case "object":
        return { type: "object", source, entries: (node.children ?? []).map(property =>
          [property.children![0].value as string, read(property.children![1])]) }
      case "array":
        return { type: "array", source, entries: (node.children ?? []).map((item, index) => [String(index), read(item)]) }
      case "number":
        return { type: "number", source, value: source }
      case "string":
      case "boolean":
      case "null":
        return { type: node.type, source, value: node.value as string | boolean | null }
      case "property":
        throw new SyntaxError("Unexpected property outside an object")
    }
  }
  return read(root)
}

export function jsonArtifactTree(title: string, source: string): TreePayload {
  const nodes: TreePayload["nodes"] = []
  const visit = (label: string, value: JsonSourceValue, parentID?: string): void => {
    const id = `json-${nodes.length}`
    const description = "entries" in value
      ? value.type === "array" ? value.entries.length ? "[…]" : "[]" : value.entries.length ? "{…}" : "{}"
      : value.source
    nodes.push({ id, label, ...(parentID ? { parentID } : {}), description })
    if ("entries" in value) {
      for (const [key, item] of value.entries) visit(value.type === "array" ? `[${key}]` : key, item, id)
    }
  }
  visit(title, parseJsonSource(source))
  return { schemaVersion: "1", renderer: "tree@1", title, nodes, defaultExpandedDepth: 2 }
}
