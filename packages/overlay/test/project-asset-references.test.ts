import { expect, test } from "bun:test"
import { projectAssetReferences } from "../src/utils/project-asset-references"
import { projectWebResource } from "../src/utils/server-path"

test("density candidates keep embedded commas and positions in the decoded value", () => {
  expect(projectAssetReferences("  旧%20版.jpg 1x, 视图,宽.jpg 2x", "srcset")).toEqual([
    { start: 2, end: 11, kind: "image", url: "旧%20版.jpg" },
    { start: 16, end: 24, kind: "image", url: "视图,宽.jpg" },
  ])
  expect(projectAssetReferences("data:image/png;base64,QUJD 1x, ../assets/big.jpg 2x", "srcset")).toEqual([
    { start: 0, end: 26, kind: "image", url: "data:image/png;base64,QUJD" },
    { start: 31, end: 48, kind: "image", url: "../assets/big.jpg" },
  ])
})

test.each(["D:\\作品", "/work/作品", "\\\\host\\share\\作品"])("width candidates in %s resolve from the owner", (directory) => {
  const refs = projectAssetReferences("figures/窄%20屏.jpg 395w, ../全景,宽.jpg?v=2 508w", "srcset")
  expect(refs.map(({ url }) => projectWebResource(url, { directory, path: "proof/index.html" }))).toEqual([
    { path: "proof/figures/窄 屏.jpg", fragment: "" },
    { path: "全景,宽.jpg", fragment: "" },
  ])
})

test("invalid candidate descriptors report the parse failure", () => {
  expect(() => projectAssetReferences("a.jpg bad", "srcset")).toThrow("Invalid srcset descriptor")
})

test("declaration lists extract quoted and unquoted references alongside ordinary string values", () => {
  const refs = projectAssetReferences("color:red; background:url('figures/修订前.jpg'); mask:url(b.svg#tag); content:'title'", "declarations")
  expect(refs.map(({ kind, url }) => [kind, url])).toEqual([
    ["image", "figures/修订前.jpg"],
    ["image", "b.svg#tag"],
  ])
})

test("stylesheets distinguish nested imports and image-set entries from media type descriptors", () => {
  const refs = projectAssetReferences(
    '@import url("base.css");@import "palette.css";p{background:image-set("a.webp" type("image/webp") 1x,url(b.svg) 2x)}',
    "stylesheet",
  )
  expect(refs.map(({ kind, url }) => [kind, url])).toEqual([
    ["style", "base.css"],
    ["style", "palette.css"],
    ["image", "a.webp"],
    ["image", "b.svg"],
  ])
})

test("CSS escapes are decoded before resolving relative project paths", () => {
  const refs = projectAssetReferences(
    '.cover{background:url(../figures/窄\\ 屏.jpg);--photo:image-set("../figures/窄\\20 屏.jpg" 1x)}',
    "stylesheet",
  )
  const owner = { directory: "C:\\项目", path: "proof/styles/sheet.css" }
  expect(refs.map(({ url }) => projectWebResource(url, owner))).toEqual([
    { path: "proof/figures/窄 屏.jpg", fragment: "" },
    { path: "proof/figures/窄 屏.jpg", fragment: "" },
  ])
})
