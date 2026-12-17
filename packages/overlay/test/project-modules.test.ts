import { expect, test } from "bun:test"
import { parse } from "es-module-lexer/js"
import { projectModules, projectScriptImages } from "../src/utils/project-modules"

test.each(["D:\\项目", "/work/project", "\\\\host\\share\\project"])("joined literal segments qualify declared nested image paths in %s", async directory => {
  const images = await projectScriptImages([
    { sourceType: "json", source: JSON.stringify(["甲 #1/票面.jpg", "乙/票面.jpg"]) },
    { sourceType: "script", source: "const locate = path => '../' + ['资料 #A', '本期', ...path.split('/')].map(encodeURIComponent).join('/')" },
    { sourceType: "module", source: "export const lookup = file => ['archive', 'v2.0', file].join('/')" },
  ], { directory, path: "review/index.html" })
  const roots = images!.directories
  expect(roots).toEqual(["../%E8%B5%84%E6%96%99%20%23A/%E6%9C%AC%E6%9C%9F/", "archive/v2.0/"])
  expect(images!.names).toEqual(["乙/票面.jpg", "甲 %231/票面.jpg"])
  expect(images!.resolve(2)).toEqual({ path: "资料 #A/本期/乙/票面.jpg", fragment: "" })
  expect(images!.resolve(3)).toEqual({ path: "资料 #A/本期/甲 #1/票面.jpg", fragment: "" })
  expect(images!.resolve(5)).toEqual({ path: "review/archive/v2.0/甲 #1/票面.jpg", fragment: "" })
})

test.each(["D:\\项目", "/work/project", "\\\\host\\share\\project"])("script image names resolve against the document in %s", async directory => {
  const scripts = [
    { sourceType: "script", source: "const records = ['图%20A.JPG', './图%20A.JPG', '../plan.svg?v=1#东', 'https://example.org/a.jpg']" },
    { sourceType: "module", source: "export const detail = `../plan.svg?v=1#西`, icon = '\\u56fe.png', variable = `item-${id}.jpg`" },
    { sourceType: "script", source: "const other = ['../../outside.png', 'x%2fy.png', 'report.txt']; // 'sample.jpg'" },
  ] as const
  const images = await projectScriptImages([...scripts], { directory, path: "gallery/index.html" })
  expect(images!.names.map((name, index) => ({ name, ...images!.resolve(index) }))).toEqual([
    { name: "../plan.svg?v=1#东", path: "plan.svg", fragment: "#%E4%B8%9C" },
    { name: "../plan.svg?v=1#西", path: "plan.svg", fragment: "#%E8%A5%BF" },
    { name: "图%20A.JPG", path: "gallery/图 A.JPG", fragment: "" },
    { name: "图.png", path: "gallery/图.png", fragment: "" },
  ])
})

test.each(["D:\\项目", "/work/project", "\\\\host\\share\\project"])("linked originals supply exact image names to scripts in %s", async directory => {
  const images = await projectScriptImages([
    { sourceType: "script", source: "const selected = sources[region]" },
  ], { directory, path: "review/index.html" }, undefined, [
    { href: "./图/北/区域%20%231.png", path: "review/图/北/区域 #1.png", fragment: "" },
    { href: "图/南/区域%20%231.png", path: "review/图/南/区域 #1.png", fragment: "" },
    { href: "../map.svg?v=1#西", path: "map.svg", fragment: "#%E8%A5%BF" },
    { href: "grid.json", path: "review/grid.json", fragment: "" },
  ])
  expect(images!.names.map((name, index) => ({ name, ...images!.resolve(index) }))).toEqual([
    { name: "../map.svg?v=1#西", path: "map.svg", fragment: "#%E8%A5%BF" },
    { name: "图/北/区域%20%231.png", path: "review/图/北/区域 #1.png", fragment: "" },
    { name: "图/南/区域%20%231.png", path: "review/图/南/区域 #1.png", fragment: "" },
  ])
})

