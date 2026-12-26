import { describe, expect, test } from "bun:test"
import path from "node:path"
import { PNG } from "pngjs"
import { Global } from "../src/global"
import { pngLuminanceVariance } from "../src/runtime/png-metrics"
import { SystemProxy } from "../src/runtime/system-proxy"
import { childRestartHandoff, restartReplacementEnvironment } from "../src/server/restart-handoff"

describe("Round 28: runtime/system-proxy parsing boundary contract", () => {
  test("Windows registry parser rejects malformed ProxyEnable and unsupported-only ProxyServer while retaining PAC fallback", () => {
    const malformedEnable = SystemProxy.parseWindowsRegistry([
      "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
      "    ProxyEnable    REG_DWORD    invalid",
      "    ProxyServer    REG_SZ    127.0.0.1:7890",
    ].join("\r\n"))

    const unsupportedOnly = SystemProxy.parseWindowsRegistry([
      "    ProxyEnable    REG_DWORD    0x1",
      "    ProxyServer    REG_SZ    ftp=127.0.0.1:2121",
      "    AutoConfigURL  REG_SZ    http://proxy.corp/wpad.dat",
    ].join("\r\n"))

    const valid = SystemProxy.parseWindowsRegistry([
      "    ProxyEnable    REG_DWORD    0x00000001",
      "    ProxyServer    REG_SZ    http=127.0.0.1:7890;socks=127.0.0.1:7891",
      "    ProxyOverride  REG_SZ    <local>;*.internal",
    ].join("\r\n"))

    expect({ malformedEnable, unsupportedOnly, valid }).toEqual({
      malformedEnable: undefined,
      unsupportedOnly: { source: "windows", pacUrl: "http://proxy.corp/wpad.dat" },
      valid: {
        source: "windows",
        http: "http://127.0.0.1:7890",
        https: "http://127.0.0.1:7890",
        all: "socks5://127.0.0.1:7891",
        noProxy: "localhost,127.0.0.1,::1,*.local,*.internal",
        pacUrl: undefined,
      },
    })
  })

  test("macOS, GNOME, and KDE parsers bracket bare IPv6 hosts, reject out-of-range ports, and omit empty manual projections", () => {
    const macIpv6 = SystemProxy.parseMacScutil([
      "<dictionary> {",
      "  HTTPEnable : 1",
      "  HTTPProxy : ::1",
      "  HTTPPort : 8080",
      "  HTTPSEnable : 1",
      "  HTTPSProxy : 127.0.0.1",
      "  HTTPSPort : 0",
      "  SOCKSEnable : 1",
      "  SOCKSProxy : 127.0.0.1",
      "  SOCKSPort : 70000",
      "}",
    ].join("\n"))

    const gnomeEmptyManual = SystemProxy.parseGnomeSettings([
      "org.gnome.system.proxy mode 'manual'",
      "org.gnome.system.proxy.http host '127.0.0.1'",
      "org.gnome.system.proxy.http port 0",
      "org.gnome.system.proxy.https host '127.0.0.1'",
      "org.gnome.system.proxy.https port 99999",
    ].join("\n"))

    const kdeIpv6 = SystemProxy.parseKdeSettings({
      ProxyType: "1",
      httpProxy: "::1 8080",
      httpsProxy: "http://127.0.0.1 8443",
      socksProxy: "127.0.0.1 0",
    })

    const kdeEmptyManual = SystemProxy.parseKdeSettings({
      ProxyType: "1",
      httpProxy: "127.0.0.1 0",
      httpsProxy: "127.0.0.1 70000",
    })

    expect({ macIpv6, gnomeEmptyManual, kdeIpv6, kdeEmptyManual }).toEqual({
      macIpv6: {
        source: "macos",
        http: "http://[::1]:8080",
        https: "http://[::1]:8080",
        all: undefined,
        noProxy: undefined,
        pacUrl: undefined,
      },
      gnomeEmptyManual: undefined,
      kdeIpv6: {
        source: "kde",
        http: "http://[::1]:8080",
        https: "http://127.0.0.1:8443",
        all: undefined,
        noProxy: undefined,
      },
      kdeEmptyManual: undefined,
    })
  })
})

