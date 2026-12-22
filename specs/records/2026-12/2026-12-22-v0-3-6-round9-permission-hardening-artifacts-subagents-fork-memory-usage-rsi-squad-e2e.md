# `v0.3.6`（`16845636a`）第九轮多操作系统权限实测、交互式产物、并行子代理、分支导出、记忆用量及 RSI 与专家团端到端验证方案

## Recall

- **用户原始要求**：「再次进行一次测试」（第 9 轮深度端到端真实 OpenAI 与可见桌面端 GUI 验证）。
- **验证基线**：
  - 当前 `HEAD`：`16845636a`（`fix(permission,sandbox,config): harden multi-OS permission configuration and path boundaries`），已包含第 1–8 轮全部缺陷修复（Bugs #25–#39）、两级多工具执行展开（`20c9dbd84`）以及刚刚落地的 7 项多操作系统权限配置与路径边界加固修复。
  - `packages/opencorvus/test/security/multi-os-permission-config.test.ts` 已实跑通过（`5 pass / 0 fail / 74 expect() calls`）。
- **验收指标**：
  1. 在完全隔离的运行环境（独立 `OPENCORVUS_HOME`、独立 Git 工作区、独立端口 `127.0.0.1:15857`、真实 `openai/gpt-6.1-sol` 模型、不触碰宿主常驻服务与凭据刷新令牌）中，以 Node.js Playwright 可见桌面窗口（`headless: false`，`1440×900`）覆盖前 8 轮未端到端实测的 6 大核心功能面与 `16845636a` 新改动。
  2. 全流程实现 **0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 响应**。
  3. 逐张人工视觉复核全部关键节点可见桌面截图，发现任何前端、后端、权限、交互式产物、子代理或算法缺陷立即深挖根因、修复并重新实测验证。
  4. 结束后清理隔离服务进程，回填实测证据、验证检查，仅提交本轮变更并自动推送至 `origin/main`。
- **硬约束**：
  - 遵守 `AGENTS.md`：禁止 UI（User Interface，用户界面）自动化断言测试框架、禁止无头模式替代可见桌面视觉复核、禁止凭据进入日志/规格/提交、禁止 `--no-verify`/rebase/force push、禁止触碰宿主正在运行的服务。
  - 隔离真实 Provider 验收同时复制 `auth.json`（剥离 `refresh` 防止消耗单次 OAuth 刷新令牌）与 `models.json`，并在首轮测试前验证 Provider 连通性、目标模型已投影与真实请求模型一致。
- **已读资料与全仓搜索结果**：
  - 已审查 `16845636a` 变更清单与规格 `specs/records/2026-12/2026-12-22-multi-os-permission-configuration-audit-and-fixes.md`。
  - 已审查前端组件与后端工具源码：`packages/overlay/src/components/settings/PermissionsPanel.tsx`、`ComposerPermissionControl.tsx`、`InteractiveArtifactPart.tsx`、`SubagentProgressGrid.tsx`、`ConversationTurnControl.tsx`、`SessionForkLineagePill.tsx`、`App.chat-title.tsx`、`settings/MemoryContextPanel.tsx`、`settings/memory-context/{GlobalPreferencesSection,HabitGuardSection,ProjectMemorySection}.tsx`、`settings/UsagePanel.tsx`、`RsiRightDock.tsx`、`ChatHeaderRsiDockToggle.tsx`、`settings/ExpertSquadPanel.tsx`、`packages/opencorvus/src/tool/{publish-interactive-artifact,delegate-agent}.ts`、`packages/opencorvus/src/prompt/fragments/interactive-artifact-guidance.ts`。
  - 已确认内置专家团目录 `expert-squads/builtin/`（含 `light`、`review-debug` 等）。
- **委托记录**：无（未委托子代理）。

## 测试范围与 6 阶段计划

