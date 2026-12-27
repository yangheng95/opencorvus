# OpenCorvus Harness 第十轮 Astra 实机深度测试（Slices AG–AJ，端口 18261–18265，32 项实证缺陷 / 31 项零冲突根治）与源码根因优化方案

> **日期**：2026-12-27  
> **状态**：已完成（31/32 项实证缺陷零冲突根治并落盘，覆盖全部 15 项 P2 与 16 项 P3，包括 `AI-02` 在 `pty/index.ts` 与 `config/core.ts` 的双侧完整收口；1 项并发脏文件项 `AJ-08` 清晰登记延后；全部 17 项聚焦正向契约测试、既有回归测试、全仓架构/拓扑/迁移/路由/文档/死代码门禁与端口 `18265` 可见有头 Chromium 双语明暗 14 屏人工逐图视觉复核均已通过）  
> **实机取证基线**：`54ed02ca6` → `8a58502c4`（覆盖自进化（Recursive Self-Improvement，RSI）基因组/网关/策略/取消与零字节差异、能力冻结投射、执行胶囊帧解码、专家团卸载/导出回环、代理客户端协议（Agent Client Protocol，ACP）JSON-RPC 边界、Office 表格公式校验、完整性覆盖审计、任务变更 OpenAPI 契约、编排器唤醒取消轨迹、Windows 伪终端（Pseudo-Terminal，PTY）启动就绪与脱敏、终端配置单点故障隔离、CLI 游标/分页参数与 JSON 错误输出、Chrome 调试协议（Chrome DevTools Protocol，CDP）配置与恢复指引，以及可见有头 Chromium 下的快速打开、资源管理器、差异导航、弹窗无障碍与紧凑菜单）  
> **执行引擎**：主协调器架构裁决、源码核验与人工逐图视觉复核 + 4 路独立只读 **Astra**（OpenAI Codex CLI `0.177.0`，`gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`）隔离实机深测（独立空闲端口 `18261`–`18264`，完全隔离 `OPENCORVUS_HOME` / `OPENCORVUS_TEST_HOME`，共执行 **1,110 次超文本传输协议（Hypertext Transfer Protocol，HTTP）请求、102 条 ACP JSON-RPC 帧、152 条 WebSocket（WS）帧、77 次命令行界面（Command-Line Interface，CLI）调用、247 项 Bun 模块探针、124 次 SQLite 只读校验、10 次冷重启与 374 张可见有头 Chromium 便携式网络图形（Portable Network Graphics，PNG）截图**，零仓内写入、零残留进程与端口、零真实凭据访问）

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 四路 Astra 实机深度审计总览与并发隔离裁决
| 切片 | 端口 | 模式与量化实证 | 覆盖子系统 | 确证缺陷 | 延后项（并发脏文件） | 本轮零冲突根治 |
| --- | --- | --- | --- | ---: | --- | --- |
| **Slice AG** | `18261` | 581 HTTP（47/47 声明路由，0×5xx）/ 11 SSE / 41 Bun / 55 SQLite / 2 冷重启（0 残留、0 仓写） | RSI 基因组/策略/取消/资产路径/差异、Continuous Goal、Capability 投射、Execution Capsule | **6**（0 P1 / 3 P2 / 3 P3，全 `[CLEAN]`） | 无（`operator-policy.ts` 与 `mutations.ts` 虽有并行 1 行死导出改动，但 `AG-01` 与 `AG-04` 均可在干净事实源 `publication-authority.ts`/`event-feed.ts` 与 `contracts/genome.ts`/`generation-basis.ts`/`routes/rsi.ts` 完整根治） | **`AG-01`–`AG-06`**（6 项：3 P2 / 3 P3） |
| **Slice AH** | `18262` | 206 HTTP / 102 ACP JSON-RPC 帧 / 130 Bun / 47 SQLite / 7 冷重启（0 残留、0 仓写） | Expert Squad 卸载与导出回环、ACP 工作目录与错误码、Work Artifact 表格公式、Integrity 覆盖审计、Orchestrator 变更 Schema 与唤醒轨迹 | **8**（0 P1 / 3 P2 / 5 P3，全 `[CLEAN]`） | 无 | **`AH-01`–`AH-08`**（8 项：3 P2 / 5 P3） |
| **Slice AI** | `18263` | 323 HTTP（0×5xx）/ 152 WS 帧 / 13 PTY / 77 CLI / 76 Bun / 22 SQLite / 1 冷重启（0 残留、0 仓写） | Windows PTY 异步就绪、终端参数脱敏与孤立坏配置、Ledger/Task/Session CLI 参数与 JSON 错误、CDP 配置/恢复文本/ActivePort 解析 | **10**（0 P1 / 4 P2 / 6 P3，全 `[CLEAN]`） | 无（`config/core.ts` 实施前已恢复干净，`AI-02` 已在 `pty/index.ts` 与 `config/core.ts` 完整双侧根治） | **`AI-01`–`AI-10`**（10 项全量：4 P2 / 6 P3） |
| **Slice AJ** | `18264` | Node.js 可见有头 Chromium（`headless: false`），**374 张 PNG 截图**（`en-US` 浅色 `1440×900` / `1024×768`、`zh-CN` 深色 `1280×720` / `1024×768`，0 `pageerror`，0 残留、0 仓写） | Quick Open 焦点与键盘选中同步、Explorer 新建取消焦点、Diff 吸顶工具栏、4 弹窗无障碍命名、Markdown 目录 `aria-controls`、紧凑菜单提示截断、Artifact Space 空态焦点 | **8**（0 P1 / 5 P2 / 3 P3；7 `[CLEAN]` + 1 `[DIRTY-TOUCHED]`） | `AJ-08`（`ArtifactSpace.tsx` / `ArtifactSpace.gallery.ts` 当前为并行脏文件） | **`AJ-01`–`AJ-07`**（7 项：5 P2 / 2 P3） |
| **合计** | — | **1,110 HTTP + 102 ACP + 152 WS + 77 CLI + 247 Bun + 124 SQLite + 10 冷重启 + 374 屏可见截图** | 四大未审计深水区 | **32 项（15 P2 / 17 P3）** | 1 项并发脏文件延后（`AJ-08`） | **31 项全量零冲突根治（15 P2 / 16 P3）** |

