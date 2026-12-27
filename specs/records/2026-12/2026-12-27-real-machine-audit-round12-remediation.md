# Round 12 实机深度审计与源码优化记录（Slices AS–AV）

> 日期：2026-12-27
> 状态：已完成源码根治、正向契约单测与双语可见 GUI 验收（代码提交 `ef88e7016`）
> 审计来源：Astra（`gpt-6.3-astra`，`xhigh`，对源码仓库严格只读，隔离端口 `17884`，真实 DeepSeek V4.1 Flash 推理，379 张原分辨率可见浏览器截图，端口 `17884` 0 监听残留）
> 关联前序记录：[Round 11 实机审计与源码优化记录](2026-12-27-real-machine-audit-round11-remediation.md)

## Recall

### 1. 用户原始要求
- 继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感与历史债，并根据调查与裁决直接对源码进行根治优化。

### 2. 验收指标与硬约束
- 遵循仓库根 `AGENTS.md`：
  - 先复核证据截图、源码与共享工作区冲突，方案落盘后再改源码。
  - 修复真实根因、保持单一事实来源（Single Source of Truth），禁止 fallback（后备路径）、旧协议兼容层、影子状态、显式 `any` 或 TypeScript（TS）抑制注释。
  - 对终端关闭确认边界（`R12-01`：单标签关闭、批量关闭与分屏关闭全路径）、内联交互审批后滚动跟随恢复（`R12-02`：主对话与侧聊全路径及全部 `captureTranscriptActionFollow` 调用点）、通道结构化字段本地化校验（`R12-04`：全通道 `webhookPort`/`webhookPath`/`agentId`/`encodingAesKey`/URL 统一校验）、设置搜索索引（`R12-05`：外观缩放/主题选项与全设置页横向补齐）均须完成横向审计。
  - 严格遵守共享工作区零碰撞约束：保留并行任务的未提交文件（尤其是 `packages/overlay/src/components/settings/skill-market/*` 与 `ChannelsPanel*`），绝不覆盖他人改动；多方共改的 `en-US.json`、`zh-CN.json` 与 `specs/` 双索引文件在提交阶段按 `HEAD` 精确增量暂存。
  - 非 UI（User Interface，用户界面）纯逻辑修复补充聚焦正向契约单元测试，禁止新增、修改或运行任何 UI/DOM（Document Object Model，文档对象模型）自动化测试。
  - UI 验收须启动隔离服务端，以 Node.js Playwright 打开可见有头 Chromium（`headless: false`）覆盖中文浅色（`1440×900`）与英文深色（`1280×720`），人工逐张核查全部截图。
  - 禁用 `--no-verify`、`git reset`、`git clean`、`git rebase` 与 `git push --force`，完成后拉取合并并自动推送至 `origin/main`（若外部并行任务造成钩子阻塞须如实记录阻塞点与后续动作）。

### 3. 已读资料与实机审计证据
- Astra Round 12 完整审计报告（覆盖 Slices AS–AV：产物空间 Space / 交互式产物 / 文件浏览器、专家团 / 技能库 / MCP（Model Context Protocol，模型上下文协议）连接 / 通道 / 记忆与上下文 / 自进化、集成终端 / 工作区全局搜索 / 长会话回退 `/compact` 压缩与导出、权限审批流 / 设置搜索与全量深层设置页，379 张原分辨率 PNG 截图，端口 `17884` 0 监听残留）。
- 已逐张人工核验全部 5 项核心缺陷原图：`en-running-node.png`（`R12-01`）、`av-after2.png`（`R12-02`）、`at-mcp-duplicate.png`（`R12-03`）、`at-feishu-port.png`（`R12-04`）、`en-scale-missing.png` 与 `zh-scale-missing.png`（`R12-05`）。
- 已读取源码：
  - `packages/overlay/src/app/dock.ts`、`services/pty.ts`、`services/terminal-command-capture.ts`、`utils/terminal-shell-integration.ts`、`components/terminal/controller.ts`、`pane-state.ts`、`panel.ts`、`views.tsx`、`packages/opencorvus/src/pty/host.ts`、`index.ts`、`node-bridge.ts`、`server/routes/pty.ts`
  - `packages/overlay/src/components/InteractionCard.tsx`、`services/interaction-reply.ts`、`utils/dom-utils.ts`、`app/selection-state.tsx`、`components/SideChatPanel.session.tsx`
  - `packages/overlay/src/services/config.ts`、`components/settings/ChannelsPanel.tsx`、`ChannelsPanel.controller.tsx`、`packages/channel-config/src/resolve.ts`、`native-catalog.ts`、`planned-catalog.ts`
  - `packages/overlay/src/store/dialog.ts`、`components/settings/AppearancePanel.tsx`、`GeneralPanel.tsx`

