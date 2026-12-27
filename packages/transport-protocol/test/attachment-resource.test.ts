import { expect, test } from "bun:test"
import { ManagedServerOutcomeSchema } from "../src/native/server"
import { WorkLedgerItemPinTarget } from "../src/work-ledger"
import { parseAttachmentName, recordedAttachmentEndpoint, attachmentDownloadUrl, attachmentNameFromUrl, parseAttachmentResourceUrl } from "../src/attachment-resource"

test("canonical identities and named actions round-trip caller filenames without a host", () => {
  const url = "/attachment/project/012345.zip"
  expect(attachmentNameFromUrl(url)).toEqual({ projectID: "project", name: "012345.zip" })
  expect(parseAttachmentResourceUrl(url)).toEqual({ url })
  for (const filename of ["北仓交接包（复核版）.zip", "复核 #1 (O'Brien)🙂%.zip", "unbalanced).zip"]) {
    const action = attachmentDownloadUrl({ url, filename })
    expect(action).toBe(`${url}?${new URLSearchParams({ download: filename })}`)
    expect(parseAttachmentResourceUrl(action)).toEqual({ url, downloadFilename: filename })
    expect(new URL(action, "https://example.test/base/").searchParams.get("download")).toBe(filename)
  }
  expect(parseAttachmentResourceUrl(attachmentDownloadUrl({ url }))).toEqual({ url, downloadFilename: "012345.zip" })
})

test("rejects traversal segments and control characters in attachment resource URLs", () => {
  for (const invalid of [
    "/attachment/project/..",
    "/attachment/project/.",
    "/attachment/../secret.txt",
    "/attachment/./secret.txt",
    "/attachment/project/name\nwith-newline.txt",
    "/attachment/project/name\0nul.txt",
  ]) {
    expect(attachmentNameFromUrl(invalid)).toBeUndefined()
    expect(parseAttachmentResourceUrl(invalid)).toBeUndefined()
    expect(() => attachmentDownloadUrl({ url: invalid })).toThrow(TypeError)
  }
})

test("recorded endpoints and the storage parser agree on the complete blob name", () => {
  const sha = "a".repeat(64)
  const projectID = "project"
  const cases = ["tar.gz", "directory.json", "work-artifact-receipt.json", "png", "png.metadata.json", "a.b", "a".repeat(17)]
  const identities = cases.flatMap(extension => {
    const name = sha + "." + extension
    const endpoint = recordedAttachmentEndpoint({ url: "/attachment/project/" + name, sha, size: 123 })
    if (endpoint) expect(endpoint).toMatchObject({ projectID, bytes: 123 })
    expect(Boolean(endpoint)).toBe(Boolean(parseAttachmentName(name)))
    return endpoint ? [extension] : []
  })
  expect(identities).toEqual(["tar.gz", "directory.json", "work-artifact-receipt.json", "png"])
})

test("recorded downloads admit exactly well-formed filenames through the size limit", () => {
  const sha = "b".repeat(64)
  const source = { url: "/attachment/project/" + sha + ".txt", size: 1, sha }
  const boundary = "a".repeat(1023) + "\ud83d\ude00"
  const valid = [boundary, "file.txt", " 备注.txt "]
  const recorded = [...valid, "\na", "b\t", "a\x7f", " .. ", boundary + "x", "\ud800", "\udc00", "", 1].flatMap((filename) => {
    const endpoint = recordedAttachmentEndpoint({ ...source, filename })
    return endpoint ? [parseAttachmentResourceUrl(attachmentDownloadUrl(endpoint))?.downloadFilename] : []
  })
  expect(recorded).toEqual(valid)
})

test("pin targets bind canonical identifiers to the backing row kind", () => {
  for (const kind of ["task", "mission", "chat"] as const) {
    const prefix = kind === "task" ? "tsk_" : "ses_"
    for (const suffix of ["A", "-b", "0.2_c-d"]) {
      const target = { kind, itemID: prefix + suffix }
      expect(WorkLedgerItemPinTarget.parse(target)).toEqual(target)
    }
    for (const itemID of ["mission-one", " ", prefix, prefix + "a ", prefix + "a.", kind === "task" ? "ses_A" : "tsk_A"]) {
      expect(WorkLedgerItemPinTarget.safeParse({ kind, itemID }).error?.issues[0]).toMatchObject({ path: ["itemID"] })
    }
  }
})

test("managed server receipt uses the effective port of its origin", () => {
  for (const [url, port] of [["http://127.0.0.1:12345", 12345], ["http://[::1]:80", 80], ["https://localhost", 443]] as const) {
    const value = { pid: 42, occurrenceId: "launch", url, port }
    expect(ManagedServerOutcomeSchema.parse({ kind: "ready", value })).toEqual({ kind: "ready", value })
    const bad = ManagedServerOutcomeSchema.safeParse({ kind: "ready", value: { ...value, port: 54321 } })
    expect(bad.error?.issues[0]).toMatchObject({ code: "custom", path: ["value", "port"] })
  }
})
