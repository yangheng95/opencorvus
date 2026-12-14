import { expect, test } from "bun:test"
import { parse } from "es-module-lexer/js"
import { projectModules } from "../src/utils/project-modules"

function dependencies(source: string) {
  return parse(source)[0].map(item => item.specifier)
}

test.each(["D:\\项目", "/work/project", "\\\\host\\share\\project"])("relative modules share re-exports, cycles and dynamic imports in %s", async directory => {
  const files = new Map([
    ["lib/api.js", "export * from './core.mjs'; export const later = () => import(/* async */ '../data/read.js')"],
    ["lib/core.mjs", "import './api.js'; export { read } from '../data/read.js'"],
    ["data/read.js", "export const read = () => 3"],
  ])
  const reads: string[] = []
  const graph = await projectModules(
    [{ src: "lib/api.js" }, { source: "import './lib/core.mjs'; import './data/read.js'" }],
    { directory, path: "entry.js" },
    async path => {
      reads.push(path)
      return files.get(path)!
    },
  )
  const [api, inline] = graph.roots
  const [core, data] = dependencies(inline!)
  expect(reads).toEqual(["lib/api.js", "lib/core.mjs", "data/read.js"])
  expect(graph.modules.size).toBe(3)
  expect(dependencies(graph.modules.get(api!)!)).toEqual([core, data])
  expect(dependencies(graph.modules.get(core!)!)).toEqual([api, data])
})

test("module instances distinguish URL variants and normalize paths across entries", async () => {
  const graph = await projectModules([
    { src: "./a.js?lang=zh" }, { src: "dir/../a.js?lang=zh" }, { src: "./a.js?lang=en" },
    { src: "a.js?lang=zh#one" }, { src: "./b.js" },
  ], { directory: "/work", path: "main.js" }, async () => "export let value = 0")
  expect(graph.roots[0]).toBe(graph.roots[1])
  expect(new Set(graph.roots)).toEqual(new Set(graph.modules.keys()))
  expect(graph.modules.size).toBe(4)
})

test("literal imports are discoverable beside computed expressions and report failed file identities", async () => {
  const missing = new Error("unavailable module")
  const graph = await projectModules([{ source: [
    "import './ok.js'; import 'pkg'; import('../outside.js')",
    "const path = import.meta.url; import(`./locales/${lang}.js`); import('./maybe.js')",
    "const example = \"import './comment.js'\"",
  ].join("\n") }], { directory: "/work", path: "entry.js" }, async path => {
    if (path === "maybe.js") throw missing
    return "export default 42"
  })
  expect(graph.modules.size).toBe(1)
  expect(graph.failures.size).toBe(2)
  expect(graph.failures.get("maybe.js")).toBe(missing)
  expect(graph.failures.get("../outside.js")).toBeInstanceOf(TypeError)
})