### 3. 横向共性根因审计结论（遵循 `AGENTS.md` 第一节）
1. **事件/状态投影与真实事务语义分裂（`AG-01` + `AG-02` + `AH-06` + `AH-08`）**：
   - `rsi/publication-authority.ts` 与 `rsi/event-feed.ts` 对未实际递增 `policy.revision` 的幂等保存仍强行投射 `revision + 1` 并触发 `Store.supersede`（`AG-01`）；
   - `rsi/operation-store.ts` 对 `cancel` 未复用目标 `correlation_id` 且放行已终态目标，造成同一 Gateway 会话在列表（按操作关联聚合）与详情/SSE（按消息关联聚合）间永久计数错位（`AG-02`）；
   - `integrity/team-agent.ts` 允许覆盖 `checkItems`/`reviewers` 却对 `coverageAudit` 只追加不更新，导致修正后的判定仍背负陈旧缺失告警（`AH-06`）；
   - `orchestrator/agent-wake-failure.ts` 已知取消处置却在 trace 中硬编码失败类型且丢弃结构化 `finishReason`（`AH-08`）。
2. **校验入口与执行期/导出期双源矛盾（`AG-04` + `AH-01` + `AH-02` + `AH-05` + `AH-07` + `AI-03` + `AI-05` + `AI-07` + `AI-09`）**：
   - 终端配置（`AI-03`）与专家团卸载（`AH-01`）都在列表或移除路径里做“全量可执行校验”，导致单个坏配置/缺提示词阻塞无关健康操作或阻塞清理；
   - 专家团导出（`AH-02`）未共享导入侧 `EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS`，产出本版本拒绝重新导入的归档；
   - OpenAPI 发布的任务变更 Schema（`AH-07`）、终端配置键（`AI-07`）、CDP 端点（`AI-05`）、`DevToolsActivePort`（`AI-09`）、RSI 资产路径（`AG-04`）、Excel 安全公式（`AH-05`）和执行胶囊 Base64 帧解码（`AG-06`）均在边界放行了执行器无法接受或语义变异的非法输入。
