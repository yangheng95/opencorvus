# OpenCorvus Harness 第九轮 Astra 实机深度审计（Slices AC–AF，端口 17931–17944，29 项独立确证缺陷 / 24 项零冲突根治）与源码优化方案

> **日期**：2026-12-27  
> **状态**：实施中（已完成 4 路独立只读 Astra 实机深度审计、16 张核心视觉截图人工复核与源码根因裁决；按 3 个零冲突波次 Waves 118–120 分批实施与复验）  
> **审计引擎**：主协调器架构裁决、源码核验与人工逐图视觉复核 + 4 路独立只读 **Astra**（OpenAI Codex CLI `0.177.0`，模型 `gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`）隔离实机深测  
> **隔离端口**：审计端口 `17931`–`17934`（OpenCorvus 服务）与 `17941`–`17944`（本地确定性流式模拟服务商），全部端口已核验零监听残留（`LISTENING = 0`）；修复后可见有头 Chromium 视觉复验端口：`17935`（服务）与 `17945`（流式模拟服务商）

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 硬约束（`AGENTS.md`）
1. **先证据与落盘方案，再改源码**：所有缺陷均经 4 路隔离实机审计（零仓内写入）与源码 `file:line` 核验确证；对冷重启权限恢复（`AC-01`）、死亡待机持有者（`AC-02`/`AD-03`）、脏工作树删除（`AD-01`）、定时任务删除收敛（`AD-04`）、Matrix 游标隔离（`AD-05`）及前端停止目标与并发交互（`AE-01`/`AE-03`/`AE-05`）按全仓共享机制完成横向审计。
2. **单一事实来源**：严禁 fallback（后备路径）、旧协议兼容层、双读写、影子状态、显式 `any` 或 TypeScript 类型抑制；不改写数据库 OCV2 v1–v30 历史迁移；零编辑并行脏 `packages/overlay/src/i18n/{en-US,zh-CN}.json`（全部 Overlay 文案复用既有本地化键）。
3. **测试与 GUI（Graphical User Interface，图形用户界面）验收铁律**：
   - 非 UI（User Interface，用户界面）改动仅提供聚焦正向契约测试，禁止负向断言测试；
   - 严禁新增、修改或运行任何 UI 自动化测试（DOM（Document Object Model，文档对象模型）/组件渲染测试、快照、Playwright 断言、像素基线）；
   - UI 改动必须通过 Node.js 启动可见有头 Chromium（`headless: false`）在隔离端口 `17935` 实机交互截图，并由主协调器通过 `read_file` 人工逐张复核。
4. **共享工作区并发隔离**：严格遵守精确文件写围栏，保留所有并行任务的暂存、未暂存与未跟踪改动；精确路径分波次 `git commit --only` 提交（必要时同步精确 `HEAD` OpenAPI/软件开发工具包（SDK，Software Development Kit）类型），严禁 `git reset`、`git clean`、`git rebase`、`--force` 或 `--no-verify`；提交后合流 `origin/main` 并通过完整 `.husky/pre-push` 推送。

### 3. 四路隔离 Astra 实机审计总览

