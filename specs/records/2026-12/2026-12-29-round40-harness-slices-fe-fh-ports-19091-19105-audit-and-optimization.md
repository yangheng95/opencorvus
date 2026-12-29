# OpenCorvus Harness 第四十轮 Astra 实机深度审计与源码优化方案（Slices FE–FH，端口 19091–19105）

> 状态：已完成实施、静态门禁与实机有头复核（准备精确提交与远端推送）
> 创建日期：2026-12-29
> 工作目录：`D:\myhexin-local\opencorvus`（主工作目录，`main` 分支）
> 隔离端口分配：Server（后端服务）`19091–19095` / Strict Streaming Mock LLM（严格流式模拟大语言模型）`19101–19105`

---

## 1. Recall（任务回溯与约束核对）

### 1.1 用户原始要求
- 持续指挥 Astra 实机测试 OpenCorvus Harness（编排与运行时测试床）中的破碎感、矛盾感与历史债，并基于实机证据与源码根因分析直接优化源码。

### 1.2 硬约束与工作区边界
1. 严格遵守 `AGENTS.md`：禁止 `--no-verify`、`git reset`、`git clean`、变基、强推或新建分支/工作树；仅修改并提交本轮精确归属文件，完全保留并行会话/用户未暂存与已暂存变更。
2. 零国际化（i18n，Internationalization）词典冲突：本轮不修改 `packages/overlay/src/i18n/en-US.json` 与 `zh-CN.json`。
3. 零并发脏文件冲突：实时核查全部 31 个目标文件均为 `100% [CLEAN]`。
4. 所有 LLM（Large Language Model，大语言模型）交互 100% 严格流式（`nonStreamingCount = 0`）；UI（User Interface，用户界面）验收仅通过 Windows Node.js Playwright 有头可见 Chromium（`headless: false`）交互与人工审图完成，不新增或运行任何 UI 自动化测试。
5. 后端修改必须通过 `bun run check:module-topology -- --working-tree`（零静态循环）及聚焦正向契约测试；前端修改必须通过 `tsc --noEmit`、`check:i18n`、`build`（含 `check:renderer-surface`）与 `check:css-tokens`。

### 1.3 四路隔离 Astra 只读实机审计证据摘要
四路并行审计全部以退出码 `0` 完成，严格流式零降级（`nonStreamingCount = 0`），无安全拦截，共收敛 **20 项实机确认的 `[CLEAN]` 根因缺陷**：
- **Slice `FE`**（`19091`/`19101` — Channel / Gateway / Permission / Question / Session Cascade）：359 次 HTTP、210 次 SQLite、`77/77` 严格流式，产出 `FE-01`..`FE-05`（2 P1 + 3 P2）。
- **Slice `FF`**（`19092`/`19102` — Automations / Continuous Goals / Mission / Worktree / LSP / Ripgrep CLI）：262 次 HTTP、21 次 CLI、79 次 SQLite、`22/22` 严格流式，产出 `FF-01`..`FF-05`（2 P1 + 3 P2）。
- **Slice `FG`**（`19093`/`19103` — Missions Board / One List / Artifact Space / Archive / Command Palette / Quick Open UI）：92 张实机 PNG、`pageErrors = 0`、`64/64` 严格流式，产出 `FG-01`..`FG-05`（2 High + 3 Medium）。
- **Slice `FH`**（`19094`/`19104` — Editors / Terminal / Git Review / Shared Resource Settings UI）：122 张实机 PNG、`pageErrors = 0`、`7/7` 严格流式，产出 `FH-01`..`FH-05`（2 High + 3 Medium）。

---

## 2. 根因分析与单源修复设计

### 2.1 Wave 202 — 后端与协议（10 项 `[CLEAN]` 根因修复）