3. **协议/进程启动异步时序与 CLI/JSON 契约漂移（`AI-01` + `AI-02` + `AI-04` + `AI-06` + `AI-08` + `AI-10` + `AH-03` + `AH-04` + `AG-03` + `AG-05`）**：
   - Windows `node-pty` 内部子进程由 `WindowsPtyAgent._completePtyConnection` 异步创建，桥接脚本提前发送 `ready` 并将桥接 `stderr` 混入终端流（`AI-01`）；
   - PTY 公共视图直接暴露未脱敏参数（`AI-02`）；CLI `ledger`/`task`/`session rollout` 各自绕开共享参数校验与结构化 JSON 错误输出（`AI-04`/`AI-08`/`AI-10`）；ACP 未拒绝相对路径 `cwd` 且把非法标识符误映为 `-32603` 内部错误（`AH-03`/`AH-04`）；CDP 诊断仍提示已废弃环境变量 `OPENCORVUS_BROWSER_CDP_ENDPOINT`（`AI-06`）；能力冻结投射在 Zod 克隆后漏冻结嵌套 `ref`（`AG-03`）；零字节增删文件在 RSI 差异中消失（`AG-05`）。
4. **Overlay 焦点所有权、吸顶导航与无障碍身份缺失（`AJ-01`–`AJ-07`）**：
   - Quick Open 对 CSV/HTML/ZIP 预览只尝试首个隐藏匹配节点导致焦点落回 `BODY`、`Ctrl+F` 误入对话搜索（`AJ-01`），且 Tab 焦点行与 `selectedIndex`/`aria-selected` 脱节（`AJ-02`）；
   - Explorer 仅对新建目录保存返回焦点而遗漏新建文件（`AJ-03`）；Diff 工具栏未吸顶导致跳转差异块后焦点控件滚出视口（`AJ-04`）；4 处弹出对话框未绑定既有本地化无障碍名称（`AJ-05`）；Markdown 目录收起态残留悬挂 `aria-controls`（`AJ-06`）；窄栏下 `/` 与 `@` 头部快捷键提示单行溢出截断（`AJ-07`）。

### 4. 硬约束与共享工作区零冲突围栏
- **严禁触碰当前并行脏文件**：绝不修改 `ArtifactSpace.tsx`、`ArtifactSpace.gallery.ts`、`rsi/operator-policy.ts`、`rsi/contracts/mutations.ts`、`i18n/{en-US,zh-CN}.json` 等任何外部并行未提交文件（`config/core.ts` 仅在其经实查已干净时才修改）。
- **质量与验收红线**：不改写 OCV2 v1–v30 迁移；零 `any`、零 TypeScript 抑制；模块循环 `0/0/0`、包循环 `0`、Knip 生产 `0`；非 UI 改动配聚焦正向契约测试（唯一命名 `harness-round10-18261-remediation.test.ts`，严禁负向测试与 UI 自动化测试）；Overlay 重建后于隔离空闲端口 **`18265`** 以 **Node.js 可见有头 Chromium（`headless: false`）** 双语明暗实机复验，由主协调器逐张 `read_file` 人工视觉复核；所有提交严格使用 `git commit --only` 精确路径，经完整 `.husky/pre-push` 推送 `origin/main`（绝不用 `--no-verify`）。

---

## 四阶段根因修复方案

### Phase 1：RSI 事务/事件/路径/差异、能力深冻结与执行胶囊帧解码（Slice AG — 6 项，全干净文件）
- `AG-01`（P2）：`rsi/publication-authority.ts` 根据 `details.after.revision === details.before.revision` 识别无变更保存并按 `noop` 结算（不调用 `Store.supersede`）；`rsi/event-feed.ts` 按持久化 `before`/`after` 修订号差值投影 `deploymentAfter`（无变更时保持原 `before` 修订而非盲目 `+1`）。
- `AG-02`（P2）：`rsi/operation-store.ts` 在 `enqueue` 事务中对 `cancel` 复用目标 `target.correlation_id`，并在目标已终态（非 `queued`/`running`/`reconciling`/`staged`）时明确按领域冲突/幂等边界处理、不向终态会话分裂写入冗余消息；`rsi/conversation.ts` 保持列表/详情/SSE 单一计数口径。
- `AG-03`（P2）：`capability/harness-projection.ts` 在 Zod `.parse()` 之后于 `freezeGrantSet` 内深度冻结每个 `grant.ref` 与 `grant.descendant_scope`。
- `AG-04`（P3）：`rsi/contracts/genome.ts` 在 `classifyGenomeAssetPath` 拒绝 NUL 字节与换行控制字符；`server/routes/rsi.ts` 与 `rsi/generation-basis.ts` 在入队/导入 Git 前统一复用该路径语法校验并返回类型化 `invalid_genome`（而非 `genome_corrupt` 崩溃）。
- `AG-05`（P3）：`rsi/genome-assets.ts` 在 `diffGenomeTrees` 区分路径缺失（`undefined`）与空内容（`""`），对零字节新增与删除输出标准 `/dev/null` 统一差异块头。
- `AG-06`（P3）：`execution-capsule/file-broker.ts` 增加严格标准 Base64 帧解码校验（字母表、长度模 4、填充位置与解码字节上限），畸形帧直接抛协议错误。

