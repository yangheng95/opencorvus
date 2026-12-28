import { expect, test } from "bun:test"
import { CapabilityRef, CapabilityRefCodec } from "../src/capability-ref"

test("capability codec round trips exact identifiers and project configuration keys", () => {
  const ref: CapabilityRef = { kind: "tool", source: "package", owner_ref: "目录:🌍", local_ref: "a:工具🚀" }
  expect(CapabilityRefCodec.decode(CapabilityRefCodec.encode(ref))).toEqual(ref)
  for (const field of ["owner_ref", "local_ref"]) {
    expect(CapabilityRef.safeParse({ ...ref, [field]: "\ud800" }).error?.issues).toEqual([
      { path: [field], code: "custom", message: "Invalid text encoding" },
    ])
  }
  const key: CapabilityRef = { kind: "mcp_server", source: "project", owner_ref: "mcp-config", local_ref: "" }
  expect(CapabilityRefCodec.decode(CapabilityRefCodec.encode(key))).toEqual(key)
})
