# OpenCorvus 第二轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 6–10）

- **日期**：2026-12-20
- **基线提交**：`d3f52ada0`（四路只读 Astra 二轮审计基于 `bec632951`，第一轮 Wave 1–5 均已合入 `origin/main`：`a6d42d710` / `cc047c114` / `e63e7916b` / `adef5d3ac` / `4099956a5` / `25c3234b9`）
- **状态**：已完成（Wave 6–10 全部完成主代理独立复核与精准提交；延后项见第 3 节）

---

## 0. Recall

### 0.1 用户原始要求

> “继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化”

### 0.2 四路二轮只读 Astra 深度审计证据（106 项新增实证发现）

本轮严格在第一轮 Wave 1–5 已修复范围之外展开四路并行只读审计（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`，严格 `-s read-only --ephemeral`，零写入、零二次委托）：

1. **Slice A — 桌面原生壳（Tauri/Rust `main.rs` 300 KB）、官网与文档站（`packages/web` 249 文件）、安装/构建/发布脚本**：确认 **27 项发现（P1 × 9、P2 × 18）**。
2. **Slice B — 命令执行/沙箱/PTY/终端、Provider/Auth/Config 单体、Worktree/Session/Task 核心单体与新旧 CLI 衔接**：确认 **25 项发现（P0 × 1、P1 × 12、P2 × 12）**。
3. **Slice C — MCP 单体（211 KB）、记忆体系大收敛、122 份专家团与技能资产、研究运行时、浏览器预览与 Office 交付产物**：确认 **27 项发现（P1 × 12、P2 × 15）**；全量校验 122 份专家团清单 / 707 角色 / 133 工作流 / 135 包内技能均通过 Schema 校验，确认顶层 `skills/` 与运行时 `src/skill/builtin/` 职责独立、不构成双源。
4. **Slice D — Overlay 文档工作台与大单体、195 服务/14 Store/62 样式表/5,298 i18n 键及周边共享包**：确认 **27 项发现（P0 × 2、P1 × 10、P2 × 15）**。

**主代理独立代码复核**：已逐行核验 3 项 P0 与关键 P1 实证源码——`worktree/index.ts:360-415,812-855`（确认 `commitPrimaryDirtyWorktree` 零测试与零架构规范要求，且会在失败前静默提交主工作树用户改动）、`WorkspaceSearchPanel.tsx:406-504` & `services/workspace-search.ts:357-395`（确认预览 200 条截断、行计数≠匹配数、无不可变计划且循环内重读响应信号）、`installation/index.ts:54-56`（确认 `methodForExecutable` 仍硬编码 `.opencorvus/bin`）、`provider/provider.ts:496`（确认 `interleaved: model.interleaved ?? false` 抹除目录交错推理能力）、`tool/bash-pty.ts:100-145`（确认吞掉 `PtyHost.remove()` 清理失败且二次合并宿主环境）、`main.rs:1697,4391-4418,4552-4600`（确认旧主题升级拒启、进程观察失败清所有权、停机忽略 409/503）、`memory/welcome-suggestions.ts:694-738`（确认清空记忆来源后缓存永不过期）、`research/output-tools.ts:236-267`（确认部分草稿丢弃未完整三元组中的章节）。

### 0.3 并行工作区保护边界

本轮严禁修改、覆盖、回滚或混入提交以下并行活跃边界：
- 后端并行：`packages/opencorvus/src/rsi/**`、`src/server/routes/rsi.ts`、`src/engine/{control-lease,task-root-fact-store}.ts`、`src/protocol/delivery*.ts`、`src/storage/{ddl,schema,migrations/index}.ts`、`src/bun/index.ts`、`src/cli/interactive/**`、`test/scheduler-task-root-message-schema.test.ts`；
- 前端并行：`packages/overlay/src/components/{RsiEvolutionBubbleHost,RsiRightDock}.tsx`、`components/settings/{RsiGenomePanel,rsi-presentation}.*`、`test/rsi-presentation.test.ts`、`i18n/{en-US,zh-CN}.json`；
- 历史产物与规格并行：`specs/current/architecture/rsi-genome.md`、`specs/records/2026-12/2026-12-19-rsi-*.md`、`specs/records/2026-12/2026-12-20-sota-cli-experience-overhaul.md`、已删除的 `script/video/**` 与 `specs/artifacts/**`。

---

## 1. 首席架构裁决（第二轮核心原则）

1. **先保护用户数据与提交边界，再修跨边界所有权，最后做物理拆分与资产清理**：
   - 优先根治会直接篡改用户工作成果的三项 P0：`merge_back` 静默提交主工作树（`R2B-P0-01`）与工作区批量搜索替换确认范围/参数漂移（`R2D-P0-01`/`R2D-P0-02`）。
   - 遵守 Slice A 与 Slice D 的共同架构判断：**先修所有权与契约，不搞为减行数而进行的机械文件拆分**。
2. **明确保留经核实健康的职责分层**：
   - `skills/`（外部 Agent 技能）vs `src/skill/builtin/`（11 项运行时内置技能）vs `src/mission-skill/builtin/` vs 135 项专家团包内技能；
   - `decision_log`（现行活跃任务决策与错误账本，非历史废表）；
   - `browser` / `browser-use` / `browser-preview` 三层；
   - 四类产物（`interactive-artifact`、`engine_artifact`、`work-artifact`、`artifact-catalog`）；
   - 根目录 `CHANGELOG.md` 单源日志体系、`api-state` 连接版本与 `file-workbench` 草稿离开协调。
3. **验证与交付红线**：
   - 非 UI 改动以聚焦正向单元测试/集成测试 + `typecheck` + `cargo test` 验证；
   - Overlay UI 改动（Wave 8）必须通过 Node.js Playwright 有头可见 Chromium（`headless: false`）在隔离服务 `/ui/` 完成中英双语浅/深色人工视觉目检；
   - 使用隔离索引精准提交各波次文件，绝不触碰并行工作区。

---

## 2. 五波次收敛实施方案（Waves 6–10）

### Wave 6 — 工作树安全 P0、命令/PTY/沙箱兑现、Provider/认证、官方安装升级与 CLI 脱敏

- **解决发现**：`R2B-P0-01`、`R2B-P1-01`～`07`、`R2B-P1-10`、`R2B-P1-12`、`R2B-P2-01`、`R2B-P2-05`、`R2A-P1-07`、`R2A-P2-17` 及 Slice B 确定死代码清单。
- **精确改动**：
  1. **停止 `merge_back` 静默提交主工作树并准确区分合并冲突与 Git 故障**：删除 `worktree/index.ts` 的 `commitPrimaryDirtyWorktree` 自动提交路径，主工作树存在未提交改动时返回明确 `blocked`（附主树目录、分支与脏路径清单），并仅在存在已证实未合并路径/`MERGE_HEAD` 时抛 `MergeConflictError`，其余 Git 失败归入 `MergeFailedError`；清理 `mergeFailureDetail()` 与 `preservePrimaryWorktree` 残留。
  2. **统一命令/PTY/终端执行契约与错误保留**：
     - `tool/bash.ts` 与 `tool/external-directory.ts` 复用同一次解析的沙箱策略与工作目录事实，持久 Shell 沿用登记表真实观测目录；
     - `pty/host.ts` 与 `tool/bash-pty.ts` 将 `PtyPreparedCommand.env` 确立为最终完整清洗环境（不再二次合并宿主 `process.env`）、在无法兑现 Windows 受限令牌沙箱时明确 fail-closed 抛 `SandboxUnavailableError`、且取消/超时路径不再吞掉 `PtyHost.remove()` / `closeSandboxNetwork()` 的物理清理失败；
     - `system-terminal/index.ts` 将 `profile.env` 传入启动环境；清理 `pty/host.ts` 零调用的旧单主终端兼容包装（`status`/`snapshot`/`output`/`input`/`resize`/`stop`/`currentSession`/`primaryID`）。
  3. **Provider 能力继承、全局凭据代际失效与死导出清理**：
     - `provider/provider.ts:496` 修复为 `interleaved: model.interleaved ?? existingModel?.capabilities.interleaved ?? false`；
     - `server/routes/provider.ts` 在写入全局 `auth.json` 后执行全作用域缓存失效（并在 `provider/provider.ts` 纳入凭据代际检查），统一 Vertex 默认项目/区域解析；
     - 清理确定的零调用死代码：`Config.Keybinds`、`PromptCatalog.resolve()`、`Provider.database()`/`databaseGlobal()`/`closest()`、`ProviderAuth.api`、`Session.tree()`、`Session.childrenInProject()`、`orchestrator/tools.ts:1707` 未用 `answers` 绑定、`session/prompt/index.ts` 10 项零调用转发。
  4. **修复官方安装器与原生升级识别断链**：`src/installation/index.ts` 的 `methodForExecutable` 改为基于共享运行时路径（`Global.Path.bin` / `resolveRuntimePaths().bin`）识别，并兼容历史 `.opencorvus/bin` 已有安装升级；根目录 `install` 脚本移除不存在的 musl 资产推导并安全引用含空格的 `$INSTALL_DIR`（修复 macOS `Application Support` 路径）。
  5. **统一 CLI 配置脱敏**：抽取基于字段语义的配置安全展示投影，修复 `cli/cmd/config.ts` 误伤 `max_context_tokens`/`preserve_recent_tokens`/`token_budget` 的宽泛 `token` 匹配，并让 `cli/cmd/debug/config.ts` 共用同一脱敏投影。

### Wave 7 — MCP 身份与生命周期、记忆单一事实源与遗忘边界、研究草稿完整性、Office/预览一致性

- **解决发现**：`R2C-P1-01`～`10`、`R2C-P1-12`、`R2C-P2-01`、`R2C-P2-03`、`R2C-P2-04`、`R2C-P2-12`、`R2C-P2-13` 及 Slice C 确定死代码清单。
- **精确改动**：
  1. **MCP 凭据身份、Promise 绑定、配置代际回收与导入防覆盖**：
     - 分离 `serverID`、`connectionIdentity`、`credentialAuthority`，使会话级与专家团默认 MCP 执行连接按真实 `serverID` 取得项目静态凭据与授权，不再把 `session:<id>:mcp:<name>` 当凭据键；
     - 修复 `mcp/index.ts:4042-4054` `convertMcpTool()` 未等待就绑定 `WeakMap` 复核函数的缺陷；
     - 会话级 MCP 在同名服务器配置变化时按代际退役旧连接及旧目录条目；
     - `mcp/discovery.ts` 导入时严格跳过 `already_configured` 并拒绝覆盖既有或同批重复目标名；
     - 限制 MCP 目录分页最大页数并收窄 `oauthFailure` 错误归类；清理 `mcp/index.ts`、`skill/manager.ts`、`expert-squad/{prompt-profile-resolver,registry}.ts` 确定死代码。
  2. **记忆系统单一写入源与真实遗忘闭环**：
     - `tool/memory.ts` 移除 `workspace_markdown` 双写参数，`.opencorvus/MEMORY.md` 收敛为用户维护只读输入（并修复 `memory/injection.ts` 区分 `ENOENT` 与读取失败，禁止因读取异常覆盖原文件）；
     - `memory/welcome-suggestions.ts` 与 `memory/rollout-summary.ts` 严格遵守 `memory.global_enabled` 开关；
     - `memory/welcome-suggestions.ts` 在 `hasPersonalizationSignal === false` 时立即失效个性化缓存并返回通用建议，提交前复核来源状态；
     - `memory/global-user-memory.ts` 分离全量有效来源集合（用于删除检测与手动编辑基线保护）与前 96 条有界证据窗口，杜绝排名变化触发虚假删除。
  3. **研究收集器完整性、Office 表格图表契约与浏览器预览一致性**：
     - `research/output-tools.ts` 与 `research/agent.ts` 允许部分草稿独立保存 `full_markdown_sections`/`evidence_notes`/`citation_map`；建立单一研究快照构建与校验器统一章节上限与 200k 正文上限（消除草稿与最终产物冲突及二次抛错）；研究文件交付按消息/发布身份隔离，避免同 Session 固定路径覆盖；清理 `research` 确定死代码；
     - `work-artifact/office-document.ts` 拒绝同时传入矛盾的 `value_column` 与 `value_columns`，并将表格图表参考线读回校验对齐文档图表（数量、标签、数值）；
     - `browser-preview/layout-geometry-diagnostic.ts` 复用共享 `sidecar-helpers.ts` 活动与错误判定；`browser-use/worker-entry.ts` 附着模式新建上下文时准确标记 `ownsContext = true`（保持 `ownsBrowser = false`）。

### Wave 8 — 跨包基础契约统一 + Overlay P0 批量替换、跨连接状态隔离、媒体与死代码收敛

- **解决发现**：`R2D-P0-01`、`R2D-P0-02`、`R2D-P1-01`～`06`、`R2D-P1-08`～`10`、`R2D-P2-01`～`05`、`R2D-P2-07`～`11`、`R2D-P2-14`（零触碰并行 `Rsi*` 与 `i18n/*.json`）。
- **精确改动**：
  1. **共享包契约统一**：
     - `packages/sdk/js/src/project-path.ts` 复用 `@opencorvus-ai/util/entry-basename` 的 Windows 保留名判定（覆盖 `COM¹`/`LPT²`/`COM³`）；
     - `@opencorvus-ai/transport-protocol` 导出共享 UTF-8 `encodeBasicAuthHeader`，统一 `packages/overlay/src/services/api-state.ts`、`packages/sdk/js/src/client.ts` 与 `packages/opencorvus/src/server/in-process-client.ts`；
     - `packages/inspect-benchmark/src/opencorvus_inspect/adapter.py` 修复 `/mission` 分页游标消费，消除 >100 条 Mission 漏检与误中止；
     - 统一 `artifactReadLocatorKey()` 消费并移除 `services/right-dock-artifact.ts` 无效重复 `catch`；将 `packages/transport-protocol` 纳入 `knip.config.js` / `check:dead-code`。
  2. **Overlay P0 批量替换根治**：`WorkspaceSearchPanel.tsx` 与 `services/workspace-search.ts` 在弹出确认框前构造并冻结不可变 `WorkspaceReplacePlan`（绑定 `authority`、`directory`、`selectEpoch`、全部查询选项、排除集合及每文件实际 `revision`/精确替换数/目标正文），确认框展示精确计划匹配数，提交阶段仅按该计划携带 `expectedRevision` 写入并在归属变更时立即以部分完成回执终止。
  3. **Overlay P1 路径、关闭历史、批注、网页探测、媒体释放与 Tree Writer**：
     - `utils/project-directory.ts`、`services/workspace-search.ts`、`utils/workspace-search-filter.ts` 改用 `utils/server-path.ts` 保留 POSIX 字面反斜杠；
     - `store/right-dock.ts`、`main.tsx`、`services/right-dock-artifact.ts` 为右栏关闭历史绑定 `authorityRevision` 与项目目录并在切换时清理；
     - `BrowserPreviewPanel.tsx` 与 `main.tsx` 统一原生批注至 `documentChatTarget()` + `sendContextToChat()`，增加 `acceptedWebProbe` 防止导航期间展示旧 URL/标题；
     - `FileEditorPane.tsx` 补齐媒体读取取消、对象 URL 释放与 `Feedback` 错误展示；
     - `services/tree-writer.ts` 在消息删除与零用量完整重写时清理 `messageUsage`/`messageModels` 并消除重组阶段 `O(C × M)` 全量扫描。
  4. **Overlay P2 清理**：统一 3 处任务事件 ID 提取与连接作用域计时缓存；修复 `MarkdownWritingToolbar.tsx` 焦点恢复与 `RightDock.tsx` 分屏拖动清理；清理 `workspace.ts`、`store/board.ts`、`store/app.ts`、`LogViewer.tsx` 与 4 处确定死 CSS；替换文件/搜索手写 DTO 为生成 SDK 类型；完成 Node.js Playwright 有头可见 Chromium 双语浅/深色实页视觉验收。

### Wave 9 — Tauri 桌面壳升级迁移、连接所有权与进程监督加固

- **解决发现**：`R2A-P1-01`～`06`、`R2A-P2-01`～`03`。
- **精确改动**：
  1. **旧主题设置无损迁移**：在 Rust `packages/overlay/src-tauri/src/main.rs` 与前端 `services/persisted-overlay-settings.ts` 均于严格 3 主题校验前执行确定性一次性迁移（`vscode-dark`/`graphite-violet` → `dark`，`ivory`/`sage`/`mist-blue` → `light`），保留其余用户设置并原子落盘。
  2. **连接所有权与远程模式解耦**：`services/connection-settings.ts` 与 `services/connection.ts` 在保存手工服务器地址时同步持久化 `autoServer: false`（删除死函数 `resolveAutoServer`），防止托管 Sidecar 覆盖手工本地服务；`main.rs` 读取已持久化连接策略，当 `autoServer === false` 时不阻塞桌面启动等待 30 秒本地 Sidecar 健康；统一 Rust 健康检查/停机环境变量原值认证规则。
  3. **进程监督三态与真实诊断**：`main.rs` 将 `Child::try_wait()` 错误建模为 `Unknown`（保留 `child`/租约/Job Object/pgid 与诊断，禁止释放所有权启动第二个后端）；停机请求解析实际 HTTP 状态码与响应正文（区分 `409`/`503` 拒绝与 `{ ok: true }`）；`ServerHealthPayload` 解析并透传 `databaseUnavailable` 详情；Sidecar 日志文件名绑定 `ManagedProcessOccurrence.id`；删除 `main.rs:6057` 重复 `app.manage(Server::default())` 并合并 31/30 双份命令注册表；运行 `cargo test` 全量 Rust 单测验收。

### Wave 10 — 官网与文档修复、专家团提示词一致性、工程脚本治理与架构文档校准

- **解决发现**：`R2A-P1-08`、`R2A-P1-09`、`R2A-P2-08`～`16`、`R2C-P2-09`、`R2C-P2-10`、Slice D §6.3 与 Slice A 确定死代码。
- **精确改动**：
  1. 修复 `packages/web/src/content/docs/` 中英文全部 **50 处相对 Markdown 坏链**、过期 `agents.mdx`（5 内嵌包 + `dynamic` 默认）、`skills.mdx`（11 内置技能 + 删除不存在的 `skill install/remove`）、`overlay/overview.mdx`（3 主题/Vite 6/WebSocket/运行根目录设置）、`start/install.mdx`（Bun `1.4.3`）、`operations/github-action.mdx` & `github/README.md`；移除 `EnterpriseArchitectureExplorer.astro` 死 `standalone` 分支与 `platform-facts.ts` 死 `isFeaturable()`；统一 `packages/overlay/src/services/documentation.ts` 至 `https://opencorvus.com`。
  2. 退役过期的 `packages/opencorvus/script/publish.ts` 与 `packages/opencorvus/script/build-ci.sh`；修复 `packages/opencorvus/script/build.local.ts` ABI 判定顺序及 `packages/overlay/script/build-overlay.ts` 跨架构校验；清理或对齐 `flake.nix`/`nix/desktop.nix` 对不存在 `packages/desktop` 的引用。
  3. 校准 7 个专家团提示词中的 51 处发布工具短名引用及 4 个编排器工作流冲突措辞，重新生成 payload 并通过 `check:expert-squad-capabilities` 与 `check:expert-squad-topology`。
  4. 校准 `07-panel-reactivity.md` 与 `07-panel.md` 右侧栏挂载保活生命周期口径，并通过 `check:architecture-index` 与 `packages/web` 构建检查。

---

## 3. 二轮延后边界清单（需待并行任务合入或独立架构/迁移决策）

1. **并行活跃文件边界 (`[parallel-dirty]`)**：`R2B-P1-08`（`task.message`/`task.inject` 公开路由退役与 `task-root-fact-store`）、`R2B-P1-09`（提示词目录与 `rsi/effective-genome.ts` 统一）、`R2B-P1-11`（并行在编 `cli/interactive/app.ts`）、`R2C-P2-07`（`auto_detect` 与 `rsi/skill-crystallizer.ts`）、`R2D-P1-07`（RSI 状态徽标跨项目隔离）、`R2D-P2-13`（语言包 18 个死键清理）。
2. **需独立架构评审或大范围接口演进项**：`R2A-P2-07`（`main.rs` 8,264 行物理拆模块，在 Wave 9 所有权收敛后推进）、`R2A-P2-06`（原生菜单动态多语言与 macOS Wry 0.57 实机复测）、`R2C-P1-11`（Office 交互产物并入 `persistCompletedToolResult` 原子事务重构）、`R2C-P2-11`（研究运行时拆出 `frontend-research` 扩展）、`R2C-P2-14`（Office `office-runtime` 模块拆分）、`R2B-P2-04` & `R2C-P2-06`（遗留配置字段与 `memory_embedding` 物理表迁移退役）。

---

## 4. 实施与验收记录

### Wave 6 验收记录（2026-12-20）

- **交付范围（40 个代码/脚本/测试文件 + 本方案记录，含新增 6 个、修改 34 个）**：
  - **停止 `merge_back` 自动提交主工作树并准确区分合并冲突与 Git 故障（`R2B-P0-01` + `R2B-P1-10`）**：删除 `worktree/index.ts` 中静默暂存提交主工作树用户改动的 `commitPrimaryDirtyWorktree()` 及 `internal-git-commit-subject.ts` / `build/merge-back-tool*.ts` 对应恢复提交字段；主工作树存在未提交改动时返回显式阻塞结果（附主树目录、分支与脏路径清单），保留用户 HEAD、暂存区、工作区与未跟踪文件；仅在核实 `MERGE_HEAD^{commit}` 与未合并路径探测有效时返回 `conflict`，索引锁等 Git 故障归入 `infra_error`；清理死函数 `mergeFailureDetail()`。
  - **命令、PTY、持久 Shell 与系统终端兑现一致（`R2B-P1-01`～`05` + `R2B-P2-01`）**：`tool/external-directory.ts` 返回已解析沙箱策略供 `tool/bash.ts` 单次复用，持久 Shell（`shell_id`）权限与执行计划共享真实观测目录；`pty/host.ts` 将 `PtyPreparedCommand.env` 作为完整最终子进程环境不再二次合并宿主 `process.env`；Windows 两种受限令牌模式在 PTY 启动前 fail-closed 返回 `SANDBOX_UNAVAILABLE`；`tool/bash-pty.ts` 取消与超时路径保留原始终止原因与 `PtyHost.remove()`/`closeSandboxNetwork()` 物理清理错误；`system-terminal/index.ts` 与 `pty/index.ts` 共用 `profile.env` 环境组装；删除 `pty/host.ts` 零调用旧单主终端兼容包装。
  - **主代理独立复核捕获并根治 Windows MSYS2 `pwd` 路径缺陷**：在真实 Windows 环境下独立复跑 `shell-execution-contract.test.ts` 时发现 Git Bash（MSYS2）将 `%TEMP%` 挂载为 `/tmp`，导致 `persistent-shell.ts` 直接打印 `$PWD` 后经 `normalizeObservedPwd()` 变成非法盘符相对路径 `\tmp\...`。主代理在 `buildPersistentPosixWorkerScript()` 中对 MSYS/Cygwin 环境改为调用内建 `builtin pwd -W` 解析真实 Windows 盘符路径，并在 `normalizeObservedPwd()` 拒绝无盘符相对根路径。
  - **Provider 能力继承、全局凭据代际失效、Vertex 单源与死导出清理（`R2B-P1-06` + `R2B-P1-07` + `R2B-P2-05`）**：`provider/provider.ts:485` 局部模型覆盖继承目录 `interleaved` 能力（保留 `kimi-k2-thinking` 交错推理字段）；`auth/index.ts`、`provider/provider.ts` 与 `server/routes/provider.ts` 引入持久凭据代际并执行跨项目与全局缓存同步失效；收敛 `provider/vendor.ts` 与 `provider/provider.ts` 的 Vertex 项目/区域解析；清理 `Config.Keybinds`、`PromptCatalog.resolve()`、`Provider.{database,databaseGlobal,closest}`、`ProviderAuth.api`、`Session.{tree,childrenInProject}` 及 `session/prompt/index.ts` 零调用转发。
  - **官方安装器与原生升级识别修复 + CLI 配置语义脱敏（`R2A-P1-07` + `R2A-P2-17` + `R2B-P1-12`）**：`installation/index.ts` 按 `Global.Path.bin` 识别原生安装并兼容历史 `.opencorvus/bin`；根目录 `install` 移除不存在的 musl 产物推导并安全引用含空格/单引号的安装目录；抽出 `cli/config-display.ts` 基于凭据后缀词边界脱敏（保留 `max_context_tokens`/`preserve_recent_tokens`/`token_budget` 等预算数值），`cli/cmd/config.ts` 与 `cli/cmd/debug/config.ts` 共用单一投影。
- **主代理独立复核与验证证据**：
  - `packages/opencorvus` 5 组核心测试（`worktree-merge-safety`、`shell-execution-contract`、`provider-credential-generation`、`installation-upgrade-verification`、`cli/config-display`）：**22 pass, 0 fail**（83 断言；Astra 另验证全套 45 项定向单测、`bash -n install` 与 `check:control-lease-owners` 通过）。
  - `bun run --cwd packages/opencorvus typecheck`：退出码 0，零诊断。
  - 提交：`826a81530`（41 files changed）。
  - 注：`check:module-topology` 当前仅报受保护并行提交 `d22d8ebfe` 在 `src/rsi/conversation.ts` ↔ `src/rsi/operation-store.ts` 引入的双模块环，Wave 6 改动 0 违规。

### Wave 7 验收记录（2026-12-20）

- **交付范围（31 个代码/测试文件 + 本方案记录，含修改 29 个、新增 2 个）**：
  - **MCP 凭据身份、同步工具绑定、会话配置换代与导入安全（`R2C-P1-01`～`03` + `R2C-P2-01` + `R2C-P2-03` + `R2C-P2-04` + 死代码清理）**：在 `src/mcp/{index,host-session-runtime,discovery}.ts` 与 `src/expert-squad/prompt-profile-resolver.ts` 分离 `connectionIdentity` 与 `credentialAuthority`，项目级会话/专家团 MCP 连接按真实 `serverID` 穿透静态凭据与 OAuth 授权；将 `convertMcpTool()` 改为同步构造并对真实工具对象绑定代际复核；同名服务器配置变更时按代际替换 owner、清理旧目录并等待活跃调用排空；外部 MCP 导入在配置修改锁内预留既有与同批名称、跳过 `already_configured` 并诊断冲突；为目录分页加 128 页上限并区分 OAuth 授权失败与普通传输故障；清理 `mcp/index.ts`、`skill/manager.ts`、`expert-squad/{prompt-profile-resolver,registry}.ts` 零调用死代码。
  - **记忆系统单一写入源与真实遗忘闭环（`R2C-P1-04`～`07`）**：`src/tool/memory.ts` 与 `src/memory/injection.ts` 移除 `workspace_markdown` 双写参数及追加写锁，数据库 `memory_file` 作为语义笔记唯一写入源、`.opencorvus/MEMORY.md` 保持用户只读输入且真实读取故障向上传递；`src/memory/{welcome-suggestions,rollout-summary}.ts` 与 `src/server/routes/global.ts` 严格遵守 `memory.global_enabled` 并在清空来源或策略变化时立即撤销缓存与在途发布；`src/memory/global-user-memory.ts` 分离全量有效来源集合（真实删除检测与手动基线保护）与 96 条有界证据窗口。
  - **研究收集器完整性、Office 图表契约与浏览器预览/附着所有权（`R2C-P1-08`～`10` + `R2C-P1-12` + `R2C-P2-12` + `R2C-P2-13`）**：`src/research/{schema,output-tools,agent}.ts` 独立保留三类部分草稿，建立统一快照构建与 80 章 / 200,000 字符渲染校验并支持修订重提，研究产出按唯一运行子目录加 `Filesystem.writeAtomic` 原子写入避免同 Session 互相覆盖，清理未用回放与空字段维护；`src/work-artifact/office-document.ts` 拒绝矛盾 `value_column`/`value_columns` 并统一文档与电子表格参考线完整读回校验；`src/browser-preview/layout-geometry-diagnostic.ts` 复用 `sidecar-helpers.ts` 共享活动观察器并核对导航响应；`src/browser-use/{execution,worker-entry}.ts` 准确标记附着模式新建上下文 `ownsContext = true`（保留 `ownsBrowser = false`）。
- **主代理独立复核与验证证据**：
  - `bun run --cwd packages/opencorvus typecheck`：退出码 0，零诊断。
  - `packages/opencorvus` 8 组核心测试（`mcp-discovery`、`scoped-connection-owner-recovery`、`personal-preferences-and-welcome-suggestions`、`research-domain-incomplete-settlement`、`research-runtime-path-contract`、`office-spreadsheet-plan`、`layout-navigation`、`attached-context`）：**186 pass, 0 fail**（364 断言；Astra 另验证全套 72 项聚焦单测 342 断言通过）。
  - 提交：`e879ce0ef`（32 files changed）。

### Wave 8 验收记录（2026-12-20）

- **交付范围（83 个代码/配置/测试文件 + 本方案记录，含修改 80 个、新增 3 个）**：
  - **跨包契约统一（`R2D-P1-08`～`10` + `R2D-P2-08` + `R2D-P2-14`）**：`packages/sdk/js/src/project-path.ts` 复用 `@opencorvus-ai/util/entry-basename` 的 `classifyEntryBasename`（一致拒绝 `COM¹.txt`/`lpt².xlsx`/`COM³`）；新建 `packages/util/src/base64.ts` 导出宿主无关 UTF-8 `encodeBasicAuthHeader`，由 `packages/transport-protocol` 重新导出并统一接入 `packages/overlay/src/services/api-state.ts`、`packages/sdk/js/src/client.ts` 与 `packages/opencorvus/src/server/in-process-client.ts`（同步对齐服务端环境变量原值语义）；统一 `artifactReadLocatorKey()` 消费并移除无效重复 `catch`；修复 `packages/inspect-benchmark/src/opencorvus_inspect/adapter.py` `/mission` 双游标翻页（避免 >100 条 Mission 漏检误中止）；将 `packages/transport-protocol` 纳入 `knip.config.js` 与根目录 `package.json` `check:dead-code`。
  - **Overlay P0 批量替换根治（`R2D-P0-01` + `R2D-P0-02`）**：`packages/overlay/src/services/workspace-search.ts` 与 `WorkspaceSearchPanel.tsx` 在弹出确认框前构造并冻结不可变 `WorkspaceReplacePlan`（深冻结查询参数、排除行集合、连接归属与每文件实际 `revision`/精确替换数），200 行预览截断时仍以完整文件真实总替换处数确认，执行阶段严格携带 `expectedRevision` 写入并在连接/目录/选择轮次变化时返回部分完成回执、并发修改返回 `409 conflict`。
  - **Overlay P1/P2 路径、右栏关闭历史、浏览器预览、媒体与消息树收敛（`R2D-P1-01`～`06` + `R2D-P2-01`/`03`/`04`/`07`/`09`～`11`）**：`project-directory.ts`、`workspace-search.ts`、`workspace-search-filter.ts` 统一消费 `server-path.ts` 保留 POSIX 字面反斜杠；右栏关闭历史绑定连接版本与项目目录并在切换/退役时清理，交互产物快照按项目隔离；`BrowserPreviewPanel.tsx` 与 `main.tsx` 统一原生批注至聊天桥并以 `acceptedWebProbe` 消除导航期陈旧 URL/标题；`FileEditorPane.tsx` 补齐媒体读取取消、对象 URL 释放与 `Feedback` 错误展示；`tree-writer.ts` 同步清理零用量与删除消息元数据并消除 `O(C × M)` 重算；统一任务事件身份解析、修复链接取消焦点恢复与分屏拖动清理、替换文件/搜索手写 DTO 为生成 SDK 类型、清理孤立 CSS 规则与死导出。
- **主代理独立复核与验证证据**：
  - `bun run check:package-topology`：10 workspace packages 无依赖环、与 `bun.lock` 对齐；
  - 共享包 `typecheck` 与定向测试全部通过：`util`（31/31）、`transport-protocol`（36/36）、`sdk/js`（17/17）、`plugin`（38/38）、`inspect-benchmark`（`.venv\Scripts\pytest.exe tests/test_mission_adapter.py` **7 passed**，Astra 另跑通全部 11 passed + Ruff）、`in-process-client` UTF-8 含中文/Emoji/尾随空格原值认证验证通过；
  - Overlay 静态与非 UI 验证：`check:css-tokens`（14,445 references，287 全局令牌无环）、`check:i18n`（2 locales，5,371 top-level keys）、`typecheck` 零诊断、10 组定向单测 **180 pass, 0 fail**（417 断言；Astra 另验证全量非 UI 单测 852/852 及 `build` + `check:renderer-surface` 通过）；
  - **Node.js Playwright 有头可见 Chromium（`headless: false`，1480×920@2x，隔离 `/ui/` 服务）双语浅/深色人工目检**：完整验证 `en-US` 浅色与 `zh-CN` 深色下的 201 行×2 处匹配（预览 400 → 确认框精确展示 **402** → 真实磁盘落盘 402/402、原词归 0）、`FileEditorPane` Markdown 预览与工具栏、`BrowserPreviewPanel` 渲染，9 张截图逐一人工审阅通过，控制台错误 0、页面异常 0、异常 HTTP 响应 0。
  - 提交：`d781826f4`（84 files changed，净削减 1,192 行冗余与死代码）。

### Wave 10 验收记录（2026-12-20）

- **交付范围（116 个代码/文档/脚本/专家团资产文件 + 本方案记录，含修改 110 个、新增 2 个、删除 4 个）**：
  - **官网与双语文档坏链及产品事实对齐（`R2A-P2-08`～`13` + `CLEAN-03`～`08`）**：修复 `packages/web/src/content/docs/` 中英文全部 **50 处**相对 Markdown 坏链及 2 处不存在的 `extensions/` 链接，移除已退役全屏工作台入口、死 `standalone` 分支（`EnterpriseArchitectureExplorer.astro`）与死 `isFeaturable()`（`platform-facts.ts`）；更新 `agents.mdx`（122 支专家团 / 5 内嵌包 / `dynamic` 默认）、`skills.mdx`（11 项内置技能、移除虚构 CLI 命令）、`overlay/overview.mdx`（3 主题 / Vite 6 / WebSocket / `<runtime-root>/config/overlay.jsonc` / Rust 模块结构）、`start/install.mdx`（Bun `1.4.3`）、`operations/github-action.mdx` & `github/README.md`（真实 5 项输入、移除虚构 `share` 与失效测试命令）及历史博客基线标注；统一 `packages/overlay/src/services/documentation.ts` 复用 `PROJECT_WEBSITE_URL`（`https://opencorvus.com`）并清理 3 处过时 `vscode-dark` 注释；顺带补齐官网构建暴露的 `dynamic-verifier` 中文市场与搜索本地化。
  - **过期工程脚本退役、本地构建校验与 Nix 死目标清理（`R2A-P1-08` + `R2A-P1-09` + `R2A-P2-14`～`16`）**：删除零调用且格式过期的 `packages/opencorvus/script/publish.ts`、`packages/opencorvus/script/build-ci.sh`、`packages/opencorvus/script/build.local.ts`（同步更新 `runtime-executable-contract.test.ts` 仅检验唯一主构建器 `build.ts`）及指向不存在 `packages/desktop` 的 `nix/desktop.nix`（同步撤销 `flake.nix` 与 `nix/node_modules.nix` 死桌面目标）；修复 `packages/overlay/script/build-overlay.ts` 在入口校验宿主平台与架构一致并设置 `beforeBuildCommand: ""` 消除二次 Vite 构建。
  - **专家团提示词一致性与载荷重生成（`R2C-P2-09` + `R2C-P2-10`）**：修复 7 支专家团（`commercial-legal`、`tax-compliance`、`data-analysis`、`hr-operations`、`marketing-growth`、`sales-strategy`、`seo-geo`）51 处角色提示词及 4 处包说明/技能中手写的错误发布工具短名；收敛 4 支编排器（`cloud-finops-cost-governance`、`service-reliability-incident-operations`、`product-management`、`data-analysis`）与 `expert-squad-scheduling.md` 冲突的刚性工作流要求；执行官方生成器递增 10 支受影响包修订版本至 `2026.12.19.1` 并重生成 `expert-squad-{revisions,payload,search-localization}.ts` 及 `expert-squad-distribution.generated.ts`。
  - **架构文档右侧栏生命周期口径校准（Slice D §6.3）**：更新 `specs/current/architecture/07-panel-reactivity.md:1201–1218`，统一工作区工具保活（`forceMount`）、选中任务/会话资源代次约束与原生/高成本资源独立释放三类生命周期，消除与 `07-panel.md` 的口径冲突。
- **主代理独立复核与验证证据**：
  - `bun run check:architecture-index`：21 份现行架构文档全部索引，所有链接有效；
  - `bun run check:expert-squad-capabilities`：122/122 通过，0 无效；`check:expert-squad-topology`：122 份清单、133 个工作流通过；`check:expert-squad-types`：退出码 0；
  - `packages/overlay`：`check:css-tokens`（14,445 references，287 全局令牌无环）、`typecheck` 零诊断、`documentation.test.ts` + `build-overlay.test.ts` **5 pass, 0 fail**；
  - `packages/opencorvus`：`runtime-executable-contract.test.ts` **11 pass, 0 fail**（1 项按 Windows 平台条件跳过）；`expert-squad-payload-sync.test.ts` 同步复核；Astra 另跑通 `packages/web build`（372 HTML，全站 132 份文档 341 处站内链接 0 坏链）与 122 份市场归档一致性校验。

### Wave 9 验收记录（2026-12-20）

- **交付范围（10 个代码/测试文件 + 本方案与索引）**：
  - **旧主题无损迁移（`R2A-P1-01`）**：在 Rust [main.rs](file:///d:/myhexin-local/opencorvus/packages/overlay/src-tauri/src/main.rs)（`parse_overlay_settings_text` / `load_overlay_settings`，以 `OVERLAY_SETTINGS_IO` 互斥锁保护原子读改写）与 Web 端 [persisted-overlay-settings.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/services/persisted-overlay-settings.ts) / [overlay-settings-storage.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/services/overlay-settings-storage.ts)（IndexedDB v2 迁移）中完成 5 个已退役主题（`vscode-dark`/`graphite-violet` → `dark`，`ivory`/`sage`/`mist-blue` → `light`）的一次性确定性升级，保留全部用户偏好并在迁移后继续严格校验 3 主题。
  - **连接所有权与外部模式解耦（`R2A-P1-02` + `R2A-P1-03` + `R2A-P1-06` + `CLEAN-01`）**：[connection-settings.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/services/connection-settings.ts)、[connection.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/services/connection.ts) 与 [settings.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/store/settings.ts) 在显式保存连接时原子写入 `autoServer: false` 并清除托管 PID 防止回写覆盖，删除死函数 `resolveAutoServer()` / `defaultAutoServer()`；Rust `start_configured_server` / `overlay_server_info` 在 `auto_server == false` 外部模式下跳过本地 Sidecar 30 秒健康阻塞并立即发送 `ready`；健康检查与停机认证对齐服务端环境变量原值语义（移除 `.trim()`）。
  - **进程监督三态、真实 HTTP 停机解析与健康诊断（`R2A-P1-04` + `R2A-P1-05` + `R2A-P2-01`～`03` + `CLEAN-02`）**：`observe_server_process()` 将 `Child::try_wait()` 错误建模为 `Unknown` 并保留子进程句柄/租约/所有权，杜绝误判退出拉起第二个后端；借助已在 `Cargo.lock` 内的 `reqwest` + `rustls` 解析真实 HTTP 停机响应（区分 2xx 接纳、`409`/`503` 拒绝、分块/畸形响应）与健康响应中的 `databaseUnavailable` 详情；Sidecar 日志绑定 `ManagedProcessOccurrence.id`；删除重复 `app.manage(Server::default())` 并合并唯一命令注册清单（`devtools` 与 `--no-default-features` 双配置通过）。
- **主代理独立复核与验证证据**：
  - `cargo test --manifest-path packages/overlay/src-tauri/Cargo.toml`：**83 passed; 0 failed**（Astra 同时验证 `--no-default-features` 83/83 通过与 `cargo build` 通过）。
  - `bun test packages/overlay/test/persisted-overlay-settings.test.ts packages/overlay/test/connection-settings-endpoint.test.ts`：**15 pass, 0 fail**（52 断言；Astra 另跑通 10 组 86/86 测试）。
  - `bun run --cwd packages/overlay typecheck`：退出码 0，零诊断。
  - 清理临时测试载荷目录（位于 gitignored `src-tauri/target/` 内）无残留跟踪文件。
