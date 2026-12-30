import { expect, test } from "bun:test"
import {
  DEFAULT_SENSITIVE_APPS,
  isBrowserComputerDraftDirty,
  isValidCdpEndpointUrl,
  parseAppDenylist,
  parseBrowserComputerDraft,
  validateBrowserComputerCdpEndpoint,
} from "../src/components/settings/browser-computer-draft"

test("parseBrowserComputerDraft normalizes defaults and configured values", () => {
  const defaults = parseBrowserComputerDraft(undefined)
  expect(defaults).toEqual({
    browserEnabled: true,
    browserMode: "isolated",
    cdpEndpoint: "",
    allowPrivateNetwork: false,
    browserHeadless: true,
    computerEnabled: true,
    captureScope: "auto",
    agentCursor: true,
    appDenylist: DEFAULT_SENSITIVE_APPS.join(", "),
  })

  const configured = parseBrowserComputerDraft({
    browser: {
      enabled: false,
      mode: "cdp_endpoint",
      cdp_endpoint: "http://127.0.0.1:9222",
      allow_private_network: true,
      headless: false,
    },
    computer: {
      enabled: false,
      default_capture_scope: "window",
      agent_cursor: false,
      app_denylist: ["1Password", "Bitwarden"],
    },
  })
  expect(configured).toEqual({
    browserEnabled: false,
    browserMode: "cdp_endpoint",
    cdpEndpoint: "http://127.0.0.1:9222",
    allowPrivateNetwork: true,
    browserHeadless: false,
    computerEnabled: false,
    captureScope: "window",
    agentCursor: false,
    appDenylist: "1Password, Bitwarden",
  })
})

test("isBrowserComputerDraftDirty tracks real diffs and clears when reverted to saved values", () => {
  const saved = parseBrowserComputerDraft({
    browser: {
      enabled: true,
      mode: "isolated",
      cdp_endpoint: "http://127.0.0.1:9222",
      allow_private_network: false,
      headless: false,
    },
    computer: {
      enabled: true,
      default_capture_scope: "auto",
      agent_cursor: true,
      app_denylist: ["1Password", "Bitwarden"],
    },
  })

  expect(isBrowserComputerDraftDirty({ ...saved }, saved)).toBe(false)
  expect(
    isBrowserComputerDraftDirty(
      { ...saved, cdpEndpoint: "  http://127.0.0.1:9222  ", appDenylist: "1Password; Bitwarden\n" },
      saved,
    ),
  ).toBe(false)

  expect(isBrowserComputerDraftDirty({ ...saved, browserHeadless: true }, saved)).toBe(true)
  expect(isBrowserComputerDraftDirty({ ...saved, captureScope: "desktop" }, saved)).toBe(true)
  expect(isBrowserComputerDraftDirty({ ...saved, agentCursor: false }, saved)).toBe(true)
  expect(isBrowserComputerDraftDirty({ ...saved, appDenylist: "1Password, Bitwarden, KeePass" }, saved)).toBe(true)
  expect(parseAppDenylist("1Password, ; Bitwarden\nKeePass ")).toEqual(["1Password", "Bitwarden", "KeePass"])
})

test("isValidCdpEndpointUrl accepts http(s) and ws(s) endpoints and rejects unsupported schemes", () => {
  expect(isValidCdpEndpointUrl("http://127.0.0.1:9222")).toBe(true)
  expect(isValidCdpEndpointUrl("https://cdp.example.com:9222/json/version")).toBe(true)
  expect(isValidCdpEndpointUrl("ws://127.0.0.1:9222/devtools/browser/abc")).toBe(true)
  expect(isValidCdpEndpointUrl("wss://cdp.example.com/devtools/browser/abc")).toBe(true)
  expect(isValidCdpEndpointUrl("  http://localhost:9222  ")).toBe(true)

  expect(isValidCdpEndpointUrl("")).toBe(false)
  expect(isValidCdpEndpointUrl("javascript:alert(1)")).toBe(false)
  expect(isValidCdpEndpointUrl("ftp://127.0.0.1:9222")).toBe(false)
  expect(isValidCdpEndpointUrl("file:///tmp/cdp")).toBe(false)
  expect(isValidCdpEndpointUrl("http:127.0.0.1:9222")).toBe(false)
  expect(isValidCdpEndpointUrl("127.0.0.1:9222")).toBe(false)
})

test("validateBrowserComputerCdpEndpoint enforces required endpoint in cdp_endpoint mode and validates non-empty URLs across modes", () => {
  expect(validateBrowserComputerCdpEndpoint("cdp_endpoint", "")).toBe("required")
  expect(validateBrowserComputerCdpEndpoint("cdp_endpoint", "   ")).toBe("required")
  expect(validateBrowserComputerCdpEndpoint("cdp_endpoint", "javascript:alert(1)")).toBe("invalid")
  expect(validateBrowserComputerCdpEndpoint("cdp_endpoint", "ws://127.0.0.1:9222/devtools/browser/1")).toBeNull()

  expect(validateBrowserComputerCdpEndpoint("isolated", "")).toBeNull()
  expect(validateBrowserComputerCdpEndpoint("isolated", "ftp://127.0.0.1:9222")).toBe("invalid")
  expect(validateBrowserComputerCdpEndpoint("isolated", "http://127.0.0.1:9222")).toBeNull()
})
