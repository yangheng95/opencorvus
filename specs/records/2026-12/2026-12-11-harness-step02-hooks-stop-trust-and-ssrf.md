# Harness 收敛重构 Step 02：修复 `Stop` Hook 误绑、项目级 Hook 工作区信任门禁与 HTTP Hook SSRF 防护

## Recall

- **用户原始要求**：按全量 Harness 收敛重构总计划逐个修复重要问题，每次只专注一个问题。本轮聚焦 **Step 02**：修复 Declarative Hooks（声明式生命周期钩子）的三处安全与语义缺陷——`Stop` 事件误绑在 `text-end`、项目级 `.opencorvus/hooks.json` / 项目 `config.hooks` 缺乏工作区信任门禁、以及 HTTP（Hypertext Transfer Protocol，超文本传输协议）Webhook Hook 缺少 SSRF（Server-Side Request Forgery，服务端请求伪造）防护。
- **验收指标**：
  1. **`Stop` 语义精确收敛**：解除 `experimental.text.complete -> Stop` 误绑，改为映射 `"session.stop": "Stop"`；仅在 `SessionLoop` 真实完成一轮 Assistant Turn（非 `tool-calls` 中间文本、且非空闲会话重入）时触发一次 `Stop` Hook，同一回复去重。
  2. **项目级 Hook 信任门禁（不可自信任）**：在全局配置 `Config.Info` 新增全局专属字段 `trusted_hook_projects: string[]`，并在 `ProjectWritableConfigBoundary` 中明确禁止项目配置写入该字段（防止恶意仓库自信任）；未加入用户全局 `trusted_hook_projects` 的项目目录，其 `.opencorvus/hooks.json` 与项目 `opencorvus.jsonc#hooks` 不执行，记录显式告警并在结果中返回 `skippedUntrustedSources`；用户全局 `hooks.json` 与全局 `config.hooks` 始终正常执行。
  3. **HTTP Hook 默认 SSRF 防护**：`DeclarativeHookEntrySchema` 新增可选 `allow_private_network?: boolean`（默认 `false`）；`executeHttpHook` 复用 `sandbox/network-proxy.ts` 的 `isPrivateOrLoopbackHost` 与 `normalizeHostname`，默认拦截回环/内网/链路本地/IPv6-mapped IPv4 地址、DNS（Domain Name System，域名系统）解析落入私有网段的主机以及跨重定向（`redirect: "error"`），仅在 `allow_private_network: true` 时放行本地/内网目标。
  4. 同步更新 OpenAPI / SDK（Software Development Kit，软件开发工具包）生成物、聚焦正向契约测试与全部仓库静态不变量检查。
- **硬约束（`AGENTS.md`）**：
  - 单一配置面（`Config.Info.trusted_hook_projects`）与单一校验原语（复用 `sandbox/network-proxy.ts` 与 `sandbox/index.ts`），不造平行信任文件或重复 IP 判断逻辑；
  - 保持模块拓扑无环（`hooks/index.ts` 不导入 `config/config.ts`，通过独立门面 `hooks/runtime.ts` 汇聚全局/项目配置与信任清单）；
  - 聚焦正向契约测试；保留工作区并行任务的无关改动，只提交并推送本 Step 精确改动文件；
  - 首次使用缩写写出全称与含义。
- **已读资料与全仓搜索结论**：
  - 已读：`packages/opencorvus/src/hooks/index.ts`、`packages/opencorvus/src/plugin/index.ts`、`packages/opencorvus/src/session/loop.ts`、`packages/opencorvus/src/session/processor.ts`、`packages/opencorvus/src/session/index.ts`、`packages/opencorvus/src/permission/authority.ts`、`packages/opencorvus/src/tool/delegate-agent.ts`、`packages/opencorvus/src/orchestrator/dispatch-agent-tool.ts`、`packages/opencorvus/src/config/config.ts`、`packages/opencorvus/src/sandbox/network-proxy.ts`、`packages/opencorvus/test/declarative-hooks.test.ts`、`packages/opencorvus/test/harness-round4-parity.test.ts`。
  - 全仓 6 处 `DeclarativeHooks.dispatchPluginLifecycle` 调用点均已盘点：`plugin/index.ts:768`、`permission/authority.ts:738,756`、`session/index.ts:690,1448`、`session/loop.ts:4242`、`tool/delegate-agent.ts:229`、`orchestrator/dispatch-agent-tool.ts:934`。
  - `Config.getProject()`（`config/config.ts:2502`）已原生保证仅返回项目自有配置、不继承全局值；`ProjectWritableConfigBoundary`（`config/config.ts:185`）已原生提供全局专属配置校验。

---

## 问题深度与影响面分析

1. **可观察现象**：
   - 模型在调用工具前输出一句过渡说明文本（`text-end`）即触发 `Stop` Hook，导致单轮多工具调用中 `Stop` 被反复误触发；
   - 打开未授信第三方仓库时，仓库自带的 `.opencorvus/hooks.json` 或 `.opencorvus/opencorvus.jsonc#hooks` 在 `SessionStart` / `UserPromptSubmit` / `PreToolUse` 时直接执行任意宿主 Shell 命令或外发 HTTP POST；
   - HTTP Hook 未校验内网地址、DNS 解析结果与重定向，可向 `127.0.0.1`、`169.254.169.254` 或内网服务发起 SSRF 请求。