### 4. 横向审计与共享工作区零碰撞核验
- **R12-01（P2 · 零碰撞）**：`terminal/pane-state.ts` 与 `services/terminal-command-capture.ts` 已通过 OSC 133/633 标记及命令提示符回显追踪当前正在执行的命令块（`blocks()[0]?.status === "running"`），但 `services/pty.ts` 未暴露活跃命令状态，`app/dock.ts`（`closeRightDockTab` 与 `closeRightDockTabBatch`）及 `terminal/panel.ts`（`toggleSplit` 关闭分屏终端）在单次点击时即无提示终止正在运行前景作业的 PTY（Pseudo Terminal，伪终端）进程树。空闲终端与已退出终端应保持一键即时关闭，仅在运行中且存在活跃命令时给出明确的破坏性操作确认框（`Escape` 取消保留标签与进程）。
- **R12-02（P2 · 零碰撞）**：全仓检索 `captureTranscriptActionFollow` 共 3 处调用点（`selection-state.tsx:410`、`SideChatPanel.session.tsx:499`、`InteractionCard.tsx:186`），前两处均绑定至会话选择生命周期，唯独 `InteractionCard.tsx:191` 将 `followReply?.()`（以及 `afterReply` / `loadBoard`）门控在 `owns()`（要求卡片自身仍 `mounted`）上。内联审批回复通过 SSE（Server-Sent Events，服务器推送事件）同步卸载卡片时 `mounted` 变为 `false`，导致点击前因焦点移入消息区释放的滚动跟随永不恢复，助手回复被遗留在视口下方约 242px。修复为按同一选择上下文（`stillSameSelection`）恢复，同时保留 `dom-utils.ts` 的 `readingRevision` 守卫以完整尊重用户的手动上滚。
- **R12-03（P2 · 并行任务已占文件，本轮不碰撞）**：冻结旧构建 `SkillMarketPanel-BUQEVsx6.js` 在重复远程请求头时复用了 `mcp.duplicate_name_error`；核查工作区 `git diff` 确认并行任务正修改 `skill-market/McpServers.tsx`、`mcp-add-draft.ts`、`mcp-controller.ts` 与 `presentation.ts` 且已替换为 `validateMcpPropertyKeys(mcpForm())` 消除误报。遵守零碰撞规则不介入该并行文件集合，仅在台账中记录现状并建议该任务后续补充专用重复请求头提示文案。
- **R12-04（P3 · 零碰撞）**：虽然 `ChannelsPanel.tsx` / `ChannelsPanel.controller.tsx` 正被并行任务重构，但 `ChannelsPanel.controller.tsx:116` 已统一调用 `services/config.ts`（完全洁净无碰撞）中的 `validateChannelFieldValue(field, values[field.key])`，且 `ChannelsPanel.tsx:377` 自动将返回键经 `t(key)` 本地化渲染。当前 `validateChannelFieldValue` 仅校验 URL 字段，漏校验了 `channel-config/resolve.ts` 要求的全部结构化字段（`webhookPort` / `port`、`webhookPath`、`agentId`、`encodingAesKey`）。补齐单一来源的前端本地化字段校验后，中英文均在字段旁即时给出精准本地化错误并阻止无效保存，彻底消除飞书/钉钉等通道暴露英文 schema 原文的问题。
- **R12-05（P3 · 零碰撞）**：`store/dialog.ts`（完全洁净）中的 `CONFIG_SECTIONS` 对 `appearance` 仅索引了 `settings.theme.label` 与 `settings.language`，缺失可见的 `settings.scale`（界面缩放 / Display scale）、`settings.scale.compact/standard/comfortable` 与 `settings.theme.light/dark/system`；横向审计其余分区同时发现 `general` 缺少 `settings.busy_enter_behavior` 与 `settings.busy_enter_queue/steer`，`channel` 缺少 `dingtalk` / `钉钉` / `whatsapp` / `line` / `matrix` / `mattermost` / `signal` / `msteams` / `googlechat` 等可见通道词条。统一在单源 `CONFIG_SECTIONS` 补齐即可覆盖全部设置搜索入口。
- **零碰撞确认**：本轮全部 8 个目标源码文件（`services/pty.ts`、`components/terminal/pane-state.ts`、`components/terminal/panel.ts`、`app/dock.ts`、`services/interaction-reply.ts`、`components/InteractionCard.tsx`、`services/config.ts`、`store/dialog.ts`）在工作区均 `clean`；`en-US.json`、`zh-CN.json`、`specs/README.md`、`specs/records/2026-12/README.md` 提交时采用 `HEAD` 精确增量暂存。

