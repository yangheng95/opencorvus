# Round 15 实机深度审计与源码优化记录（Slices BE–BH）

> 日期：2026-12-27
> 状态：已完成交付与双语可见 GUI 复验（全部 7/7 项确认缺陷零碰撞根治，源码提交 `d21f8d535`，双语可见有头 Chromium 7/7 复验与 7 张原图人工核验通过）
> 审计来源：Astra（`gpt-6.3-astra`，`xhigh`，对源码仓库严格只读，隔离端口 `17890`，真实 DeepSeek V4.1 Flash 推理，202 张原分辨率可见浏览器截图，1,305 条机器事件日志，端口 `17890` 零监听残留）
> 关联前序记录：[Round 14 实机审计与源码优化记录](2026-12-27-real-machine-audit-round14-remediation.md)

## Recall

### 1. 用户原始要求
- 继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感与历史债，并根据调查与裁决直接对源码进行根治优化。

### 2. 验收指标与硬约束
- 遵循仓库根 `AGENTS.md`：
  - 先人工复核全部原始证据截图、代码根因与共享工作区零碰撞边界，方案落盘后再改源码。
  - 修复真实根因、保持单一事实来源（Single Source of Truth），禁止 fallback（后备路径）、旧协议兼容层、影子状态、显式 `any` 或 TypeScript（TS）抑制注释。
  - 对全部 7 项确认缺陷完成横向审计：
    - `R15-01`（Markdown 目录跳至末节后被滚动监听覆写为上节行号）统一覆盖 Split 与 Preview 两种视图，保留显式定位直至独立用户滚动或新选择；
    - `R15-02`（压缩交接卡未说明仅覆盖压缩前较早上下文，导致与后续保留回复和已完成目标产生矛盾）保留模型原文不变，增加清晰中英文范围说明；
    - `R15-03`（JSON 树视图保存/编辑后清空搜索条件）对齐同文件 CSV 表格视图的 `stateKey` 契约，按文件身份与加载代次保留检索词，节点集合随新内容响应式更新；
    - `R15-04`（固定的产物与侧聊标签重载后消失，同组固定文件仍在）在右侧栏持久化中补齐会话隔离的 `side-chat` 与 `artifact`（interactive）序列化与重载恢复，严格校验当前 `sessionID` 匹配以杜绝跨会话泄漏；
    - `R15-05`（过滤后的 `table@1` 通用“复制文本”仍复制全部原始行且未标明范围）按 `specs/current/architecture/07-panel.md` 契约保留复制完整原表行为，同时将筛选/排序态的复制按钮无障碍名称、提示与底部说明明确标为“复制完整原表”，且不触碰并行脏文件 `ArtifactFrame.tsx`；
    - `R15-06`（收件箱折叠入口缺少未读提示）建立由 `services/mailbox.ts` 托管的单一未读计数信号，通过 SSE（Server-Sent Events，服务端推送事件）订阅与 `MailboxPanel` 双向实时同步，在左上角折叠收件箱按钮显示强调圆点与含未读数的无障碍名称；
    - `R15-07`（设置 → 服务商搜索漏掉当前可见的模型名称与本地化状态词）统一为目录服务商、自定义服务商与本地发现服务商补齐可见模型名称、模型标识与本地化状态标签检索字段。
  - 非 UI（User Interface，用户界面）纯逻辑修复提供聚焦的正向契约单元测试，禁止新增、修改或运行任何 UI/DOM（Document Object Model，文档对象模型）自动化测试。
  - UI 验收须启动隔离服务端，以 Node.js Playwright 打开可见有头 Chromium（`headless: false`）覆盖中文浅色（`1440×900`）与英文深色（`1280×720`），人工逐张核查全部终态截图。
  - 严格遵守共享工作区安全：不触碰并行脏文件（`ArtifactFrame.tsx` 等）；多方共改的 `en-US.json`、`zh-CN.json`、`specs/README.md`、`specs/records/2026-12/README.md` 提交时基于 `HEAD` 精确增量暂存；禁用 `--no-verify`、`git reset`、`git clean`、`git rebase` 与 `git push --force`。