| 切片 | 隔离端口 | 实机探针与规模 | 覆盖子系统 | 确证缺陷 | 并行脏文件隔离延后 | 本轮零冲突根治 |
| --- | --- | --- | --- | ---: | --- | --- |
| **Slice AC** | `17931` / `17941` | 816 次超文本传输协议（HTTP，Hypertext Transfer Protocol）探针、642 次流式请求、74 次工具调用、95 次嵌入式关系型数据库（SQLite）只读查询、7 次冷重启（0 残留） | 多轮真实工具调度、权限/沙箱与冷重启审批恢复、死亡会话持有者、队列/Steer/持续目标/快照回退、Artifact Space、技能管理与服务商删除 | **5**（1 P1 / 3 P2 / 1 P3） | `AC-03`（`provider/removal.ts` 脏）、`AC-04`/`AC-05`（`skill/manager.ts` & `publication-recovery.ts` 脏） | **`AC-01`（P1）, `AC-02`（P2）**（2 项） |
| **Slice AD** | `17932` / `17942` | 467 次 HTTP 探针、40 次命令行界面（CLI，Command-Line Interface）调用、20 次 SDK 操作、222 次流式请求、174 条 SQLite 查询、真实模型上下文协议（MCP，Model Context Protocol）/伪终端（PTY，Pseudo-Terminal）/语言服务器协议（LSP，Language Server Protocol）/代理客户端协议（ACP，Agent Client Protocol）/通道适配器、4 次冷重启（全部 5 端口 0 残留） | 工作区与项目删除工作树安全边界、事件订阅事务隔离、定时任务删除目标收敛、Matrix 同步游标多账号隔离、CLI 导入与多子系统一致性 | **5**（2 P1 / 3 P2；其中 `AD-03` 与 `AC-02` 独立复证同一根因） | `AD-02`（`scheduler/event-definitions.ts` 脏） | **`AD-01`（P1）, `AD-03`（同 `AC-02`）, `AD-04`（P2）, `AD-05`（P2）**（3 项独立 + 1 项合流） |
| **Slice AE** | `17933` / `17943` | Node.js 可见有头 Chromium，**253 张 PNG 截图** + 同名 DOM 测量（`zh-CN` 浅色 `1440×900` + `en-US` 深色 `1280×720` + 90%/110% 缩放）、161 次流式请求（0 残留） | 主输入框/斜杠命令与引用芯片、停止按钮归属、QueueDock 队列与键盘重排、权限拒批断线恢复、提问草稿刷新持久、SideChat 斜杠命令与窄栏排版、HUD 活跃计数、项目搜索排除内部附件、工具失败过程披露 | **11**（4 P1 / 5 P2 / 2 P3） | `AE-02`（需扩展 `session/inbox*.ts`，三文件当前由并行会话修改） | **`AE-01`（P1）, `AE-03`（P1）, `AE-04`（P1）, `AE-05`–`AE-11`**（10 项：3 P1 / 5 P2 / 2 P3） |
| **Slice AF** | `17934` / `17944` | Node.js 可见有头 Chromium，**353 张 PNG 截图** + 19 个设置页签双语双主题矩阵 + 2 次冷重启 + 86 次流式请求（全部 5 端口 0 残留） | Git 冲突暂存边界与历史提交差异、PTY 终端断线重连回卷保留、内置浏览器预览预设视口一致性、MCP 单条就地编辑（`AA-09`）、窄右侧栏 `Save all` 挤压、快捷偏好校验与无障碍名称、版本漂移错误文案 | **9**（1 P1 / 4 P2 / 4 P3） | 无 | **`AF-01`–`AF-09` 全部根治**（9 项：1 P1 / 4 P2 / 4 P3） |
| **合计（去重）** | `17931–17944` | 1,283+ HTTP / 1,111 流式 / 269 SQLite / 13 次冷重启 / 606 屏可见截图 | 全栈 Harness + Overlay + 通道运行时实机体检 | **29 项独立缺陷（8 P1 / 14 P2 / 7 P3）** | **5 项**因共享工作区并行脏文件严格隔离暂缓 | **本轮零冲突根治 24 项（6 P1 / 11 P2 / 7 P3）** |

> 主协调器已通过 `read_file` 人工复核 16 张核心缺陷截图（Slice AF 8 张：`en-merge-{before,staged}`, `zh-pty-{recovered,missing}`, `en-web-1280`, `en-two-dirty`, `en-note-detail`, `zh-tab2`；Slice AE 8 张：`work-still-streaming`, `cleared-unsettled`, `reject-after`, `quote-lost`, `side-zh-answered`, `search-duplicates`, `zh-question-lost`, `dock-narrow`）。

### 4. 共性横向根因审计结论

1. **冷重启待审批写操作因启动目录而异（`AC-01` P1）**：
   - `session/interrupted-assistant-recovery.ts:156-282` 对启动项目（`OPENCORVUS_PROJECT_DIR`）内的未完成独立助手消息无条件将 `pending`/`running` 工具置为 `process-execution-interrupted` 并调用 `Session.completeInterruptedAssistant`，随即触发 `permission/authority-continuations.ts:109-139` 将未决权限请求退役为 `stale`；而非启动项目则保留未决权限并允许重启后正常批复执行。
   - **单一事实来源修复**：对独立对话（`!taskID`，保持 Mission/Task 既有 `permission-message-process-recovery.test.ts` 契约不变），在中断终结循环前查询规范权限账本中该 `(sessionID, messageID, callID, tool)` 是否存在未决且未启动的 `requested` 记录；存在时保留该工具片段及未完成助手消息，确保无论项目是否为启动目录，未决权限在冷重启后具有一致生存策略。