### Phase 2：专家团卸载/导出、ACP 协议边界、Office 公式、完整性审计与编排器契约（Slice AH — 8 项，全干净文件）
- `AH-01`（P2）：`expert-squad/manager/uninstall.ts` 改用 `readInstalledPackageRevision` 读取已安装磁盘包修订摘要，允许卸载缺失提示词的破损非活动包，同时保留身份/路径/锁校验及激活期完整校验。
- `AH-02`（P2）：`expert-squad/manager/export.ts` 与 `expert-squad/archive.ts` 复用 `EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS` 校验导出成员、总字节数、文件数及最终归档大小，确保导出的归档可被本版本稳定回导。
- `AH-03` & `AH-04`（P2 + P3）：`acp/agent.ts`、`acp/session.ts`、`acp/agent-options.ts` 在边界统一要求绝对 `cwd` 并对非法会话 ID / 游标会话 ID 做规范校验，统一映射为 JSON-RPC `-32602 Invalid params`。
- `AH-05`（P3）：`work-artifact/office-formula-safety.ts` 补齐表达式语法与操作数合法性校验，拒绝悬挂/连续二元运算符（如 `=1+`、`SUM(1+)`、`1+*2`），保留合法一元正负号、范围、字符串与嵌套函数。
- `AH-06`（P3）：`integrity/team-agent.ts` 为 `register_integrity_coverage_audit` 按规范身份（`promise` + 规范排序 `checkIDs` + `reviewerIDs`）执行 upsert 覆盖，修正后的覆盖断言即时消除过期缺失告警。
- `AH-07`（P3）：`engine/model-task.ts` 将 `Budget.maxExecutorGroups` 设为结构必填正整数（保持路由层 `Budget.nullable()`）；`server/routes/orchestrator-mutations.ts` 用 OpenAPI 可表达的非空白修剪长度约束表达 `title`（同步更新 `packages/sdk/openapi.json`）。
- `AH-08`（P3）：`orchestrator/agent-wake-failure.ts` 传入结构化 `finishReason`（取消时明确标识 `cancelled` 并保留取消原因），不再把取消与执行失败混为一谈。

### Phase 3：Windows PTY 异步就绪、脱敏、终端配置隔离、CLI 参数与 CDP 边界（Slice AI — 10 项，全干净文件）
- `AI-01`（P2）：`pty/host.ts` 在 Windows 桥接脚本中挂接 `WindowsPtyAgent._completePtyConnection` 与 `uncaughtException` 捕获，仅在内部进程真正创建成功后发送 `ready`，失败时发送 `startup_error` 并与终端输出彻底隔离 `stderr` 桥接堆栈。
- `AI-02`（P2）：`pty/index.ts` 通过 `redactCommandArgs([command, ...args])` 对公共 `Pty.Info.args` 及 `CreateFailedError.args` 统一脱敏（启动记录保留真实参数）；若终局前 `config/core.ts` 已由并行任务收口则同步补齐配置读路径脱敏，否则明确登记延后。
- `AI-03` & `AI-07`（P2 + P3）：`config/environment-schema.ts` 将 `terminal.profiles` 键收紧为非空标识符；`system-terminal/profile.ts` 拆分声明注册表与按需可执行文件解析，使单个失效可选配置不再瘫痪 `GET /terminal/profiles` 或其他健康终端启动。
- `AI-04` & `AI-10`（P2 + P3）：`cli/cmd/ledger.ts` 与 `cli/cmd/task.ts` 强制 `--cursor-pinned` 仅接受显式字面 `"true"`/`"false"`，强制 `--limit` 在出现时必填严格十进制正整数（1–200）并复用共享校验。
- `AI-05`、`AI-06` & `AI-09`（3 P3）：`browser-use/protocol.ts` 收紧 `cdp_endpoint` 仅允许 `http:`/`https:`/`ws:`/`wss:` 且含有效主机；`browser/runtime/index.ts` 将过期恢复指引从未使用环境变量 `OPENCORVUS_BROWSER_CDP_ENDPOINT` 改为 `browser.cdp_endpoint` 配置，并在 `parseDevToolsActivePort` 强制严格十进制端口、禁止 query/fragment 及路径规范化漂移。
- `AI-08`（P3）：`cli/cmd/session.ts` 与 `cli/cmd/export.ts` 在 `--json` 模式下让缺失会话抛出 `NotFoundError` 交由统一 CLI JSON 错误格式化器输出（同步更新 `test/cli/import.test.ts` 对应旧文本断言）。

