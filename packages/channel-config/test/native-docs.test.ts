import { expect, test } from "bun:test"
import { channelInfo, channelDocsUrl } from "../src"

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
    "dingtalk",
    "wecom",
  ] as const) {
    expect(channelDocsUrl(id, "zh-CN")).toBe(`https://opencorvus.com/zh-cn/channels/${id}/`)
    expect(channelInfo(id)).toMatchObject({
      implementation: { kind: "native" },
      docsUrl: `https://opencorvus.com/channels/${id}/`,
    })
  }
})
