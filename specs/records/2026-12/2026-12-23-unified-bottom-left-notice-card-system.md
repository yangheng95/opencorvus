# 统一左下角 Provider 发现提醒与浏览器插件安装提醒为单一卡片体系方案

- **日期**：2026-12-23
- **范围**：`packages/overlay/src/components/ui/RailNoticeCard.tsx`、`packages/overlay/src/components/{App,ProviderDiscoveryBanner,BrowserExtensionInstallPrompt,BrowserExtensionCard}.tsx`、`packages/overlay/src/styles/surfaces/{conn-banner,inspector.05.01-browser}.css`、`packages/overlay/src/i18n/{en-US,zh-CN}.json`、`specs/current/architecture/07-panel.md`
- **关联架构**：[07 — Overlay Panels And Task Evidence](../../current/architecture/07-panel.md)、[本地认证与模型发现通知迁移至左下角悬浮气泡方案](2026-12-20-bottom-left-discovery-bubble-notification.md)、[安装 OpenCorvus 后主动提示用户安装真实浏览器插件方案](2026-12-23-proactive-browser-extension-install-prompt.md)

---

## Recall

- **用户原始要求**：
  > 左下角的provider提醒和安装插件提醒本质上是同一套卡片体系，现在是各做各的。把他们统一起来
- **核心验收指标**：
  1. **单一共享卡片原语与容器（Single Source of Truth）**：新增统一原语 [RailNoticeCard.tsx](../../../packages/overlay/src/components/ui/RailNoticeCard.tsx)（提供 `RailNoticeTray` 容器与 `RailNoticeItem` 统一条目 + 统一向上弹层壳），作为左下角主动提醒的唯一实现；同步删除旧的割裂样式（`.discovery-bubble-*`、`.browser-ext-prompt-*`、`.discovery-popover`、`.browser-extension-popover`），不保留双套样式或兼容层。
  2. **左下角触发区完全一致**：
     - 展开左侧栏时，`BrowserExtensionInstallPrompt` 与 `ProviderDiscoveryBanner` 共同落入同一个无边框浮起卡片容器 `.rail-notice-tray`（宽度 `220px`，与左侧导航行左右对称对齐，双项同时存在时以 `--divider-soft` 极细分隔线衔接，单项时自然收缩为单行卡片，零项或打开设置时完全隐藏）；每一行具备完全一致的高度、图标、语义状态色点（`accent` / `ok` / `warn` / `error`）、单行标题、尾部紧凑色调徽章（如 `安装` / `待加载` / `9`）与关闭 `×` 按钮。
     - 折叠左侧栏时，整个 `.rail-notice-tray` 平滑切换为水平胶囊形态，各项并排排列、以极细竖线分隔，保持底部与输入框/全局停靠栏避让。
     - 左侧项目列表与收件箱滚动区底部避让规则收敛为按结构条目数自动适配（1 项 `48px`、2 项及以上 `86px`），彻底消除原 `156px` 大卡片高度挤压与卡片间隙透出列表的问题。
  3. **向上弹层（Popover）完全一致且互不遮挡**：
     - 两类提醒共用同一 `.oc-popover.rail-notice-popover` 弹层壳（统一宽度 `448px`、圆角、内边距、头部结构 `[Icon] [Title] [Badge]` + 右侧幽灵操作组），并通过 Kobalte `Popover.Root` 的 `getAnchorRect` 统一锚定到 `.rail-notice-tray` 顶部，保证点击任一项展开弹层时绝不遮挡同组另一项，用户可在两项之间直接无缝切换。
     - 浏览器插件弹层由 `RailNoticeItem` 拥有统一顶栏（图标 + 标题 + 状态徽章 + `设置` / `刷新` / `不再提示`），`<BrowserExtensionCard variant="prompt" hideHeader />` 复用单一安装、路径复制、目录打开、下载 `.zip`、加载步骤与标签页展示逻辑，且保留「一键安装」后原地切入等待连接步骤与状态同步。
     - Provider 发现弹层复用全部本地服务商一键接入、原地就绪选用、去认证、外部 MCP（Model Context Protocol，模型上下文协议）一键导入与错误反馈，行样式统一迁入 `.rail-notice-list` / `.rail-notice-row`。
  4. **中英文国际化与全面验收**：同步维护 `zh-CN.json` 与 `en-US.json` 键位对称（移除不再使用的冗余旧卡片键）；`check:css-tokens`、`check:i18n`、`typecheck`、`build`、`check:architecture-index` 与关联纯函数单元测试全部通过；通过 Node.js Playwright 可见浏览器（`headless: false`）在 **Light / `zh-CN`** 与 **Dark / `en-US`** 下覆盖展开侧栏双卡、各自弹层、浏览器插件一键安装状态流转、折叠侧栏水平胶囊及单项关闭的真实交互截图并人工逐张复核。