### 3. 已读资料与实机审计证据
- Astra Round 15 完整审计报告（覆盖 Slices BE–BH：持续目标 `/goal`、上下文压缩 `/compact`、CSV/JSON/HTML/SVG/ZIP/Markdown 富文档查看器、真实 `table@1`/`diagram@1`/`document@1` 交互产物与全屏展开、划词引用与侧聊、看板/收件箱/工作树、设置进阶面与日志查看器及只读 CLI 对账，202 张原分辨率 PNG 截图，1,305 条事件日志，端口 `17890` 零残留）。
- 已逐张人工复核全部 7 项确认缺陷原图：`147-md-clipboard.png`（`R15-01`）、`197-summary-steady.png`（`R15-02`）、`135-after-save.png`（`R15-03`）、`174-pin-restore.png`（`R15-04`）、`170-dock-paste.png`（`R15-05`）、`89-kanban-later.png`（`R15-06`）、`188-pro-query.png`（`R15-07`）。
- 已读取源码：
  - `packages/overlay/src/components/FileEditorPane.tsx`、`FileEditorPane.body.tsx`
  - `packages/overlay/src/components/DelegatedContextDisclosure.tsx`、`CardParts.tsx`
  - `packages/overlay/src/components/interactive-artifact/TreeArtifact.tsx`、`TableArtifact.tsx`、`ArtifactActions.tsx`、`ArtifactFrame.tsx`、`services/artifact-table.ts`、`services/artifact-export.ts`
  - `packages/overlay/src/services/right-dock-persistence.ts`、`right-dock-controller.ts`、`right-dock-artifact.ts`、`app/selection-state.tsx`、`app/WorkspacePanels.tsx`、`store/right-dock.ts`
  - `packages/overlay/src/services/mailbox.ts`、`components/App.sidebar.tsx`、`components/mailbox-model.tsx`、`styles/surfaces/titlebar.css`
  - `packages/overlay/src/components/settings/providers/controller.ts`、`model.ts`、`views.tsx`

### 4. 横向审计与共享工作区零碰撞核验
- **全部 7 项缺陷 100% 零碰撞**：`FileEditorPane.tsx`、`FileEditorPane.body.tsx`、`DelegatedContextDisclosure.tsx`、`services/right-dock-persistence.ts`、`services/right-dock-controller.ts`、`services/right-dock-artifact.ts`、`app/selection-state.tsx`、`services/artifact-export.ts`、`services/artifact-table.ts`、`components/interactive-artifact/TableArtifact.tsx`、`components/interactive-artifact/ArtifactActions.tsx`、`services/mailbox.ts`、`components/mailbox-model.tsx`、`components/App.sidebar.tsx`、`styles/surfaces/titlebar.css`、`components/settings/providers/model.ts`、`components/settings/providers/controller.ts` 在工作区全部 `clean`（并行脏文件 `ArtifactFrame.tsx` 无需触碰）。

## 缺陷裁决与本轮实施范围（7/7 全量根治）

| 编号 | 优先级 | 类别 | 问题摘要 | 本轮零碰撞文件边界 |
|---|---|---|---|---|
| **R15-01** | **P2** | 矛盾感（BE） | Markdown 目录跳至第 4 节后，滚动监听将其覆写回第 2 节导致复制错误行号 `L6` | `components/FileEditorPane.tsx`、`services/file-workbench.ts` |
| **R15-02** | **P2** | 矛盾感（BE） | 压缩交接卡未说明仅覆盖压缩前历史范围，与后续保留回复和已完成目标矛盾 | `components/DelegatedContextDisclosure.tsx`、`utils/message-origin.ts`、`styles/surfaces/messages.05-turn-process.css`、`i18n/en-US.json`、`i18n/zh-CN.json` |
| **R15-03** | P3 | 破碎感（BE） | JSON 树视图编辑/保存后搜索词被清空，与同文件 CSV 表格行为分裂 | `components/FileEditorPane.body.tsx`、`services/file-workbench.ts` |
| **R15-04** | **P2** | 破碎感（BF） | 固定的产物与侧聊标签重载后消失，同组固定文件标签仍恢复 | `services/right-dock-persistence.ts`、`services/right-dock-controller.ts`、`services/right-dock-artifact.ts`、`app/selection-state.tsx` |
| **R15-05** | P3 | 破碎感（BF） | 过滤后表格的通用“复制文本”仍复制全部原始行且未标明范围 | `services/artifact-table.ts`、`components/interactive-artifact/TableArtifact.tsx`、`components/interactive-artifact/ArtifactFrame.tsx`、`components/interactive-artifact/ArtifactActions.tsx`、`i18n/en-US.json`、`i18n/zh-CN.json` |
| **R15-06** | P3 | 破碎感（BG） | 收件箱有未读消息时，侧栏顶部折叠入口无未读圆点与无障碍提示 | `services/mailbox.ts`、`components/mailbox-model.tsx`、`components/App.sidebar.tsx`、`styles/surfaces/titlebar.css` |
| **R15-07** | P3 | 破碎感（BH） | 设置 → 服务商搜索无法命中本页可见的模型名称与本地化状态词 | `components/settings/providers/model.ts`、`components/settings/providers/controller.ts` |

