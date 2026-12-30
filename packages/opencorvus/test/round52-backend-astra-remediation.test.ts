import { describe, expect, test } from "bun:test"
import { remapSessionSnapshotIDs } from "../src/cli/cmd/import"
import { ChannelAttachment } from "../src/channel/attachment"
import { evolutionLimits } from "../src/rsi/operator-policy"

describe("Round 52 backend Astra remediation contracts (HA/HB)", () => {
  test("HA-01: remapSessionSnapshotIDs remaps acceptedInputMessageIDs, compaction pointers, toolPartID, and sideChat.inheritedMessageIDs", () => {
    const oldSessionID = "ses_11111111111111111111"
    const oldUserID = "msg_11111111111111111111"
    const oldAsstID = "msg_22222222222222222222"
    const oldToolPartID = "prt_11111111111111111111"
    const oldSourcePartID = "prt_22222222222222222222"
    const oldCompactionPartID = "prt_33333333333333333333"
    const snapshot = {
      info: {
        id: oldSessionID,
        metadata: {
          sideChat: {
            inheritedMessageIDs: [oldUserID],
          },
        },
      },
      messages: [
        {
          info: {
            id: oldUserID,
            sessionID: oldSessionID,
            role: "user",
            time: { created: 1000 },
          },
          parts: [],
        },
        {
          info: {
            id: oldAsstID,
            sessionID: oldSessionID,
            role: "assistant",
            parentID: oldUserID,
            acceptedInputMessageIDs: [oldUserID],
            time: { created: 2000 },
          },
          parts: [
            {
              id: oldToolPartID,
              sessionID: oldSessionID,
              messageID: oldAsstID,
              type: "tool",
            },
            {
              id: oldSourcePartID,
              sessionID: oldSessionID,
              messageID: oldAsstID,
              type: "source-file",
              toolPartID: oldToolPartID,
            },
            {
              id: oldCompactionPartID,
              sessionID: oldSessionID,
              messageID: oldAsstID,
              type: "compaction",
              anchor_id: oldUserID,
              tail_start_id: oldAsstID,
              covered_parts: [
                {
                  messageID: oldAsstID,
                  parts: [{ partID: oldToolPartID }],
                },
              ],
            },
          ],
        },
      ],
    } as any

    const remapped = remapSessionSnapshotIDs(snapshot) as any
    const newUserID = remapped.messages[0].info.id
    const newAsst = remapped.messages[1]
    const newToolPartID = newAsst.parts[0].id
    expect(newAsst.info.parentID).toBe(newUserID)
    expect(newAsst.info.acceptedInputMessageIDs).toEqual([newUserID])
    expect(newAsst.parts[1].toolPartID).toBe(newToolPartID)
    expect(newAsst.parts[2].anchor_id).toBe(newUserID)
    expect(newAsst.parts[2].tail_start_id).toBe(newAsst.info.id)
    expect(newAsst.parts[2].covered_parts[0].messageID).toBe(newAsst.info.id)
    expect(newAsst.parts[2].covered_parts[0].parts[0].partID).toBe(newToolPartID)
    expect(remapped.info.metadata.sideChat.inheritedMessageIDs).toEqual([newUserID])
  })

  test("HB-02: ChannelAttachment.create rejects active HTML and SVG media types", async () => {
    await expect(
      ChannelAttachment.create({
        filename: "poc.html",
        mime: "text/html",
        data: Buffer.from("<script>alert(1)</script>").toString("base64"),
      }),
    ).rejects.toThrow(/not allowed/)

    await expect(
      ChannelAttachment.create({
        filename: "poc.svg",
        mime: "image/svg+xml",
        data: Buffer.from("<svg onload='alert(1)'/>").toString("base64"),
      }),
    ).rejects.toThrow(/not allowed/)
  })

  test("HB-05: evolutionLimits.minEvidence floor is 20", () => {
    expect(evolutionLimits.minEvidence).toBe(20)
  })
})