- **硬约束**：
  - 严格遵守仓库 CSS 设计令牌规范（`check:css-tokens`，明暗对比度 ≥ `4.69:1`），严禁裸颜色/裸字号/裸间距。
  - 单一事实源：彻底消除两套平行的左下角卡片类名、触发器模板与弹层头部实现，不保留旧路径。
  - 禁止新增、修改或运行 UI 自动化测试；界面验证仅通过真实可见浏览器交互与截图人工目视复核。
  - 保护共享工作区内其他并行任务的全部无关未提交修改（提交前仔细核对 `git status` 与分块暂存，绝不混入无关改动，亦不覆盖 `en-US.json` / `zh-CN.json` 其他区域未暂存 hunk）。
- **已读资料与基线实景诊断**：
  - 已通读 `App.tsx`、`ProviderDiscoveryBanner.tsx`、`BrowserExtensionInstallPrompt.tsx`、`BrowserExtensionCard.tsx`、`ui/Popover.tsx`、`utils/browser-extension.ts`、`styles/surfaces/{conn-banner,inspector.05.01-browser,sidebar}.css`、`test/browser-extension.test.ts`、`specs/current/architecture/07-panel.md` 及两份历史方案记录。
  - 已启动隔离服务采集基线实景截图（`01-both-expanded.png`、`02-extension-popover.png`、`03-provider-popover.png`），确认四大视觉与架构割裂点：
    1. 形态割裂：上方 `BrowserExtensionInstallPrompt` 为 `220×114px` 带粗黑实心主按钮的多行矩形卡片，下方 `ProviderDiscoveryBanner` 为 `164×34px` 圆胶囊，宽、高、圆角、字重均不匹配。
    2. 弹层遮挡：点击下方 Provider 胶囊向上展开时，弹层直接盖住上方整张浏览器插件卡片。
    3. 弹层壳与头部分裂：`.browser-extension-popover`（`420px`，无图标头部、`BrowserExtensionCard` 自绘标题）与 `.discovery-popover`（`448px`，带图标头部 + 数量徽章 + 右侧幽灵按钮）各写一套，且浏览器插件弹层打开时按钮与下方卡片的「一键安装」完全重复。
    4. 样式与避让代码重复：`conn-banner.css` 存在两套平行触发器/色点/悬停规则及 3 条硬编码组件类名的高位 `:has()` 滚动避让规则（`40px` / `124px` / `156px`）。

---

## 一、问题根因与影响面分析

1. **直接根因**：
   - `ProviderDiscoveryBanner`（2026-12-20）最初以独立气泡 `.discovery-bubble-*` 设计；`BrowserExtensionInstallPrompt`（2026-12-23）后续叠加到同一容器时采用了独立大卡片 `.browser-ext-prompt-card` 与独立 `.browser-extension-popover`，仅在 `App.tsx` 中用 `.discovery-bubble-stack` 做了物理堆叠，未抽象共享的左下角提醒卡片原语与弹层契约。