2. **受管工作树删除绕过统一脏检查（`AD-01` P1）**：
   - `worktree/removal.ts:469` 仅在 `input.occurrenceID && !projectDelete` 时调用 `inspectDirtyWorktree`，导致 `Workspace.remove`（未传 `occurrenceID`）与 `Project.delete`（设置 `projectDelete` 权威）直接跳过脏工作树保护并静默删除未提交改动，与 `DELETE /experimental/worktree` 的 `409 WorktreeDirtyError` 形成危险分裂。
   - **单一事实来源修复**：由物理删除原语 `worktree/removal.ts` 统一拥有脏工作树校验（从冻结计划 `immutableRemoval.occurrenceID` 派生 occurrence），并贯通 `Workspace.remove`（支持可选 `forceDirtyDigest`）与 `Project.delete`（在首个破坏性操作前预检所有受管子工作树并在写入租约下复核，存在未授权脏改动时统一抛出 `WorktreeDirtyError` 返回 409，同时允许调用方传入精确 `forceDirtyWorktrees` 摘要显式确认丢弃）。
3. **死亡待机持有者长期阻断消息/片段变更与 CLI 导入（`AC-02` / `AD-03` P2）**：
   - `session/message-mutations.ts:51-63` 的 `assertPromptIdle` 仅认可本进程本地待机环路，未复用 `session/prompt/owner.ts` 的物理进程存活观察，导致服务冷重启后所有已结束待机行永久阻断消息删除、片段编辑与 `opencorvus import`。
   - **单一事实来源修复**：抽离共享 `reconcileDeadStandbyOwner(sessionID)`，在事务外执行物理进程身份观察，在立即事务内精确核验 `(generation, pid, active_input_message_id === null, inbox_closing === 0, inbox_wake_seq === 0, 无未完成助手消息)` 后释放确证死亡的空闲待机行；在 `assertExternalMutationAllowed`、`Session.import` 与消息路由写入口共用，绝不回收存活进程、活跃轮次或待唤醒队列。
4. **定时任务运行中被删目标耗尽五次重试（`AD-04` P2）**：
   - `scheduler/automation/recurring.ts:311-355` 对已预留的重试行未在派发前及失败捕获后复核会话目标的 `target_deleted` 终态，致使删除会话后反复抛出目录缺失并耗尽 5 次重试。修复后在派发前与异常捕获处统一解析目标终态并立即落盘 `disposition: "target_deleted"`。
5. **Matrix 同步游标按项目/服务器覆盖跨账号污染（`AD-05` P2）**：
   - `packages/channel-runtime/src/adapters/matrix.ts` 将不可变初始 `seed` 与可变 `since` 混用且单文件无用户隔离。修复后分离 `initialSince` 与实时 `since`，`stop()` 清空活跃状态，重启后基于已验证 `whoami` 的 `(project, homeserver, userId)` 派生独立游标文件（兼容旧单文件仅在嵌入 `userId` 匹配时一次性读取迁移）。
6. **Git 未合并冲突文件可被一键普通暂存（`AF-01` P1）**：
   - 后端 `project/vcs.ts:287-294` 允许普通 `stage` 直接 `git add` 处于未合并冲突状态（`conflicted: true`）的文件，前端 `FileChangesView.rows.tsx` 亦仅按补丁状态标注为 `Modified` 并暴露一键 `+`。前后端统一收敛：后端 `Vcs.stage` 默认拒绝未合并冲突文件（除非显式传入 `resolveConflicts: true`），前端以独立冲突徽标呈现、禁止普通一键暂存/全部暂存误吞冲突文件，并提供明确的“标记冲突已解决”二次确认操作。

---

## 分波次实施计划

