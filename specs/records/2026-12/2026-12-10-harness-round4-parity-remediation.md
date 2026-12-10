# Harness Round 4：对标 Codex / Claude Code / DeepSeek Harness 的核心底座整改与功能补全

## Recall

- **用户原始要求**：先对 OpenCorvus Harness 与 OpenAI Codex、Anthropic Claude Code、DeepSeek Harness (`dsh`) 的差距做全面深度评估，随后给出详细整改方案并直接实施落地。
- **核心验收指标**：
  1. **OS（Operating System，操作系统）沙箱加固与统一配置**：`Config.Info.sandbox` 成为唯一配置面；macOS Seatbelt 与 Linux Bubblewrap 在 `workspace-write` 模式下强制将工作区内 `.git`、`.opencorvus`、`.husky`、`.env` 锁定只读；修复 `assertFileWriteAllowed` 软链逃逸漏洞（`realpathSync.native` 祖先规范化）并拦截工作区受保护子路径（含 `.env.*`）；新增零依赖本地 HTTP（Hypertext Transfer Protocol，超文本传输协议）/HTTPS `CONNECT` 域名白名单出站代理（`sandbox/network-proxy.ts`）并接入 `bash` 工具；Linux `detectBackend` 诚实探测内核 Landlock 状态。
  2. **声明式权限规则引擎（`allow` / `ask` / `deny`）**：新增 `permission/policy-rules.ts` 与 `Config.Info.permission_rules`，复用 `web-tree-sitter` Bash AST（Abstract Syntax Tree，抽象语法树）对复合/管道命令逐条求值，严格执行 `deny > ask > allow`；在 `PermissionAuthority.authorize` 中落地——`deny` 在 `ask` 与 `full_access` 两种模式下均硬阻断并写入规范 `permission_ledger`（`decision_scope: "invocation"`、`actor_id: "permission-rule-policy"`），`allow` 在 `ask` 模式下免弹窗自动放行留痕，`ask` 强制询问。不破坏既有两档模式与 `permission_ledger` 完整性契约，零数据库 Schema 变更。
  3. **KV（Key-Value，键值）前缀缓存稳定性修复**：修复 `LLM.composeSystem` + `ProviderTransform.instructionOptions` 将静态系统提示与动态每轮状态压扁为单一字符串导致 `applyCaching()` 双断点失效的问题；支持向支持多段系统消息的 Provider 发送 `[stableSystem, volatileSystem]` 两段 `SystemModelMessage[]`（OpenAI OAuth 保持其协议要求的单字符串），保持 `system[0]`（1h TTL）跨轮字节恒定；对传给 Provider 的 `tools` 按字典序规范排序消除工具表顺序抖动；在 `SessionContextDiagnostics` 新增 `cacheHealth` 漂移诊断指标。不合成任何伪 `user` 消息。
  4. **Declarative Lifecycle Hooks 完整闭环**：`DeclarativeHookEventSchema` 扩展至 11 类事件（`SessionStart`、`SessionEnd`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`PostToolUseFailure`、`PermissionRequest`、`PreCompact`、`Stop`、`SubagentStop`、`Notification`）；修复 `Notification` 死代码并在 `PermissionAuthority`、`Session`、`SessionLoop` 真实接线；`PreToolUse` 支持 `updatedInput` 入参改写；所有事件 exit-0 `stdout` 反馈均按契约传递不静默丢弃；支持 `async: true` 非阻塞异步 Hook 与 `url`（HTTP Webhook）执行器；统一支持在 `Config.Info.hooks` 内联声明并由单一加载器解析。
  5. **交互式后台进程工具（`process`）+ 持久化 Shell 加固**：新增 `shell/background-registry.ts` 维护会话级后台进程环缓冲与监督句柄，接入 `bash(background: true)` 与会话删除清理；新增内置 `process` 工具（`list` / `output` / `stop`）；加固 `shell/session-env.ts` 使用 POSIX `trap ... EXIT` + NUL 分隔 `env -0`（兼容既有行格式）解决 `exit`/`set -e` 及多行环境变量丢失问题。
  6. **按需轻量 LSP（Language Server Protocol，语言服务器协议）代码智能（`code_intel` + 编辑后即时诊断）**：新增 `lsp/client.ts` 与 `lsp/manager.ts`（标准 `Content-Length` JSON-RPC 2.0 stdio 客户端，懒启动 + 空闲自动休眠 + `Instance` 释放自动清理）；新增只读内置工具 `code_intel`（`definition`、`references`、`hover`、`document_symbols`、`workspace_symbols`、`diagnostics`）；`edit`/`write`/`apply_patch` 在存在可用语言服务器时等待 ≤400ms 附带新增 Error 级诊断反馈，无服务器时零开销跳过；在 `Config.Info.lsp` 暴露配置面。
  7. **沙箱 PTC（Programmatic Tool Calling，程序化工具调用）工具（`run_script`）**：新增 `tool/run-script.ts`，在隔离短生命周期子进程（净化环境变量 + 超时 + 输出上限 + OS 沙箱约束）中执行脚本，并通过 stdin/stdout NDJSON RPC 桥接当前会话已授权的只读工具（`read`、`glob`、`search_code`、`list`、`code_intel`），每次桥接调用均穿越宿主规范工具与权限链路。
  8. **增量有界文件 Checkpoints + HTTP Session Context/Rewind API + 快速 CLI 冷启动**：新增 `snapshot/checkpoint.ts`（每会话上限 100 个按修改文件增量内容寻址快照，非 Git 仓库与 `snapshot: false` 默认场景下均可回滚），接入 `edit`/`write`/`apply_patch` 与 `SessionRewind`；在 `server/routes/session.ts` 注册 `GET /session/:sessionID/context` 与 `POST /session/:sessionID/rewind` 并同步生成 SDK/OpenAPI 与 API 文档；移除 `src/index.ts` 全局 middleware 对每次 CLI 命令的同步阻塞 `Capability.preflight()`（仅 `doctor` 同步执行）。
