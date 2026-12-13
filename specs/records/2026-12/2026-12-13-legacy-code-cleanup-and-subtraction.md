# Legacy 代码清理与架构减法实施方案（修复 `check:dead-code`、清理孤立 i18n 键、剥离 `browser-mcp-node` 遗留外壳与淘汰 `node-screenshots`）

- **日期**：2026-12-13
- **状态**：已完成（全套静态门禁、类型检查与定向契约测试全部通过）

## 0. Recall

### 0.1 用户原始要求

- 用户询问近期连续新增代码后是否存在需要移除的 Legacy（历史遗留）代码，并在审阅分级审计报告后明确下达指令：**「立即清理」**。

### 0.2 验收指标

1. **恢复 `bun run check:dead-code` 全绿**：删除无引用的 `packages/opencorvus/src/browser-use/index.ts` 与 `packages/opencorvus/src/computer-use/index.ts`，将 `knip.config.js` 中 4 个已删除的 `src/mcp/{browser,computer}/*` 入口替换为动态打包入口 `src/browser-use/worker-entry.ts!`。
2. **清理 Overlay 38 个孤立未引用 i18n（Internationalization，国际化）词条**：在 `packages/overlay/src/i18n/en-US.json` 与 `zh-CN.json` 中同步移除经全仓检索确认零引用的 38 个词条，通过 `bun run --cwd packages/overlay check:i18n`。
3. **剥离残留 Legacy Browser MCP（Model Context Protocol，模型上下文协议）外壳与死分支**：
   - 删除 `src/tool/browser-preview-capture-interaction-state.ts` 不可达的 `default_mcp_tool_ref` 分支与旧 `"Browser MCP"` 文案；
   - 更新 `src/mcp/host-session-runtime.ts` 旧 `"Host Session builtin MCP"` 文案与 `src/expert-squad/multica-import.ts` `browserMcpReplacement` 命名；
   - 将打包目录、产物名、构建/发布脚本、Tauri 测试、Dockerfile、环境变量与文档中的 `browser-mcp-node` / `browser.mjs` / `mcpBundle` / `artifactBrowserMcpNode*` / `OPENCORVUS_BROWSER_MCP_*` 统一收口为 `browser-runtime-node` / `worker.mjs` / `workerBundle` / `artifactBrowserNode*` / `OPENCORVUS_BROWSER_NODE_*`（零双源、零别名 fallback）。
4. **淘汰 `node-screenshots` 独立原生依赖**：
   - 将 `packages/opencorvus/src/gui/screenshot.ts`（`captureWindowScreenshot`）与 `packages/opencorvus/src/platform/capability.ts`（`screenCapture`）切换至已随主进程内置的 `@trycua/cua-driver`（保持原有返回契约与窗口评分逻辑）；
   - 从 `packages/opencorvus/script/build-artifact.ts` 与 `packages/opencorvus/package.json` 移除 `node-screenshots` 依赖与三端原生包打包，同步对齐 `bun.lock` 并通过 `bun run check:package-topology`。
5. **显式排除与并行工作区保护**：
   - 不触碰并行 `memory` 任务工作区脏文件与 `src/storage/db.ts` 前 `OCV2` 扫描（因关联 `test/memory/project-memory.test.ts` 与并行任务冲突，留待并行任务收口后单独清理）；
   - 不改动 `src/browser/runtime/node-executor.ts` 的 4 个一次性 sidecar 消费者（`browser-preview` / `webpage/extract` / `frontend-design` / `office-html-render`，留作独立汇聚波次）；
   - 保留已发布用户磁盘文件（`opencorvus.jsonc`、`auth.json`、`mcp-auth.json`、`localStorage`）的无损自动迁移。

### 0.3 全仓检索与实测基线

- `bun run check:dead-code` 实测退出码 1，报告 3 个未使用文件：`src/browser-use/index.ts`、`src/browser-use/worker-entry.ts`、`src/computer-use/index.ts`，且 `knip.config.js:59-62` 仍保留 4 个已删 `src/mcp/{browser,computer}/*` 条目。
- 全仓扫描 `packages/{overlay,opencorvus,channel-config,web}` 确认 38 个非动态 Overlay i18n 词条零引用。
- 全仓扫描 `browser-mcp` / `OPENCORVUS_BROWSER_MCP` / `browser.mjs` 精确命中 15 个文件（`packages/util`、`packages/opencorvus`、`packages/overlay/src-tauri/src/main.rs`、`script/`、`packages/web/src/content/docs/{,zh-cn/}reference/env.mdx`）。
- 本地 Windows 实测 `@trycua/cua-driver` `list_windows({ on_screen_only: true })` + `get_window_state({ pid, window_id, include_screenshot: true, max_elements: 1, max_depth: 1 })` 成功返回窗口列表与原生 PNG（Portable Network Graphics，便携式网络图形）字节及尺寸。

## 1. 实证验收结果

- `bun run check:dead-code`：通过（0 unused files / 0 unused dependencies）
- `bun run --cwd packages/overlay check:i18n`：通过（2 locales，3885 top-level keys，双语同步移除 38 个无引用键）
- `bun run check:package-topology`：通过（10 workspace packages，`bun.lock` 净删 21 行 `node-screenshots` 条目并完全对齐）
- `bun run check:module-topology`：通过（1205 modules，6467 runtime edges，10 clean imports）
- `bun run check:architecture-index`：通过（20 current documents indexed）
- `bun run docs:check`：通过（367 ops，27 groups）
- `packages/opencorvus` 与 `packages/overlay` `tsc --noEmit`：0 错误
- `bun test ./packages/util/test/node-runtime.test.ts ./script/package-native-binary.test.ts ./script/release-asset-contract.test.ts`：18/18 通过
- `bun test --cwd packages/opencorvus test/script/runtime-executable-contract.test.ts test/gui/screenshot-cua.test.ts test/browser-use/browser-use-contract.test.ts test/computer-use/computer-use-contract.test.ts`：23 pass / 1 skip（Windows 跳过 POSIX 权限单测）/ 0 fail（175 assertions）
- KV Cache 前缀与遥测复验（`test/kv-cache-prefix-architecture.test.ts`、`test/prompt-composition-fingerprint.test.ts`、`test/prompt/system-and-routine-prompt-contract.test.ts`、`test/sota-harness-context-parallel-patch.test.ts`、`test/session/p2-harness-telemetry.test.ts`）：30/30 通过（207 assertions）