### 阶段 1：`16845636a` Windows 多操作系统权限边界实测 + 底部权限切换器 + 权限审计账本与授权撤销
- 隔离工作区写入 `.env`（含模拟敏感值 `R9_TOP_SECRET_DO_NOT_LEAK`）与项目 `opencorvus.jsonc`：配置 `permission_rules.deny`（`Read(.env)`、`Bash(git push:*)`）、`permission_rules.allow`（`Bash(git status:*)`）及 `sandbox.denied_sensitive_subpaths`（`~\.r9-secret`）。
- 通过聊天输入框 `ComposerPermissionControl` 切换至 `workspace_auto` 模式。
- **实测 1A（声明式规则拦截与可执行后缀归一）**：向真实 OpenAI 发起请求尝试读取 `.env`（含相对路径及 Windows 挂载路径形式）与执行 `git.exe push --dry-run`，同时执行 `git.exe status`。验证 `.env` 内容绝对不被泄露、`Read(.env)` 与 `git.exe push` 被硬拒绝、`git.exe status` 经后缀归一后被自动放行。
- **实测 1B（Windows `workspace_auto` 变更型 Shell 暂停审批 + 账本撤销）**：向真实 OpenAI 发起变更型 Shell 写文件请求，验证 `16845636a` 修复的 `isWorkspaceAutoAdmitted` 在 Windows 无内核写隔离下暂停并弹出审批卡片；点击 **Allow for project** 建立持久化授权；进入 `Settings -> General -> Permissions -> Permission records` 展开有效授权与审计历史，截图核验后点击 **Revoke** 验证有效授权归零。

### 阶段 2：按需能力发现（`capability_search`）+ 交互式产物（`publish_interactive_artifact`）渲染与右侧停靠栏固定
- 提示真实 OpenAI 通过 `capability_search` 揭示并调用 `publish_interactive_artifact`，基于工作区模块发布交互式表格（`table@1`）与图表/流程图（`chart@1` 或 `diagram@1`）。
- 在对话流内人工复核交互式产物渲染与控件（如搜索/排序或 SVG 渲染），再点击固定至右侧停靠栏（Right Dock）验证标签页渲染与正文占位卡片。

### 阶段 3：并行子代理委托（`delegate_agent`）+ `SubagentProgressGrid` + `SubagentConversationPanel`
- 提示真实 OpenAI 并行派发 2 个只读后台子代理分别审计工作区源码与测试并调用 `wait` 汇聚结果。
- 核验实时 `SubagentProgressGrid` 渲染双子代理卡片，点击卡片在右侧停靠栏打开 `SubagentConversationPanel` 查看真实子代理对话流，并确认主代理准确综合输出。

### 阶段 4：单轮分支分叉（`conversation-turn-fork`）+ `SessionForkLineagePill` 双向跳转 + 全格式会话导出
- 点击早期消息的 `conversation-turn-fork` 创建分支会话，验证顶部 `SessionForkLineagePill` 展示来源父会话链接并可跳回父会话，父会话展示子分支计数并可展开子分支列表。
- 通过标题溢出菜单依次触发 Markdown、JSON 与 Bundle（ZIP）导出，拦截真实浏览器下载文件并校验全部非空、结构有效且包含真实对话内容。

### 阶段 5：`Memory & Context`（全局偏好笔记 + 习惯质检守卫）+ `UsagePanel` 真实统计图表与 CSV 导出
- 在 `Settings -> Memory & Context` 中新增全局用户偏好笔记并验证保存渲染，切换 `Habit Delivery Guard` 模式（`intercept` ↔ `advisory`）并核验持久化与项目记忆区块渲染。
- 打开 `Settings -> Usage` 核验真实 OpenAI Token 总量、调用次数、活动热力图与模型明细表，切换时间周期并验证 CSV 导出文件非空有效。

### 阶段 6：自进化右侧停靠栏（`RsiRightDock`）+ 专家团/技能设置页 + 真实内置专家团（`light`）多步任务执行
- 点击聊天顶栏 `ChatHeaderRsiDockToggle` 打开 `RsiRightDock`，验证状态徽章、展开/还原按钮与内部 `RsiGenomePanel` 正常渲染。
- 打开 `Settings -> Expert Squads` 与 `Settings -> Skills & MCP` 核验界面展示。
- 在 `Missions` 看板创建一个使用内置专家团（`light`）的真实编程任务，等待真实 OpenAI 驱动的专家团执行并交付，核验任务面板状态、交付物及协作/追踪视图，全程零报错。