test.each(["D:\\项目", "/work/project", "\\\\host\\share\\project"])("inline JSON image values share the script index in %s", async directory => {
  const images = await projectScriptImages([
    { sourceType: "json", source: '["incomplete.jpg",]' },
    { sourceType: "json", source: JSON.stringify({
      "label.jpg": "Gallery",
      layers: [{ src: "./原件/tile.jpg" }, { variants: [null, 5, "../副本/tile.jpg", "图%20标.svg?v=3#东"] }],
    }) },
    { sourceType: "script", source: "const image = '原件/tile.jpg'; const folder = './icons/'" },
  ], { directory, path: "review/index.html" })
  expect(images!.names.map((name, index) => ({ name, ...images!.resolve(index) }))).toEqual([
    { name: "../副本/tile.jpg", path: "副本/tile.jpg", fragment: "" },
    { name: "原件/tile.jpg", path: "review/原件/tile.jpg", fragment: "" },
    { name: "图%20标.svg?v=3#东", path: "review/图 标.svg", fragment: "#%E4%B8%9C" },
  ])
  expect(images!.resolve(5)).toEqual({ path: "review/icons/图 标.svg", fragment: "#%E4%B8%9C" })
})

test.each(["D:\\项目", "/work/project", "\\\\host\\share\\project"])("declared folders preserve same-name image identity in %s", async directory => {
  const images = await projectScriptImages([
    { sourceType: "script", source: "const roots = { first: '../first', second: './second/' }" },
    { sourceType: "module", source: "export const files = ['复核 稿.jpg', `图%20标.svg?v=1#西`]" },
    { sourceType: "script", source: "const refs = ['../../outside/', 'https://example.com/files/', '../first/', 'a%2fb/', './second']" },
  ], { directory, path: "gallery/index.html" })
  expect(images!.directories).toEqual(["../first/", "second/"])
  expect(images!.names).toEqual(["图%20标.svg?v=1#西", "复核 稿.jpg"])
  expect(images!.resolve(1)).toEqual({ path: "gallery/复核 稿.jpg", fragment: "" })
  expect(images!.resolve(3)).toEqual({ path: "first/复核 稿.jpg", fragment: "" })
  expect(images!.resolve(5)).toEqual({ path: "gallery/second/复核 稿.jpg", fragment: "" })
  expect(images!.resolve(4)).toEqual({ path: "gallery/second/图 标.svg", fragment: "#%E8%A5%BF" })
})

test.each(["D:\\项目", "/work/project", "\\\\host\\share\\project"])("declared roots qualify complete nested image paths in %s", async directory => {
  const images = await projectScriptImages([
    { sourceType: "script", source: "const root = './原件%20A/'" },
    { sourceType: "module", source: "export const items = ['甲/分区/票.png', '乙/分区/票.png', '分区/图%23号.svg?v=1#北']" },
  ], { directory, path: "review/index.html" })
  const paths = images!.names.map((_, i) => images!.resolve(images!.names.length + i))
  expect(paths).toEqual([
    { path: "review/原件 A/乙/分区/票.png", fragment: "" },
    { path: "review/原件 A/分区/图#号.svg", fragment: "#%E5%8C%97" },
    { path: "review/原件 A/甲/分区/票.png", fragment: "" },
  ])
})

test.each(["D:\\项目", "/work/project", "\\\\host\\share\\project"])("a directory template joins a separately declared image name in %s", async directory => {
  const images = await projectScriptImages([
    { sourceType: "script", source: "const files = [{ name: '图%20标.svg?v=3#东' }, { name: 'sheet.JPG' }]" },
    { sourceType: "module", source: "export const original = file => `./art/v2.0/${file.name}`" },
    { sourceType: "script", source: "const copy = name => `../副本/${name}`" },
  ], { directory, path: "gallery/index.html" })
  expect(images!.directories).toEqual(["../副本/", "art/v2.0/"])
  expect(images!.names).toEqual(["sheet.JPG", "图%20标.svg?v=3#东"])
  expect(images!.resolve(2)).toEqual({ path: "副本/sheet.JPG", fragment: "" })
  expect(images!.resolve(4)).toEqual({ path: "gallery/art/v2.0/sheet.JPG", fragment: "" })
  expect(images!.resolve(5)).toEqual({ path: "gallery/art/v2.0/图 标.svg", fragment: "#%E4%B8%9C" })
})

