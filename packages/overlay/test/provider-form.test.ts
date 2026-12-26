import { resolveModelContextLimit } from "../src/utils/floating-status-telemetry"
import { configDraftMergePatch } from "../src/services/config"
import { describe, expect, test } from "bun:test"
import { readProviderTestResult } from "../src/services/llm"
import {
  applyProviderForm,
  CUSTOM_PROVIDER_PROTOCOLS,
  isProviderFormDirty,
  mergeDiscoveredProviderModelLimits,
  mergeDiscoveredProviderModels,
  modelTestTarget,
  parseProviderModelLimits,
  parseProviderTransport,
  providerFormID,
  providerFormValues,
  providerModelIDs,
  ProviderModelLimitError,
  validateProviderFormApi,
} from "../src/services/provider-form"

const blank = providerFormValues({})

describe("provider declaration identity", () => {
  test.each([
    ["http://127.0.0.1:18645/v1", "127-0-0-1-18645"],
    ["http://127.0.0.1:18647/v1", "127-0-0-1-18647"],
    ["http://10.0.0.2:8080/v1", "10-0-0-2-8080"],
    ["http://127.1:18645/v1", "127-0-0-1-18645"],
    ["http://[::1]:18645/v1", "ipv6-__1-18645"],
    ["http://[0:0:0:0:0:0:0:1]:18645/v1", "ipv6-__1-18645"],
    ["http://[::2]:18645/v1", "ipv6-__2-18645"],
    ["http://[2001:db8::1]:8080/v1", "ipv6-2001_db8__1-8080"],
    ["http://[2001:db8:1::1]:18651/v1", "ipv6-2001_db8_1__1-18651"],
    ["http://[2001:db8::1:1]:18651/v1", "ipv6-2001_db8__1_1-18651"],
    ["http://[2001:0db8:0001:0:0:0:0:0001]:18651/v1", "ipv6-2001_db8_1__1-18651"],
    ["http://[2001:DB8:0:0:0:0:1:1]:18651/v1", "ipv6-2001_db8__1_1-18651"],
    ["http://[1:2:3:4:5:6:7:8]:18651/v1", "ipv6-1_2_3_4_5_6_7_8-18651"],
    ["http://[2001:db8:1::]:18651/v1", "ipv6-2001_db8_1__-18651"],
    ["http://[::]:18651/v1", "ipv6-__-18651"],
    ["https://[::1]:443/v1", "ipv6-__1"],
    ["http://localhost:18645/v1", "localhost-18645"],
    ["http://localhost:18647/v1", "localhost-18647"],
    ["http://models.localhost:18645/v1", "models-localhost-18645"],
    ["http://localhost:80/v1", "localhost"],
    ["https://localhost:443/v1", "localhost"],
    ["https://api.openai.com/v1", "openai"],
    ["https://api.anthropic.com/v1", "anthropic"],
    ["https://gateway.example/v1", "gateway"],
  ])("projects %s to its declaration key", (api, expected) => {
    expect(providerFormID({ id: "", name: "", api })).toBe(expected)
  })

  test.each([
    [{ existing: "Existing_ID", id: "new-id", name: "New name" }, "Existing_ID"],
    [{ existing: "0", id: "", name: "" }, "0"],
    [{ id: " My_Custom_ID ", name: "Local models" }, "my_custom_id"],
    [{ id: "", name: " Local Models " }, "local-models"],
  ] as const)("retains existing and explicit declaration ownership %#", (identity, expected) => {
    expect(providerFormID({ ...identity, api: "http://127.0.0.1:18645/v1" })).toBe(expected)
  })

  test("creates two complete declarations for two local services", () => {
    const declarations = Object.fromEntries(
      ["http://127.0.0.1:18645/v1", "http://127.0.0.1:18647/v1"].map((api) => {
        const id = providerFormID({ id: "", name: "", api })
        return [
          id,
          applyProviderForm({ id, current: undefined, initial: null, values: { ...blank, api } }),
        ]
      }),
    )
    expect(declarations).toEqual({
      "127-0-0-1-18645": { name: "127-0-0-1-18645", api: "http://127.0.0.1:18645/v1", protocol: "openai-chat", env: [], models: {} },
      "127-0-0-1-18647": { name: "127-0-0-1-18647", api: "http://127.0.0.1:18647/v1", protocol: "openai-chat", env: [], models: {} },
    })
  })

  test("creates complete IPv6 declarations with distinct zero segment positions", () => {
    const declarations = Object.fromEntries(
      ["http://[2001:db8:1::1]:18651/v1", "http://[2001:db8::1:1]:18651/v1"].map((api) => {
        const id = providerFormID({ id: "", name: "", api })
        return [
          id,
          applyProviderForm({ id, current: undefined, initial: null, values: { ...blank, api } }),
        ]
      }),
    )
    expect(declarations).toEqual({
      "ipv6-2001_db8_1__1-18651": {
        name: "ipv6-2001_db8_1__1-18651",
        api: "http://[2001:db8:1::1]:18651/v1",
        protocol: "openai-chat",
        env: [],
        models: {},
      },
      "ipv6-2001_db8__1_1-18651": {
        name: "ipv6-2001_db8__1_1-18651",
        api: "http://[2001:db8::1:1]:18651/v1",
        protocol: "openai-chat",
        env: [],
        models: {},
      },
    })
  })
})

