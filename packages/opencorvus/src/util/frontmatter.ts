import matter from "gray-matter"
import { JSON_SCHEMA, dump as dumpYaml, load as loadYaml } from "js-yaml"

const disabledJsEngine = {
  parse: () => {
    throw new Error("JavaScript frontmatter execution is disabled")
  },
  stringify: () => {
    throw new Error("JavaScript frontmatter execution is disabled")
  },
}

function ensureFrontmatterRecord(parsed: unknown): Record<string, unknown> {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
  const proto = Object.getPrototypeOf(parsed)
  if (proto !== Object.prototype && proto !== null) return {}
  return parsed as Record<string, unknown>
}

const options = {
  engines: {
    yaml: {
      parse: (source: string) => ensureFrontmatterRecord(loadYaml(source, { schema: JSON_SCHEMA })),
      stringify: (data: object) => dumpYaml(data, { noRefs: true }),
    },
    json: {
      parse: (source: string) => ensureFrontmatterRecord(JSON.parse(source)),
      stringify: (data: object) => JSON.stringify(data, null, 2),
    },
    javascript: disabledJsEngine,
    js: disabledJsEngine,
  },
}

export function parseFrontmatter(source: string) {
  return matter(source, options)
}

export function stringifyFrontmatter(content: string, data: object) {
  return matter.stringify(content, data, options)
}