test.each(["D:\\项目", "/work/project", "\\\\host\\share\\project"])("runtime image stems stay in the declared directory in %s", async directory => {
  const images = await projectScriptImages([
    { sourceType: "script", source: "const picture = item => `./assets/${item.id}.jpg`" },
    { sourceType: "module", source: "export const icon = id => '../icons/稿-' + id + '.SVG?v=3#东'" },
    { sourceType: "script", source: "const misc = [`assets/${item.id}.jpg`, `../${folder}/a.png`, `../../${id}.jpg`, `https://example.org/${id}.png`, `css/${id}.css`]" },
  ], { directory, path: "gallery/index.html" })
  expect(images!.templates).toEqual([["../icons/稿-", ".SVG?v=3#东"], ["assets/", ".jpg"]])
  expect(images!.resolve("0:复核%20A")).toEqual({ path: "icons/稿-复核 A.SVG", fragment: "#%E4%B8%9C" })
  expect(images!.resolve("1:01")).toEqual({ path: "gallery/assets/01.jpg", fragment: "" })
  expect(images!.resolve("1:part.2")).toEqual({ path: "gallery/assets/part.2.jpg", fragment: "" })
})

test.each(["D:\\项目", "/work/project", "\\\\host\\share\\project"])("fixed image alternatives resolve within their lexical scope in %s", async directory => {
  const images = await projectScriptImages([
    { sourceType: "script", source: [
      "const view = active ? '对比' : '详情'",
      "function open() { const view = alternate ? '本地' : '新版'; return `./refs/${view}/线路%20参考.jpg` }",
      "const item = 'local/' + view + '/地图.svg#东'",
    ].join("\n") },
    { sourceType: "module", source: "export const pick = flag => `../${flag ? 'day' : 'night'}/map.png`" },
  ], { directory, path: "gallery/index.html" })
  expect(images!.names.map((name, i) => ({ name, ...images!.resolve(i) }))).toEqual([
    { name: "../day/map.png", path: "day/map.png", fragment: "" },
    { name: "../night/map.png", path: "night/map.png", fragment: "" },
    { name: "local/对比/地图.svg#东", path: "gallery/local/对比/地图.svg", fragment: "#%E4%B8%9C" },
    { name: "local/详情/地图.svg#东", path: "gallery/local/详情/地图.svg", fragment: "#%E4%B8%9C" },
    { name: "refs/新版/线路%20参考.jpg", path: "gallery/refs/新版/线路 参考.jpg", fragment: "" },
    { name: "refs/本地/线路%20参考.jpg", path: "gallery/refs/本地/线路 参考.jpg", fragment: "" },
  ])
})

test.each(["D:\\项目", "/work/project", "\\\\host\\share\\project"])("declared image filenames retain literal delimiters in %s", async directory => {
  const images = await projectScriptImages([
    { sourceType: "script", source: "const side = flag ? 'N' : 'S'; const file = `maps/${side}/区 #1.png`" },
    { sourceType: "json", source: '["目录/第#2张.jpg","icons/marks.svg?v=4#南"]' },
  ], { directory, path: "demo/index.html" })
  expect(images!.names.map((_, i) => images!.resolve(i))).toEqual([
    { path: "demo/icons/marks.svg", fragment: "#%E5%8D%97" },
    { path: "demo/maps/N/区 #1.png", fragment: "" },
    { path: "demo/maps/S/区 #1.png", fragment: "" },
    { path: "demo/目录/第#2张.jpg", fragment: "" },
  ])
})

test.each(["D:\\项目", "/work/project", "\\\\host\\share\\project"])("script dataset directory slots bind their declared attribute in %s", async directory => {
  const images = await projectScriptImages([
    { sourceType: "module", source: [
      "const side = entry.dataset.mapSide",
      "const file = `maps/${side}/区 #1.png`",
      "const logo = 'icons/' + entry.dataset.brand + '/logo.svg#mark'",
    ].join("\n") },
  ], { directory, path: "demo/index.html" }, new Map([
    ["data-map-side", new Set(["南", "北", "..", "bad/child", "%2f"])],
    ["data-brand", new Set(["main"])],
    ["data-label", new Set(["caption"])],
  ]))
  expect(images!.names.map((_, i) => images!.resolve(i))).toEqual([
    { path: "demo/icons/main/logo.svg", fragment: "#mark" },
    { path: "demo/maps/北/区 #1.png", fragment: "" },
    { path: "demo/maps/南/区 #1.png", fragment: "" },
  ])
})