## 详细设计

### 1. R15-01：Markdown 显式目录定位锁（防底部滚动截断覆写活动章节）
- `packages/overlay/src/services/file-workbench.ts` & `components/FileEditorPane.tsx`：
  - 新增纯辅助 `resolveScrollSyncedMarkdownFragment({ explicitFragment, computedFragment, availableFragments })`：当存在有效的显式目录跳转目标 `explicitFragment` 时，程序触发的 `revealSection` 滚动事件不再将其覆写回上方 40px 阈值标题；仅当用户主动触发滚动交互（`wheel`、`pointerdown`、`touchstart`、滚动容器内按键导航）或新文档加载重置时清除显式锁并恢复按滚动位置同步。

### 2. R15-02：压缩交接卡增加历史范围说明
- `packages/overlay/src/utils/message-origin.ts`、`components/DelegatedContextDisclosure.tsx` & `styles/surfaces/messages.05-turn-process.css`：
  - 新增纯函数 `delegatedContextScopeNoteKey(kind)`，当 `kind === "compaction"` 返回 `"transcript.compaction_scope_note"`。
  - 展开态正文顶部渲染 `<p class="msg-delegated-context__scope-note" data-ui="compaction-scope-note">{t(scopeNoteKey)}</p>`，原样保留底层摘要内容。
- `i18n/en-US.json` & `zh-CN.json`：对称新增 `transcript.compaction_scope_note`。

### 3. R15-03：JSON 树视图 `stateKey` 与文件加载代次对齐
- `packages/overlay/src/services/file-workbench.ts` & `components/FileEditorPane.body.tsx`：
  - 抽出纯函数 `workspaceJsonTreeStateKey(fileIdentity, loadGeneration)`，与同文件的 `workspace-table` 对齐为 `JSON.stringify(["workspace-json", fileIdentity, loadGeneration])`，移除 `content()?.revision` 与 `draftRevision()`，使编辑或 `Ctrl+S` 保存后保留树视图搜索查询并随最新 `payload` 实时更新匹配节点。

### 4. R15-04：右侧栏持久化支持同会话固定/打开的侧聊与交互产物标签
- `packages/overlay/src/services/right-dock-persistence.ts`：
  - `PersistedRightDockTab` 新增 `{ kind: "side-chat"; sessionID: string; pinned?: boolean }` 与 `{ kind: "artifact"; sessionID: string; artifactID: string; title: string; iconName?: IconName; part: unknown; pinned?: boolean }`。
  - `serializeRightDockSnapshot` 接收可选 `activeSessionID` 与 `artifactEntryForTab`，将绑定到当前 `sessionID` 的 `side-chat` 与 `interactive` `artifact` 标签连同 `pinned` 状态及顺序一并写入，并通过 `cloneSerializablePart` 将来自 SolidJS Store 的响应式 `Proxy` 清洗为可被 IndexedDB `structuredClone` 落盘的纯 JSON 对象（实机验证捕获并根治 `DataCloneError`）；`parsePersistedTab` 完整校验反序列化。
