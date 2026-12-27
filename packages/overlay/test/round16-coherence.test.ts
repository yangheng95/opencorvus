import { afterEach, describe, expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { TextReader, TextWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from "@zip.js/zip.js"
import { resolveResponsiveLegendLayout } from "../src/services/artifact-vega-layout"
import { ensureXlsxStylesheetForPreview } from "../src/services/xlsx-ooxml-compat"
import { openBrowserRecord } from "../src/services/browser-record-storage"
import {
  activeUnsavedExitGuardKeys,
  hasUnsavedPageChanges,
  hasUnsavedSettingsDrafts,
  resetUnsavedExitGuardForTest,
  setUnsavedExitGuardState,
} from "../src/services/unsaved-exit-guard"
import { createProxyDraftCache } from "../src/components/settings/network-proxy-draft"
import {
  clearEphemeralChannelPublicUrlDraft,
  readEphemeralChannelPublicUrlDraft,
  resetEphemeralChannelPublicUrlDraftsForTest,
  writeEphemeralChannelPublicUrlDraft,
} from "../src/components/settings/channel-public-url-draft"
import { hydrateMcpDraft, isMcpFormDirty, type McpForm } from "../src/components/settings/skill-market/mcp-add-draft"

async function buildZipBuffer(files: Record<string, string>): Promise<ArrayBuffer> {
  const writer = new Uint8ArrayWriter()
  const zip = new ZipWriter(writer)
  for (const [name, content] of Object.entries(files)) {
    await zip.add(name, new TextReader(content))
  }
  const bytes = await zip.close()
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
}

async function readZipTextEntries(buffer: ArrayBuffer): Promise<Map<string, string>> {
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(buffer)))
  try {
    const result = new Map<string, string>()
    for (const entry of await reader.getEntries()) {
      if (entry.directory || !entry.getData) continue
      result.set(entry.filename, await entry.getData(new TextWriter()))
    }
    return result
  } finally {
    await reader.close()
  }
}

const MINIMAL_SHEET_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  `<sheetData><row r="1"><c r="A1" t="n"><v>247000</v></c></row></sheetData></worksheet>`