const original = {
  name: "Local catalog",
  api: "http://127.0.0.1:17879/v1",
  protocol: "openai-chat" as const,
  env: ["LOCAL_MODEL_KEY", "ALTERNATE_MODEL_KEY"],
  whitelist: ["qwen3-next:80b"],
  options: { timeout: 42000, headers: { "x-local-route": "audit" } },
  models: {
    "qwen3-next:80b": {
      name: "Qwen 80B",
      tool_call: false,
      limit: { context: 123456, output: 4096 },
      variants: { careful: { reasoningEffort: "high" } },
      cost: { input: 0, output: 0 },
    },
  },
}

describe("custom endpoint protocols", () => {
  test("uses Chat for a new endpoint and the projected default for an implicit declaration", () => {
    expect(blank.protocol).toBe("openai-chat")
    expect(providerFormValues({ api: original.api }, "google-gemini").protocol).toBe("google-gemini")
    expect(CUSTOM_PROVIDER_PROTOCOLS).toEqual([
      "openai-chat", "open-responses", "openai-responses", "anthropic-messages", "google-gemini", "google-interactions",
    ])
  })

  test("round-trips explicit overrides, including a pinned default, and resolves test targets", () => {
    const definition = applyProviderForm({
      id: "local",
      initial: null,
      current: undefined,
      values: {
        ...blank,
        api: original.api,
        models: "chat\nreasoning\npinned",
        modelProtocols: new Map([["reasoning", "open-responses"], ["pinned", "openai-chat"]]),
      },
    })
    expect(definition.models).toEqual({
      chat: { name: "chat", tool_call: true },
      reasoning: { name: "reasoning", tool_call: true, provider: { protocol: "open-responses" } },
      pinned: { name: "pinned", tool_call: true, provider: { protocol: "openai-chat" } },
    })
    const initial = providerFormValues(definition)
    expect([...initial.modelProtocols]).toEqual([["reasoning", "open-responses"], ["pinned", "openai-chat"]])
    const values = { ...initial, protocol: "google-interactions" as const }
    expect(modelTestTarget(values, "chat")).toEqual({ modelID: "chat", protocol: "google-interactions" })
    expect(modelTestTarget(values, "pinned")).toEqual({ modelID: "pinned", protocol: "openai-chat" })
    expect(modelTestTarget(values, "reasoning")).toEqual({ modelID: "reasoning", protocol: "open-responses" })
    expect(applyProviderForm({ id: "local", initial, current: definition, values })).toEqual({
      ...definition, protocol: "google-interactions",
    })
  })

  test("updates and clears an override independently from the model list and provider metadata", () => {
    const gateway = { api: "https://gateway.example/v1", npm: "@ai-sdk/openai" }
    const current = {
      ...original,
      models: {
        alias: { id: "remote", name: "Alias", provider: gateway },
        second: { name: "Second" },
      },
    }
    const initial = providerFormValues(current)
    const saved = applyProviderForm({
      id: "local", initial, current,
      values: { ...initial, modelProtocols: new Map([["alias", "openai-responses"], ["second", "google-gemini"]]) },
    })
    expect(saved.models).toEqual({
      alias: { id: "remote", name: "Alias", provider: { ...gateway, protocol: "openai-responses" } },
      second: { name: "Second", provider: { protocol: "google-gemini" } },
    })
    const reloaded = providerFormValues(saved)
    expect(applyProviderForm({
      id: "local", initial: reloaded, current: saved, values: { ...reloaded, modelProtocols: new Map() },
    })).toEqual(current)
  })

  test("clears incompatible legacy npm when switching default or model protocol while keeping compatible npm", () => {
    const legacy = {
      name: "Legacy Proxy",
      api: "https://legacy.example/v1",
      npm: "@ai-sdk/anthropic",
      models: {
        claude: { name: "Claude", provider: { api: "https://legacy.example/v1", npm: "@ai-sdk/anthropic" } },
        azure: { name: "Azure", provider: { npm: "@ai-sdk/azure" } },
      },
    }
    const initial = providerFormValues(legacy, "anthropic-messages")
    const switched = applyProviderForm({
      id: "legacy",
      initial,
      current: legacy,
      values: {
        ...initial,
        protocol: "openai-chat",
        modelProtocols: new Map([
          ["claude", "google-gemini"],
          ["azure", "openai-chat"],
        ]),
      },
    })
    expect(switched.protocol).toBe("openai-chat")
    expect(switched.npm).toBeUndefined()
    expect(switched.models?.claude?.provider).toEqual({
      api: "https://legacy.example/v1",
      protocol: "google-gemini",
    })
    expect(switched.models?.azure?.provider).toEqual({
      npm: "@ai-sdk/azure",
      protocol: "openai-chat",
    })
  })

  test("discovery appends unique IDs while keeping aliases, overrides, variants and peer edits", () => {
    const alias = {
      ...original.models["qwen3-next:80b"], id: "remote:80b",
      provider: { protocol: "open-responses" as const, api: original.api },
    }
    const definition = { ...original, models: { alias, local: { attachment: true } } }
    const initial = providerFormValues(definition)
    const models = mergeDiscoveredProviderModels(initial.models + "\r\nmanual", ["alias", " remote/new ", "remote/new"])
    expect(models).toBe("alias\nlocal\nmanual\nremote/new")
    const current = { ...definition, models: { ...definition.models, alias: { ...alias, reasoning: true }, peer: { name: "Peer" } } }
    const saved = applyProviderForm({
      id: "local", initial, current, values: { ...initial, models },
    })
    expect(saved.models).toEqual({
      ...current.models,
      manual: { name: "manual", tool_call: true },
      "remote/new": { name: "remote/new", tool_call: true },
    })
    expect(modelTestTarget(providerFormValues(saved), "alias")).toEqual({ modelID: "alias", protocol: "open-responses" })
  })

  test.each([
    "PROVIDER_PROTOCOL_UNSUPPORTED", "PROVIDER_PROTOCOL_AUTH_CONFLICT", "model_not_projected",
    "credentials_missing", "catalog_unreadable", "provider_disabled",
  ])("decodes the complete connection receipt for %s", (code) => {
    const result = {
      ok: false, status: "error", code, providerID: "local", modelID: "alias", message: code, output: "",
    }
    expect(readProviderTestResult(result)).toEqual(result)
  })
})

