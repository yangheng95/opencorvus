# 将 Skills & Squads（技能与专家团）移入输入框 `+` 菜单方案

- **日期**：2026-12-26
- **状态**：已验收
- **范围**：`packages/overlay`（输入框工具栏、`+` 菜单、引用选择器浮层及对应样式）

---

## Recall

### 1. 用户原始要求
- 「把skill & squads放进+菜单，不需要常驻输入框」

### 2. 验收标准
1. 输入框底部工具栏（`.composer-toolbar-options`）在**新建对话**与**进行中对话**状态下均不再常驻 `Skills & squads`（`技能与专家团`）触发按钮。
2. 点击输入框左侧 `+` 按钮打开的下拉菜单（`ComposerAttachmentLoaders`）内提供 `Skills & squads`（`技能与专家团`）菜单项：
   - **新建对话（可编辑态）**：图标 `expert-squad-catalog`，文案 `chat.references.trigger`（`Skills & squads` / `技能与专家团`）；当草稿中已选技能/专家团数 > 0 时，右侧展示本地化数字徽标。
   - **进行中对话（只读态）**：图标在存在已分配专家团包时用 `expert-squad`，否则用 `expert-squad-catalog`；文案 `chat.references.trigger`；右侧展示只读上下文摘要标签（优先已分配专家团名称，否则为当前模式标签如 `Work`/`Code`/`Mission`/`Task`，过长截断并保留完整 `title`）。
3. 点击 `+` 菜单中的 `Skills & squads` 后，复现 `/goal` 的 `DropdownMenu.Content` `onCloseAutoFocus` 延迟移交机制：先干净关闭 `+` 菜单，再以 `+` 按钮容器为锚点打开 `ComposerReferenceSelector` 浮层：
   - 可编辑态自动聚焦搜索框（`composer-reference-search-input`）；
   - 只读态通过 `focusPopoverContainer` 聚焦浮层容器；
   - 按 `Escape` 关闭浮层时焦点平滑回到 `+` 按钮；
   - 点击外部区域关闭浮层时不抢夺外部点击目标（如输入框）的焦点；
   - 点击「安装更多专家团」跳转市场时不把焦点抢回 `+` 按钮。
4. `ComposerReferenceSelector` 的全部功能完整保留：技能 / Mission 技能 / 专家团搜索与多选切换（同步增删草稿内 `@`/`/` 引用胶囊）、市场实时检索与一键安装、安装更多入口、进行中对话的只读上下文与显式引用查看；行内 `@`/`/` 提及补全菜单（`ComposerMentionMenu`）行为保持不变。
5. `+` 菜单按钮与内部菜单项禁用状态解耦：文件上传中不锁死 `Skills & squads`、`/goal` 或运行控制；进行中对话下只读查看 `Skills & squads` 保持可用；文件/目录附件项独立受附件可用态与上传状态约束。
6. 单一事实来源：移除 `ComposerReferenceSelector` 内已废弃的常驻 `<Popover.Trigger>` 与外层 `.composer-reference-selector` DOM（Document Object Model，文档对象模型）及对应的死 CSS（Cascading Style Sheets，层叠样式表）规则，不留双源。
7. 静态与视觉验收：通过 `packages/overlay` 的 `typecheck`、`check:i18n`、`check:css-tokens`、`build` 及相关非 UI（User Interface，用户界面）单元测试、`check:module-topology`、`check:architecture-index`；在隔离 OpenCorvus 服务上用 Node.js Playwright 启动**真实可见浏览器窗口（`headless: false`）**完成 `zh-CN` 浅色与 `en-US` 深色（含新建对话与进行中对话、展开 `+` 菜单、打开浮层、搜索与勾选技能/专家团、关闭并复查计数徽标）交互验证，并人工审阅全部截图。

### 3. 硬约束（`AGENTS.md`）
- 单一实现、零双源、零死代码残留；不新增或运行任何 UI 自动化测试。
- 严格遵守现有设计 token（`check:css-tokens`）与中英双语国际化（`check:i18n`）。
- 共享工作区存在其他并行任务对 `ChatComposer.tsx`、`ChatComposer.loaders.tsx`、`ComposerReferenceSelector.tsx` 的未提交改动；本任务必须原样保留所有无关改动，仅提交本任务的精确 diff hunk，且不引入对未提交并行 API（Application Programming Interface，应用程序编程接口）的依赖（例如不使用尚未进入 `HEAD` 的 `formatNumber` 导出）。

