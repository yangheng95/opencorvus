import { expect, test } from "bun:test"
import { executeNativeAction, loadNativeDriverSdk, nativeWindowId, publicWindowId } from "@/computer-use/backend"
import { WindowIdSchema } from "@/computer-use/protocol"
import { windowKey } from "@/computer-use/desktop-coordination"
import { frontmostCandidates, windowZIndex } from "@/computer-use/window-order"

test("unsigned 64-bit handles survive the driver, tool, JSON and lease boundaries", async () => {
  const id = "18446744073709551615"
  expect(nativeWindowId(id)).toBe(18446744073709551615n)
  expect(publicWindowId(18446744073709551615n)).toBe(id)
  expect(windowKey(123, id)).toBe("123:18446744073709551615")
  for (const value of ["01", "-1", "1.2", "18446744073709551616", "1e2", " 3", 12]) {
    expect(WindowIdSchema.safeParse(value).error?.name).toBe("ZodError")
  }
  const sdk = await loadNativeDriverSdk()
  const driver = { callTool: async (name: string, args: string) => {
    expect(name).toBe("set_value")
    expect(args).toContain('"window_id":18446744073709551615')
    return { text: "ok", structuredJson: '{"window_id":18446744073709551615}', isError: false }
  } }
  expect(await executeNativeAction(driver as never, sdk, { sessionId: "cs_test",
    action: { kind: "set_value", pid: 123, window_id: id, element_token: "field", value: "one" },
  })).toMatchObject({ window_id: id })
})

test("rank comparison is exact at 64 bits and unknown ranks remain candidates", () => {
  const ranks = [9007199254740992n, 9007199254740993n, undefined, -3n].map(windowZIndex)
  expect(frontmostCandidates(ranks, rank => rank)).toEqual(["9007199254740993", null])
})
