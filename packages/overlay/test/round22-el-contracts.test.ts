import { describe, expect, test } from "bun:test"
import zhCN from "../src/i18n/zh-CN.json"
import { StreamRejection, type HostTransport } from "../src/services/host-transport"
import { __setHostTransportForTest, getHostTransport } from "../src/services/host-transport-runtime"
import { captureApiAuthority } from "../src/services/api-state"
import {
  connectRsiConversationStream,
  isPermanentRsiStreamRejection,
} from "../src/services/rsi-gateway-conversation"

describe("Round 22 EL Overlay logic & localization contracts", () => {
  test("EL-02: classifies non-retryable RSI stream rejections and halts reconnect loops", () => {
    expect(
      isPermanentRsiStreamRejection(
        new StreamRejection(
          "response",
          400,
          "Bad Request",
          JSON.stringify({ error: { code: "invalid_request", retryable: false } }),
        ),
      ),
    ).toBe(true)
    expect(
      isPermanentRsiStreamRejection(new StreamRejection("response", 404, "Not Found", "")),
    ).toBe(true)
    expect(
      isPermanentRsiStreamRejection(new StreamRejection("response", 503, "Service Unavailable", "")),
    ).toBe(false)
    expect(
      isPermanentRsiStreamRejection(new StreamRejection("response", 429, "Too Many Requests", "")),
    ).toBe(false)
    expect(isPermanentRsiStreamRejection(new Error("socket reset"))).toBe(false)

    const previousTransport = getHostTransport()
    let openCount = 0
    let permanentFailures = 0
    let transientErrors = 0
    const fakeTransport: HostTransport = {
      ...previousTransport,
      openStream(_request, handlers) {
        openCount += 1
        const rejection = new StreamRejection(
          "response",
          400,
          "Bad Request",
          JSON.stringify({ error: { code: "invalid_request", retryable: false } }),
        )
        handlers.onError?.(rejection)
        handlers.onClose?.("stream-socket-error")
        return { close() {} }
      },
    }
    __setHostTransportForTest(fakeTransport)
    try {
      const dispose = connectRsiConversationStream("corr-r22-permanent", captureApiAuthority(), {
        onConnection() {},
        onEvent() {
          return null
        },
        onError() {
          transientErrors += 1
        },
        onPermanentFailure() {
          permanentFailures += 1
        },
      })
      dispose()
      expect(openCount).toBe(1)
      expect(permanentFailures).toBe(1)
      expect(transientErrors).toBe(0)
    } finally {
      __setHostTransportForTest(previousTransport)
    }
  })

  test("EL-09: Chinese expert squad catalog recovery title is fully localized", () => {
    expect(zhCN["expert_squad.catalog_recovery_title"]).toBe("专家团目录暂时不可用")
  })
})