describe("custom endpoint transport", () => {
  test.each(["none", "gzip", "zstd"] as const)("round-trips %s and both phase timeout policies", (encoding) => {
    const options = {
      headerTimeout: 1, chunkTimeout: false as const, encoding, supportsMultiPartToolContent: false,
      headers: { "X-Region": "us-east" }, body: { metadata: { tags: ["a", "b"] }, temperature: 0.2 },
    }
    const fields = providerFormValues({ options }).transport
    expect(fields).toMatchObject({ headerTimeout: "1", chunkTimeout: false, supportsMultiPartToolContent: "false" })
    expect(parseProviderTransport(fields)).toEqual(options)
    expect(applyProviderForm({
      id: "local", initial: null, current: undefined, values: { ...blank, api: original.api, transport: fields },
    }).options).toEqual(options)
  })

  test("distinguishes inherited, disabled and positive integer timeouts", () => {
    expect(parseProviderTransport(blank.transport)).toEqual({})
    expect(parseProviderTransport({
      ...blank.transport, headerTimeout: false, chunkTimeout: " 3600000 ", supportsMultiPartToolContent: "true",
    })).toEqual({ headerTimeout: false, chunkTimeout: 3600000, supportsMultiPartToolContent: true })
  })

  test.each([
    ["headerTimeout", "0"], ["chunkTimeout", "-1"], ["headerTimeout", "0.5"],
    ["chunkTimeout", "9007199254740992"], ["headerTimeout", "1e3"],
    ["encoding", "br"], ["supportsMultiPartToolContent", "yes"],
    ["headers", '{"X-Region":42}'], ["body", "[]"], ["body", "{"], ["headers", "null"],
  ] as const)("reports a field-specific transport error for %s = %s", (field, value) => {
    let outcome: unknown
    try {
      outcome = parseProviderTransport({ ...blank.transport, [field]: value })
    } catch (error) {
      outcome = error
    }
    expect(outcome).toMatchObject({ name: "ProviderTransportError", field })
  })

  test("applies targeted transport changes to the latest headers, body and options", () => {
    const definition = {
      ...original,
      options: {
        ...original.options, headerTimeout: 50, chunkTimeout: 20, encoding: "gzip" as const,
        supportsMultiPartToolContent: true, body: { metadata: { source: "original", mode: "fast" } },
      },
    }
    const initial = providerFormValues(definition)
    const current = {
      ...definition,
      options: {
        ...definition.options, chunkTimeout: 100, customSetting: true,
        headers: { ...definition.options.headers, "X-Peer": "peer" },
        body: { metadata: { source: "peer", mode: "fast" }, extra: [1] },
      },
    }
    const saved = applyProviderForm({
      id: "local", initial, current,
      values: { ...initial, transport: {
        ...initial.transport, headerTimeout: "", encoding: "", supportsMultiPartToolContent: "",
        headers: '{"x-local-route":"changed"}', body: '{"metadata":{"source":"original","mode":"accurate"}}',
      } },
    })
    expect(saved.options).toEqual({
      timeout: 42000, chunkTimeout: 100, customSetting: true,
      headers: { "x-local-route": "changed", "X-Peer": "peer" },
      body: { metadata: { source: "peer", mode: "accurate" }, extra: [1] },
    })
  })

  test("combines independent first edits to previously empty request options", () => {
    const initial = providerFormValues({ api: original.api })
    const current = {
      api: original.api,
      options: { headers: { "X-Peer": "one" }, body: { metadata: { source: "peer" } } },
    }
    const saved = applyProviderForm({
      id: "local", initial, current,
      values: { ...initial, transport: {
        ...initial.transport, headers: '{"X-Local":"two"}', body: '{"metadata":{"mode":"fast"}}',
      } },
    })
    expect(saved.options).toEqual({
      headers: { "X-Peer": "one", "X-Local": "two" }, body: { metadata: { source: "peer", mode: "fast" } },
    })
  })
})

