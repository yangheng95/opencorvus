import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { READY_CHANNELS, PLANNED_CHANNELS } from "../../channel-runtime/src/registry"
import { GLOBAL_TOOL_IDS } from "../../opencorvus/script/website-boundary/src/tool/tool-id-catalog.js"
import { ENGINE_ARTIFACT_KINDS } from "../../opencorvus/script/website-boundary/src/engine/engine.sql.js"
import { generatedPlatformFacts } from "../src/content/platform-facts.generated"
import { derivePlatformFacts, generatePlatformFacts } from "../script/generate-platform-facts"

describe("platform facts generator data", () => {
  test("derives exact counts from the owning catalogs", async () => {
    const catalog = JSON.parse(
      await readFile(new URL("../../opencorvus/src/provider/models-bootstrap.json", import.meta.url), "utf8"),
    ) as Record<string, { models: Record<string, unknown> }>
    expect(await derivePlatformFacts()).toEqual({
      modelProviders: Object.keys(catalog).length,
      models: Object.values(catalog).reduce((total, provider) => total + Object.keys(provider.models).length, 0),
      chatChannels: READY_CHANNELS.length,
      plannedChatChannels: PLANNED_CHANNELS.length,
      builtInTools: GLOBAL_TOOL_IDS.length,
    })
  })

  test("writes an importable module with the current canonical facts", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "opencorvus-platform-facts-"))
    try {
      const target = path.join(root, "platform-facts.ts")
      const facts = await generatePlatformFacts(target)
      const generated = await import(pathToFileURL(target).href)
      expect(generated.currentEngineArtifactKinds).toEqual(ENGINE_ARTIFACT_KINDS)
      expect(generated.generatedPlatformFacts).toEqual(facts)
      expect(facts).toEqual(generatedPlatformFacts)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

import { desktopPlatform } from "../src/components/landing-platform"
import { downloadArchitecture } from "../src/lib/landing-downloads"
import { registryPage } from "../src/lib/website-api"

test("desktop identification respects platform hints and defers ambiguous devices to the chooser", () => {
  expect([
    desktopPlatform("Windows", "", "", 0),
    desktopPlatform(undefined, "Win32", "Windows NT 10.0", 0),
    desktopPlatform("macOS", "MacIntel", "Macintosh", 0),
    desktopPlatform(undefined, "Linux x86_64", "X11", 0),
    desktopPlatform(undefined, "Darwin", "", 0),
    desktopPlatform("Android", "Linux", "Linux", 0),
    desktopPlatform(undefined, "Linux armv8l", "Linux; Android 14", 0),
    desktopPlatform(undefined, "MacIntel", "iPhone like Mac OS X", 0),
    desktopPlatform(undefined, "MacIntel", "Macintosh", 5),
    desktopPlatform("Chrome OS", "Linux", "X11", 0),
  ]).toEqual(["windows", "windows", "macos", "linux", null, null, null, null, null, null])
})

test("selects an installer only with unambiguous 64-bit architecture", () => {
  expect([
    downloadArchitecture("arm", "64"),
    downloadArchitecture("x86", "64"),
    downloadArchitecture("arm64"),
    downloadArchitecture("arm"),
    downloadArchitecture("arm", "32"),
  ]).toEqual(["arm64", "x64", "arm64", undefined, undefined])
})
import { GET as list } from "../src/pages/api/registry/v1/squads/index"
import { GET as detail } from "../src/pages/api/registry/v1/squads/[namespace]/[id]"
import { GET as archive } from "../src/pages/api/registry/v1/squads/[namespace]/[id]/[version]/[packageDigest]/archive"
import { requireViewRecord } from "../src/lib/site-views"

test("validates complete page bounds and returns localized errors", async () => {
  expect(registryPage(new URLSearchParams("limit=100&offset=5"))).toEqual({ limit: 100, offset: 5 })
  for (const query of ["limit=2x", "limit=101", "offset=-1", "offset=2.1"]) {
    const response = await list({ request: new Request("http://localhost/?locale=zh-CN&" + query) })
    expect([response.status, await response.json()]).toEqual([
      400,
      { error: { code: "registry_invalid_page", message: "每页数量须为 1 至 100 的整数，偏移量须为非负整数。" } },
    ])
  }
})
test("detail, archive and view handlers return localized structured errors", async () => {
  const request = new Request("http://localhost/", { headers: { "accept-language": "zh-CN" } })
  const invalid = await detail({ request, params: { namespace: "builtin", id: "" } })
  expect(await invalid.json()).toEqual({ error: { code: "registry_invalid_squad", message: "专家团标识无效。" } })
  const badDigest = await archive({
    request: new Request("http://localhost/"),
    params: { namespace: "builtin", id: "base", version: "1", packageDigest: "f" },
  })
  expect(await badDigest.json()).toEqual({
    error: { code: "registry_invalid_revision", message: "Invalid archive identity." },
  })
  const views = requireViewRecord({ request, url: new URL(request.url) })!
  expect([views.status, views.headers.get("content-language"), await views.json()]).toEqual([
    403,
    "zh-CN",
    { error: { code: "site_view_origin_rejected", message: "仅允许从本站同源页面记录访问量。" } },
  ])
})

import { componentByID, itemSearchText, domainByID, viewByID } from "../src/lib/architecture-explorer/lookup"
import { initialSelection, architectureFacts } from "../src/lib/architecture-explorer/render"
import { architectureDomains } from "../src/lib/architecture-explorer/data"
test("both architecture catalogs resolve the initial domain, migration and model ownership", () => {
  const engine = domainByID(initialSelection.domain)
  expect(viewByID(initialSelection.view).sequence).toContain(engine.id)
  for (const locale of ["en", "zh"] as const) {
    expect(architectureFacts(locale)[0]).toBe(new Intl.NumberFormat(locale).format(architectureDomains.length))
    for (const [id, domain, source] of [
      ["sqlite-ocv2", "engine-spine", "storage/schema-migration.ts"],
      ["artifact-space", "engine-spine", "artifact-space/query.ts"],
      ["reasoning-effort", "provider-extension", "provider/transform-variants.ts"],
    ] as const) {
      const found = componentByID(id)
      expect(found.domain.id).toBe(domain)
      expect(found.component.sources).toContain("packages/opencorvus/src/" + source)
      expect(itemSearchText(found.domain, locale)).toContain(found.component.title[locale].toLowerCase())
    }
  }
})
