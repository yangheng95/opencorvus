import matter from "gray-matter"
import { dump as dumpYaml, load as loadYaml } from "js-yaml"

const disabledJsEngine = {
  parse: () => {
    throw new Error("JavaScript frontmatter execution is disabled")
  },
  stringify: () => {
    throw new Error("JavaScript frontmatter execution is disabled")
  },
}

const options = {
  engines: {
    yaml: {
      parse: (source: string) => loadYaml(source) ?? {},
      stringify: (data: object) => dumpYaml(data, { noRefs: true }),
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