describe("provider declaration edits", () => {
  for (const [label, models] of [
    ["empty", ""],
    ["whitespace", " \t\r\n \n"],
  ] as const) {
    test(`creates an exact bootstrap declaration from ${label} model input`, () => {
      expect(
        applyProviderForm({
          id: "bootstrap",
          current: undefined,
          initial: null,
          values: { ...blank, name: "Bootstrap", api: "http://localhost:17879/v1/", models },
        }),
      ).toEqual({ name: "Bootstrap", api: "http://localhost:17879/v1", protocol: "openai-chat", env: [], models: {} })
    })
  }

  for (const [label, definition] of [
    ["absent models", { name: "Bootstrap", api: original.api, options: original.options }],
    ["empty models", { name: "Bootstrap", api: original.api, options: original.options, models: {} }],
    ["absent API", { name: "Bootstrap", options: original.options, models: {} }],
  ] as const) {
    test(`edits a ${label} declaration with exact field ownership`, () => {
      const initial = providerFormValues(definition)
      expect(
        applyProviderForm({
          id: "bootstrap",
          current: definition,
          initial,
          values: { ...initial, name: "Renamed", env: "FIRST, SECOND" },
        }),
      ).toEqual({ ...definition, name: "Renamed", env: ["FIRST", "SECOND"] })
    })
  }

  for (const [label, modelField] of [
    ["absent", {}],
    ["empty", { models: {} }],
  ] as const) {
    test(`preserves peer additions when the initial ${label} models stay empty`, () => {
      const definition = { name: "Bootstrap", api: original.api, ...modelField }
      const initial = providerFormValues(definition)
      const current = {
        ...definition,
        api: "http://localhost:17879/peer/v1",
        options: original.options,
        models: original.models,
      }
      expect(
        applyProviderForm({
          id: "bootstrap",
          current,
          initial,
          values: { ...initial, name: "Renamed", models: " \n" },
        }),
      ).toEqual({ ...current, name: "Renamed" })
    })
  }

  for (const [label, peer] of [
    ["an empty declaration", {}],
    [
      "the peer declaration",
      { "peer:latest": { name: "Peer", tool_call: false, limit: { context: 9000, output: 512 } } },
    ],
  ] as const) {
    test(`clearing the final original ID leaves ${label}`, () => {
      const initial = providerFormValues(original)
      const current = { ...original, models: { ...original.models, ...peer } }
      expect(
        applyProviderForm({
          id: "local",
          current,
          initial,
          values: { ...initial, models: " \r\n" },
        }),
      ).toEqual({ ...current, models: peer })
      expect(current.models).toEqual({ ...original.models, ...peer })
    })
  }

  test("empty model intent retains the existing explicit API and identity error contracts", () => {
    const definition = { name: "Bootstrap", api: original.api, models: {} }
    const initial = providerFormValues(definition)
    for (const [current, baseline, api, name, code] of [
      [undefined, null, "", "ProviderFormApiError", "PROVIDER_API_REQUIRED"],
      [definition, initial, "ftp://localhost/v1", "ProviderFormApiError", "PROVIDER_API_INVALID"],
      [definition, null, original.api, "ProviderFormConflictError", "PROVIDER_ALREADY_EXISTS"],
      [undefined, initial, original.api, "ProviderFormConflictError", "PROVIDER_REMOVED"],
    ] as const) {
      let outcome: unknown
      try {
        outcome = applyProviderForm({ id: "bootstrap", current, initial: baseline, values: { ...initial, api } })
      } catch (error) {
        outcome = error
      }
      expect(outcome).toMatchObject({ name, code })
    }
  })

  test("validates explicit HTTP endpoints with standard host and port parsing", () => {
    for (const [raw, value] of [
      [" HTTPS://example.com/v1/// ", "HTTPS://example.com/v1"],
      ["http://localhost:17879/v1", "http://localhost:17879/v1"],
      ["http://[::1]:17879/v1/", "http://[::1]:17879/v1"],
      ["https://例子.测试/接口?region=cn", "https://例子.测试/接口?region=cn"],
    ]) {
      expect(validateProviderFormApi(raw)).toEqual({ ok: true, changed: true, value })
    }
  })

  test("maps malformed explicit endpoints to the form error contract", () => {
    for (const [api, code] of [
      [" ", "PROVIDER_API_REQUIRED"],
      ["not-a-url", "PROVIDER_API_INVALID"],
      ["ftp://example.com/v1", "PROVIDER_API_INVALID"],
      ["https://", "PROVIDER_API_INVALID"],
      ["https://[::1", "PROVIDER_API_INVALID"],
      ["http://localhost:70000/v1", "PROVIDER_API_INVALID"],
      ["https:example.com/v1", "PROVIDER_API_INVALID"],
      ["https://sample-user@example.com/v1", "PROVIDER_API_INVALID"],
    ]) {
      expect(validateProviderFormApi(api)).toEqual({ ok: false, changed: true, code })
      let outcome: unknown
      try {
        outcome = applyProviderForm({
          id: "local",
          current: undefined,
          initial: null,
          values: { ...blank, name: "Local", api, models: "local:latest" },
        })
      } catch (error) {
        outcome = error
      }
      expect(outcome).toMatchObject({ name: "ProviderFormApiError", code })
      try {
        outcome = applyProviderForm({
          id: "local",
          current: original,
          initial: providerFormValues(original),
          values: { ...providerFormValues(original), api },
        })
      } catch (error) {
        outcome = error
      }
      expect(outcome).toMatchObject({ name: "ProviderFormApiError", code })
    }
  })

  test("preserves current endpoint ownership when only another field was edited", () => {
    for (const definition of [
      { name: "Inherited", models: original.models },
      { ...original, api: "https://${PROVIDER_HOST}/v1" },
    ]) {
      const initial = providerFormValues(definition)
      const current = { ...definition, api: "https://current.example/v1" }
      expect(validateProviderFormApi(initial.api, initial.api)).toEqual({
        ok: true,
        changed: false,
        value: initial.api,
      })
      expect(applyProviderForm({ id: "local", current, initial, values: { ...initial, name: "Renamed" } })).toEqual({
        ...current,
        name: "Renamed",
      })
      expect(
        applyProviderForm({ id: "local", current: definition, initial, values: { ...initial, name: "Renamed" } }),
      ).toEqual({
        ...definition,
        name: "Renamed",
      })
    }
  })

  test("applies a valid explicit endpoint correction to the latest definition", () => {
    const current = { ...original, api: "not-a-url" }
    const initial = providerFormValues(current)
    expect(
      applyProviderForm({ id: "local", current, initial, values: { ...initial, api: "http://localhost:17879/v1/" } }),
    ).toEqual({
      ...current,
      api: "http://localhost:17879/v1",
    })
  })

  test("projects all environment names, protocol, and exact model identities", () => {
    expect(providerFormValues(original)).toEqual({
      name: "Local catalog",
      api: "http://127.0.0.1:17879/v1",
      protocol: "openai-chat",
      env: "LOCAL_MODEL_KEY, ALTERNATE_MODEL_KEY",
      models: "qwen3-next:80b",
      modelProtocols: new Map(),
      modelLimits: new Map([["qwen3-next:80b", { input: "", context: "123456", output: "4096" }]]),
      transport: {
        headerTimeout: "", chunkTimeout: "", encoding: "", supportsMultiPartToolContent: "",
        headers: '{\n  "x-local-route": "audit"\n}', body: "",
      },
    })
    expect(providerModelIDs(" qwen3-next:80b\r\nqwen3-next:80b\norg/model:tag\n")).toEqual([
      "qwen3-next:80b",
      "org/model:tag",
    ])
  })

  test("applies explicit API protocol on creation and update while preserving untouched protocol edits", () => {
    expect(
      applyProviderForm({
        id: "anthropic-proxy",
        current: undefined,
        initial: null,
        values: {
          ...blank,
          name: "Anthropic Proxy",
          api: "https://proxy.example/v1",
          protocol: "anthropic-messages",
          env: "",
          models: "claude-sonnet-4-5",
        },
      }),
    ).toEqual({
      name: "Anthropic Proxy",
      api: "https://proxy.example/v1",
      protocol: "anthropic-messages",
      env: [],
      models: { "claude-sonnet-4-5": { name: "claude-sonnet-4-5", tool_call: true } },
    })

    const initial = providerFormValues(original)
    const currentWithPeerProtocol = { ...original, protocol: "google-gemini" as const }
    expect(
      applyProviderForm({
        id: "local",
        current: currentWithPeerProtocol,
        initial,
        values: { ...initial, name: "Renamed" },
      }),
    ).toEqual({
      ...currentWithPeerProtocol,
      name: "Renamed",
    })
    expect(
      applyProviderForm({
        id: "local",
        current: currentWithPeerProtocol,
        initial,
        values: { ...initial, protocol: "anthropic-messages" },
      }),
    ).toEqual({
      ...currentWithPeerProtocol,
      protocol: "anthropic-messages",
    })
  })

  test("changes the submitted name while preserving current runtime metadata", () => {
    const initial = providerFormValues(original)
    const current = { ...original, options: { ...original.options, timeout: 73000 } }
    expect(applyProviderForm({ id: "local", current, initial, values: { ...initial, name: "Renamed" } })).toEqual({
      ...current,
      name: "Renamed",
    })
    expect(current).toEqual({ ...original, options: { ...original.options, timeout: 73000 } })
  })

  test("retains concurrent edits to untouched fields and model metadata", () => {
    const initial = providerFormValues(original)
    const current = {
      ...original,
      api: "http://127.0.0.1:17879/new/v1",
      env: ["NEW_MODEL_KEY"],
      models: { ...original.models, "new:latest": { name: "Concurrent model", tool_call: false } },
    }
    expect(applyProviderForm({ id: "local", current, initial, values: { ...initial, name: "Changed" } })).toEqual({
      ...current,
      name: "Changed",
    })
  })

  test("merges explicit model additions and removals with concurrent catalog changes", () => {
    const initial = providerFormValues(original)
    const current = { ...original, models: { ...original.models, "peer:latest": { name: "Peer", tool_call: false } } }
    expect(applyProviderForm({ id: "local", current, initial, values: { ...initial, models: "new:80b" } })).toEqual({
      ...current,
      models: {
        "peer:latest": { name: "Peer", tool_call: false },
        "new:80b": { name: "new:80b", tool_call: true },
      },
    })
    expect(current.models).toEqual({ ...original.models, "peer:latest": { name: "Peer", tool_call: false } })
  })

  test("creates new models with exact identifiers and all submitted environment names", () => {
    expect(
      applyProviderForm({
        id: "local",
        current: undefined,
        initial: null,
        values: { ...blank, api: " http://127.0.0.1:17879/v1/// ", env: "FIRST, SECOND, FIRST", models: "qwen:80b" },
      }),
    ).toEqual({
      name: "local",
      api: "http://127.0.0.1:17879/v1",
      protocol: "openai-chat",
      env: ["FIRST", "SECOND"],
      models: { "qwen:80b": { name: "qwen:80b", tool_call: true } },
    })
  })

  test("applies explicit endpoint and environment edits while retaining a peer model removal", () => {
    const initial = providerFormValues(original)
    const current = { ...original, models: { "peer:latest": { name: "Peer", tool_call: false } } }
    expect(
      applyProviderForm({
        id: "local",
        current,
        initial,
        values: { ...initial, api: "http://127.0.0.1:17879/revised/", env: "", models: `${initial.models}\nnew:80b` },
      }),
    ).toEqual({
      ...current,
      api: "http://127.0.0.1:17879/revised",
      env: [],
      models: {
        "peer:latest": { name: "Peer", tool_call: false },
        "new:80b": { name: "new:80b", tool_call: true },
      },
    })
  })

  test("maps stale provider identity to an explicit conflict contract", () => {
    const initial = providerFormValues(original)
    for (const [current, baseline, code] of [
      [original, null, "PROVIDER_ALREADY_EXISTS"],
      [undefined, initial, "PROVIDER_REMOVED"],
    ] as const) {
      let outcome: unknown
      try {
        outcome = applyProviderForm({ id: "local", current, initial: baseline, values: initial })
      } catch (error) {
        outcome = error
      }
      expect(outcome).toMatchObject({ name: "ProviderFormConflictError", code })
    }
  })

  test("round-trips per-model context/output limits, preserves untouched limit.input, merges discovery metadata, and validates positive integers", () => {
    const initial = providerFormValues({
      ...original,
      models: {
        "astra-1m": {
          name: "Astra 1M",
          tool_call: true,
          limit: { context: 1_050_000, input: 922_000, output: 128_000 },
        },
        "custom-bare": {
          name: "Custom Bare",
          tool_call: true,
        },
      },
    })
    expect(initial.modelLimits.get("astra-1m")).toEqual({ input: "922000", context: "1050000", output: "128000" })
    expect(initial.modelLimits.size).toBe(1)

    // Discovery populates blank fields without overwriting existing saved limits.
    const mergedLimits = mergeDiscoveredProviderModelLimits(initial.modelLimits, {
      "astra-1m": { limit: { context: 200_000, output: 16_000 } },
      "custom-bare": { limit: { context: 131_072, output: 32_768 } },
      "discovered-new": { limit: { input: 64_000, output: 8_192 } },
    })
    expect(mergedLimits.get("astra-1m")).toEqual({ input: "922000", context: "1050000", output: "128000" })
    expect(mergedLimits.get("custom-bare")).toEqual({ input: "", context: "131072", output: "32768" })
    expect(mergedLimits.get("discovered-new")).toEqual({ input: "64000", context: "", output: "8192" })

    const current = {
      ...original,
      models: {
        "astra-1m": {
          name: "Astra 1M",
          tool_call: true,
          limit: { context: 1_050_000, input: 922_000, output: 128_000 },
        },
        "custom-bare": {
          name: "Custom Bare",
          tool_call: true,
        },
      },
    }
    const saved = applyProviderForm({
      id: "local",
      initial,
      current,
      values: {
        ...initial,
        models: "astra-1m\ncustom-bare\ndiscovered-new",
        modelLimits: new Map([
          ["astra-1m", { input: "922000", context: "1050000", output: "65536" }],
          ["custom-bare", { input: "", context: "131072", output: "" }],
          ["discovered-new", { input: "64000", context: "", output: "8192" }],
        ]),
      },
    })
    expect(saved.models).toEqual({
      "astra-1m": {
        name: "Astra 1M",
        tool_call: true,
        limit: { context: 1_050_000, input: 922_000, output: 65_536 },
      },
      "custom-bare": {
        name: "Custom Bare",
        tool_call: true,
        limit: { context: 131_072 },
      },
      "discovered-new": {
        name: "discovered-new",
        tool_call: true,
        limit: { input: 64_000, output: 8_192 },
      },
    })

    // Clearing both limits deletes the empty limit object cleanly.
    const reloaded = providerFormValues(saved)
    const cleared = applyProviderForm({
      id: "local",
      initial: reloaded,
      current: saved,
      values: {
        ...reloaded,
        modelLimits: new Map([
          ["astra-1m", { input: "922000", context: "1050000", output: "65536" }],
          ["custom-bare", { input: "", context: "", output: "" }],
          ["discovered-new", { input: "", context: "", output: "" }],
        ]),
      },
    })
    expect(cleared.models?.["custom-bare"]).toEqual({ name: "Custom Bare", tool_call: true })
    expect(cleared.models?.["discovered-new"]).toEqual({ name: "discovered-new", tool_call: true })

    // Invalid positive integer input maps to a typed ProviderModelLimitError.
    let err: unknown
    try {
      parseProviderModelLimits(["custom-bare"], new Map([["custom-bare", { input: "", context: "0", output: "" }]]))
    } catch (error) {
      err = error
    }
    expect(err).toBeInstanceOf(ProviderModelLimitError)
    expect(err).toMatchObject({ modelID: "custom-bare", field: "context", reason: "invalid" })

    // Cross-field limits exceeding context window map to typed ProviderModelLimitError (F-32).
    let inputExceedsErr: unknown
    try {
      parseProviderModelLimits(
        ["custom-bare"],
        new Map([["custom-bare", { input: "200000", context: "128000", output: "8192" }]]),
      )
    } catch (error) {
      inputExceedsErr = error
    }
    expect(inputExceedsErr).toBeInstanceOf(ProviderModelLimitError)
    expect(inputExceedsErr).toMatchObject({ modelID: "custom-bare", field: "input", reason: "exceeds_context" })

    let outputExceedsErr: unknown
    try {
      parseProviderModelLimits(
        ["custom-bare"],
        new Map([["custom-bare", { input: "64000", context: "32000", output: "65536" }]]),
      )
    } catch (error) {
      outputExceedsErr = error
    }
    expect(outputExceedsErr).toBeInstanceOf(ProviderModelLimitError)
    expect(outputExceedsErr).toMatchObject({ modelID: "custom-bare", field: "input", reason: "exceeds_context" })

    let outputOnlyExceedsErr: unknown
    try {
      parseProviderModelLimits(
        ["custom-bare"],
        new Map([["custom-bare", { input: "", context: "32000", output: "65536" }]]),
      )
    } catch (error) {
      outputOnlyExceedsErr = error
    }
    expect(outputOnlyExceedsErr).toBeInstanceOf(ProviderModelLimitError)
    expect(outputOnlyExceedsErr).toMatchObject({ modelID: "custom-bare", field: "output", reason: "exceeds_context" })
  })

  test("isProviderFormDirty detects real edits and ignores formatting-only no-ops", () => {
    const initial = providerFormValues(original)
    expect(isProviderFormDirty({ id: "local", initial: null, values: blank, apiKey: "" })).toBe(true)
    expect(isProviderFormDirty({ id: "local", initial, values: { ...initial }, apiKey: "" })).toBe(false)
    expect(
      isProviderFormDirty({
        id: "local",
        initial,
        values: {
          ...initial,
          name: `  ${initial.name}  `,
          api: `${initial.api}/`,
          env: "LOCAL_MODEL_KEY\nALTERNATE_MODEL_KEY, ",
          models: `${initial.models}\n\n`,
        },
        apiKey: "   ",
      }),
    ).toBe(false)

    expect(isProviderFormDirty({ id: "local", initial, values: { ...initial }, apiKey: "sk-new-key" })).toBe(true)
    expect(
      isProviderFormDirty({
        id: "local",
        initial,
        values: { ...initial, api: "http://127.0.0.1:17880/v1" },
        apiKey: "",
      }),
    ).toBe(true)
    expect(
      isProviderFormDirty({
        id: "local",
        initial,
        values: { ...initial, protocol: "open-responses" },
        apiKey: "",
      }),
    ).toBe(true)
    expect(
      isProviderFormDirty({
        id: "local",
        initial,
        values: {
          ...initial,
          modelLimits: new Map([["qwen3-next:80b", { input: "", context: "256000", output: "4096" }]]),
        },
        apiKey: "",
      }),
    ).toBe(true)
  })
})

