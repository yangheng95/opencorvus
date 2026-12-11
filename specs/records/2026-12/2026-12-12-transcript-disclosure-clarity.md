# 对话流过程披露、焦点态、间距分组与来源行统一修复方案

> 日期：2026-12-12
> 范围：`packages/overlay` 过程披露（`ExecutionEventRun`、`DelegatedContextDisclosure`、`TurnProcess`）、焦点环几何、相邻工具行垂直分组与字重、来源引用行（`SourceParts`）

## Recall

### 1. 用户原始要求
- 2026-12-12：用户上传暗色主题真实对话流截图，框选 `[ ⌄ Modify file · 2 files ]` 行并指出：`这个ui设计非常让人迷惑`。
- 截图实证现象（自上而下）：
  1. 正文段落下方紧接折叠态工具行 `Modify file · 2 files`，其左侧工具图标消失并显示向下箭头 `⌄`（通用桌面语义为“已展开”），且被锐角 0px 圆角蓝色矩形焦点环紧贴截断在 `2 files` 尾字母处；
  2. `Modify file · 2 files` 与紧随其后的 `>_ 3 actions · Run command · Exit code 0 · ...` 之间存在约 18px 视觉断层（反而比上方正文更疏远），且 `3 actions` 意外呈粗体而 `Modify file` 与 `Run command` 为常规字重；
  3. 未悬停的工具行与 `Compaction handoff` 均无任何可展开提示，而下方 `Show 1 more source >` 又带有灰框和右侧向右箭头 `>`，同一段内出现多套互相矛盾的展开符号；
  4. 来源行在单行折叠态前显示孤立数字 `1`，`Source excerpt` 悬停时呈现比主文件名和工具行更刺眼的亮白粗体深底胶囊，与相邻灰框按钮视觉打架。

### 2. 硬约束（`AGENTS.md` & `specs/current/architecture/overlay-typography.md`）
- 保留 `overlay-typography.md`（及 `fe62859f0`）声明的共享前置槽位尺寸 `--transcript-disclosure-leading-size` 与展开正文逻辑缩进契约（不得回退或复制像素偏移）。
- 保留消息边界与 `data-message-ids` / `data-source-identities` / `data-turn-process-key` 真实归属，不重分组持久化消息。
- 严格通过 `check:css-tokens`、`check:i18n`、`typecheck`、`build` 与聚焦 `bun test`；禁止新增或运行任何 UI 自动化测试。
- UI 验收必须启动隔离服务，以 Windows Node.js Playwright 有界面（`headless: false`）2x 实拍截图并人工逐张复核（含暗色/亮色、静息态、键盘 `:focus-visible` 焦点态、悬停态与展开态）。
- 保留共享工作区内其他并行任务的全部未提交改动；只修改并提交本任务精确文件与共享 README 的本任务条目。

### 3. 已读资料与全仓检索结果
- 核心源码：
  - `packages/overlay/src/components/CardParts.tsx`
  - `packages/overlay/src/components/DelegatedContextDisclosure.tsx`
  - `packages/overlay/src/components/SourceParts.tsx`
  - `packages/overlay/src/components/ui/Disclosure.tsx`、`Icon.lucide.ts`
  - `packages/overlay/src/styles/surfaces/messages.css`、`chat-bubble.css`、`inspector.css`
  - `packages/overlay/src/styles/primitives/button.css`、`disclosure.css`
  - `packages/overlay/src/styles/tokens/design-language.css`
- 架构与历史决策：
  - `specs/current/architecture/overlay-typography.md`
  - `specs/records/2026-12/2026-12-11-dsh-conversation-ui-parity.md`
  - `specs/records/2026-12/2026-12-11-disclosure-spacing.md`
- 检索确认：
  - 全应用原生 `Disclosure` 原语均使用 `chevron`（`>`）表示折叠、旋转 `90deg`（`⌄`）表示展开；
  - `msg-disclosure-leading__idle` / `msg-disclosure-leading__hover` 仅被 `CardParts.tsx` 与 `DelegatedContextDisclosure.tsx` 使用；
  - `showIndex` / `msg-source-chip__index` 无任何测试或架构硬约束要求在单行折叠态渲染序号 `1`；
  - `check:css-tokens` 当前基线为 `exit 0`（12385 引用、284 全局 token、62 样式表）。

---

## 根因分析与影响面

1. **展开指示语义倒置 + 图标消失 + 焦点态粘滞**
   - 根因：`CardParts.tsx`（`ExecutionEventRun`）与 `DelegatedContextDisclosure.tsx` 在折叠态悬停及 `:focus-visible` 时将前置类别图标淡出并替换为 `chevron-down`（`⌄`），展开态切换为 `chevron-up`（`⌃`）；`TurnProcess` 同样以 `chevron-down` 表示折叠。
   - 触发点：用户点击后收起或键盘聚焦时，`:focus-visible` 使折叠态持续显示 `⌄`（让人误以为已展开或下方内容属于其子节点），且类别图标消失、未悬停行完全看不出可点击。
2. **锐角裁切蓝色焦点框**
   - 根因：`button.css:245-248` 为 `.oc-button:focus-visible` 直接设置 `box-shadow: 0 0 0 calc(2px * var(--ui-scale)) var(--accent-ring)`；而 `messages.css` 为 `[data-ui="work-details-toggle"]` 和 `[data-ui="delegated-context-toggle"]` 设置了 `border-radius: 0` 与 `--oc-button-padding-x: 0`（且仅覆盖 `--oc-button-shadow: none`，未覆盖 `box-shadow`）。结果焦点态呈现 0px 锐角蓝框紧贴右侧文字裁切。