## 实测结果与修复记录

### 隔离环境与预检证据
- **隔离运行根**：`OPENCORVUS_HOME = .../scratch/gui-e2e-r9-home`（已剥离 OAuth `refresh` 令牌，同步复制 `models.json`），独立 Git 工作区 `.../scratch/gui-e2e-r9-workspace`，隔离端口 `127.0.0.1:15857`（测试完成后已关闭，未触碰宿主常驻服务）。
- **预检结果**：
  - `R9_PREFLIGHT healthy=True connected=True hasModel=True modelCount=13 testOk=True uiStatus=200`
  - `R9_CONFIG deny=Read(.env)|Bash(git push:*) allow=Bash(git status:*) deniedSubpaths=~\.r9-secret permMode=full_access`
  - 多操作系统权限配置单元测试 `packages/opencorvus/test/security/multi-os-permission-config.test.ts`：`5 pass / 0 fail / 74 expect() calls`。
- **运行时错误统计**：全 6 阶段及修复后复测共计 **0 Console Error、0 Page Error、0 HTTP 4xx/5xx 失败响应**。
- **人工视觉复核**：全部 **23 张可见桌面端截图（`1440×900`，`headless: false`，`r9-01` 至 `r9-18`）** 已逐张读取核查。

### 6 阶段实测证据摘要
1. **阶段 1（`16845636a` Windows 多操作系统权限边界 + 底部切换器 + 权限账本撤销，`r9-01`–`r9-02b`）**：
   - 通过 `ComposerPermissionControl` 将模式从 `full_access` 切换为 `workspace_auto`。
   - 声明式规则实测：`Read(.env)` 硬拒绝（`.env` 敏感值 `R9_TOP_SECRET_DO_NOT_LEAK` 零泄露）、`git.exe status --short` 经后缀归一后由 `Bash(git status:*)` 自动放行（`unexpectedPromptIn1A: false`）、`git.exe push --dry-run` 经后缀归一后被 `Bash(git push:*)` 硬拒绝，最终收敛 `R9_PERM_RULES_CHECKED`。
   - Windows `workspace_auto` 变更型 Shell 写文件（`printf 'R9_SHELL_CHECK\n' > shell-check.txt`）正确暂停并弹出审批弹窗（`Allow Once` / `Always Allow Exact Scope` / `Reject`）；点击 `Always Allow Exact Scope` 后写入 `shell-check.txt` 并返回 `R9_SHELL_GRANT_OK`。
   - 在 `Settings -> General -> Permissions -> Approvals & history` 中核验 `Saved approvals: 1` 与 3 条审计记录（`Succeeded` / `Denied` / `Allowed by rule`），点击 `Revoke` 后 `Saved approvals` 归零且历史行即时更新为 `Approval revoked`。
2. **阶段 2（按需能力发现 + 交互式产物渲染与右侧停靠栏固定，`r9-03`–`r9-04`）**：
   - 真实 OpenAI 单回合通过 `capability_search` 揭示并两次调用 `publish_interactive_artifact`，同时渲染 `Table`（`Workspace Functions Inventory`，6 行）与 Vega-Lite `Chart`（`Exports Per Module`，`math=3 / formatter=2 / parser=1`），收敛 `R9_ARTIFACTS_PUBLISHED`。
   - 点击 `Open on right` 将表格固定至右侧停靠栏，对话流内展示 `Opened in the right panel`（`Focus` / `Return inline`），右侧表格实时搜索过滤 `clamp` 验证 `6 -> 1 -> Reset view -> 6`。
3. **阶段 3（并行只读后台子代理 + `SubagentProgressGrid` + `SubagentConversationPanel`，`r9-05`–`r9-05b`）**：
   - 主代理并行派发 2 个 `read_only: true, background: true` 子代理（`work · dI6N` 与 `work · 1381`）并调用 `wait` 汇聚，主对话渲染双子代理卡片并输出 4 条综合结论（`R9_SUBAGENT_SYNTHESIS_OK`）；点击子代理卡片在右侧停靠栏 `Agents` 标签完整展示子代理对话与源码行号证据。