### Phase 4：Overlay 焦点交接、键盘同步、吸顶差异栏、无障碍命名与紧凑菜单（Slice AJ — 7 项，全干净文件）
- `AJ-01`（P2）：`QuickOpenDialog.tsx` 在 `focusActiveFileEditor()` 中遍历候选焦点元素（含可见编辑器、可滚动表格区、可见 `iframe`、可聚焦折叠按钮/按钮，回退至可见活动面板容器）并确认实际聚焦成功。
- `AJ-02`（P2）：`QuickOpenDialog.tsx` 在结果按钮与分屏按钮 `onFocus` 时同步 `selectedIndex`，并让列表项共享 `ArrowUp`/`ArrowDown`/`PageUp`/`PageDown` 键盘导航且焦点跟随当前索引。
- `AJ-03`（P2）：`FileExplorerPanel.mutations.ts` 对 `type === "file"` 与 `type === "directory"` 均捕获 `capturePathMutationFocus(scope)` 并将 `returnFocusTarget` 传入对话框（仅目录创建后调用 `focus.restore`，新建文件仍正常打开聚焦编辑器）。
- `AJ-04`（P2）：`styles/surfaces/diff.css` 将 `.diff-text-comparison__toolbar` 设为 `position: sticky; top: 0; z-index: 2; background: var(--surface);`（复用现有 token），并在 `DiffView.tsx` 跳转差异块时计入工具栏实际高度预留 `scroll-margin-top` / 偏移，避免焦点按钮滚出视口或被遮挡。
- `AJ-05`（P2）：`ChatComposer.tsx`、`ComposerModelSelector.tsx`、`FloatingStatusHud.tsx`、`ContinuousGoalControl.tsx` 为 4 处 `Popover.Content` 绑定既有本地化标题（`aria-label` / `aria-labelledby`），零修改 `i18n/*.json`。
- `AJ-06`（P3）：`FileEditorPane.tsx` 统一计算 `markdownOutlineMounted()`，仅在目录实际挂载时输出 `aria-controls={markdownOutlineID}`。
- `AJ-07`（P3）：`styles/surfaces/composer.01-input.css` 允许 `.composer-mention-menu-header` 在窄栏自动换行并解除 `.composer-mention-menu-hint` 强制单行省略，使 `/` 与 `@` 快捷键提示完整可见。

---

## 交付与验收台账（Round 10 · 端口 18261–18265）