const MINIMAL_STYLELESS_XLSX: Record<string, string> = {
  "[Content_Types].xml":
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `</Types>`,
  "_rels/.rels":
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`,
  "xl/workbook.xml":
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="Summary" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels":
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `</Relationships>`,
  "xl/worksheets/sheet1.xml": MINIMAL_SHEET_XML,
}

afterEach(() => {
  resetEphemeralChannelPublicUrlDraftsForTest()
  resetUnsavedExitGuardForTest()
})

describe("Round 16 coherence: R16-01 responsive Vega legend wrapping", () => {
  const budgetSpec = {
    mark: "bar",
    encoding: {
      x: { field: "code", type: "nominal" },
      y: { field: "allocatedUsd", type: "quantitative" },
      color: {
        field: "department",
        type: "nominal",
        scale: { domain: ["Engineering", "Infrastructure", "Design"] },
      },
    },
  }

  test("wraps narrow compact dock legends even when dashboard data is filtered to one row", () => {
    const layout = resolveResponsiveLegendLayout({
      spec: budgetSpec,
      data: [{ code: "DESIGN-UX", department: "Design", allocatedUsd: 42000 }],
      measuredWidth: 310,
      containerSized: true,
      compact: true,
    })

    expect(layout.legend).toBeDefined()
    expect(layout.legend!.columns).toBeLessThan(3)
    expect(layout.legend!.columns).toBeGreaterThanOrEqual(1)
    expect(layout.legend!.labelLimit).toBeGreaterThanOrEqual(48)
    expect(layout.key).toStartWith("wrap:")
  })

  test("wraps wide charts that explicitly place an overflowing horizontal legend at the bottom", () => {
    const wideBottomSpec = {
      mark: "bar",
      encoding: {
        x: { field: "code", type: "nominal" },
        y: { field: "value", type: "quantitative" },
        color: {
          field: "department",
          type: "nominal",
          legend: { orient: "bottom" },
        },
      },
    }
    const layout = resolveResponsiveLegendLayout({
      spec: wideBottomSpec,
      data: [
        { code: "A", department: "Global Engineering Platform", value: 1 },
        { code: "B", department: "Cloud Infrastructure Operations", value: 2 },
        { code: "C", department: "Enterprise Design Systems", value: 3 },
        { code: "D", department: "Security Reliability Governance", value: 4 },
      ],
      measuredWidth: 520,
      containerSized: true,
      compact: false,
    })

    expect(layout.legend).toBeDefined()
    expect(layout.legend!.columns).toBeLessThan(4)
  })

  test("preserves author-specified vertical or explicit-column legends and wide side legends", () => {
    const wideSide = resolveResponsiveLegendLayout({
      spec: budgetSpec,
      data: [
        { code: "ENG", department: "Engineering", allocatedUsd: 120000 },
        { code: "INFRA", department: "Infrastructure", allocatedUsd: 85000 },
        { code: "DES", department: "Design", allocatedUsd: 42000 },
      ],
      measuredWidth: 688,
      containerSized: true,
      compact: false,
    })
    expect(wideSide).toEqual({ key: "none" })

    const explicitColumns = resolveResponsiveLegendLayout({
      spec: {
        ...budgetSpec,
        encoding: {
          ...budgetSpec.encoding,
          color: { ...budgetSpec.encoding.color, legend: { columns: 3 } },
        },
      },
      data: [{ code: "DES", department: "Design", allocatedUsd: 42000 }],
      measuredWidth: 310,
      containerSized: true,
      compact: true,
    })
    expect(explicitColumns).toEqual({ key: "none" })

    const explicitRight = resolveResponsiveLegendLayout({
      spec: {
        ...budgetSpec,
        encoding: {
          ...budgetSpec.encoding,
          color: { ...budgetSpec.encoding.color, legend: { orient: "right" } },
        },
      },
      data: [{ code: "DES", department: "Design", allocatedUsd: 42000 }],
      measuredWidth: 310,
      containerSized: true,
      compact: true,
    })
    expect(explicitRight).toEqual({ key: "none" })
  })
})

describe("Round 16 coherence: R16-02 styleless OOXML XLSX preview normalization", () => {
  test("synthesizes minimal ECMA-376 xl/styles.xml for valid styleless workbooks while preserving sheet bytes", async () => {
    const original = await buildZipBuffer(MINIMAL_STYLELESS_XLSX)
    const normalized = await ensureXlsxStylesheetForPreview(original)
    expect(normalized).not.toBe(original)

    const entries = await readZipTextEntries(normalized)
    expect(entries.get("xl/worksheets/sheet1.xml")).toBe(MINIMAL_SHEET_XML)
    expect(entries.get("xl/styles.xml")).toContain("<styleSheet")
    expect(entries.get("[Content_Types].xml")).toContain(
      'PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"',
    )
    expect(entries.get("xl/_rels/workbook.xml.rels")).toContain(
      'Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"',
    )
  })

  test("returns already-styled workbooks and broken-reference archives untouched", async () => {
    const styled = await buildZipBuffer({
      ...MINIMAL_STYLELESS_XLSX,
      "[Content_Types].xml": MINIMAL_STYLELESS_XLSX["[Content_Types].xml"].replace(
        "</Types>",
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
      ),
      "xl/styles.xml": `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>`,
    })
    expect(await ensureXlsxStylesheetForPreview(styled)).toBe(styled)

    const brokenStylesReference = await buildZipBuffer({
      ...MINIMAL_STYLELESS_XLSX,
      "xl/_rels/workbook.xml.rels": MINIMAL_STYLELESS_XLSX["xl/_rels/workbook.xml.rels"].replace(
        "</Relationships>",
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
      ),
    })
    expect(await ensureXlsxStylesheetForPreview(brokenStylesReference)).toBe(brokenStylesReference)

    const malformed = new TextEncoder().encode("not a zip archive").buffer
    expect(await ensureXlsxStylesheetForPreview(malformed)).toBe(malformed)
  })
})

describe("Round 16 coherence: R16-04 unsaved settings draft exit guard", () => {
  test("aggregates settings draft dirty state alongside dirty editor files", () => {
    expect(hasUnsavedSettingsDrafts()).toBe(false)
    expect(hasUnsavedPageChanges(false)).toBe(false)
    expect(hasUnsavedPageChanges(true)).toBe(true)

    setUnsavedExitGuardState("settings:network-proxy", true)
    setUnsavedExitGuardState("settings:browser-computer", true)
    expect(hasUnsavedSettingsDrafts()).toBe(true)
    expect(hasUnsavedPageChanges(false)).toBe(true)
    expect(activeUnsavedExitGuardKeys()).toEqual(["settings:browser-computer", "settings:network-proxy"])

    setUnsavedExitGuardState("settings:network-proxy", false)
    expect(hasUnsavedSettingsDrafts()).toBe(true)
    expect(activeUnsavedExitGuardKeys()).toEqual(["settings:browser-computer"])

    setUnsavedExitGuardState("settings:browser-computer", false)
    expect(hasUnsavedSettingsDrafts()).toBe(false)
    expect(hasUnsavedPageChanges(false)).toBe(false)
  })

  test("proxy draft cache notifies exit guard across write, scope change, and clear", () => {
    createRoot((dispose) => {
      const [scopeKey, setScopeKey] = createSignal("rev1:/repo-a")
      const cache = createProxyDraftCache(scopeKey, (dirty) =>
        setUnsavedExitGuardState("settings:network-proxy", dirty),
      )

      cache.write({
        llmProvider: false,
        webResearch: false,
        url: "http://example.invalid:4949",
        username: "",
        password: "",
      })
      expect(hasUnsavedSettingsDrafts()).toBe(true)
      expect(activeUnsavedExitGuardKeys()).toEqual(["settings:network-proxy"])

      // Switching scope retires the scoped draft and clears the guard on read.
      setScopeKey("rev1:/repo-b")
      expect(cache.read()).toBeUndefined()
      expect(cache.size).toBe(0)
      expect(hasUnsavedSettingsDrafts()).toBe(false)

      cache.write({
        llmProvider: true,
        webResearch: false,
        url: "http://127.0.0.1:7890",
        username: "",
        password: "",
      })
      expect(hasUnsavedSettingsDrafts()).toBe(true)
      cache.clear()
      expect(hasUnsavedSettingsDrafts()).toBe(false)
      dispose()
    })
  })

  test("channel public URL cache updates exit guard on write, baseline match, and clear", () => {
    writeEphemeralChannelPublicUrlDraft("1:/repo-a", "https://hooks.example.test", "")
    expect(activeUnsavedExitGuardKeys()).toEqual(["settings:channel-public-url"])

    expect(readEphemeralChannelPublicUrlDraft("1:/repo-a", "https://hooks.example.test")).toBeUndefined()
    expect(hasUnsavedSettingsDrafts()).toBe(false)

    writeEphemeralChannelPublicUrlDraft("1:/repo-a", "https://hooks.example.test", "")
    expect(hasUnsavedSettingsDrafts()).toBe(true)
    clearEphemeralChannelPublicUrlDraft("1:/repo-a")
    expect(hasUnsavedSettingsDrafts()).toBe(false)
  })

  test("MCP form dirty detection distinguishes untouched baseline from authored edits", () => {
    const emptyNew: McpForm = {
      properties: [],
      name: "",
      type: "remote",
      transport: "streamable-http",
      url: "",
      credentialType: "none",
      credentialName: "",
      credentialSecret: "",
      command: "",
      args: "",
    }
    expect(isMcpFormDirty(emptyNew)).toBe(false)
    expect(isMcpFormDirty({ ...emptyNew, name: "docs-mcp" })).toBe(true)

    const hydrated = hydrateMcpDraft("linear", {
      type: "remote",
      transport: "streamable-http",
      url: "https://mcp.linear.app/sse",
    })
    expect(isMcpFormDirty(hydrated)).toBe(false)
    expect(isMcpFormDirty({ ...hydrated, url: "https://mcp.linear.app/v2" })).toBe(true)
  })
})

describe("Round 16 coherence: R16-05 IndexedDB empty-v1 shell recovery", () => {
  test("creates missing object store when upgrading from a pre-existing v1 shell database", async () => {
    const originalIndexedDB = globalThis.indexedDB
    const stores = new Map<string, Map<string, unknown>>()
    const fakeIndexedDB = {
      open(_name: string, _version?: number) {
        const db = {
          objectStoreNames: {
            contains: (storeName: string) => stores.has(storeName),
          },
          createObjectStore(storeName: string) {
            const map = new Map<string, unknown>()
            stores.set(storeName, map)
            return {
              put(value: unknown, key: string) {
                map.set(key, value)
              },
              get(key: string) {
                const req: { result?: unknown; onsuccess?: () => void } = {}
                queueMicrotask(() => {
                  req.result = map.get(key)
                  req.onsuccess?.()
                })
                return req
              },
            }
          },
          transaction(storeName: string) {
            const map = stores.get(storeName)
            if (!map) throw new DOMException("The specified object store was not found.", "NotFoundError")
            const tx: {
              objectStore: (name: string) => unknown
              oncomplete?: () => void
              onabort?: () => void
              abort: () => void
            } = {
              objectStore: (name: string) => {
                const target = stores.get(name)
                if (!target) throw new DOMException("The specified object store was not found.", "NotFoundError")
                return {
                  get(key: string) {
                    const req: { result?: unknown; onsuccess?: () => void; onerror?: () => void } = {}
                    queueMicrotask(() => {
                      req.result = target.get(key)
                      req.onsuccess?.()
                    })
                    return req
                  },
                  put(value: unknown, key: string) {
                    target.set(key, value)
                    queueMicrotask(() => tx.oncomplete?.())
                  },
                }
              },
              abort() {
                tx.onabort?.()
              },
            }
            return tx
          },
          close() {},
          onversionchange: null as (() => void) | null,
        }

        const request: {
          result: typeof db
          transaction: { objectStore: (name: string) => unknown; abort: () => void }
          error: unknown
          onupgradeneeded?: (event: { oldVersion: number }) => void
          onsuccess?: () => void
          onerror?: () => void
        } = {
          result: db,
          transaction: {
            objectStore(name: string) {
              if (!stores.has(name)) {
                throw new DOMException("The specified object store was not found.", "NotFoundError")
              }
              return db.transaction(name).objectStore(name)
            },
            abort() {},
          },
          error: null,
        }

        queueMicrotask(() => {
          // Simulate an empty v1 shell created by an unversioned indexedDB.open() probe.
          request.onupgradeneeded?.({ oldVersion: 1 })
          request.onsuccess?.()
        })
        return request
      },
    }

    Object.defineProperty(globalThis, "indexedDB", {
      value: fakeIndexedDB,
      configurable: true,
      writable: true,
    })
    try {
      const record = await openBrowserRecord<{ locale: string } | null>({
        name: "opencorvus-settings",
        store: "settings",
        key: "overlay",
        initialValue: () => null,
        upgrade: { version: 4, migrate: (value) => value },
      })
      expect(stores.has("settings")).toBe(true)
      expect(await record.read()).toBeNull()
      record.close()
    } finally {
      Object.defineProperty(globalThis, "indexedDB", {
        value: originalIndexedDB,
        configurable: true,
        writable: true,
      })
    }
  })
})