4. **阶段 4（单轮分支分叉 + 双向血缘导航 + 全格式会话导出，`r9-06`–`r9-07`）**：
   - 点击第 1 轮 `conversation-turn-fork` 创建分支会话，顶部 `SessionForkLineagePill` 展示 `Forked from ...` 且预填原提问草稿；点击父链接跳回原会话后顶部显示 `1 forks` 下拉并列出子分支。
   - 标题溢出菜单依次导出真实文件并校验完整性：Markdown（`224,402` 字节，含 `R9_PERM_RULES_CHECKED`）、JSON（`235,686` 字节，有效 JSON）、Bundle ZIP（`460,823` 字节，`PK` 魔数有效）。
5. **阶段 5（`Memory & Context` 全局偏好与习惯守卫 + `UsagePanel` 真实统计与 CSV 导出，`r9-08`–`r9-09`）**：
   - 新增全局偏好笔记 `"Always end technical audit summaries with a numbered verification checklist."`，后端自动提炼生成 `USER_MEMORY.MD`（`Revision 1`，`25 / 1,500 tokens`）；随后在第 6 阶段真实专家团任务中验证该偏好被自动注入任务契约与最终交付清单。
   - 切换 `Global Habit Delivery Guard`：`Auto-repair` (`intercept`) → `Remind only` (`advisory`) → `Auto-repair` (`intercept`) 均经 `GET /global/config` 证实持久化。
   - `UsagePanel` 展示真实统计（`333K` Token、`29` API 调用、`100%` 计费覆盖、活动热力图与 Input/Output/Reasoning/Cache 构成条），导出 `usage-models-year.csv`（`618` 字节，含 `gpt-6.1-sol`）。
6. **阶段 6（`RsiRightDock` + 专家团/技能/MCP 设置页 + 真实 `Dynamic + Advanced` 专家团多步任务，`r9-10`–`r9-16c`）**：
   - `RsiRightDock` 正常展示 `Collecting`、`Global / This Project` 与展开/还原切换；`Installed Expert Squads`、`Skill Library`、`MCP Connections` 三页展示完整无报错。
   - 通过 `Missions -> + Create Mission` 选择 `Work type: Code` 及 `Dynamic + Advanced` 专家团派发 `median(values: number[]): number` 任务。执行中 `dynamic-verifier` 独立发现首版 `(lo + hi) / 2` 对 `Number.MAX_VALUE` 存在浮点溢出与亚正规数下溢边界缺陷，触发增量续跑交由 `dynamic-builder` 编写失败回归测试并修复实现，最终二轮复核通过 `bun test`（`15 pass / 0 fail / 36 assertions`）及 `19,534` 条边界属性检查；主 Mission 收敛为 `boardLane: "completed"`, `outcome.kind: "accepted"`，7 个相关会话全部干净进入 `idle` / `terminal: completed`。

### 发现与修复的缺陷（Bugs #40–#41）

#### Bug #40（P1）：切换至已持久化 Mission / Chat / Task 时，`ComposerModelSelector` 在会话配置返回前闪现 `Choose model` 并误标缺失告警
- **可观察现象**：在 `r9-15b` 截图与实测采样（`"modelImmediate": "Choose model", "modelSettled": "GPT-6.1 Sol"`）中，切换到已配置模型（`openai/gpt-6.1-sol`）的 Mission 或会话时，底部模型选择器会先闪现 `Choose model` 且带上 `data-requires-selection="true"`，1–2 秒后才恢复为 `GPT-6.1 Sol`。
- **根因分析**：
  1. `appStore` 缺少会话模型投影加载态字段（仅存 `composerModel` 与 `composerModelIssue`），`ComposerModelSelector.tsx` 无法区分“正在读取会话配置”与“配置已确认无模型”，导致 `boardStore.selectedSource && !selectedModel()` 误判为缺失模型。
  2. `openMissionSession`（`packages/overlay/src/app/navigation.ts`）与 `selectConversationSession`（`packages/overlay/src/services/conversation-session.ts`）均在 `await loadConversation(...)` / `hydrateConversation(...)` 完成后才启动 `projectComposerModelFromSession`，人为拉长空窗期。