- **硬约束**：
  - 遵循 `AGENTS.md`：无数据库破坏性 Schema 变更；单一事实源（禁止平行配置与兼容壳）；全流式 LLM；不合成伪用户消息；不在 host 端写死流程状态机；全部新增/修改契约配聚焦正向测试（禁止以“不发生/不存在”为核心断言的负向测试）；保留工作区无关改动，只提交本任务文件并自动拉取合并推送。
- **已读资料与全仓搜索结论**：
  - 已读 `AGENTS.md`、`CODEBASE_STRUCTURE.md`、`specs/current/architecture/security-permission.md`、`04-extensions.md`、`specs/records/2026-12/2026-12-10-tool-result-trimming.md`、`2026-12-10-harness-round3-full-closure.md`。
  - 已全仓检索并核验：`sandbox/index.ts`、`hooks/index.ts`、`permission/authority.ts`、`permission/invocation.ts`、`permission/ledger-facts.ts`、`permission/shell-scope.ts`、`session/llm.ts`、`session/loop.ts`、`session/processor.ts`、`session/rewind.ts`、`session/context-diagnostics.ts`、`provider/transform.ts`、`shell/session-env.ts`、`snapshot/index.ts`、`tool/bash.ts`、`tool/edit.ts`、`tool/write.ts`、`tool/apply_patch.ts`、`tool/external-directory.ts`、`tool/global-tools.ts`、`tool/tool-id-catalog.ts`、`agent/tool-pool-data.ts`、`capability/routine-tools.ts`、`server/routes/session.ts`、`src/index.ts`、`config/config.ts`，以及既有测试 `os-sandbox.test.ts`、`declarative-hooks.test.ts`、`harness-round2-capabilities.test.ts`、`harness-round3-closure.test.ts`、`permission-two-mode.test.ts`、`prompt-composition-fingerprint.test.ts`、`session-user-authority-projection.test.ts`。

## 问题深度与影响面分析