### 4. 已读资料与全仓搜索结果
- `packages/overlay/src/components/ChatComposer.tsx`（全文件）：`ComposerReferenceSelector` 在全仓仅于此处第 125 行 `renderToolbarOptions()` 内实例化；`ComposerAttachmentLoaders` 在第 486 行渲染，当前 `disabled={!canAcceptComposerAttachment() || uploadingCount() > 0}`。
- `packages/overlay/src/components/ChatComposer.loaders.tsx`（全文件）：已具备 `pendingGoalAfterClose` + `DropdownMenu.Content` `onCloseAutoFocus` 延迟移交模式；下拉菜单项使用 `composer-attachment-menu-item` / `composer-attachment-menu-item--command` 网格布局。
- `packages/overlay/src/components/ComposerReferenceSelector.tsx`（全文件）：内部自建 `anchorRef` 与 `<Popover.Trigger>`；原逻辑把打开时的专家团搜索同步、搜索框聚焦及关闭时的 query/错误清理放在 `onOpenChange` 回调 `updateOpen` 中。
- `packages/overlay/src/components/ChatComposer.controller.tsx`（全文件）：第 66 行 `keepInline` 包含 `references.open()`；因浮层不再属于可折叠的 `.composer-toolbar-options`，不再需要阻断工具栏折叠。
- `packages/overlay/src/components/composer-resizer.ts` 与 `packages/overlay/test/composer-toolbar-layout.test.ts`：工具栏目前包含 `[Work/Mode]`、`[Permission]`、`[Model]`、`[Reasoning]`，既有断点（`520/420` 新建、`420/340` 进行中）仍匹配紧凑防挤压需求，无需破坏既有布局契约。
- `packages/overlay/src/components/ui/Popover.tsx` 与 `@kobalte/core@0.13.11` 源码（`dist/chunk/P4A33SPR.js`、`dist/chunk/YJ7Q7MW3.js`）：
  - `Popover.Root` 原生支持受控 `open` + 外部 `anchorRef` 而不挂载 `Popover.Trigger`；
  - 无 `Popover.Trigger` 时 `context.triggerRef()` 为 `undefined`，故 `onCloseAutoFocus` 默认不会回焦，需显式通过 `returnFocusRef` 处理键盘关闭回焦并用 `onInteractOutside` 区分外部点击；
  - `DropdownMenu.Content` 每次关闭（包括鼠标点击与键盘选中菜单项）均触发 `onCloseAutoFocus`，可稳定承接 `pendingActionAfterClose`。
- `packages/overlay/src/styles/surfaces/composer.02-mentions-toolbar.css` 与 `composer.03-references.css`：全仓 `git grep` 确认 `.composer-reference-selector`、`.composer-reference-trigger`、`.composer-reference-trigger-label`、`.composer-reference-trigger-count` 仅服务于旧常驻工具栏按钮。
- `packages/overlay/src/i18n/en-US.json` 与 `zh-CN.json`：`chat.references.trigger`（`Skills & squads` / `技能与专家团`）、`chat.references.view`、`chat.references.title`、`chat.references.context_title` 等文案已完整存在，无需新增冗余键。

---

## 深度分析与设计方案

### 1. 控制流与关键风险点
1. **程序化打开 `Popover.Root` 时 `onOpenChange` 不触发**
   - **根因**：Kobalte `createDisclosureState` 在外部改变 `open` prop（如 `references.openIt()`）时不会反向调用 `onOpenChange`。若保留原 `updateOpen` 承担目录同步、状态重置和聚焦逻辑，从 `+` 菜单打开将跳过专家团搜索同步与聚焦，外部 `references.close()` 也将漏清理搜索词。
   - **修复**：在 `ComposerReferenceSelector` 中将开闭副作用统一收敛至 `createEffect(on(open, ..., { defer: true }))`，并使用 `Popover.Content` 的 `onOpenAutoFocus` 精准聚焦搜索框（可编辑态）或浮层容器（只读态），彻底消除微任务时序竞态与双路状态漂移。