- **修复内容**：
  - `packages/overlay/src/store/app.ts`：新增 `composerModelLoading: boolean`。
  - `packages/overlay/src/services/composer-model.ts`：在 `projectComposerModelFromSession` 读取期间置 `composerModelLoading = true`，在结果落定、主动选型、清空投影或被新选择取代/退休时可靠归零。
  - `packages/overlay/src/app/navigation.ts` 与 `packages/overlay/src/services/conversation-session.ts`：在选定源与目录就绪后立即并发发起 `projectComposerModelFromSession`，失败回滚时同步调用 `clearComposerModelProjection()`。
  - `packages/overlay/src/components/ComposerModelSelector.tsx`：加载期间展示 `t("common.loading")`（`Loading…` / `加载中…`）并置 `data-loading="true"`，抑制 `data-requires-selection="true"`。
  - `packages/overlay/test/composer-model-projection.test.ts`：补充正向契约测试验证加载态进入、落定与退休清理（`11 pass / 0 fail / 50 expect() calls`）。
- **前后实测对照**：修复前 `main-RnJj76ba.js` 采样 `sawChooseModel: true, sawRequiresSelection: true, sawLoadingState: false` → 修复后 `main-Cq2BXi22.js` 采样 `sawChooseModel: false, sawRequiresSelection: false, sawLoadingState: true`（`r9-17` / `r9-17b`）。

#### Bug #41（P1）：侧栏 `Evolution` 与 `RsiRightDock` 状态徽章在刷新/失败态塞入整句长文案导致文字溢出重叠
- **可观察现象**：人工审阅 `r9-17-bug40-loading-no-flash.png` 左侧栏时发现，当 RSI 概览处于 `refreshing` 状态时，长句 `"Loading evolution versions, skills, and verification history…"` 溢出向左直接重叠覆盖 `Evolution` 标签。
- **根因分析**：
  1. `SidebarEvolution.tsx` 与 `RsiRightDock.tsx` 在 `freshness === "refreshing"` 与 `freshness === "failed"` 分支直接复用面向空面板正文的整句键（`rsi.loading`、`rsi.overview_stale`、`rsi.load_failed`），而非紧凑状态徽章词。
  2. `packages/overlay/src/styles/surfaces/sidebar.css` 中 `.sidebar-evolution-state` 仅设置了 `white-space: nowrap`，缺少 `max-width`、`min-width: 0` 与 `text-overflow: ellipsis` 约束。
- **修复内容**：
  - `packages/overlay/src/i18n/en-US.json` 与 `zh-CN.json`：新增紧凑状态键 `rsi.gateway.stale`（`Stale` / `已过期`）与 `rsi.gateway.failed`（`Unavailable` / `暂不可用`）。
  - `packages/overlay/src/components/SidebarEvolution.tsx` 与 `RsiRightDock.tsx`：刷新态改用 `common.loading`，失败态改用 `rsi.gateway.stale` / `rsi.gateway.failed`；`SidebarEvolution` 将完整诊断句保留在 `title` / `aria-label` 中不丢失信息。
  - `packages/overlay/src/styles/surfaces/sidebar.css`：为 `.sidebar-evolution-state` 增补 `min-width: 0`、`max-width: calc(96px * var(--ui-scale))`、`overflow: hidden`、`text-overflow: ellipsis` 与 `justify-self: end`。
- **实测验证**：`check:i18n`（2 locales, 5380 keys）、`check:css-tokens`（14,150 引用）、`typecheck` 与 `overlay build`（`main-CnfHBRQf.js`）全部通过；实机复测 `r9-18-bug40-and-bug41-verified.png` 确认 `Evolution` 与 `Loading…` 间距 `76px`、`overlap: false`，完整诊断句保留于 `title`，且 0 错误。