2. **公共契约与影响面**：
   - **新增原语**：`packages/overlay/src/components/ui/RailNoticeCard.tsx`（`RailNoticeTray`、`RailNoticeItem`、`RailNoticeTone`）。
   - **受影响组件**：
     - `App.tsx`：以 `<RailNoticeTray id="providerDiscoveryBubbleHost">` 包裹左下角提醒成员（保留宿主 `id` 以兼容任何文档/调试定位，同时以 `.rail-notice-tray` 作为唯一视觉与布局事实源）。
     - `ProviderDiscoveryBanner.tsx`：移除内联 `Popover.Root` / 触发器 / 弹层头模板，改为声明式使用 `<RailNoticeItem>`，保留全部业务状态、操作与 `data-ui` 标识。
     - `BrowserExtensionInstallPrompt.tsx`：移除独立的 3 行卡片模板与自定义弹层壳，改为声明式使用 `<RailNoticeItem>`，保留全部生命周期监控、持久化忽略、自动退场、`data-ui` 标识与一键安装进入等待连接流转。
     - `BrowserExtensionCard.tsx`：新增可选 `hideHeader?: boolean`（仅在 `RailNoticeItem` 托管统一弹层头部时关闭内置重复头；设置页 `variant="settings"` 与右侧停靠栏 `variant="dock"` 行为完全不变）。
   - **受影响样式与文案**：
     - `conn-banner.css`：将底部通知段统一重构为 `.rail-notice-tray` / `.rail-notice-item*` / `.rail-notice-popover*` / `.rail-notice-list` / `.rail-notice-row*`，删除全部旧 `.discovery-bubble-*`、`.browser-ext-prompt-*`、`.discovery-popover`、`.browser-extension-popover` 规则，并将工作区既有未暂存的侧栏滚动区底部避让（`.work-ledger-projects-scroll, .mailbox-panel__body`）收敛为结构化的单项/多项避让规则。
     - `inspector.05.01-browser.css`：精简 `.browser-extension[data-variant="prompt"]` 与统一弹层色调行的衔接间距。
     - `en-US.json` / `zh-CN.json`：更新 `browser_extension.prompt.*` 为精简统一行文案与徽章，新增 `rail_notice.tray_aria_label`，清理已无调用点的旧卡片多行正文键。
   - **排除项**：不涉及后端接口、数据库 schema、SDK 或其他区域（如右下角 RSI 气泡、顶部/底部连接横幅）。

---

## 二、详细设计方案

1. **统一原语（`packages/overlay/src/components/ui/RailNoticeCard.tsx`）**：
   - `RailNoticeTray`：固定定位在左下角侧栏底栏上方，呈现单一无边框浮起卡片（`--surface-satin` + `--shadow-md` + `--oc-radius-medium`）；无子项时通过 `:not(:has(.rail-notice-item))` 自动隐藏；侧栏折叠时平滑切为横向圆角胶囊。
   - `RailNoticeItem`：
     - 统一触发行：左侧 `<Icon size="compact" />` + `6px` 语义色点（`accent` / `ok` / `warn` / `error`）+ 单行截断标题 + 可选尾部色调徽章（`--subtle-2` 底、`--text-strong` 文本，保证双主题高对比）+ 独立同级 `×` 关闭按钮（零嵌套按钮）。
     - 统一弹层锚点：通过 Kobalte `Popover.Root` 的 `getAnchorRect` 定位至所在 `.rail-notice-tray` 外框（回退到自身锚点），`placement="top-start"`、`gutter={8}`、`fitViewport`，确保展开任意一项时弹层均稳妥悬浮于整张底卡正上方，永不遮挡同卡另一项。
     - 统一弹层壳（`.oc-popover.rail-notice-popover`）：宽 `min(448px, 100vw - 24px)`、最大高 `min(420px, 64vh)`；顶部 `.rail-notice-popover__header` 统一展示 `[Icon] [Title] [Badge]` 与右侧幽灵操作区，正文 `.rail-notice-popover__body` 独立纵向滚动。