1. **沙箱安全边界缺口**：
   - *可观察现象*：`sandbox` 未入 `Config.Info`；`workspace-write` 允许写入 `.git`/`.opencorvus`/`.husky`/`.env`；`assertFileWriteAllowed` 未做 `realpath` 导致软链接逃逸；网络仅全断/全开。
   - *数据/控制流根因*：`sandbox/index.ts` 仅做字符串 `path.resolve` 与宽泛目录授权，且策略来源绕过 `Config`。
   - *影响面*：`config/config.ts`、`sandbox/index.ts`、`sandbox/network-proxy.ts`、`tool/bash.ts`、`tool/external-directory.ts`、`cli/cmd/sandbox.ts`、`platform/capability.ts`。
2. **权限策略缺少规则求值层**：
   - *可观察现象*：`ask` 模式下无白名单造成严重审批疲劳，`full_access` 模式下无硬阻断护栏。
   - *根因*：`PermissionAuthority.authorize` 仅判断 `mode === "full_access"` 与精确 fingerprint grant，未利用已有的 `shell-scope.ts` AST 解析器做规则匹配。
   - *影响面*：`config/config.ts`、`permission/policy-rules.ts`、`permission/authority.ts`；`permission_ledger` 仅使用既有 `denied` / `allowed_once` + `decision_scope: "invocation"`，零 Schema 变更。
3. **KV 前缀缓存被系统提示压扁击穿**：
   - *可观察现象*：`applyCaching()` 明确注释为 `system[0]` 与 `system[last]` 两断点，但实际发往 Provider 时 `LLM.composeSystem()` 已将静态与动态内容压成单一字符串，`instructionOptions` 又做了 `system.join("\n")`。
   - *根因*：`session/llm.ts` 与 `provider/transform.ts` 未把多段 `SystemModelMessage[]` 传递到 `streamText({ instructions })`，且 `tools` 未排序。
   - *影响面*：`session/llm.ts`、`provider/transform.ts`、`session/context-diagnostics.ts`、`session/loop.ts`（不改动 `providerInputProjection` 的用户消息隔离契约）。
4. **Hooks 半成品与死代码**：
   - *可观察现象*：`Notification` 无触发点；`PreToolUse` 无法改写入参；多个事件丢失 `stdout` 反馈；缺 5 类高频生命周期事件及异步/HTTP 执行器。
   - *影响面*：`hooks/index.ts`、`config/config.ts`、`plugin/index.ts`、`permission/authority.ts`、`session/index.ts`、`session/loop.ts`、`session/processor.ts`。
5. **工具执行面缺口（后台进程、LSP、PTC、持久化 Shell）**：
   - *可观察现象*：`bash(background: true)` 脱离后续观察控制；`persist_env` 在 `exit`/`set -e`/多行变量下失效；无 LSP 代码智能与编辑后即时诊断；无 PTC 批量脚本执行。
   - *影响面*：`shell/background-registry.ts`、`shell/session-env.ts`、`lsp/*`、`tool/process.ts`、`tool/code-intel.ts`、`tool/run-script.ts`、`tool/bash.ts`、`tool/edit.ts`、`tool/write.ts`、`tool/apply_patch.ts`、`tool/tool-id-catalog.ts`、`tool/global-tools.ts`、`permission/invocation.ts`、`agent/tool-pool-data.ts`、`capability/routine-tools.ts`、`session/index.ts`。
6. **Checkpoints、HTTP 路由与 CLI 冷启动**：
   - *可观察现象*：`snapshot` 默认关闭且依赖全仓 `git add .`；`SessionRewind` / `SessionContextDiagnostics` 未暴露 HTTP/OpenAPI；每次 CLI 启动阻塞执行全部能力预检。
   - *影响面*：`snapshot/checkpoint.ts`、`session/rewind.ts`、`server/routes/session.ts`、`packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*`、`src/index.ts`。

## 风险与边界