### Wave 118 — 后端核心、调度、工作树/VCS、搜索、命令引用与通道运行时（9 项缺陷：3 P1 · 6 P2）
- **目标文件（全部干净）**：
  - `AC-01`（P1）：`packages/opencorvus/src/session/interrupted-assistant-recovery.ts`、`packages/opencorvus/src/permission/authority-continuations.ts`（如需只读导出未决判断）
  - `AD-01`（P1）：`packages/opencorvus/src/worktree/removal.ts`、`packages/opencorvus/src/workspace/workspace.ts`、`packages/opencorvus/src/project/worktree-deletion.ts`、`packages/opencorvus/src/project/delete.ts`、`packages/opencorvus/src/server/routes/{experimental,project}.ts`（以及同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*`、`packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`）
  - `AC-02` / `AD-03`（P2）：`packages/opencorvus/src/session/message-mutations.ts`、`packages/opencorvus/src/session/prompt/owner.ts`、`packages/opencorvus/src/session/index.ts`、`packages/opencorvus/src/session/message-part-operations.ts`、`packages/opencorvus/src/server/routes/session/messages.ts`
  - `AD-04`（P2）：`packages/opencorvus/src/scheduler/automation/recurring.ts`、`packages/opencorvus/src/scheduler/automation/targets.ts`
  - `AD-05`（P2）：`packages/channel-runtime/src/adapters/matrix.ts`、`packages/channel-runtime/src/bootstrap.ts`
  - `AE-07`（P2）：`packages/opencorvus/src/file/ripgrep.ts`、`packages/opencorvus/src/file/ignore.ts`
  - `AF-01` 后端（P1）：`packages/opencorvus/src/project/vcs.ts`、`packages/opencorvus/src/server/routes/vcs.ts`
  - `AE-04` 后端（P1）：`packages/opencorvus/src/session/command-exec.ts`
  - `AF-06` 后端共享常量（P3）：`packages/opencorvus/src/memory/global-user-memory-facts.ts`、`packages/opencorvus/src/server/routes/global-memory.ts`、`packages/transport-protocol/src/*`
- **新增正向契约测试**：
  - `packages/opencorvus/test/round9-wave118-astra-remediation.test.ts`
  - `packages/channel-runtime/test/round9-matrix-cursor-isolation.test.ts`

### Wave 119 — Overlay 对话流、交互卡、队列、侧聊与 HUD（9 项缺陷：3 P1 · 4 P2 · 2 P3；零修改 `i18n/*.json`，零 UI 自动化测试）
- `AE-01`（P1）：`services/chat.ts`、`store/messages.ts`、`app/selection-state.tsx`
- `AE-03`（P1）：`services/tree/interactions.ts`、`components/InteractionDialogHost.tsx`、`components/InteractionCard.tsx`、`services/interaction-reply.ts`（新增统一请求级拒批草稿状态 `store/permission-draft.ts`）
- `AE-04` 前端（P1）：`components/ChatComposer.submission.ts`、`app/OverlayRoot.tsx`、`services/chat.ts`
- `AE-05`（P2）：`components/hud-readings.tsx`、`components/FloatingStatusHud.model.ts`
- `AE-06`（P2，残余 `AA-02`）：`components/SideChatPanel.tsx`、`components/SideChatPanel.session.tsx`
- `AE-08`（P2）：`store/question-draft.ts`、`components/InteractionCard.tsx`
- `AE-09`（P2）：`components/QueueDock.tsx`、`components/QueueDock.state.tsx`
- `AE-10`（P3）：`styles/surfaces/side-chat.css`、`components/SideChatPanel.tsx`
- `AE-11`（P3）：`components/CardParts.tsx`
- **新增纯逻辑正向契约测试**：`packages/overlay/test/round9-wave119-ae-contracts.test.ts`

### Wave 120 — Overlay 工作台、Git 审阅、终端、预览、MCP 编辑、标签栏、偏好与版本漂移（8 项缺陷：1 P1 · 4 P2 · 3 P3；零修改 `i18n/*.json`，零 UI 自动化测试）
- `AF-01` 前端（P1）：`components/FileChangesView.rows.tsx`、`components/FileChangesView.tsx`、`services/meta.ts`、`components/GitWorkbench*`（按实际调用点对齐）
- `AF-02`（P2）：`components/terminal/{pane-session.ts,pane-state.ts,views.tsx}`
- `AF-03`（P2）：`components/BrowserPreviewPanel.{core.ts,stage.tsx}`、`styles/surfaces/inspector.05.02-devtools.css`
- `AF-04`（P2，Round 8 `AA-09`）：`components/settings/skill-market/{McpServers.tsx,mcp-controller.ts,mcp-add-draft.ts}`、`services/mcp.ts`
- `AF-05`（P2）：`components/right-dock/views.tsx`、`styles/surfaces/{workspace.04-dock-foundation.css,workspace.05-dock-tabs.css,workspace.08-split-controls.css}`
- `AF-06` / `AF-07`（P3）：`components/settings/memory-context/GlobalPreferencesSection.tsx`
- `AF-08`（P3）：`components/GitDrawers.tsx`（及对应 Git 审阅面板历史对比入口）
- `AF-09`（P3）：`components/ConfigPanels.tsx`
- **新增纯逻辑正向契约测试**：`packages/overlay/test/round9-wave120-af-contracts.test.ts`

---

## 并行脏文件严格隔离暂缓清单（5 项）

- `AC-03`（P2）：`packages/opencorvus/src/provider/removal.ts`（并行修改中）
- `AC-04`（P2）、`AC-05`（P3）：`packages/opencorvus/src/skill/{manager.ts,publication-recovery.ts}`（并行修改中）
- `AD-02`（P1）：`packages/opencorvus/src/scheduler/event-definitions.ts`（并行修改中）
- `AE-02`（P1）：`packages/opencorvus/src/session/inbox*.ts`（三文件并行修改中；待其落地后统一接入队列命令执行契约）

---

## 验收与交付计划

1. **正向契约测试与静态门禁**：执行全部新建与关联正向测试、`typecheck`、`check:i18n`、`check:css-tokens`、`packages/overlay build`、`packages/sdk/js build`、`docs:api`、`api:routes-check`、`check:module-topology`、`check:package-topology`、`check:dead-code`。
2. **真实可见有头 Chromium 视觉复验（隔离端口 `17935` / `17945`）**：使用 Node.js Playwright `headless: false` 逐项复验 Waves 119–120 全部 17 项 UI 修复（双语双主题 + 窄栏 + 断线重连），主协调器通过 `read_file` 逐张审查截图并确认端口 `17935`/`17945` 零监听残留。
3. **分波次提交与自动推送**：精确路径提交 Waves 118 / 119 / 120 + OpenAPI/SDK 同步 + 规格台账与索引，合并 `origin/main` 并完整通过 `.husky/pre-push` 推送。

---

## 实施与验收交付记录

### 1. 分波次提交台账

| 波次 | 提交 SHA | 文件数 | 覆盖缺陷与核心交付 |
| --- | --- | ---: | --- |
| **Wave 118（后端 / 通道 / 协议）** | `3ef4b3eaa`（含并轨落地 `2ce3904d3`） | 32（+ 3 路由/适配器并轨） | `AC-01`（P1 冷重启待审批对称保护）、`AD-01`（P1 工作区与项目删除脏工作树保护）、`AC-02`/`AD-03`（P2 死亡待机持有者自动回收）、`AD-04`（P2 定时任务删目标即时收敛）、`AD-05`（P2 Matrix 多账号游标隔离）、`AE-07`（P2 宿主搜索排除 `.opencorvus/.r/`）、`AF-01` 后端冲突暂存防护、`AE-04` 命令引用核验、`AF-06` 共享 4,000 字符上限常量（`packages/transport-protocol/src/global-memory.ts`） |
| **Wave 119（Overlay Slice AE）** | `bb04532e1`（含并轨落地 `a51c40af6`） | 23（+ 3 并轨） | `AE-01`（P1 Stop 锁定真实活跃轮次）、`AE-03`（P1 权限拒批说明断线保留与身份稳定）、`AE-04`（P1 斜杠命令保留引用芯片）、`AE-05`（P2 HUD 区分待投递与运行中）、`AE-06`（P2 SideChat 执行项目斜杠命令）、`AE-08`（P2 提问草稿刷新持久）、`AE-09`（P2 队列键盘重排保焦）、`AE-10`（P3 窄侧聊独立状态行）与 `AE-11`（P3 折叠过程披露工具失败） |
| **Wave 120（Overlay Slice AF）** | `0486e729e`（含并轨落地 `a51c40af6`） | 31（+ 4 并轨） | `AF-01`（P1 Git 冲突徽标、禁批量暂存与显式解决确认弹窗）、`AF-02`（P2 终端重连保留历史回卷）、`AF-03`（P2 内置浏览器预设视口精确送达）、`AF-04`/`AA-09`（P2 MCP 单条就地编辑）、`AF-05`（P2 332px 窄栏双脏标签完整可读与紧凑 `✓ (2)`）、`AF-06`/`AF-07`（P3 偏好 4,000 字内联提示与 58 字符精简删除无障碍名）、`AF-08`（P3 Git 历史提交行可点击选择与对比统计；逐行历史补丁待后端历史 diff 契约扩展）与 `AF-09`（P3 版本漂移准确重载提示） |

### 2. 正向契约测试与静态门禁结果（全部通过）

- **聚焦正向契约测试（42/42 PASS，0 FAIL，208 断言）**：
  - `packages/channel-runtime/test/round9-matrix-cursor-isolation.test.ts`：**3/3 PASS**（`AD-05`）
  - `packages/opencorvus/test/round9-wave118-astra-remediation.test.ts`：**10/10 PASS**（`AC-01`, `AC-02`/`AD-03`, `AD-01`, `AD-04`, `AE-04`, `AE-07`, `AF-01`, `AF-06`）
  - `packages/overlay/test/round9-wave119-ae-contracts.test.ts`：**11/11 PASS**（`AE-01`, `AE-03`–`AE-06`, `AE-08`–`AE-11`）
  - `packages/overlay/test/round9-wave120-af-contracts.test.ts`：**12/12 PASS**（`AF-01`–`AF-09`）
  - `packages/opencorvus/test/project/vcs-granular.test.ts`：**5/5 PASS**
  - `packages/opencorvus/test/session/permission-message-process-recovery.test.ts`：**1/1 PASS**
  - 另 Wave 118 关联回归测试 **179/179 PASS**。
- **静态、构建与拓扑门禁**：`packages/transport-protocol` / `packages/overlay` / `packages/opencorvus` `typecheck` 0 错误、`check:i18n` PASS（2 语言 / 5,913 键）、`check:css-tokens` PASS、`packages/overlay build`（Vite + `check-renderer-public-surface`）PASS、`check:package-topology` PASS（10 包 / 0 环）、`check:module-topology` PASS（2,056 模块 / 0/0/0 环）、`check:database-migrations` PASS（OCV2 v30）、`check:dead-code`（Knip）0 死代码。

### 3. 可见有头 Chromium（`headless: false`）逐图人工复验实证（隔离端口 `17935` / `17945`）

全程零未捕获页面异常（`pageErrors: []`），全部 Round 9 端口（`17931`–`17939`、`17941`–`17949`）复验结束后均确认 `0 LISTENING`。主协调器通过 `read_file` 人工逐张复核以下关键验收截图：
- `r9-verify/shots/r9-11-ae01-ae05-stop-and-hud-zh-light.png`：实证 `AE-11`（`Worked for 2s · 1 failed >`）、`AE-01`（忙碌态提交命令后点击 Stop 立即中止流）与 `AE-05`（HUD 零伪运行计数）；
- `r9-verify-p2/shots/p2-04-af05-narrow-dock-save-all-en-dark.png`：实证 `AF-05`（332px 窄栏双脏标签 `alpha.ts`/`beta.py` 完整可读无重叠，`Save all` 紧凑为 `✓ (2)`）；
- `r9-verify-p2/shots/p2-07-af06-preferences-4001-inline-zh-light.png`、`p2-08-af07-preferences-4000-label-zh-light.png`：实证 `AF-06`（`4,001 / 4,000` 与红色内联限制提示）与 `AF-07`（删除按钮 `aria-label` 58 字符）；
- `r9-verify-p2/shots/p2-11-af02-terminal-reconnect-scrollback-zh-light.png`：实证 `AF-02`（后端冷重启后点击 Reconnect 提示会话失效同时保留完整可复制 `R9-PRESERVE-SCROLLBACK` 终端输出）；
- `r9-verify-p3/shots/p3-04-ae07-search-excludes-attachments-en-dark.png`：实证 `AE-07`（项目搜索 `1 match in 1 file` 仅命中 `notes.md`，彻底排除 `.opencorvus/.r/` 副本）；
- `r9-verify-p4/shots/p4-01-af01-git-conflict-confirm-en-dark.png`：实证 `AF-01`（红标 `Conflict · 1`、`Stage visible (0)` 禁用、显式 `Stage — Conflict · Stage conflict.txt?` 二次确认弹窗）；
- `r9-verify-p4/shots/p4-03-af03-browser-preset-1280-en-dark.png`：实证 `AF-03`（窄栏选中 `1280` 预设后嵌入页面真实读到 `1280 x 800`）；
- `r9-verify-p4/shots/p4-04-ae06-sidechat-command-expanded-en-dark.png`：实证 `AE-06`（SideChat 展开执行 `/r9probe side-ok` → `R9_EXPANDED <side-ok>`）与 `AE-10`（窄侧聊底部状态独立成行无裁切）；
- `r9-verify-p4/shots/p4-05-af04-mcp-edit-in-place-en-dark.png`：实证 `AF-04`/`AA-09`（已保存 MCP 行展示单条就地 `Edit` 按钮）。
