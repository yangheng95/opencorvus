import { describe, expect, test } from "bun:test"
import { CreateMetadata } from "../src/session/session-model"
import { publicSessionExecutionFingerprint } from "../src/server/routes/session/execution-replay"
import { activeModelReferences } from "../src/config/model-references"
import { FileIgnore } from "../src/file/ignore"

describe("Round 34 Astra remediation — Wave 191 positive contracts", () => {
  test("EG-01: CreateMetadata rejects client-supplied fork metadata while accepting benign metadata", () => {
    const forged = CreateMetadata.safeParse({ fork: { sourceSessionID: "ses_abc" } })
    expect(forged.success).toBe(false)
    const benign = CreateMetadata.safeParse({ customTag: "ok" })
    expect(benign.success).toBe(true)
  })

  test("EG-02: publicSessionExecutionFingerprint is invariant to JSON object key ordering", () => {
    const a = publicSessionExecutionFingerprint({
      messageID: "msg_1",
      parts: [{ type: "text", text: "hi", metadata: { label: "note", number: 42 } }],
    })
    const b = publicSessionExecutionFingerprint({
      parts: [{ metadata: { number: 42, label: "note" }, text: "hi", type: "text" }],
      messageID: "msg_1",
    })
    expect(a).toBe(b)
  })

  test("EG-04: activeModelReferences inherits top-level model for agent variant-only overlays", () => {
    const refs = activeModelReferences({
      model: "eg/alpha",
      agent: {
        coding: { variant: "not-a-variant" },
      },
    })
    const codingRef = refs.find((r) => r.path.join(".") === "agent.coding.model")
    expect(codingRef).toBeDefined()
    expect(codingRef?.providerID).toBe("eg")
    expect(codingRef?.modelID).toBe("alpha")
    expect(codingRef?.variant).toBe("not-a-variant")
  })

  test("EH-03: FileIgnore.searchFilter normalizes Windows backslashes for both include and exclude globs", () => {
    const filter = FileIgnore.searchFilter(["src\\*.txt", "!src\\excluded.txt"])
    expect(filter.match("src/kept.txt")).toBe(true)
    expect(filter.match("src/excluded.txt")).toBe(false)
  })
})
