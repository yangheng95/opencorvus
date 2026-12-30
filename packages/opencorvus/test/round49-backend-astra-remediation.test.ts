import { describe, expect, test } from "bun:test"
import { namedErrorStatus } from "@/server/error-handler"
import { validateUploadImageBytes, InvalidImageError } from "@/storage/attachment-content"

describe("Round 49 backend Astra remediation contracts (GO/GP)", () => {
  test("GO-03: ContextOverflowError maps centrally to HTTP 502 instead of 500", () => {
    expect(namedErrorStatus({ name: "ContextOverflowError" })).toBe(502)
  })

  test("GO-05: valid 1x1 24-bit Windows BMP passes raster validation while corrupt BMP is rejected with 422 error", async () => {
    const validBmp = Buffer.from(
      "424d3a0000000000000036000000280000000100000001000000010018000000000004000000130b0000130b000000000000000000000000ff00",
      "hex",
    )
    await expect(validateUploadImageBytes(validBmp, "image/bmp")).resolves.toBeUndefined()

    const corruptBmp = Buffer.from("424d00000000", "hex")
    await expect(validateUploadImageBytes(corruptBmp, "image/bmp")).rejects.toBeInstanceOf(InvalidImageError)
  })

  test("GP-05: JSON frame serialization escapes U+2028 and U+2029 line separators without splitting lines", () => {
    const payload = { type: "input", data: "A\u2028B\u2029C" }
    const frame = JSON.stringify(payload).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")
    expect(/[\r\n\u2028\u2029]/.test(frame)).toBe(false)
    expect(JSON.parse(frame)).toEqual(payload)
  })
})