3. **相邻工具行视觉分组倒置与字重不一致**
   - 根因一：`chat-bubble.css:532` 写了 `> [data-quotation-message] + .msg-work-details`，但实际 DOM 外层包裹为 `.msg-execution-overview`，导致该规则完全失效；同时 `.card-message-run:has(> .msg-execution-overview:last-child) + .card-message-run--execution` 未命中 `4px` 紧凑间距规则而套用了 `12px` 段落间距，造成“文字粘着工具 1、工具 1 远离工具 2”的倒置分组。
   - 根因二：`.msg-work-details__count` 未声明 `font-weight: var(--ui-font-weight-body)`，意外继承了 `.oc-button` 的 `--ui-font-weight-medium`（520），导致 `3 actions` 粗于 `Run command` 和 `Modify file`。
4. **来源行与周边披露视觉打架**
   - 根因：`.msg-source-excerpt-open.oc-button` 继承了 `.oc-button` 的 medium 字重且悬停切为 `--text-strong` + `--hover-wash`；`.msg-sources__remaining > .msg-sources__heading` 仍保留旧版边框填充盒子；折叠单行态仍渲染孤立序号 `1`。
5. **影响面**：仅限 `packages/overlay` 视图组件与样式（主对话流及右侧子代理对话复用同一披露规则），不涉及后端、协议、存储、路由、i18n 词条结构或任何持久化消息归属。

---

## 修复方案

1. **全对话流单一无歧义披露语法（保留图标 + 统一 `›`→`⌄` 旋转箭头）**
   - `CardParts.tsx`（`ExecutionEventRun`）与 `DelegatedContextDisclosure.tsx`：
     - 左侧 `--transcript-disclosure-leading-size` 槽位**永久保留语义图标**（`edit`、`terminal`、`git-branch` 等），彻底移除悬停/焦点隐藏图标的 `.msg-disclosure-leading__idle` / `__hover` 切换，完整保留 `overlay-typography.md` 展开正文对齐契约。
     - 行尾紧随标题/状态追加安静的内联旋转箭头 `.msg-disclosure-chevron`（`<Icon name="chevron" size="compact" />`）：折叠态呈 `›`（静息 `--ui-opacity-faint`，悬停/聚焦提亮至 `--ui-opacity-subtle`），展开态顺时针旋转 `90deg` 变为 `⌄`（`--ui-opacity-full`），与原生 `Disclosure` 完全一致。
   - `CardParts.tsx`（`TurnProcess`）：同样使用 `<Icon name="chevron" size="compact" />`，折叠态 `›`、展开态旋转 `90deg` 为 `⌄`。
2. **干净圆角键盘焦点环（消除锐角蓝框裁切）**
   - `.msg-work-details > .oc-button[data-ui="work-details-toggle"]` 与 `.msg-delegated-context > .oc-button[data-ui="delegated-context-toggle"]`：
     - 显式声明 `font-weight: var(--ui-font-weight-body)`、`border-radius: var(--oc-radius-xs)` 与尾部微小呼吸间距 `--oc-button-padding-x: 0` + `padding-inline-end: var(--ui-gap-xs)`（保持左缘严格对齐正文列）；
     - `:focus-visible` 设置 `box-shadow: none; outline: var(--oc-border-width) solid var(--accent); outline-offset: var(--ui-gap-3xs);`（与 `.msg-source-chip:focus-visible` 和 `.turn-process__toggle:focus-visible` 保持同一规范）。
3. **修复正文→工具与连续工具行垂直分组及字重**
   - `.msg-work-details__count` 显式使用 `font-weight: var(--ui-font-weight-body)`。
   - `chat-bubble.css` 与 `inspector.css`：
     - 修复 `> [data-quotation-message] + .msg-execution-overview`（及 `:has(+ .msg-execution-overview)`），确保正文到后续工具区保持 `12px` 清晰段落分隔；
     - 为 `.card-message-run:has(> .msg-execution-overview:last-child) + :is(.card-message-run--execution, .card-message-run:has(> .msg-delegated-context))` 应用 `4px`（`var(--ui-gap-xs)`）连续过程行间距。
4. **来源引用行轻量化统一**
   - `SourceParts.tsx`：首条来源仅在展开列表时展示编号（`showIndex={props.sources.length > 1 && expanded()}`），单行折叠态去掉孤立的 `1`。
   - `messages.css`：
     - `.msg-source-excerpt-open.oc-button` 降权为 `font-weight: var(--ui-font-weight-body)`、静息 `--text-muted`、悬停 `--text-soft` + 轻洗底，不再抢过文件名和正文；
     - `.msg-sources__remaining.oc-disclosure > .msg-sources__heading` 去除静态边框与底色填充，融入统一的 `24px` 无边框过程披露行语法。

---

## 验收清单

1. `bun run --cwd packages/overlay check:css-tokens`（exit 0）
2. `bun run --cwd packages/overlay check:i18n`、`bun run check:architecture-index`
3. `bun test packages/overlay/test/turn-process-fold.test.ts packages/overlay/test/card-message-run.test.ts packages/overlay/test/subagent-session-rows.test.ts`
4. `bun run --cwd packages/overlay typecheck` 与 `bun run --cwd packages/overlay build`
5. 隔离服务 + Windows Node.js Playwright 有界面（`headless: false`）2x 实拍验证暗色与亮色：
   - 折叠静息态：语义图标常驻、`›` 清晰可见、连续工具行 4px 紧凑分组、正文到工具 12px 清晰分隔、`3 actions` 字重统一、来源行无孤立 `1` 且无边框盒子打架；
   - 键盘 `:focus-visible` 焦点态：圆角细轮廓无文字裁切、不出现 `⌄` 误导箭头；
   - 展开态：`›` 顺时针旋为 `⌄`、展开体沿共享前置槽位精确对齐。