2. **两类提醒接入统一原语**：
   - **BrowserExtensionInstallPrompt**：
     - 触发行：`icon="web-search"`、`label` 为「浏览器插件 / Browser plugin」、状态色点与紧凑徽章随 `not_installed`（`accent` · `安装 / Install`）、`waiting_connection`（`warn` · `待加载 / Load`）、`connected`（`ok` · `已连接 / Ready`）与 `busy`（`安装中… / Installing…`）实时同步。
     - 弹层头：`真实浏览器插件 / Real Browser Plugin` + 状态 `Badge` + 右侧 `[设置]`、`[↻]`、`[不再提示]`。
     - 弹层体：`<BrowserExtensionCard variant="prompt" hideHeader monitor={monitor} />`，在未安装态展示柔和色调操作行与「一键安装真实浏览器插件」主按钮，安装后原地切换为路径复制、打开目录、下载 `.zip` 与 3 步浏览器加载引导。
   - **ProviderDiscoveryBanner**：
     - 触发行：`icon="inspect"`、`label` 为「本地认证与模型 / Local auth & models」（刚接入就绪时为「`{{provider}}` 已就绪」、错误态为「本地接入失败」）、尾部徽章展示待处理总数（刚接入时展示 `选用 / Use`）。
     - 弹层头：`检测到本地可用模型与认证工具` + 总数 `Badge` + 右侧 `[查看全部 (N)]`、`[全部忽略]`。
     - 弹层体：`.rail-notice-list` 展示统一色调行（服务商项 + 外部 MCP 项）与错误 `Feedback`。

---

## 三、验证计划

1. **静态、构建与单元测试**：
   - `bun run --cwd packages/overlay check:css-tokens`
   - `bun run --cwd packages/overlay check:i18n`
   - `bun run --cwd packages/overlay typecheck`
   - `bun run --cwd packages/overlay build`
   - `bun run check:architecture-index`
   - `bun test packages/overlay/test/browser-extension.test.ts packages/overlay/test/browser-dock.test.ts`
2. **真实可见 GUI 双主题双语言视觉验收（Node.js Playwright `headless: false`，`1480×920 @2x`）**：
   - 启动隔离 `OPENCORVUS_HOME` 本地服务，采集并人工逐张目视复核：
     - **Light / `zh-CN`**：展开侧栏双卡统一托盘、点击浏览器插件展开统一弹层（且不遮挡下方 Provider 行）、弹层内点击「一键安装」原地切入等待连接步骤且底卡徽章同步为「待加载」、直接切换点击 Provider 行展开统一弹层（且不遮挡上方插件行）、折叠侧栏横向融合胶囊态、点击单项 `×` 关闭后自然收拢为单行卡片。
     - **Dark / `en-US`**：展开侧栏双卡统一托盘、浏览器插件与 Provider 两个统一弹层、折叠侧栏胶囊态，核验全量英文无漏译、无截断、明暗对比度清晰且零 `console.error` / `pageerror`。

---

## 四、实施与验收记录

### 4.1 实际改动摘要
- **统一原语**：新增 [RailNoticeCard.tsx](../../../packages/overlay/src/components/ui/RailNoticeCard.tsx)（`RailNoticeTray`、`RailNoticeItem`、`RailNoticeTone`），统一左下角浮起卡片托盘、单行触发器（图标 + 语义色点 + 单行标题 + 紧凑色调徽章 + 同级关闭按钮）、Kobalte `Popover.Root` 托盘级 `getAnchorRect` 向上锚定以及统一 `.rail-notice-popover` 弹层壳与头/体布局。
- **消费者接入与单源收敛**：
  - [App.tsx](../../../packages/overlay/src/components/App.tsx)：以 `<RailNoticeTray id="providerDiscoveryBubbleHost">` 挂载左下角提醒集合。
  - [BrowserExtensionInstallPrompt.tsx](../../../packages/overlay/src/components/BrowserExtensionInstallPrompt.tsx) & [BrowserExtensionCard.tsx](../../../packages/overlay/src/components/BrowserExtensionCard.tsx) & [browser-extension.ts](../../../packages/overlay/src/utils/browser-extension.ts)：完全迁移至 `<RailNoticeItem>`，新增纯函数 `browserExtensionNoticePresentation` 与单测，`BrowserExtensionCard` 支持 `hideHeader` 并在 `variant="prompt"` 未安装态使用统一 `.rail-notice-row` 色调行。
  - [ProviderDiscoveryBanner.tsx](../../../packages/overlay/src/components/ProviderDiscoveryBanner.tsx)：完全迁移至 `<RailNoticeItem>` 与 `.rail-notice-list` / `.rail-notice-row*`，保留全部 `data-ui` 标识与业务能力。