2. **无 `Popover.Trigger` 时的焦点闭环**
   - **根因**：移除常驻 `<Popover.Trigger>` 后，Kobalte `context.triggerRef()` 为空，按 `Escape` 关闭浮层后焦点会落回 `document.body`。
   - **修复**：由 `ComposerAttachmentLoaders` 暴露容器锚点 ref（`anchorRef`）和 `+` 按钮 ref（`returnFocusRef`）。`ComposerReferenceSelector` 在 `Popover.Content` 监听 `onInteractOutside` 标记外部交互；`onCloseAutoFocus` 仅在非外部点击且非“安装更多”跳转时将焦点平滑归还至 `+` 按钮。
3. **`+` 按钮禁用态解耦**
   - **根因**：原 `ComposerAttachmentLoaders` 将整个 `+` 菜单按钮绑定到 `disabled={!canAcceptComposerAttachment() || uploadingCount() > 0}`。把 `Skills & squads` 迁入 `+` 菜单后，若保留整菜单禁用，会导致：
     - 文件上传期间无法打开 `Skills & squads`、`/goal` 或运行控制；
     - 进行中对话在非 `ready` 瞬间无法查看只读对话上下文/已分配专家团。
   - **修复**：将 `ComposerAttachmentLoaders` 的禁用粒度拆分为：
     - `disabled`（`+` 按钮本身）：`!props.conversationActive && !composerEnabled()`；
     - `attachmentsDisabled`（文件与文件夹上传项及 `<input type="file">`）：`!canAcceptComposerAttachment() || uploadingCount() > 0`；
     - `goalDisabled`（`/goal` 项）：`!composerEnabled()`；
     - `referencesDisabled`（`Skills & squads` 项）：`!props.conversationActive && (!composerEnabled() || busy())`。
   - 同时在 `ComposerReferenceSelector` 内监听 `props.disabled && open()`，确保进入忙碌/禁用态时自动关闭可编辑浮层。

### 2. 文件改动清单
1. `packages/overlay/src/components/ChatComposer.loaders.tsx`
   - 泛化 `pendingGoalAfterClose` 为 `pendingActionAfterClose`。
   - 拆分 `disabled`、`attachmentsDisabled`、`goalDisabled` 并新增 `references` 相关 props：`anchorRef` 回调、`triggerRef` 回调、`onOpenReferences`、`referencesDisabled`、`referencesReadOnly`、`referenceCount`、`referenceContextLabel`、`referenceActivePackageName`。
   - 在「添加文件 / 添加文件夹」之后新增 `Skills & squads` 菜单项（`composer-attachment-menu-item composer-attachment-menu-item--command`），附带本地化数量徽标（可编辑态且数量 > 0）或只读上下文标签（只读态）。
2. `packages/overlay/src/components/ComposerReferenceSelector.tsx`
   - 接收 `anchorRef: Accessor<HTMLElement | undefined>` 与 `returnFocusRef?: Accessor<HTMLElement | undefined>`。
   - 移除内部 `<div class="composer-reference-selector"><Popover.Trigger .../></div>` 与已废弃的 `triggerLabel` / `contextIcon` 按钮逻辑。
   - 将打开/关闭副作用迁移至 `createEffect(on(open, ...))`，并通过 `onOpenAutoFocus` / `onInteractOutside` / `onCloseAutoFocus` 保证可编辑态搜索框聚焦、只读态容器聚焦与 `Escape` 焦点归还。
   - 当 `props.disabled && open()` 时自动收起浮层；`Popover.Content` 补齐 `aria-label`。
3. `packages/overlay/src/components/ChatComposer.tsx` & `packages/overlay/src/components/ChatComposer.controller.tsx`
   - 从 `renderToolbarOptions()` 移除 `<ComposerReferenceSelector>`。
   - 在 `.chat-compose-meta-left` 中将 `<ComposerReferenceSelector>` 挂载于 `<ComposerAttachmentLoaders>` 旁并锚定至 `+` 菜单容器，传入选中数与只读上下文摘要给 `+` 菜单项。
   - 从 `ChatComposer.controller.tsx` 的 `keepInline` 移除 `references.open()`，并清理不再使用的 `toolbarContextIcon`（以及 overflow 关闭时无需再耦合 `references.close()`）。