## 缺陷裁决与本轮实施范围

| 编号 | 优先级 | 类别 | 问题摘要 | 裁决与本轮零碰撞文件边界 |
|---|---|---|---|---|
| **R12-01** | P2 | 破碎感（AU） | 关闭运行中前景命令的终端无确认直接杀掉进程树 | **本轮根治**：`services/pty.ts`、`components/terminal/pane-state.ts`、`components/terminal/panel.ts`、`app/dock.ts`、`i18n/en-US.json`、`i18n/zh-CN.json` |
| **R12-02** | P2 | 运行故障（AV） | 内联权限/提问卡片回复后丢失底部滚动跟随，助手结果隐藏在视口外 | **本轮根治**：`services/interaction-reply.ts`、`components/InteractionCard.tsx` |
| **R12-03** | P2 | 矛盾感（AT） | 旧构建重复 MCP 请求头误报存在同名连接 | **并行任务处理中（零碰撞保留）**：`skill-market/McpServers.tsx` 与 `mcp-add-draft.ts` 已有并行未提交改动移除 `mcp.duplicate_name_error` 复用 |
| **R12-04** | P3 | 破碎感（AT） | 中文通道表单输入非法 `webhookPort` 等字段暴露英文服务端校验原文 | **本轮根治（零碰撞）**：`services/config.ts`、`i18n/en-US.json`、`i18n/zh-CN.json` |
| **R12-05** | P3 | 破碎感（AV） | 设置搜索搜不到外观页可见的“界面缩放 / Display scale”、紧凑/舒适及深色/浅色选项 | **本轮根治**：`store/dialog.ts` |

## 详细设计

### 1. R12-01：运行中前景作业终端关闭确认（单关、批关与分屏统一守护）
- `packages/overlay/src/services/pty.ts`：
  - 新增按 `${tabID}:${paneIndex}` 维护的活跃前景命令映射（`setTerminalPaneActiveCommand`、`clearTerminalTabActiveCommands`、`terminalPaneActiveCommand`、`terminalTabActiveCommands`）。
  - 新增纯函数 `shouldConfirmTerminalClose({ status, activeCommands })`：仅当终端状态为 `"running"` 且存在非空活跃命令时返回 `true`；空闲或已退出终端返回 `false` 保持一键即时关闭。
- `packages/overlay/src/components/terminal/pane-state.ts`：
  - 通过 `createEffect` 将 `status() === "running" && blocks()[0]?.status === "running" ? blocks()[0]!.command : undefined` 实时同步至 `setTerminalPaneActiveCommand(props.tabID, props.paneIndex, ...)`，并在 `onCleanup` / `resetTerminalOutput` / `teardownActiveSession` 时清理。