| 编号 | 严重度 | 根因定位与单源修复方案 | 目标文件 |
| --- | --- | --- | --- |
| `FE-01` | P1 | `orchestrator-control.ts` 调用 `resolveIdempotencyKey` 后丢弃规范化结果，将含尾随空白的原始 `request_id` 传入 `operatorSteer`，导致同一幂等键提交两笔独立 steer 请求。改为透传规范化后的单一 `request_id`。 | `packages/opencorvus/src/server/routes/orchestrator-control.ts` |
| `FE-02` | P1 | `packages/channel-config/src/address.ts` 允许 Telegram 数字 ID 带前导零或首尾空白（如 `"0123"`、`" 123 "`），导致同一目标在 `channel_delivery` 按原始字符串去重时获得两笔并发发送认领。在共享 Telegram 地址解析器中强制规范十进制拼写（拒绝前后空白与非 `"0"` 的前导零）。 | `packages/channel-config/src/address.ts` |
| `FE-03` | P2 | Gateway `create_task` 动作校验仅检查字段存在，未复用任务通道绑定校验，非法 Telegram `thread` 透传到执行期抛 `ZodError` 变成 `500`。在 `panel/capability-schema.ts` 复用 `validateChannelDestination` 将非法目标字段前置映射为 `400`。 | `packages/opencorvus/src/panel/capability-schema.ts` |
| `FE-04` | P2 | 权限审批落盘并物理删除会话后，重放相同 `allow_once` 会在返回已决胜出结果前先解析实时会话配置，触发 `404 Session not found`。在 `authority-execution.ts` 完成归属与选项校验后，对已终态记录直接基于账本事实投影返回，仅未决请求才求值实时配置。 | `packages/opencorvus/src/permission/authority-execution.ts` |
| `FE-05` | P2 | 源会话被墓碑删除后，派生自存活 Side Chat 的普通 fork 仅读取直接元数据而丢失继承的 `work`/`code` 体验，导致 Work Ledger 计数显示 `forkCount=1` 却无法打开或检索该 fork。在 `fork-session.ts` 中沿谱系回溯解析继承体验并持久化到新 fork。 | `packages/opencorvus/src/session/fork-session.ts` |
| `FF-01` | P1 | Mission 中止后归档、恢复再唤醒，重放旧归档 `Idempotency-Key` 未绑定原始关闭轮次，导致误关新开的 Mission 执行。在 `server/routes/mission.ts`、`mission/retention.ts` 与 `mission/execution-closure.ts` 传递并持久化归档幂等键到关闭/保留记录，重放时优先命中原记录而非关闭新轮次。 | `packages/opencorvus/src/server/routes/mission.ts`、`packages/opencorvus/src/mission/retention.ts`、`packages/opencorvus/src/mission/execution-closure.ts`、`packages/opencorvus/src/mission/execution-closure-facts.ts` |
| `FF-02` | P1 | 多项目 worktree 定时任务中某个项目临时缺失 `.git` 时，纯暂停操作（`status: "paused"`）仍触发 Git 就绪校验返回 `412 WorktreeNotGitError`，导致兄弟项目继续定时触发。在 `scheduler/automation/commands.ts` 对目标与执行模式未变的纯暂停跳过 Git 就绪校验。 | `packages/opencorvus/src/scheduler/automation/commands.ts` |
| `FF-03` | P2 | `POST /experimental/worktree` 的 `CreateInput` 仅检查字段存在，传入空字符串 `taskID: ""` 创建独立 worktree，传入非法 `"foo"` 抛 `500`。改为使用 `Identifier.canonicalSchema("task")` / `Identifier.canonicalSchema("session")` 校验，非法值统一返回 `400`。 | `packages/opencorvus/src/worktree/contracts.ts` |
| `FF-04` | P2 | 外部直接创建新 `.ts` 文件时，TypeScript LSP 服务仅刷新已声明文件与当前请求文件，导致 `TS2307` 缺失模块诊断持续残留。在 `lsp/typescript-service.ts` 准备阶段刷新项目根文件集合，成员变化时失效模块解析缓存。 | `packages/opencorvus/src/lsp/typescript-service.ts` |
| `FF-05` | P2 | `file/ripgrep.ts` 的 `files()` 将原始 Windows 反斜杠排除 glob（如 `!sub\*.txt`）与非法 glob（如 `sub/[`）直接送入 ripgrep，导致排除失效或静默空结果。复用 `search()` 相同的共享 glob 校验与路径归一化逻辑。 | `packages/opencorvus/src/file/ripgrep.ts` |