test.each(["D:\\项目", "/work/project", "\\\\host\\share\\project"])("dataset image paths pair with declared gallery roots in %s", async directory => {
  const images = await projectScriptImages([
    { sourceType: "script", source: [
      "const file = button.dataset.photoFile",
      "const path = `双季 441/${file}`",
      "const cover = item.dataset['cover']",
    ].join("\n") },
  ], { directory, path: "archive/index.html" }, new Map([
    ["data-photo-file", new Set(["春/北/区域 #1.png", "秋/北/区域 #1.png", "设计/对比/线路参考.jpg", "region/"])],
    ["data-cover", new Set(["./cover.svg?v=2#南"])],
    ["data-alt", new Set(["label.png"])],
  ]))
  expect(images!.directories).toEqual(["双季 441/"])
  expect(images!.names.map((_, i) => images!.resolve(i))).toEqual([
    { path: "archive/cover.svg", fragment: "#%E5%8D%97" },
    { path: "archive/春/北/区域 #1.png", fragment: "" },
    { path: "archive/秋/北/区域 #1.png", fragment: "" },
    { path: "archive/设计/对比/线路参考.jpg", fragment: "" },
  ])
  expect(images!.resolve(6)).toEqual({ path: "archive/双季 441/秋/北/区域 #1.png", fragment: "" })
})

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

test.each(["D:\\项目", "/work/project", "\\\\host\\share\\project"])("module assets share image identities from inline and nested scopes in %s", async directory => {
  const graph = await projectModules([
    { source: "new URL('../图/窄%20屏.jpg?v=3', import.meta.url); import './src/catalog.js'" },
  ], { directory, path: "gallery/index.html" }, async path => {
    if (path === "gallery/src/catalog.js") return [
      "export const same = new URL(`../../图/窄 屏.jpg`, import.meta.url)",
      "export { other } from './detail.js'",
      "const pin = new URL('../../图/mark.svg#left', /* base */ import.meta.url)",
    ].join("\n")
    return "export const other = new URL('../../图/mark.svg#right', import.meta.url)"
  })
  expect([...graph.images.values()]).toEqual([
    { path: "图/窄 屏.jpg", fragment: "" },
    { path: "图/mark.svg", fragment: "#left" },
    { path: "图/mark.svg", fragment: "#right" },
  ])
  expect(graph.modules.size).toBe(2)
})

test("static image constructors follow lexical scope, file type and literal escape semantics", async () => {
  const source = [
    "function custom(URL) { return new URL('./local.jpg', import.meta.url) }",
    "const C = class URL { image = new URL('./local-class.png', import.meta.url) }",
    "const note = \"new URL('./text.png', import.meta.url)\"",
    "const route = new URL('./lookup.json', import.meta.url)",
    "const pick = name => new URL(`./${name}.png`, import.meta.url)",
    "const remote = new URL('https://example.org/image.jpg', import.meta.url)",
    "export const choose = () => new URL('./全景\\u002c宽.JPG', import.meta.url)",
  ].join("\n")
  const graph = await projectModules([
    { source: "import * as URL from 'url-library'; new URL('bound.png', import.meta.url)" },
    { source },
  ], { directory: "/work", path: "gallery/view.js" }, async () => source)
  expect([...graph.images.values()]).toEqual([{ path: "gallery/全景,宽.JPG", fragment: "" }])
  expect(graph.roots.filter(Boolean).length).toBe(2)
})

test("invalid project images keep their diagnostics alongside valid assets", async () => {
  const source = [
    "const cover = new URL('../outside.jpg', import.meta.url)",
    "const detail = new URL('img/detail.webp', import.meta.url)",
  ].join("\n")
  const graph = await projectModules([{ src: "./catalog.mjs" }], { directory: "/work", path: "index.html" }, async () => source)
  expect(graph.failures.get("../outside.jpg")).toBeInstanceOf(TypeError)
  expect([...graph.images.values()]).toEqual([undefined, { path: "img/detail.webp", fragment: "" }])
  expect(graph.modules.size).toBe(1)
})
