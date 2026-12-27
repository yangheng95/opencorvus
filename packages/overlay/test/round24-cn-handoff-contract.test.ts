import { expect, test } from "bun:test"
import { parseExpertSquadInstallHandoff as parse } from "../src/services/expert-squad-install-handoff-contract"

function handoff(archiveBytes: string) {
  const params = new URLSearchParams({
    namespace: "public",
    id: "sample",
    version: "1.0",
    packageDigest: "a".repeat(64),
    archiveSha256: "b".repeat(64),
    archiveBytes,
    archiveUrl: "https://example.org/archive.zip",
  })
  return "opencorvus://expert-squad/install?" + params
}

test("archiveBytes uses unsigned decimal syntax and the archive size limit", () => {
  expect(parse(handoff("0010")).archiveBytes).toBe(10)
  expect(parse(handoff("18874368")).archiveBytes).toBe(18 * 1024 * 1024)
  for (const value of ["1e3", "+10", " 10 ", "0x10", "10.0", "0", "18874369"]) {
    expect(() => parse(handoff(value))).toThrow("Install handoff archive byte length is invalid")
  }
})

test("both raw and serialized handoffs fit 4096 UTF-16 code units", () => {
  const limit = handoff("123").padEnd(4096, "a")
  expect(parse(limit).archiveBytes).toBe(123)
  expect(() => parse(" " + limit)).toThrow("Expert Squad install handoff is too long")
  expect(() => parse(limit.slice(0, -1) + "界")).toThrow("Expert Squad install handoff is too long")
})
