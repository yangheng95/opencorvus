import { expect, test } from "bun:test"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"

for (const mode of ["validate", "parse"] as const) {
  test(`Azure's real XML parser settles its bounded ${mode} error contract`, async () => {
    const result = await promisify(execFile)(
      "node",
      [fileURLToPath(new URL("./fixture/dependency-xml-contract.mjs", import.meta.url)), mode],
      { timeout: 8_000, windowsHide: true, maxBuffer: 1024 * 1024 },
    )
    const observed = JSON.parse(result.stdout)
    expect(observed.normal).toEqual({
      EnumerationResults: { Blobs: { Blob: { Name: "订单.xml", Properties: { "Content-Length": 42 } } } },
    })
    if (mode === "validate") {
      expect(observed.result).toEqual({
        err: { code: "InvalidAttr", msg: "boolean attribute 'b' is not allowed.", line: 1, col: 200_005 },
      })
    } else {
      expect(observed.error).toEqual({ name: "Error", message: "boolean attribute 'b' is not allowed.:1:200005" })
    }
  }, 15_000)
}
