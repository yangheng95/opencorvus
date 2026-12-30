# Round 1 / 10 · Astra 实机深度审计（Chat 生命周期、Composer 弹层、Live Ask 权限与 150% 缩放）与根因修复方案

## Recall

### 用户原始要求
- `让astra持续做10轮修复`（承接前一轮四路 Astra 实机端到端 GUI 验收，持续 10 轮真实大模型可见 Chromium 审计 + 单源根因修复 + 实机复测 + 提交推送）。

### Round 1 并行 Astra 实机基线
- **Astra 1A（端口 `19951` · `invoice-calc-app` · 18 张高分辨率审图）**：覆盖 Draft -> Turn 1 修复 -> Turn 2 排队/Steer/Queue Dock（删除、排序、内联编辑、`Ctrl+Enter` Steer）-> Copy -> Fork 与谱系导航 -> Rewind 预览与 `restore_and_fork` 磁盘回退 -> 侧栏 CRUD（Rename 校验、Pin/Unpin、Archive/只读恢复、永久删除）。**21/21** 持久化助手消息 100% 为 `openai/gpt-5.6-luna`，0 HTTP 4xx/5xx，0 `console.error`/`pageerror`，磁盘 `bun test` 全程通过。
- **Astra 1B（端口 `19952` · `notes-cli-app` · 38 张高分辨率审图）**：覆盖 Model/Reasoning/`@`/`/` 弹层、真实 `Ask` 权限拒绝（含拒绝原因）与批准续跑、`/compact`、多附件（`spec.md` + `diagram.png` + 灯箱）、深色模式、`1280×800` 及 `125%`/`150%` UI Scale。**18/18** 持久化助手消息 100% 为 `openai/gpt-5.6-luna`，0 HTTP 4xx/5xx，0 `console.error`/`pageerror`，磁盘 `bun test` 3/3 通过。

### 本轮零冲突单源根因修复清单（8 项）
1. **R1-01（P1 · 排队续跑终态 `idle` 不折叠 `Worked for …`）**：
   - 根因：`agent.execution.lifecycle` 在实时会话完成时可将卡片状态收敛为 `"idle"`（`slices-ae-af-coherence.test.ts` 既定契约），而 `packages/overlay/src/utils/turn-process-fold.ts` 第 183 行仅放行 `status === "completed"`。
   - 修复：在 `resolveTurnProcessFold` 中允许非中止的 `"completed"` 与 `"idle"` 结算态触发过程折叠，同时保持 `"running"`、`"error"`、`terminalReason === "aborted"` 与待决交互不折叠。
2. **R1-02（P1 · 125%/150% 缩放下模型选择器弹层遮挡顶栏）**：
   - 根因：`packages/overlay/src/components/ComposerModelSelector.tsx` 第 317 行硬编码未缩放的 `overflowPadding={44}`，在 150% 缩放（顶栏高 `54px`）下弹层顶边停在 `y=45px` 压盖标题栏。
   - 修复：按 `--ui-scale` 与实时 `.titlebar` 底部坐标计算 `popoverOverflowPadding()`，在任意缩放下均保留顶栏净空。
3. **R1-03（P1 · 150% 缩放 `1280×800` 权限弹窗底部操作栏遮挡 `Optional rejection note` 输入框且 diff 预渲染无滚动提示）**：
   - 根因：`packages/overlay/src/styles/surfaces/card.04-interactions.css` 中 `.permission-request pre` 的 `max-block-size: calc(200px * var(--ui-scale, 1))` 在 150% 放大到 `300px`，叠加较大的弹窗内边距，将拒签理由输入框挤入折叠区下缘。
   - 修复：弹窗内 `.permission-request pre` 限高改为 `min(calc(200px * var(--ui-scale, 1)), 24dvh)` 并显式呈现细滚动条，同时收敛 `.interaction-dialog-form` 内容区与底部动作区垂直留白，确保 150% 缩放 `1280×800` 下请求内容、拒签输入框与按钮完整可见。
4. **R1-04（P2 · 运行中 `apply_patch` 工具行在转录中裸露原始 JSON `{"patchText":"*** Begin Patch\n...`）**：
   - 根因：`packages/overlay/src/utils/tool.details.ts` 仅在 `safeState.status === "completed"` 时格式化 `applypatch`，导致等待审批或运行中退回原始参数 JSON 序列化。
   - 修复：全状态统一解析 `applypatch`（优先 `conversationToolIdentity`，否则从 `safeInput.patchText` 提取 `*** (Update|Add|Delete) File:` / `*** Move to:` 目标路径），单文件显示相对路径、多文件显示变更文件数、空入参显示状态文案，彻底消除原始 JSON 泄漏。
5. **R1-05（P2 · `@` 提及与 `/` 斜杠弹层压盖 `#chatForm` 顶边与蓝色聚焦环）**：
   - 根因：`ComposerMentionMenu.tsx` 与 `ComposerCommandMenu.tsx` 均以内部 `.chat-textarea-wrap` 为垂直锚点，仅上移 `8px * scale`，导致弹层底边深入外层 `#chatForm` 边框内 `6px * scale`。
   - 修复：两处菜单的垂直定位统一锚定至外层 `.chat-input-shell, #chatForm, .side-chat-form` 边框，水平对齐保持与输入区一致。