test("independent limits survive discovery, partial edits, clear patches and reopening", () => {
  const current = { models: { a: { limit: { input: 700, context: 1000, output: 100 } } } }
  const initial = providerFormValues(current)
  const limits = mergeDiscoveredProviderModelLimits(initial.modelLimits, {
    b: { limit: { input: 33 } }, c: { limit: { context: 44 } },
  })
  limits.set("a", { input: "", context: "1000", output: "100" })
  const values = { ...initial, models: "a\nb\nc", modelLimits: limits }
  expect(isProviderFormDirty({ id: "local", initial, values, apiKey: "" })).toBe(true)
  const saved = applyProviderForm({ id: "local", initial, current, values })
  expect(configDraftMergePatch({ provider: { local: current } }, { provider: { local: saved } }))
    .toMatchObject({ provider: { local: { models: { a: { limit: { input: null } } } } } })
  expect(providerFormValues(saved).modelLimits).toEqual(limits)
  const catalog = { all: [{ id: "local", models: saved.models }] }
  expect(resolveModelContextLimit(catalog, "local/b")).toBe(33)
  expect(resolveModelContextLimit(catalog, "local/c")).toBe(44)
  expect(resolveModelContextLimit({ all: [{ id: "local", models: current.models }] }, "local/a")).toBe(1000)
})
