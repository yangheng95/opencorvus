import { expect, test } from "bun:test"
import { channelInfo } from "../src"

test("native channel references resolve to their OpenCorvus tutorials", () => {
  for (const id of [
    "slack",
    "telegram",
    "discord",
    "feishu",
    "whatsapp",
    "googlechat",
    "msteams",
    "line",
    "matrix",
    "mattermost",
    "signal",
  ] as const) {
    expect(channelInfo(id)).toMatchObject({
      implementation: { kind: "native" },
      docsUrl: `https://opencorvus.ai/docs/channels/${id}/`,
    })
  }
})