- `packages/overlay/src/services/right-dock-artifact.ts`：新增不触发前景抢焦的 `restoreInteractiveArtifactInRightDock` 供冷重载恢复使用。
- `packages/overlay/src/services/right-dock-controller.ts` & `app/selection-state.tsx`：
  - `openTab` 允许返回 `string | null`；恢复 `side-chat` / `artifact` 时严格比对当前活跃 `sessionID`（兼容初始 URL `?sessionID=...`），仅在同会话重载时恢复并保留 `pinned` 标志与原活动标签索引，不同会话直接忽略以严守会话隔离。

### 5. R15-05：筛选态表格明确标示复制完整原表范围
- `packages/overlay/src/services/artifact-table.ts`：新增纯函数 `tableArtifactCopyLabel(hasActiveView, fullOriginalLabel)`。
- `packages/overlay/src/components/interactive-artifact/TableArtifact.tsx`、`ArtifactFrame.tsx` & `ArtifactActions.tsx`：
  - `ArtifactFrame` 新增可选 `copyLabel?: string` 属性并透传至 `ArtifactActions`（避免渲染期急切调用 `files()` 触发大表序列化）；`TableArtifact` 在筛选/排序态下传入 `t("artifact.table.copy_original")`，`ArtifactActions` 同步写入 `aria-label` 与 `title`。
- `i18n/en-US.json` & `zh-CN.json`：新增 `artifact.table.copy_original`（`"Copy full original table"` / `"复制完整原表"`），并同步更新 `artifact.table.download_scope` / `artifact.table.view_download_scope` 一并说明复制动作的范围。

### 6. R15-06：侧栏折叠收件箱入口实时显示未读圆点与无障碍提示
- `packages/overlay/src/services/mailbox.ts`：新增单一事实来源共享信号 `mailboxUnreadCount`、`setMailboxUnreadCount` 及纯函数 `mailboxToggleAccessibleLabel(baseLabel, unreadCount, unreadText)`。
- `packages/overlay/src/components/mailbox-model.tsx`：每次拉取、SSE 推送、标已读/全部已读/删除及断开连接均原子同步 `setMailboxUnreadCount(next.unread)`（零重复网络请求）。
- `packages/overlay/src/components/App.sidebar.tsx` & `styles/surfaces/titlebar.css`：未读数大于 0 时在收件箱图标按钮右上角渲染 `data-ui="mailbox-unread-dot"` 语义蓝（`var(--info)`，`6px` 净径 + `2px` `--chrome` 描边，与侧栏未读指示语言一致）圆点，并更新 `title`、`aria-label` 与 `data-unread="true"`。

### 7. R15-07：设置 → 服务商搜索补齐可见模型名称与本地化状态字段
- `packages/overlay/src/components/settings/providers/model.ts`：
  - 为 `catalogProviderEntries` 与 `customProviderEntries` 补齐 `modelSearchTerms`（包含目录内全部模型 ID 与显示名 `model.name`）；
  - 新增纯函数 `providerDiscoverySearchTerms(item, options)`，将本地化状态徽标（如 `Models ready` / `模型可用`）、模型数量文案、认证方式、按钮显示的 `defaultModelName` / `defaultModelID` 及就绪服务商的模型检索项纳入搜索字段。
- `packages/overlay/src/components/settings/providers/controller.ts`：在 `providerEntries`、`catalogEntries` 与 `filteredDiscoveryItems` 过滤中统一消费上述字段。

## 验证结果与交付台账

### 源码提交
- 源码提交：`d21f8d535c6540b8be81088fc46c06612adde96d`（`fix(overlay): remediate Round 15 real-machine audit coherence defects (R15-01..R15-07)`，23 files, `+663 / -45`，完整通过 Husky hooks）。

### 单元测试与静态门禁（全绿）
- `bun --cwd packages/overlay test test/round15-coherence.test.ts test/round14-coherence.test.ts`：**11/11 PASS**（`round15-coherence.test.ts` 7/7 含 `Proxy` + `structuredClone` 契约、`round14-coherence.test.ts` 4/4）。
- `bun --cwd packages/overlay typecheck`：`tsc --noEmit` **0 errors**。
- `bun --cwd packages/overlay check:i18n`：**ok**（2 locales, 5,992 top-level keys）。
- `bun --cwd packages/overlay check:css-tokens`：**PASS**。
- `bun run check:module-topology`：**ok**（2,090 modules, 0 static cycles, 0 server cycles, 11 clean imports）。
- `bun run check:package-topology`：**ok**（10 workspace packages, 0 cycles）。
- `bun run check:dead-code`（Knip 6.57.0）：**0 dead code**。
- `bun --cwd packages/overlay build`：Vite 生产构建 + `check:renderer-surface` **PASS**（1 assignment, 1 declared global）。