- **兼容性与拓扑约束**：新增内置工具必须同步登记 `GLOBAL_TOOL_IDS`、`builtInGlobalTools`、`permission/invocation.ts`（启动即校验漂移）、`agent/tool-pool-data.ts` 与 `capability/routine-tools.ts`，避免任何 `Permission invocation inventory drift` 或 `check:expert-squad-capabilities` 失败。
- **循环依赖约束**：`check:module-topology` 严格检查循环依赖与独立入口可导入性；新模块（`sandbox/network-proxy.ts`、`permission/policy-rules.ts`、`shell/background-registry.ts`、`lsp/*`、`snapshot/checkpoint.ts`）保持单向低耦合依赖。
- **不适用项排除**：本次不改动数据库表结构、不新增 UI 自动化测试、不修改工作区并行/无关文件（如 `packages/web`、`script/video` 等）。

## 实施交付与验证证据

### 交付清单（8 项核心闭环）

1. **OS 沙箱加固与出站白名单代理**：
   - `packages/opencorvus/src/config/config.ts` 新增 `Config.Info.sandbox`。
   - `packages/opencorvus/src/sandbox/index.ts` 增加 `resolveCanonicalPathSync` 祖先实路径解析（阻断软链逃逸）、默认保护 `.git` / `.opencorvus` / `.husky` / `.env` / `.env.*`（含 Seatbelt `require-all + require-not` 与 Bubblewrap `--ro-bind` 覆写）、Linux Landlock 探测与 `Sandbox.resolvePolicy` 统一解析。
   - `packages/opencorvus/src/sandbox/network-proxy.ts` 实现零依赖本地 `127.0.0.1` HTTP 与 HTTPS `CONNECT` 域名白名单代理（含回环/内网 SSRF 防护），接入 `tool/bash.ts`。
2. **声明式权限规则引擎（`allow` / `ask` / `deny`）**：
   - `packages/opencorvus/src/permission/policy-rules.ts` 复用 `web-tree-sitter` Bash AST 拆解复合/管道命令，严格执行 `deny > ask > allow`。
   - `packages/opencorvus/src/permission/authority.ts` 在双模式下强制生效 `deny`（含只读/观察工具），在 `ask` 模式下按规则自动放行或强制询问并落盘合法 `permission_ledger`（`decision_scope: "invocation"`、`actor_id: "permission-rule-policy"`）。
3. **KV 前缀缓存稳定性修复**：
   - `packages/opencorvus/src/session/llm.ts` 将跨轮稳定指令保留在 `system[0]`、将动态每轮状态（`<session-state>`、`TaskPlan`、`ProjectMemory`、`continuousGoal`、`sideChat` 等）分离到 `system[1]`，并对工具定义按键名规范排序。
   - `packages/opencorvus/src/provider/transform.ts` 对支持多段系统消息的 Provider 输出 `SystemModelMessage[]`（OpenAI OAuth 保持协议单字符串），保留 `applyCaching()` 的 `system[0]`（1h TTL）与 `system[last]` 双断点语义；不合成伪 `user` 消息。
   - `packages/opencorvus/src/session/context-diagnostics.ts` 新增 `cacheHealth` 缓存健康诊断指标。
4. **Declarative Lifecycle Hooks 11 类事件闭环**：
   - `packages/opencorvus/src/hooks/index.ts` 扩展 11 类事件，新增 `PreToolUse` `updatedInput` 改写、非阻塞 `async: true`、`type: "http"` Webhook 执行器、全事件 `stdout` 反馈保留以及 `Config.Info.hooks` 内联声明合并。
   - 真实接线至 `plugin/index.ts`、`permission/authority.ts`（`PermissionRequest`、`Notification`）、`session/loop.ts`（`PostToolUseFailure`）、`session/index.ts`（`SessionStart`、`SessionEnd`）。
5. **交互式后台进程工具（`process`）与持久化 Shell 加固**：
   - `packages/opencorvus/src/shell/background-registry.ts` 与 `packages/opencorvus/src/tool/process.ts`（`list` / `output` / `stop`）接入 `tool/bash.ts` 与会话删除清理。
   - `packages/opencorvus/src/shell/session-env.ts` 升级为 POSIX `trap ... EXIT` + NUL 分隔 `env -0`（兼容行格式），支持 `exit`/`set -e` 与多行环境变量。