describe("Round 28: server/restart-handoff root containment and port bounds", () => {
  function withHandoffEnv<T>(payload: unknown, fn: () => T): T {
    const previous = process.env.OPENCORVUS_RESTART_HANDOFF
    process.env.OPENCORVUS_RESTART_HANDOFF = JSON.stringify(payload)
    try {
      return fn()
    } finally {
      if (previous === undefined) delete process.env.OPENCORVUS_RESTART_HANDOFF
      else process.env.OPENCORVUS_RESTART_HANDOFF = previous
    }
  }

  test("normalizes valid supervisor root with trailing separator and rejects invalid ports or escaped roots", () => {
    const canonicalRoot = path.join(path.resolve(Global.Path.temporary), "supervisor-round28")
    const basePayload = {
      protocol: 1 as const,
      requestID: "req-round28",
      root: `${canonicalRoot}${path.sep}`,
      owner: { occurrenceID: "occ-1", pid: 1234, processInstanceID: "win32:1" },
      hostname: "127.0.0.1",
      port: 7878,
    }

    const accepted = withHandoffEnv(basePayload, () => childRestartHandoff())
    expect(accepted).toEqual({ ...basePayload, root: canonicalRoot })

    if (process.platform === "win32") {
      const toggledDrive =
        canonicalRoot[0] === canonicalRoot[0]!.toUpperCase()
          ? canonicalRoot[0]!.toLowerCase() + canonicalRoot.slice(1)
          : canonicalRoot[0]!.toUpperCase() + canonicalRoot.slice(1)
      const caseAccepted = withHandoffEnv({ ...basePayload, root: toggledDrive }, () => childRestartHandoff())
      expect(caseAccepted?.root.toLowerCase()).toBe(canonicalRoot.toLowerCase())
    }

    expect(() => withHandoffEnv({ ...basePayload, port: 65536 }, () => childRestartHandoff())).toThrow()
    expect(() =>
      withHandoffEnv({ ...basePayload, root: path.join(canonicalRoot, "..", "other-dir") }, () => childRestartHandoff()),
    ).toThrow("Restart handoff root is outside its runtime")
  })

  test("strips supervisor-owned restart env case-insensitively on Windows and accepts extended-length handoff roots", () => {
    const cleaned = restartReplacementEnvironment(
      {
        KEEP_ME: "yes",
        OPENCORVUS_PROCESS_OCCURRENCE_PATH: "stale-upper",
        opencorvus_process_occurrence_id: "stale-lower",
      },
      { OpenCorvus_Process_Shutdown_Request_Path: "stale-mixed" },
    )
    expect(cleaned.KEEP_ME).toBe("yes")
    expect(cleaned.OPENCORVUS_PROCESS_OCCURRENCE_PATH).toBeUndefined()
    if (process.platform === "win32") {
      expect(cleaned.opencorvus_process_occurrence_id).toBeUndefined()
      expect(cleaned.OpenCorvus_Process_Shutdown_Request_Path).toBeUndefined()

      const canonicalRoot = path.join(path.resolve(Global.Path.temporary), "supervisor-round41")
      const extendedPayload = {
        protocol: 1,
        requestID: "req-round41",
        root: `\\\\?\\${canonicalRoot}`,
        owner: { occurrenceID: "occ-1", pid: 1234, processInstanceID: "win32:1" },
        hostname: "127.0.0.1",
        port: 7878,
      }
      const accepted = withHandoffEnv(extendedPayload, () => childRestartHandoff())
      expect(accepted?.root).toBe(path.resolve(`\\\\?\\${canonicalRoot}`))
    }
  })
})

describe("Round 28: runtime/png-metrics variance stability", () => {
  test("clamps uniform floating-point rounding to zero and computes exact variance for contrasting pixels", () => {
    const uniform = new PNG({ width: 256, height: 128 })
    for (let i = 0; i < uniform.data.length; i += 4) {
      uniform.data[i] = 3
      uniform.data[i + 1] = 7
      uniform.data[i + 2] = 13
      uniform.data[i + 3] = 255
    }

    const contrasting = new PNG({ width: 128, height: 1 })
    for (let x = 0; x < 128; x++) {
      const value = x < 64 ? 0 : 255
      const offset = x * 4
      contrasting.data[offset] = value
      contrasting.data[offset + 1] = value
      contrasting.data[offset + 2] = value
      contrasting.data[offset + 3] = 255
    }

    const uniformVariance = pngLuminanceVariance(uniform)
    const contrastingVariance = pngLuminanceVariance(contrasting)
    expect(uniformVariance).toBe(0)
    expect(Object.is(uniformVariance, -0)).toBe(false)
    expect(contrastingVariance).toBeCloseTo(16256.25, 4)
  })
})