### 2.2 Wave 203 — 桌面界面（10 项 `[CLEAN]` 根因修复，零 `i18n/*.json` 修改）

| 编号 | 严重度 | 根因定位与单源修复方案 | 目标文件 |
| --- | --- | --- | --- |
| `FG-01` | High | 矮屏（`<= 820px`）下 `#workLedgerProjectsScroll` 的 `overflow-x: hidden` 迫使 `overflow-y: visible` 计算为 `auto` 并叠加 `overscroll-behavior-y: contain`，吞掉滚轮事件。改为 `overflow-x: clip; overflow-y: visible; overscroll-behavior-y: auto;`。 | `packages/overlay/src/styles/surfaces/work-ledger.css` |
| `FG-02` | High | Archive 面板按 Escape 时调用 `searchInput.focus({ preventScroll: true })`，焦点落回屏外搜索框。改为 `searchInput.focus()` 自动滚入视口。 | `packages/overlay/src/components/settings/ArchivePanel.tsx` |
| `FG-03` | Medium | Quick Open 所有结果行及分屏按钮均处于默认 Tab 序，Tab 移入列表时触发首行聚焦回调将选中项重置回第 0 项。改为基于 `isSelected()` 的漫游 `tabIndex`（选中行 `0`，其余 `-1`）。 | `packages/overlay/src/components/QuickOpenDialog.tsx` |
| `FG-04` | Medium | 分屏 Artifact Space 检视器操作栏强制单行不换行且隐藏滚动条，导致 Quote 截断与 Pin 按钮完全不可见。允许分屏操作栏自动换行并移除隐藏横向滚动条规则。 | `packages/overlay/src/styles/surfaces/artifact-space.css` |
| `FG-05` | Medium | 矮屏 150% 缩放下看板泳道底部保留过多内边距，裁切草稿卡 Start 按钮。在矮屏侧栏展开态将泳道底距收敛为 `var(--ui-gap-sm)`，释放可见空间。 | `packages/overlay/src/styles/surfaces/mission-board.01-board.css` |
| `FH-01` | High | 150% 紧凑分屏下代码编辑器 `.cm-panels` 移除高度上限并保持粘性，覆盖全部代码行且遮挡替换按钮。约束编辑器容器高度，为 `.cm-panels` 保留最大高度与内部滚动，确保代码命中行始终可见。 | `packages/overlay/src/styles/surfaces/workspace.03b-editor-code.css` |
| `FH-02` | High | 紧凑分屏新建拆分终端后新终端获得焦点却位于滚动视口外，仅在打开查找时才触发显露。在 `components/terminal/views.tsx` 中将当前活动终端格的显露逻辑复用于分屏与焦点切换。 | `packages/overlay/src/components/terminal/views.tsx` |
| `FH-03` | Medium | Providers 面板本地发现项操作按钮被纳入搜索导航选择器却未绑定 `handleResultKeyDown` 与快捷键属性，导致方向键卡死且 Escape 误关设置。为全部发现操作按钮补齐统一按键处理与无障碍快捷键属性。 | `packages/overlay/src/components/settings/providers/views.tsx` |
| `FH-04` | Medium | MCP 连接表单清空已编辑的自定义 Header 键后，`McpConnectionForm.tsx` 抑制空键错误导致提交按钮静默禁用且无错误提示。对阻止提交的空键行展示已有必填错误文案并关联 `aria-invalid` / `aria-describedby`。 | `packages/overlay/src/components/settings/skill-market/McpConnectionForm.tsx` |
| `FH-05` | Medium | Git Review 换行分屏在 150% 缩放下因 360px 固定像素堆叠阈值未随缩放调整，导致 480px 双栏溢出并裁切 Stage hunk。改为基于缩放字号的相对容器查询阈值 `27.7em`，自动切换单列堆叠。 | `packages/overlay/src/styles/surfaces/diff.css` |

