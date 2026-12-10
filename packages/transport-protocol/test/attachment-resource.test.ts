import { expect, test } from "bun:test"
import { attachmentDownloadUrl, attachmentNameFromUrl, parseAttachmentResourceUrl } from "../src/attachment-resource"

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