- **样式与国际化清理**：
  - [conn-banner.css](../../../packages/overlay/src/styles/surfaces/conn-banner.css)：以统一 `.rail-notice-tray` / `.rail-notice-item*` / `.rail-notice-popover*` / `.rail-notice-list` / `.rail-notice-row*` 替代旧的两套割裂样式，净删减 `117` 行重复 CSS；侧栏滚动区底部避让规则收敛为按结构项数（1 项 `48px`、2 项及以上 `86px`）。
  - [en-US.json](../../../packages/overlay/src/i18n/en-US.json) & [zh-CN.json](../../../packages/overlay/src/i18n/zh-CN.json)：新增 `rail_notice.tray_aria_label` 与紧凑徽章文案，清理已无调用点的旧多行卡片键。
  - [07-panel.md](../../current/architecture/07-panel.md)：同步更新左下角统一提醒卡片体系的架构契约。

### 4.2 静态检查、构建与纯逻辑单元测试证据
- `bun run --cwd packages/overlay check:css-tokens`：通过（`13860` 处引用、`287` 个全局令牌、`116` 份样式表与 `792` 份 TS/TSX 文件全部合规，暗/亮色对比度均 ≥ `4.69:1`）。
- `bun run --cwd packages/overlay check:i18n`：通过（`2` 套语言包、`5452` 个顶层键一致）。
- `bun run --cwd packages/overlay typecheck`：通过（0 错误）。
- `bun run check:architecture-index`：通过（21 份当前架构文档全部有效）。
- `bun test packages/overlay/test/{browser-extension,browser-dock,wave56-css-token-policy}.test.ts`：**19 pass / 0 fail**（72 次断言）。
- `bun run --cwd packages/overlay build`（`build:vite` + `check:renderer-surface`）：通过。

### 4.3 真实可见 GUI 双主题双语言视觉验收
- 在隔离 `OPENCORVUS_HOME` 与独立本地端口（`127.0.0.1:14931`）通过 Node.js Playwright 有头模式（`headless: false`，`1480×920 @2x`）采集 10 张交互截图并逐张人工目视复核：
  - **展开侧栏双卡统一托盘（`light-zh-01`、`dark-en-01`）**：托盘整体 `x=18, w=220, h=71`（较重构前 `156px` 减少 `85px`），两项宽度完全一致（`212px`）、以 `--divider-soft` 极细分隔线衔接，双语文案与徽章无截断、明暗对比清晰。
  - **统一弹层与零互相遮挡（`light-zh-02`、`light-zh-04`、`dark-en-02`、`dark-en-03`）**：两类弹层同宽 `448px`、底部均精准锚定于托盘上方 `8px`（`bottom=793` vs `tray.y=801`），无论展开浏览器插件还是本地认证与模型，下方另一行提醒始终完整可见且可直接点选切换；两类弹层头部图标、标题、徽章与右侧操作组及内部色调行风格完全统一。
  - **实时一键安装流转（`light-zh-03`）**：在统一弹层内点击「安装」触发真实 `POST /global/browser-extension/install`，弹层原地切入琥珀色「已安装 · 等待加载」状态并展示绿色确认、目录路径、打开目录、下载 `.zip` 与三步引导，同时底卡该行实时同步为琥珀色圆点 +「待加载」徽章。
  - **折叠侧栏与单项收拢（`light-zh-05`、`dark-en-04`、`light-zh-06`）**：折叠侧栏后自动收窄为单条 `32px` 水平悬浮胶囊（两项以极细竖线分隔）；点击关闭插件项后托盘自然收拢为 `38px` 单行卡片，无残余分隔线。`light-zh` 全流程 `0` 控制台错误与 `0` 页面异常。
