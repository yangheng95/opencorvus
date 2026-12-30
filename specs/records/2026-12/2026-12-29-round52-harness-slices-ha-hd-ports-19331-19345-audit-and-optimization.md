# OpenCorvus Harness 第五十二轮 Astra 实机深度审计（Slices HA–HD，端口 19331–19345）与源码优化方案

## 1. Recall（任务回溯与约束）

- **用户原始要求**：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **基线与工作区安全**：
  - 基线提交：`1ff20fd04`（`main` 分支）
  - 隔离端口：`19331–19335`（OpenCorvus 服务端）与 `19341–19345`（Strict Streaming Mock LLM，强制校验 `nonStreamingCount === 0`），开始前 10 个端口均空闲。
  - 并发脏文件隔离边界（严禁触碰、暂存或还原）：`packages/channel-runtime/src/adapters/matrix.ts`、`packages/opencorvus/src/server/routes/experimental.ts`、`packages/opencorvus/src/server/routes/vcs.ts`、`packages/overlay/src/i18n/en-US.json`、`packages/overlay/src/i18n/zh-CN.json`。
- **硬约束**：
  - 单一事实来源修复，零 fallback、零双源、零负向测试、零 UI 自动化测试、全链路 100% 流式 LLM 调用、零 `--no-verify`。
  - 全部 20 项实机缺陷（`HA-01`..`HA-05`、`HB-01`..`HB-05`、`HC-01`..`HC-05`、`HD-01`..`HD-05`）目标源码均为 `[CLEAN]`，且界面修复零 `i18n/*.json` 改动依赖。

---

## 2. 四路并行只读 Astra 实机审计摘要

| 切片 | 隔离端口 | 实机规模与流式核验 | 确认 `[CLEAN]` 缺陷数 | 审计报告路径 |
| --- | --- | --- | --- | --- |
| **HA（后端）** | `19331` / `19341` | 69 HTTP / 11 CLI / 8 SQLite / 59 streaming / `nonStreamingCount = 0` | 5（4 High, 1 Medium-High） | `scratch/r52/slice-ha/HA-audit.md` |
| **HB（后端）** | `19332` / `19342` | 254 HTTP / 6 SQLite / 26 streaming / `nonStreamingCount = 0` | 5（1 Critical, 3 High, 1 Medium） | `scratch/r52/slice-hb/HB-audit.md` |
| **HC（界面）** | `19333` / `19343` | 39 PNG / `pageErrors = 0` / 53 streaming / `nonStreamingCount = 0` | 5（4 High, 1 Medium） | `scratch/r52/slice-hc/HC-audit.md` |
| **HD（界面）** | `19334` / `19344` | 75 PNG / `pageErrors = 0` / 1 streaming / `nonStreamingCount = 0` | 5（2 High, 3 Medium） | `scratch/r52/slice-hd/HD-audit.md` |

---

## 3. 单一事实来源优化方案

### Wave 226：后端与运行时根因修复（9/10 `[CLEAN]`，`HB-04` 跨 OpenAPI/SDK 协议扩展显式顺延或局部修补 `userInput`）