6. **按需轻量 LSP 代码智能（`code_intel` + 编辑后即时诊断）**：
   - `packages/opencorvus/src/lsp/client.ts` 与 `packages/opencorvus/src/lsp/manager.ts` 实现 JSON-RPC 2.0 `Content-Length` stdio 客户端、懒启动、空闲清理与 `Instance` 状态释放自动回收（含 `stdin` 断管防护与进程退出等待）。
   - `packages/opencorvus/src/tool/code-intel.ts` 暴露 `definition` / `references` / `hover` / `document_symbols` / `workspace_symbols` / `diagnostics`，并在 `tool/edit.ts`、`tool/write.ts`、`tool/apply_patch.ts` 接入 ≤400ms 编辑后 Error 级诊断反馈；在 `Config.Info.lsp` 暴露配置面。
7. **沙箱 PTC 工具（`run_script`）**：
   - `packages/opencorvus/src/tool/run-script.ts` 在隔离短生命周期子进程（净化环境、可选只读 OS 沙箱、超时与输出上限）中运行脚本，并通过 NDJSON RPC 桥接 `read` / `glob` / `search_code` / `list` / `code_intel`，每次桥接调用均穿越 `PermissionAuthority`。
8. **增量有界文件 Checkpoints + HTTP API + 快速 CLI 冷启动**：
   - `packages/opencorvus/src/snapshot/checkpoint.ts` 实现每会话上限 100 条增量内容寻址快照（非 Git 仓库与 `snapshot: false` 默认场景可用），接入 `edit` / `write` / `apply_patch`、`SessionRewind` 与会话删除清理。
   - `packages/opencorvus/src/server/routes/session.ts` 注册 `GET /session/:sessionID/context` 与 `POST /session/:sessionID/rewind`，同步重建 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*` 与中英文 API 参考文档。
   - `packages/opencorvus/src/index.ts` 移除全局 middleware 中阻塞每次 CLI 命令的 `Capability.preflight()`。

### 验证记录

- **回归与新增契约测试（8 个文件，65 项用例全部通过，0 失败）**：
  - `test/harness-round4-parity.test.ts`：8 pass / 0 fail（67 assertions）
  - `test/os-sandbox.test.ts`：6 pass / 0 fail（26 assertions）
  - `test/declarative-hooks.test.ts`：4 pass / 0 fail（19 assertions）
  - `test/harness-round2-capabilities.test.ts`：7 pass / 0 fail（24 assertions）
  - `test/harness-round3-closure.test.ts`：5 pass / 0 fail（21 assertions）
  - `test/permission-two-mode.test.ts`：23 pass / 0 fail（90 assertions）
  - `test/prompt-composition-fingerprint.test.ts`：10 pass / 0 fail（40 assertions）
  - `test/session-user-authority-projection.test.ts`：2 pass / 0 fail（2 assertions）
- **全仓静态与不变量检查（全部 exit 0）**：
  - `bun run --cwd packages/sdk/js build`
  - `bun run docs:api` & `bun run docs:check`（356 ops, 26 groups）
  - `bun run typecheck`（含 `check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:expert-squad-types` 与 8/8 工作区包 `turbo run typecheck`）
  - `bun run check:module-topology`（1221 modules, 6306 runtime edges, 4 clean imports passed）
  - `bun run check:expert-squad-capabilities`（122 packages validated, 0 invalid）
  - `bun run api:routes-check`（6 rules & route inventory clean across 36 files）
  - `bun run check:architecture-index`（20 current documents indexed）
  - `bun run packages/opencorvus/src/index.ts sandbox check --json`（秒级返回规范 JSON）

### 后续路线图（本轮范围外，如实记录）

- 终端交互式 TUI（Terminal User Interface，终端用户界面）面板
- Windows 原生内核 Restricted Token / AppContainer 级壳层沙箱
- 纯追加（Append-Only）JSONL 会话事件日志与 `session/loop.ts` 全量微内核拆分