- `packages/overlay/src/app/dock.ts` & `packages/overlay/src/components/terminal/panel.ts`：
  - `closeRightDockTab` 与 `closeRightDockTabBatch` 在存在活跃前景命令的终端关闭前调用 `showAppDialog`（`kind: "warning"`, `okTone: "danger"`, `cancel: true`），明确展示终端标题与当前命令；用户取消或按 `Escape` 时原子保留全部标签与进程。
  - `toggleSplit` 关闭右侧分屏终端（`paneIndex === 1`）时若该分屏正运行前景命令，复用同一确认对话框保护。
- `i18n/en-US.json` & `zh-CN.json`：对称新增 `terminal.close_running_title`、`terminal.close_running_message`、`terminal.close_running_confirm`。

### 2. R12-02：内联交互卡片回复后按未变会话选择恢复底部滚动跟随
- `packages/overlay/src/services/interaction-reply.ts`：
  - 新增纯函数 `canResumeInteractionSelection({ authorityCurrent, selectionEpoch, currentSelectionEpoch, source, currentSource })`，判定当前仍处于同一 API 权威与同一会话/任务选择，不再错误耦合已解决卡片的挂载状态。
- `packages/overlay/src/components/InteractionCard.tsx`：
  - `runAction` 成功后若 `stillSameSelection` 为真即无条件调用 `followReply?.()`（`dom-utils.ts` 内部仍以 `revision === readingRevision` 精确守卫用户手动上滚不被覆盖），并同步以 `stillSameSelection` 门控 `afterReply` 与 `loadBoard`。