| 编号 | 严重度 | 实机现象 | 目标源码 | 单一事实来源修复方案 |
| --- | --- | --- | --- | --- |
| `HA-01` | High | `opencorvus import --new-id` 漏重映射 `acceptedInputMessageIDs`、`compaction` 指针、`toolPartID` 与 `sideChat.inheritedMessageIDs` 导致所有含助手消息快照导入必崩 | `packages/opencorvus/src/cli/cmd/import.ts` | 预先构建完整 `partIDMap`，统一重映射 `acceptedInputMessageIDs`、`compaction`（`anchor_id`/`tail_start_id`/`covered_parts`）、`part.toolPartID` 及 `metadata.sideChat.inheritedMessageIDs` |
| `HA-02` | High | `DELETE /session/:id/message/:msgID` 与 part 变更路由绕过归档不可变约束，允许物理删除已归档会话消息 | `packages/opencorvus/src/session/message-part-operations.ts`、`message-row-writers.ts`、`server/routes/session/messages.ts` | 在共享写事务中强制校验目标会话未归档（抛出 `ArchivedSessionMutationError` 409），并在路由补齐公共会话操作授权 |
| `HA-03` | High | 物理删除已完成助手消息后 `session_event` 残留悬空 `ref_id`，导致 `session rollout` 导出自相矛盾包、`import-rollout` 永久失败 | `packages/opencorvus/src/session/message-part-operations.ts` | 与 `removePartInTransaction` 对齐：在 `removeMessage` 事务内拒绝删除已落盘完成的助手消息（保持历史因果与只追加 `session_event` 一致） |
| `HA-04` | High | 缺失或损坏 checkpoint blob 时 Rewind 预览虚假报告 `completeness: "complete"`，随后 `applyFiles: true` 触发 HTTP 500 | `packages/opencorvus/src/snapshot/checkpoint.ts`、`packages/opencorvus/src/session/rewind.ts` | 将 `sessionID` 传入 `inspectRevertEligibility`，在预览与执行两阶段统一校验 `beforeHash` 对应磁盘 blob 存在性与 SHA-256 摘要，缺失时标记为 `backup_incomplete` |
| `HA-05` | Medium-High | `opencorvus session import-rollout` 允许向已归档空会话写入消息与事件，且缺少删除围栏与外部变更锁 | `packages/opencorvus/src/session/rollout-hydration.ts`、`packages/opencorvus/src/session/event-log.ts` | 在 `emptyRolloutProject` 校验 `time_archived` 为空（否则抛 `ArchivedSessionMutationError`），并在 `importJsonl` 接入 `assertSessionDeletionAdmissionInTransaction` |
| `HB-01` | High | 未注册 Git 工作区首次 `POST /channel/message` 因缺失项目注册白名单而持有幻影 `projectGeneration`，误报 409 冲突 | `packages/opencorvus/src/server/project-route-context.ts` | 将 `POST /channel/message` 与 `POST /gateway/channel/:platform/message` 纳入 `PROJECT_REGISTRATION_ROUTE_KEYS` / `PROJECT_REGISTRATION_ROUTE_PATTERNS` |
| `HB-02` | Critical | `POST /channel/attachment` 放行 `text/html` / `image/svg+xml` 且 `GET /channel/attachment/:id` 同源 `inline` 裸出且无 `nosniff`/`CSP`，造成存储型 XSS | `packages/opencorvus/src/channel/attachment.ts`、`packages/opencorvus/src/server/routes/channel.ts` | 在 `ChannelAttachment.store` 限制仅允许安全光栅图像 MIME（拒绝活跃文档），并在 `GET /channel/attachment/:id` 强制添加 `X-Content-Type-Options: nosniff` 与 `Content-Security-Policy: default-src 'none'; sandbox` |
| `HB-03` | High | Mailbox 确认/归档/恢复/删除永不向 `GlobalBus`（`/global/event`）广播，`isMailboxChangeEventType` 沦为死代码 | `packages/opencorvus/src/engine/mailbox.ts`、`packages/opencorvus/src/protocol/store.ts` | 在 `ProtocolStore` 事务提交副作用出口中对所有 `mailbox.acknowledged` 等收件箱变更事件向 `GlobalBus` 广播 `mailbox.changed`，消除跨端实时订阅盲区 |
| `HB-04` | High | Gateway `respond_interaction` 调用 `replyInteraction` 缺失 `userInput` 且多题 Question 无法以结构化 `answers` 作答 | `packages/opencorvus/src/tool/panel/tasks.ts`（协议层 `answers` 字段扩展涉及 OpenAPI/SDK 单独波次，本轮先修复 `replyUserInteraction`/`rejectUserInteraction` 透传 `userInput`） | 核实 `tasks.ts` 后优先修复可不破坏 SDK 契约的根因，协议新增字段显式标注顺延 |
| `HB-05` | Medium | `PATCH /global/rsi/policy` 放行 `minEvidence < 20` 落库并递增 `revision` 误淘汰 staged 候选，运行时却静默钳位为 `20` | `packages/opencorvus/src/rsi/operator-policy.ts` | 在 `updatePolicy` 增加下界域守卫：`input.minEvidence < evolutionLimits.minEvidence` 时抛出 `RsiDomainError("operator_policy_denied")`，消除持久化与生效值分裂 |

### Wave 227：桌面界面根因修复（10/10 `[CLEAN]`，零 `i18n/*.json` 冲突）