2. **直接触发点与根因**：
   - `hooks/index.ts:504` 把 `"experimental.text.complete"` 误映射到 `"Stop"`；
   - `hooks/index.ts:217-227` 无条件加载 `<projectDir>/.opencorvus/hooks.json`，且调用方直接把合并后的 `Config.get().hooks` 传入 `inlineHooks`，混同了用户全局钩子与仓库本地钩子；
   - `hooks/index.ts:283-336` 仅校验 `isHttpWebpageUrl(url)` 后直接 `fetch(url)`。
3. **旧路径未根治原因**：
   - Round 4 补齐 11 类 Declarative Hook 事件时，为了快速接线复用了 `experimental.text.complete` 作为 `Stop` 代理，并把项目级 `hooks.json` 与全局 `hooks.json` 平等合并，未引入工作区信任隔离与 SSRF 校验。
4. **影响面与不适用项**：
   - 修改源码：`packages/opencorvus/src/config/config.ts`、`packages/opencorvus/src/hooks/index.ts`、新增 `packages/opencorvus/src/hooks/runtime.ts`、`packages/opencorvus/src/plugin/index.ts`、`packages/opencorvus/src/session/loop.ts`、`packages/opencorvus/src/session/index.ts`、`packages/opencorvus/src/permission/authority.ts`、`packages/opencorvus/src/tool/delegate-agent.ts`、`packages/opencorvus/src/orchestrator/dispatch-agent-tool.ts`。
   - 生成物同步：因 `Config.Info` 新增 `trusted_hook_projects`，同步更新 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*` 与 API 文档（`bun run --cwd packages/sdk/js build && bun run docs:api`）。
   - 测试更新：`packages/opencorvus/test/declarative-hooks.test.ts`、`packages/opencorvus/test/harness-round4-parity.test.ts`（显式为本地测试项目配置全局信任与 `allow_private_network: true`，并新增正向契约测试覆盖全部新安全与语义约束）。
   - 不适用项：无数据库 Schema 变更；不重构 JS `Plugin` 与 `DeclarativeHooks` 双轨容器（归 Step 14）；不改 `experimental.text.complete` 对 JS Plugin 的既有契约。

---

## 实施方案

1. **全局专属信任配置（`config/config.ts`）**：
   - 在 `Config.Info` 新增 `trusted_hook_projects: z.array(z.string().min(1)).optional()`；
   - 在 `ProjectWritableConfigBoundary` 新增 `trusted_hook_projects: z.never().optional()`，硬阻断项目配置自信任。
2. **叶模块加固（`hooks/index.ts`）**：
   - `PLUGIN_EVENT_MAP` 移除 `"experimental.text.complete": "Stop"`，改为 `"session.stop": "Stop"`，并在 `Stop` payload 补充 `message_id` 与 `finish`；
   - `DeclarativeHookEntrySchema` 新增 `allow_private_network?: boolean`；
   - 新增 `isProjectTrusted(projectDir, trustedProjects)`，复用 `resolveCanonicalPathSync` 与 `Filesystem.normalizeForCompare` 做规范路径精确匹配；
   - 更新 `loadHooksForDirectory` 与 `dispatchPluginLifecycle`，区分可信全局源（全局 `hooks.json` + 全局 `inlineHooks`）与受信任门禁保护的项目源（`.opencorvus/hooks.json` + `projectInlineHooks`），未信任时跳过执行、记录告警并在结果返回 `skippedUntrustedSources`；
   - 加固 `executeHttpHook`：默认阻断 `isPrivateOrLoopbackHost`、DNS 解析落入私有地址（支持测试注入 `lookup`）与重定向（`redirect: "error"`）；`allow_private_network: true` 时显式放行。
3. **单一运行时调度门面（`hooks/runtime.ts`）与全调用点收敛**：
   - 新增 `dispatchRuntimeDeclarativeHook`，统一读取 `Config.getGlobal()`（全局 `hooks` + `trusted_hook_projects`）与当前匹配目录的 `Config.getProject()`（仅项目自有 `hooks`）再调用 `DeclarativeHooks.dispatchPluginLifecycle`；
   - 将全部 6 处既有调用点切换至 `dispatchRuntimeDeclarativeHook`，消除各处直接传合并 `Config.get().hooks` 造成的信任边界旁路；
   - 在 `session/loop.ts` 的真实 Turn 停止边界（`shouldEnterStandby` 且 `step > 0`，以及 `turn === "stop"` 的 `finalizePrompt`）发射 `session.stop`（按 `assistantMessage.id` 去重）。

---

## 验证计划

1. 聚焦单测：
   - `bun test --cwd packages/opencorvus --timeout 30000 test/declarative-hooks.test.ts test/harness-round4-parity.test.ts`
2. SDK 与文档同步：
   - `bun run --cwd packages/sdk/js build`
   - `bun run docs:api && bun run docs:check`
3. 静态与全仓不变量检查：
   - `bun run typecheck`
   - `bun run check:module-topology`
   - `bun run api:routes-check`
   - `bun run check:architecture-index`