---

## 3. 验证计划

1. **后端拓扑与正向契约测试**：
   - 新增 `packages/opencorvus/test/round40-backend-astra-remediation.test.ts`，覆盖 Wave 202 核心修复的正向契约。
   - 运行 `bun run check:module-topology -- --working-tree`（零静态循环）及 `bun test packages/opencorvus/test/round40-backend-astra-remediation.test.ts`。
2. **前端静态门禁**：
   - 运行 `bun run check:architecture-index`。
   - 在 `packages/overlay` 运行 `bun run check:i18n && bun run build && bun run check:css-tokens` 与针对性类型检查。
3. **隔离端口 `19095`/`19105` 实机与可见有头 Chromium 视觉复核**：
   - 启动隔离服务端（`19095`）与严格流式模拟 LLM（`19105`，`nonStreamingCount = 0`），通过 Windows Node.js Playwright（`headless: false`, `--force-device-scale-factor=1`）验证后端 HTTP 契约与桌面界面修复，人工审图并清理所有验证进程。

---

## 4. Delivery Ledger（交付台账）

- **Wave 202 后端与协议（10/10 `[CLEAN]` 根因修复）**：
  - 修改文件：`packages/opencorvus/src/server/routes/orchestrator-control.ts`、`packages/channel-config/src/address.ts`、`packages/opencorvus/src/panel/capability-schema.ts`、`packages/opencorvus/src/permission/authority-execution.ts`、`packages/opencorvus/src/session/fork-session.ts`、`packages/opencorvus/src/server/routes/mission.ts`、`packages/opencorvus/src/mission/retention.ts`、`packages/opencorvus/src/mission/execution-closure-facts.ts`、`packages/opencorvus/src/scheduler/automation/commands.ts`、`packages/opencorvus/src/worktree/contracts.ts`、`packages/opencorvus/src/lsp/typescript-service.ts`、`packages/opencorvus/src/file/ripgrep.ts`。
  - 新增正向契约测试：`packages/opencorvus/test/round40-backend-astra-remediation.test.ts`（`5/5 pass`、`17 expect()`）。
  - 静态与实机门禁：`bun run check:module-topology -- --working-tree` 通过（`2172 modules, 13170 static edges, static cycles 0`）；隔离端口 `19095`/`19105` 实机复核 `FE-03`（Gateway 非法 Telegram `thread` 返回 `400`）与 `FF-03`（Worktree 空 `taskID` 返回 `400`）全部通过。
- **Wave 203 桌面界面（10/10 `[CLEAN]` 根因修复，零 `i18n/*.json` 修改）**：
  - 修改文件：`packages/overlay/src/styles/surfaces/work-ledger.css`、`packages/overlay/src/components/settings/ArchivePanel.tsx`、`packages/overlay/src/components/QuickOpenDialog.tsx`、`packages/overlay/src/styles/surfaces/artifact-space.css`、`packages/overlay/src/styles/surfaces/mission-board.01-board.css`、`packages/overlay/src/styles/surfaces/workspace.03b-editor-code.css`、`packages/overlay/src/components/terminal/views.tsx`、`packages/overlay/src/components/settings/providers/views.tsx`、`packages/overlay/src/components/settings/skill-market/McpConnectionForm.tsx`、`packages/overlay/src/styles/surfaces/diff.css`。
  - 静态门禁：`bun run check:architecture-index` 通过（`21 current documents indexed, 100 local Markdown targets verified`）；`packages/overlay` `check:i18n`（`6110 keys`）、`build`（`vite build + check:renderer-surface`）与 `check:css-tokens`（`15991 references, 297 acyclic global tokens`）全部退出码 `0`。
  - 可见有头 Chromium 实机复核（`19095`/`19105`，`headless: false`，`--force-device-scale-factor=1`）：`pageErrors = []`、`nonStreamingCount = 0`，已人工高分辨率审阅 `verify-r40-fg05-missions-board.png` 与 `verify-r40-fh04-mcp-header-error.png`。