| 编号 | 严重度 | 实机现象 | 目标源码 | 单一事实来源修复方案 |
| --- | --- | --- | --- | --- |
| `HC-01` | High | 首页 `@` 提及菜单顶部侵入 36px 桌面标题栏 24px | `packages/overlay/src/components/ComposerMentionMenu.tsx` | 读取 `.titlebar` 底部高度作为顶部安全边界 `topInset`，统一约束 `spaceAbove` 与菜单最大高度 |
| `HC-02` | High | 首页模型选择器弹窗顶部侵入 36px 桌面标题栏 28px | `packages/overlay/src/components/ComposerModelSelector.tsx` | 为 `<Popover.Root>` 补充标题栏安全区 `overflowPadding`（44px），防止弹窗顶入标题栏 |
| `HC-03` | High | `/` 斜杠菜单永不向下翻转，长草稿/矮视口下侵入标题栏、压过输入框顶边并裁切底部项 | `packages/overlay/src/components/ComposerCommandMenu.tsx` | 接入标题栏顶部安全区与 `openBelow` 翻转逻辑，按扣除标题栏后的真实可用高度约束菜单与列表 |
| `HC-04` | High | Side Chat 继承 `user-select: none`，无法划选复制文本且 `<QuotationSelection>` 划词引用不可达 | `packages/overlay/src/styles/surfaces/side-chat.css`、`packages/overlay/src/components/QuotationSelection.tsx` | 在 `.side-chat-panel__scroll` 恢复 `user-select: text; -webkit-user-select: text; cursor: default;`，并在 `QuotationSelection` 消费 `Escape` 时补充 `event.preventDefault()` 防止误关 Side Chat |
| `HC-05` | Medium | Chat Timeline 顶部可见行划词时浮动引用工具栏覆盖 `.chat-header` | `packages/overlay/src/components/QuotationSelection.tsx` | 以最近滚动容器可见顶边作为最小顶部边界 `minTop`，上方空间不足时翻转至选区下方 |
| `HD-01` | High | File Editor Compare versions 关闭 `Wrap` 后未换行代码被 `overflow: clip` 静默截断且无水平滚动条 | `packages/overlay/src/styles/surfaces/workspace.03c-comparison.css` | 约束 `.file-comparison-diff > .diff-text-comparison` 宽度为 `100%; min-width: 0;`（或允许 `.file-comparison-diff` 横向滚动），使未换行代码尾部完全可读 |
| `HD-02` | High | Git Review 在 `1280x720`（100%/150%）下文件列表被硬截断至 120px 且 diff 视口仅余 1 行 | `packages/overlay/src/styles/surfaces/changes.03-workspace.css` | 优化窄容器文件列表与 diff 窗格高度分配，释放可滚 diff 视口高度 |
| `HD-03` | Medium | Evolution Dock → Settings 子视图按 `Escape` 无响应且未归还焦点 | `packages/overlay/src/components/settings/rsi-genome/GenomeView.tsx` | 在根 `<SettingsPanel>` 绑定 `onKeyDown` 捕获未消费的 `Escape`，关闭设置子视图并归还焦点至 `settingsToggleButton` |
| `HD-04` | Medium | 默认 396px RightDock 下 Workspace Search 输入框被挤压至 115px（占行宽 30%） | `packages/overlay/src/styles/surfaces/inspector.07-search-terminal.css` | 提高 `.workspace-search-panel__query` 的 `flex-basis` 与 `min-width`，使默认 396px 宽度下选项按钮优雅换行、输入框保有充裕输入宽度 |
| `HD-05` | Medium | Git Review 的 `Find in version text` 弹窗首次按 `Escape` 仅关掉 Find 栏却留下空壳弹窗 | `packages/overlay/src/components/DiffView.tsx` | 在专属 `diff-version-dialog` 容器捕获 `Escape` 直接关闭查找弹窗，消除二次按 `Escape` 与空壳滞留 |

---

## 4. 交付账本

- **Wave 226（后端 9/10 `[CLEAN]`，`HB-04` 跨协议扩展显式顺延）提交**：`fa2a7eb32`（`packages/opencorvus` 12 个源码文件 + `round52-backend-astra-remediation.test.ts`）
- **Wave 227（Overlay UI 10/10 `[CLEAN]`，零 `i18n/*.json` 冲突）提交**：`49830c874`（`packages/overlay` 10 个源码文件）
- **文档与索引归档提交**：本提交（`2026-12-29-round52-harness-slices-ha-hd-ports-19331-19345-audit-and-optimization.md` + `specs/README.md` + `specs/records/2026-12/README.md`）
- **验证摘要**：
  - 后端门禁：`bun test packages/opencorvus/test/round52-backend-astra-remediation.test.ts`（3 pass / 0 fail / 11 expect）、`bun run check:module-topology -- --working-tree`（0 静态环，2175 模块 / 13257 静态边）、`bun run --cwd packages/opencorvus typecheck` 全部通过。
  - 界面门禁：`bun run --cwd packages/overlay typecheck`、`check:i18n`（2 locales / 6144 top-level keys）、`build`（`build:vite` + `check:renderer-surface`）、`check:css-tokens`（16102 引用 / 300 令牌 / 138 样式表 / 1001 TS/TSX 文件）全部通过。
  - 实机复验：隔离端口 `19335`/`19345` 可见有头 Chromium 运行 `verify-r52.mjs` 返回 `VERIFY_R52_OK`（`nonStreamingCount: 0`、`pageErrors: []`、`mentionGeom: { titlebarBottom: 36, menuTop: 44.625, overlap: 0 }`、`slashGeom: { titlebarBottom: 36, menuTop: 76.625, overlap: 0 }`），人工审图复核 `r52-hc01-mention-titlebar.png` 与 `r52-hc03-slash-600.png` 均通过，全部 10 个端口（`19331–19335`、`19341–19345`）已完全释放。