### 3. R12-04：通道结构化字段单一来源本地化校验
- `packages/overlay/src/services/config.ts`：
  - 在 `validateChannelFieldValue(field, rawValue)` 中横向补齐与 `packages/channel-config/src/resolve.ts` 完全对齐的结构化校验规则：
    - `webhookPort`：整数 `0..65535` → `"channel.field_invalid_port"`
    - `port`：整数 `1..65535` → `"channel.field_invalid_network_port"`
    - `webhookPath`：非空路径且不含 `?`、`#`、`\`、空白、控制字符或 `..` 段 → `"channel.field_invalid_webhook_path"`
    - `agentId`：正整数 → `"channel.field_invalid_positive_integer"`
    - `encodingAesKey`：43 位 Base64 字符（解码为 32 字节）→ `"channel.field_invalid_aes_key"`
    - URL 字段：沿用 `"channel.field_invalid_url"`。
- `i18n/en-US.json` & `zh-CN.json`：紧接 `channel.field_invalid_url` 对称新增上述 5 个字段错误词条。

### 4. R12-05：设置搜索索引完整覆盖外观缩放/主题及全设置页可见项
- `packages/overlay/src/store/dialog.ts`：
  - 为 `appearance` 补齐 `searchLabelKeys`（`settings.theme.label`、`settings.theme.light`、`settings.theme.dark`、`settings.theme.system`、`settings.language`、`settings.scale`、`settings.scale.compact`、`settings.scale.standard`、`settings.scale.comfortable`）与中英文同义 `searchTerms`。
  - 横向为 `general` 补齐 `settings.busy_enter_behavior`、`settings.busy_enter_queue`、`settings.busy_enter_steer`，为 `channel` 补齐 `dingtalk`、`钉钉`、`whatsapp`、`line`、`matrix`、`mattermost`、`signal`、`msteams`、`googlechat` 等可见通道名称。

## 验证结果与验收台账

### 单元测试、静态门禁与构建结果（全部通过）
- 代码与单测提交：`ef88e7016`（11 个文件，含 9 个零碰撞源码/单测文件及 `en-US.json` / `zh-CN.json` 各 `+8` 行精确多语言增量，已通过原生 `pre-commit` 钩子校验）。
- 聚焦正向契约单元测试：`bun --cwd packages/overlay test test/round12-coherence.test.ts test/round11-coherence.test.ts` → **9 pass / 0 fail**（4 + 5 用例，66 个断言）。
- 类型检查：`bun --cwd packages/overlay typecheck` → **PASS**（0 错误）。
- 国际化与样式令牌校验：`bun --cwd packages/overlay check:i18n`（2 locales，5957 top-level keys）→ **PASS**；`bun --cwd packages/overlay check:css-tokens` → **PASS**。
- 模块与包拓扑 / 死代码检查：`bun run check:module-topology`（`0/0` 环）、`bun run check:package-topology`（`0` 环）、`bun run check:dead-code`（Knip `0` 死代码）→ **全部 PASS**。
- 生产构建与渲染器表面检查：`bun --cwd packages/overlay build`（含 `build:vite` `main-C2Fj2vht.js` 与 `check:renderer-surface`）→ **PASS**。

### 真实可见 GUI 验收台账（已逐张人工复核 7 张截图）
- 隔离环境：端口 `17885`（独立 `round12-verify-home`，完整复制 `auth.json` 与 `models.json`，验收完毕端口 `17884` / `17885` 均为 `0` LISTENING 残留，`pageErrors: []`），Node.js Playwright 1.65.2 启动可见有头 Chromium（`headless: false`），覆盖 `zh-CN` 浅色（`1440×900`）与 `en-US` 深色（`1280×720`，`rgb(12, 12, 13)`）。

| 验收项 | 状态 | 实机证据与人工视觉复核结论 |
|---|---|---|
| R12-01 关闭运行中前景作业终端弹出危险确认框（取消保留、确认终止），空闲终端一键直关 | **通过** | `03-r12-01-busy-terminal-confirm-zh-light.png`（中文浅色，Node PID `36260`）、`07-r12-01-busy-terminal-confirm-en-dark.png`（英文深色，Node PID `26548`）：运行前景 Node 作业时点击关闭弹出危险确认框，按 `Escape` 取消后标签与进程保持存活，再次确认“关闭并终止 / Close and terminate”后进程立即退出；新开空闲终端点击关闭无需确认即刻关闭（`idleDialogVisible: false`，标签数 3→2）。 |
| R12-02 长对话底部点击内联权限拒绝/允许一次后保持滚动跟随，助手结果完整可见 | **通过** | `04-r12-02-inline-deny-follow-zh-light.png`（中文浅色，真实 `DeepSeek V4.1 Flash` + `先询问` 模式）：在长会话底部点击内联权限卡片“拒绝”后，未手动滚动情况下 `data-follow-lock` 维持 `true`、`distanceFromBottom <= 0`，助手流式回复 `R12-VERIFY-DENIED` 与拒绝记录完整展示在视口底端，焦点干净回到输入框，目标文件未被写入。 |
| R12-04 中文飞书/钉钉通道输入非法 `webhookPort` 等显示本地化字段错误，不再暴露英文 schema 原文 | **通过** | `02-r12-04-feishu-port-zh-light.png`（中文浅色：`请输入 0 到 65535 之间的整数。` 且禁用保存，非法 `webhookPath` 同步显示 `请输入有效路径…`）、`06-r12-04-feishu-port-en-dark.png`（英文深色：`Enter an integer from 0 to 65535.`），彻底消除原始英文 `config.channel.feishu:` 透出。 |
| R12-05 中英文设置搜索 `界面缩放` / `紧凑` / `Display scale` / `Compact` / `dark` 精准命中外观页 | **通过** | `01-r12-05-scale-search-zh-light.png`（中文浅色搜 `界面缩放`/`紧凑` 命中“外观”、搜 `钉钉` 命中“通道”）、`05-r12-05-scale-search-en-dark.png`（英文深色搜 `Display scale`/`Compact`/`dark` 命中 `Appearance`，不再出现 `Outside search results`）。 |