4. `packages/overlay/src/styles/surfaces/composer.02-mentions-toolbar.css` & `composer.03-references.css`
   - 删除已废弃的 `.composer-reference-selector`、`.composer-reference-trigger`、`.composer-reference-trigger-label` 规则。
   - 将 `.composer-reference-trigger-count` 收敛为 `.composer-reference-menu-count`，新增 `.composer-reference-menu-context` 样式（全部采用设计 token）。

---

## 验证计划与结果

### 静态检查与非 UI 单元测试（全部通过）
- [x] `bun run --cwd packages/overlay typecheck`：退出码 0
- [x] `bun run --cwd packages/overlay check:i18n`：`check:i18n ok (2 locales, 5645 top-level keys)`
- [x] `bun run --cwd packages/overlay check:css-tokens`：`14281 references across 2 documents; 288 global tokens; 119 stylesheets; 812 TS/TSX files` 全部通过
- [x] `bun run --cwd packages/overlay build`：`build:vite` + `check:renderer-surface` 通过
- [x] `bun test packages/overlay/test/composer-toolbar-layout.test.ts packages/overlay/test/composer-mention.test.ts packages/overlay/test/composer-expert-squad-catalog.test.ts`：13/13 通过（54 断言，0 失败）
- [x] `bun run check:module-topology`：0 循环依赖（1950 模块，11128 静态边）
- [x] `bun run check:architecture-index`：21 份文档、87 条本地链接校验通过

### 真实可见桌面浏览器 GUI 视觉与交互验收（`headless: false`，Node.js Playwright）
在隔离 OpenCorvus 服务（`OPENCORVUS_HOME` 独立临时目录 + 本地受控流式模拟模型服务）打开真实可见 Chromium 窗口，完成以下实测并逐张人工审阅截图：
1. **简体中文浅色（`zh-CN`，`1440×900`）**：
   - 新建对话工具栏：`toolbarRefButtons = 0`，左侧仅保留 `+`、`通用`、`完全访问`、`Demo Reasoner Pro`、`默认`，无常驻技能/专家团按钮；
   - 点击 `+` 菜单：展示 `技能与专家团` 菜单项，与「添加支持的文件 / 添加文件夹」左对齐；
   - 点击 `技能与专家团`：`+` 菜单关闭（`plusMenuCount = 0`），浮层精确锚定于 `+` 按钮上方左对齐（`x = 470`），自动聚焦搜索框（`composer-reference-search-input`）；
   - 搜索 `arch` 并勾选技能 `archify`：草稿输入框出现 `@skill("archify") ` 提及胶囊（`mentionPillCount = 1`）；连按两次 `Escape`（先清搜索词再关浮层）后浮层关闭且焦点归还 `+` 按钮（`composer-attachment-menu-trigger`）；
   - 再次打开 `+` 菜单：`技能与专家团` 右侧显示计数徽标 `1`；
   - 发送消息进入进行中对话：工具栏仍无常驻引用按钮（`activeToolbarRefButtons = 0`），`+` 菜单展示 `技能与专家团` 与只读上下文徽标 `通用`，点击后打开只读「对话上下文」浮层并展示首条消息显式引用 `archify`。
2. **英文深色（`en-US`，`1024×760` 窄桌面视口）**：
   - 审阅第一轮深色截图时发现进行中对话的 `Work` 只读上下文标签在深色菜单面上缺少细边框对比度；已补充 `border: var(--oc-border-width) solid var(--border)` 与 `/goal` 视觉一致，重新构建并通过二次截图复核；
   - 进行中对话 `+` 菜单展示 `Skills & squads` + `Work` 徽标；新建对话 `+` 菜单展示 `Skills & squads`，选择技能后复开展示计数徽标 `1`；`1024×760` 下输入框工具栏全程保持单行不挤压、无截断；
   - 全程 `console.error = 0`、`pageerror = 0`。