### 真实可见 GUI 验收台账（7/7 全绿）
- 隔离端口：`17891`（独立 `round15-verify-home`，通过标准 `/mission/draft` + `/mission/:id/dispatch` 产生真实未读收件箱消息），Node.js Playwright 1.65.2 启动可见有头 Chromium（`headless: false`），覆盖 `zh-CN` 浅色（`1440×900`）与 `en-US` 深色（`1280×720`），`pageErrors: []`，结束清理后端口 `17891` 监听残留 `0`，全部 7 张终态原图已人工高分辨逐张复核。

| 验收项 | 状态 | 实机证据与说明 |
|---|---|---|
| R15-01 Markdown 分栏从目录跳至第 4 节后，面包屑与复制行号均稳定指向 `L18` | **通过** | `04-en-r15-01-markdown-outline-L18.png`：英文深色 Split + Sync scrolling + Contents 从 `1. Overview` 跳至 `4. Verification Checklist`，面包屑为 `h2 4. Verification Checklist`，徽标与剪贴板均为 `docs/spec.md:L18`；手动滚轮上滑后正确恢复滚动同步至 `L1`。 |
| R15-02 压缩交接卡展开后顶部清晰展示中英文历史范围说明 | **通过** | `01-zh-r15-02-compaction-scope.png`：中文浅色与英文深色展开后顶部清晰展示范围说明（“此交接摘要仅总结压缩前的较早轮次……” / “This handoff summarizes earlier turns before compaction…”），底层原文完整保留。 |
| R15-03 JSON 树视图搜索 `maxRetries` 后按 `Ctrl+S` 保存仍保留查询与匹配节点 | **通过** | `05-en-r15-03-json-tree-save.png`：在 Tree 搜索 `maxRetries`（3 节点），切 Source 改 `"version": 16` 回 Tree 并 `Ctrl+S` 落盘，磁盘已写入 `16` 且搜索词 `maxRetries` 与 3 节点完整保留。 |
| R15-04 固定表格产物、侧聊与文件三个标签，刷新同会话后全部保留且维持固定态 | **通过** | `06-en-r15-04-pinned-tabs-reload.png`：固定 `report.csv`、`R15 Billing Matrix`、`Side chat` 并执行 `Close other tabs`，全页重载同会话后 3 枚标签全部保留 `pinned: true`、顺序一致且 `Side chat` 维持激活并恢复 `Side chat 2`。 |
| R15-05 过滤 `table@1` 后复制按钮明确标注“复制完整原表 / Copy full original table”且底部同步说明 | **通过** | `03-zh-r15-05-table-copy-scope.png`：过滤 `EX`（显示 1/5 行）后复制按钮无障碍名称在中英文分别切换为“复制完整原表”/“Copy full original table”，底部同步明确说明复制与原始下载均保留完整原表。 |
| R15-06 收件箱有未读消息时折叠入口显示未读圆点与未读数无障碍名称，已读后清除 | **通过** | `02-zh-r15-06-mailbox-unread.png` & 英文深色复验：未读时左上角收件箱入口显示高对比 `var(--info)` 蓝点与 `收件箱 (1 条未读)` / `Mailbox (1 unread)`；在收件箱标为已读并折叠后蓝点立即消失、无障碍名恢复为 `Mailbox`。 |
| R15-07 服务商页搜索 `DeepSeek V4 Pro`、`Models ready`、`模型可用`、`deepseek-flash` 均可命中对应卡片 | **通过** | `07-en-r15-07-provider-search.png`：英文深色搜 `DeepSeek V4 Pro`（发现 2 / 目录 1）、`Models ready`（发现 6）、`deepseek-flash`（发现 1 / 目录 1）及中文浅色搜 `模型可用`（发现 5）、`DeepSeek V4 Pro`（发现 2 / 目录 1）全部精确命中。 |