6. **R1-06（P2 · 侧栏重名对话序号消歧被 `views.tsx` 遮蔽）**：
   - 根因：`packages/overlay/src/components/work-ledger/views.tsx` 对 `chat` 行始终透传 `formatLocalizedSessionTitleParts(...)`，遮蔽了 `rows.tsx` 中使用 `conversationOrdinal` 的 `workLedgerConversationTitle(row, ordinal)`。
   - 修复：当 `conversationOrdinals().has(row.id)` 为真时，`itemTitleParts` 返回 `undefined`，恢复 `rows.tsx` 对重名对话（含 fork 与默认标题）的编号消歧展示。
7. **R1-07（P2 · Rewind 确认弹窗 `(Delete: 1)` 挂在冒号后形成孤立换行）**：
   - 根因：`packages/overlay/src/services/rewind.ts` 将 ` (Delete: N)` 拼接在已含尾部冒号的 `summaryBase` 之后。
   - 修复：将 ` (${deleteLabel}: N)` 插入尾部冒号（`:` / `：`）之前。
8. **R1-08（P2 · 草稿新对话首次提交时 `#btnTaskInterrupt` 位置跳动 +32px 且尺寸 `28×28 -> 32×32` 闪烁）**：
   - 根因：`packages/overlay/src/components/ChatComposer.submission.ts` 在新建会话尚未 `onDispatch` 清空文本前，`hasDraft()` 仍为 `true`，导致 `composerPrimaryAction` 短暂落入 `alternateStop` 形态。
   - 修复：将 `hasDraft: hasDraft() && (props.conversationActive || !submitting())` 传入 `composerPrimaryAction`，新建提交期间立即固定呈现右侧单一主停止钮，且不提前丢弃未派发草稿。

### 明确顺延项（共享工作区脏文件或既定契约保护）
- `permission-mode.ts`（`Read-only -> Ask me` 切换与稀疏项目配置 `? Not loaded`）、`ChatBubble.tsx`/`ConversationTurnControl.tsx`/`virtualized-cards.tsx`（用户消息操作栏）、`App.tsx`（`RailNoticeTray` 150% 覆盖）、`i18n/*.json`：当前由并行任务修改中，按共享工作区规则不越界编辑，延后至相关文件洁净轮次跟进。
- `Stop background activity…`（`wave33-overlay-authority-and-transport.test.ts` 既定契约）与 `/init $ARGUMENTS`（`slices-ac-ad-coherence.test.ts` 既定契约）：保留既定契约，避免无授权破坏。
- `File changes` 双源分列（`Saved comparison` + `Tool edits`）：既有证据隔离契约，持续观察并统一向用户汇报。

## Verification Log

### 1. 聚焦正向单元测试
- 命令：`bun test --cwd packages/overlay test/turn-process-fold.test.ts test/round01-chat-composer-contracts.test.ts test/work-ledger-conversation-ordinals.test.ts test/slices-ae-af-coherence.test.ts`
- 结果：**11 pass, 0 fail**（覆盖 `status: "idle"` 实时结算态折叠、运行中 `apply_patch` 路径解析防原始 JSON、`formatSessionRewindPreviewMessage` 删除计数置冒号前、新建提交主停止钮稳定及重名 `(fork #1)` 对话序号消歧）。

### 2. 类型检查、模块拓扑、文档索引与 Vite 构建
- `bun run --cwd packages/overlay typecheck`：退出码 `0`。
- `bun run check:module-topology`：退出码 `0`（0 静态/动态循环）。
- `bun run check:architecture-index`：退出码 `0`。
- `bun run --cwd packages/overlay build:vite`：退出码 `0`。

### 3. 隔离真实大模型（`openai/gpt-5.6-luna`）可见 Chromium GUI 实机复测与高分辨率审图
- **Run 1（端口 `19950` · `r1-verify-app` · 有头 Chromium）**：
  - `R1-05`：`/` 与 `@` 弹层距 `#chatForm` 顶边净空均为 **`+8px`**，0 压盖蓝色聚焦环（`01-slash-above-border.png`、`02-at-above-border.png`）。
  - `R1-01`：Turn 1 完成后自动折叠为 `Worked for …`（`workedCount: 1`）。
  - `R1-02`：深色 150% UI 缩放下模型选择器顶边 `y=67` 位于 `54px` 顶栏下方 **`+13px`**，0 压盖标题栏（`03-dark-150-model-clear-titlebar.png`）。
  - `R1-03` & `R1-04`：`1280×800 @ 150%` 深色真实 `Ask me` `apply_patch` 弹窗完整显示 diff 与 `Optional rejection note` 输入框（`height: 68px`，位于操作栏上方 `+24px`），且转录中 **`hasRawPatchJsonInTranscript: false`**（`04-dark-1280-150-perm-dialog.png`）。
  - 7/7 持久化助手消息 100% `openai/gpt-5.6-luna`，`0` HTTP 4xx/5xx、`0` `pageerror`、`0` `console.error`。
- **Run 2（端口 `19950` · `R1-08` 专项复测）**：
  - 新建草稿首提 `#btnTaskInterrupt` 连续 42 次采样 **100% 稳定锁定于 `1172,817,32x32`**（`uniqueRects.length === 1`），彻底消除 `+32px` 与 `28×28 -> 32×32` 跳变。
