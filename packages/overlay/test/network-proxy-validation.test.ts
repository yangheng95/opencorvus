import { expect, test } from "bun:test"
import { isValidNetworkProxyUrl, validateNetworkProxyInput } from "../src/services/config"

test("isValidNetworkProxyUrl accepts credential-free http(s) URLs and rejects invalid shapes", () => {
  expect(isValidNetworkProxyUrl("http://127.0.0.1:7890")).toBe(true)
  expect(isValidNetworkProxyUrl("https://proxy.example.com:8443")).toBe(true)
  expect(isValidNetworkProxyUrl("  http://localhost:8080/  ")).toBe(true)

  expect(isValidNetworkProxyUrl("")).toBe(false)
  expect(isValidNetworkProxyUrl("http:127.0.0.1:7890")).toBe(false)
  expect(isValidNetworkProxyUrl("socks5://127.0.0.1:1080")).toBe(false)
  expect(isValidNetworkProxyUrl("javascript:alert(1)")).toBe(false)
  expect(isValidNetworkProxyUrl("http://user:pass@127.0.0.1:7890")).toBe(false)
  expect(isValidNetworkProxyUrl("https://user@proxy.example.com:8443")).toBe(false)
})

test("validateNetworkProxyInput maps URL and credential issues to their owning field", () => {
  const empty = {
    url: "",
    username: "",
    password: "",
    llmProvider: false,
    webResearch: false,
  }

  expect(validateNetworkProxyInput(empty)).toBeNull()
  expect(validateNetworkProxyInput(empty, { requireUrl: true })).toEqual({
    field: "url",
    key: "network.proxy.test_url_required",
  })
  expect(validateNetworkProxyInput({ ...empty, llmProvider: true })).toEqual({
    field: "url",
    key: "network.proxy.url_required",
  })
  expect(validateNetworkProxyInput({ ...empty, url: "http:127.0.0.1:7890", llmProvider: true })).toEqual({
    field: "url",
    key: "network.proxy.url_invalid",
  })
  expect(validateNetworkProxyInput({ ...empty, url: "http://user:pass@127.0.0.1:7890" })).toEqual({
    field: "url",
    key: "network.proxy.url_invalid",
  })
  expect(
    validateNetworkProxyInput({
      ...empty,
      url: "http://127.0.0.1:7890",
      username: "   ",
      password: "secret",
    }),
  ).toEqual({
    field: "username",
    key: "network.proxy.username_required",
  })
  expect(
    validateNetworkProxyInput({
      ...empty,
      url: "http://127.0.0.1:7890",
      username: "alice",
      password: "secret",
      llmProvider: true,
    }),
  ).toBeNull()
})