| 阶段 | 提交 SHA | 覆盖项 | 验证结果 | 状态 |
| --- | --- | --- | --- | --- |
| **Phase 1 (Slice AG)** | `2cd1d69f3` | `AG-01`–`AG-06`（6 项） | `harness-round10-18261-remediation.test.ts`（AG 6/6）、`test/rsi/gateway-rsi-genome.test.ts`（6/6）、`test/rsi/comprehensive-audit.test.ts`（20/20，200 断言）、`wave30`（20/20）、`opencorvus typecheck` 0 错误 | 已完成 |
| **Phase 2 (Slice AH)** | `dcc6dbfdb` | `AH-01`–`AH-08`（8 项） | `harness-round10-18261-remediation.test.ts`（AH 7/7 覆盖 8 项，含实机 `GET /doc` OpenAPI 约束与 `handleWakeFailure` 取消轨迹 `finishReason: "cancelled"`）、`opencorvus typecheck` 0 错误 | 已完成 |
| **Phase 3 (Slice AI)** | `37f833d7b` | `AI-01`–`AI-10`（10 项含 `config/core.ts`）+ 17 项正向契约测试套件 | `harness-round10-18261-remediation.test.ts` **17/17**（118 断言，含 Windows ConPTY 实机非可执行启动失败与参数脱敏）、`test/cli/import.test.ts` **9/9**、`test/terminal-profile-preservation.test.ts` **3/3**、`test/server/pty-project-identity.test.ts` **3/3** | 已完成 |
| **Phase 4 (Slice AJ)** | `a2b32f54f` | `AJ-01`–`AJ-07`（7 项） | `overlay typecheck` 0 错误、`check:i18n`（5,932 keys）、`check:css-tokens`（`var(--ui-z-raised)` 规范令牌）、`overlay build` + `check:renderer-surface` 全绿；端口 `18265` 可见有头 Chromium 14 屏人工逐图复核全过（0 `pageerror`） | 已完成 |
| **OpenAPI 同步** | `97406223b` | `packages/sdk/openapi.json`（基于已提交 `HEAD` 快照 +35 行） | `api:routes-check --treeish HEAD`（7 规则、70 文件、14 流全绿）、`docs:check --treeish HEAD`（479 ops、29 组全绿）、`check:module-topology --treeish HEAD`（2,063 模块 0/0/0 环）、`check:package-topology`、`check:database-migrations`（OCV2 v30）、`check:control-lease-owners`、`check:dead-code`、`release-mutation-topology --treeish HEAD`、`check:architecture-index` 全绿 | 已完成 |

### 端口 `18265` 可见有头 Chromium 人工逐图视觉复核台账（Node.js Playwright `headless: false`）
- **实机验证脚本**：`scratch/r10-harness/verify-r10-gui.mjs` & `scratch/r10-harness/verify-r10-zh-dark.mjs`（隔离 `OPENCORVUS_HOME` 与临时 Git 夹具仓库，端口 `18261`–`18265` 终态监听数为 **0**）。
- **已由主协调器 `read_file` 人工逐图复核的 14 屏证据**：
  1. `01-aj02-quickopen-tab-sync.png` / `02-aj02-quickopen-arrowup-sync.png`（`en-US` 浅色 `1440×900`）：Tab 到达 `readings.txt` 时选中底色与黑框焦点同步，`ArrowUp` 同步切回 `README.md`。
  2. `03-aj01-csv-focus.png` / `04-aj01-csv-ctrlf.png` / `05-aj01-html-focus.png` / `06-aj01-zip-focus.png`（`en-US` 浅色 `1440×900`）：Quick Open 打开 CSV 表格、HTML 与 ZIP 预览后焦点稳落活动文件面板（非 `BODY`），按下 `Ctrl+F` 直接打开文件查找而非误跳对话搜索。
  3. `07-aj06-md-closed.png` / `08-aj06-md-open.png`（`en-US` 浅色 `1440×900`）：Markdown `Contents` 按钮收起态省略 `aria-controls`，展开态指向真实挂载 `<nav>`，再次收起恢复无悬挂引用。
  4. `09-aj03-explorer-cancel-focus.png`（`en-US` 浅色 `1440×900`）：资源管理器取消新建文件后黑色焦点环准确落回 `+ New` 按钮。
  5. `10-aj04-diff-sticky-en.png`（`en-US` 浅色 `1440×900`）与 `14-aj04-diff-sticky-zh-dark.png`（`zh-CN` 深色 `1280×720`）：跳至第 `3 / 3` 处差异块（Line 96）时吸顶工具栏稳固停驻于顶部（`position: sticky`，`toolbarTop: 238.5px`，`btnVisibleInViewport: true`，`hitIsButtonOrChild: true`）。
  6. `11-aj07-compact-slash-en.png`（`en-US` 浅色 `1024×768`）与 `12-aj07-compact-slash-zh-dark.png`（`zh-CN` 深色 `1024×768`）：侧栏与自进化停靠栏同开时 `/` 快捷键提示自动换行完整可见（`scrollWidth: 193 === clientWidth: 193`，`clipped: false`）。
  7. `13-aj05-named-popovers-zh-dark.png`（`zh-CN` 深色 `1024×768`）：Chromium 无障碍树 `Accessibility.getFullAXTree` 实证四处弹窗均具本地化非空名称——`会话统计`、`创建持续目标`、`输入框设置`、嵌套 `模型`（0 `pageerror`）。
