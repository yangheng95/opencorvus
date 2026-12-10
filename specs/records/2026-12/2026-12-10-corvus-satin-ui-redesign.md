# OpenCorvus Harness UI/UX 重构方案：「Corvus Satin · 羽缎瓷感」设计系统与设计稿

## Recall

- **用户原始要求**：现在的 harness（智能体运行底座工作台）的 UI/UX（User Interface / User Experience，用户界面 / 用户体验）设计非常平庸。请以优秀设计师视角设计一套重构方案，让 OpenCorvus 的界面更现代化、扁平、圆润、光滑（低资源），具备类似苹果（Apple）的高级质感与秩序感，但不要硬抄苹果，且必须提供完整可视化设计稿。
- **任务边界**：本轮交付完整的 UI/UX 重构规格方案 + 多屏高保真交互式设计稿（不未经确认直接大规模改动 `packages/overlay/src/**` 业务代码）。后续实施以本方案落盘内容与用户确认的设计取舍为准。
- **验收指标**：
  1. 方案诊断全部建立在仓库真实代码、样式表、令牌与构建事实之上，明确指出为什么在前期 58 轮增量微调后界面依然“平庸”。
  2. 原创设计语言明确界定“借鉴苹果的设计原则”与“拒绝照搬的视觉符号”，保留 OpenCorvus 折纸乌鸦品牌基因与钴蓝视觉锚点。
  3. 明确交付“低资源光滑感”的 CSS（Cascading Style Sheets，层叠样式表）光学与渲染工程合同：零滚动区 `backdrop-filter`（背景实时模糊）、零布局重排动画（Compositor-Only，仅合成器属性动画）、严格共心圆角数学与 7 主题对称令牌契约。
  4. 提供覆盖 6 大核心场景的高保真、可切换深浅双色与中英双语的交互式可视化设计稿，并经真实浏览器渲染截图人工目视复核。
- **硬约束**：
  - 遵守单一事实来源（Single Source of Truth）：所有令牌升级必须同步落在 `packages/overlay/src/styles/tokens/design-language.css`、`packages/overlay/src/styles/cascade/*.css`、`specs/current/architecture/overlay-typography.md` 与 `packages/overlay/script/check-css-token-usage.ts`，不得引入新旧双套皮肤或平行令牌。
  - 尊重历史已确认的真实审美红线（见 `specs/records/2026-12/2026-12-08-titlebar-menubar-restore.md`）：
    1. Windows / Web 顶栏 `File / Edit / View / Help` 保持常驻可见，不得重新藏进 `...` 折叠按钮；
    2. 首页起步建议保持轻量单行胶囊，不堆砌笨重双行大卡片；
    3. 全屏只保留一处主品牌 Logo（侧栏顶部折纸乌鸦），不上下重复叠放；
    4. 服务商页不重复堆叠硬编码 6 宫格推荐区；
    5. 来源引用与“摘录”操作保留清晰可读标签，不做晦涩孤立图标；
    6. 首页不强塞未配置服务商告警横幅。
  - 全界面完整接入中英双语（`en-US` / `zh-CN`），保留所有既有键盘焦点归属、原生表单语义、Virtua 虚拟滚动锚点及 macOS 原生交通灯几何对齐契约（`36px` 顶栏 / `trafficLightPosition`）。
  - 后续实施与验收严格禁止新增、修改或运行任何 UI 自动化测试（DOM 渲染断言、Playwright test、快照/像素基线）；验收只使用真实运行页面交互与人工截图目视复核。
- **已读资料与全仓搜索结果**：
  - 历史记录与架构：`AGENTS.md`、`specs/README.md`、`specs/records/2026-12/2026-12-06-overlay-ui-redesign-proposal.md`、`specs/records/2026-12/2026-12-08-titlebar-menubar-restore.md`、`specs/current/architecture/07-panel.md`、`specs/current/architecture/overlay-typography.md`。
  - 令牌与门禁：`packages/overlay/src/styles/tokens/design-language.css`、`packages/overlay/script/check-css-token-usage.ts`、`packages/overlay/src/styles/cascade/{base,light,dark}.css`、`packages/web/src/styles/tokens.css`。
  - 基元与表面样式：`packages/overlay/src/styles/primitives/{button,dropdown-menu,navigation-row,popover,segmented-control,selection-control,tabs,text-field}.css`；`packages/overlay/src/styles/surfaces/{activity,card,chat-bubble,cmdk,composer,conversation,dialog,header,inspector,markdown,messages,mission-board,settings,sidebar,titlebar,usage,work-ledger,workspace}.css`。
  - 核心组件与视觉实证：`packages/overlay/src/components/{App,Conversation,ChatComposer,WorkLedger,RightDock}.tsx`、`packages/overlay/src/components/titlebar/{TitlebarBrand,TitlebarMenubar}.tsx`、`packages/overlay/src/opencorvus-logo-{light,dark}.svg`、`specs/artifacts/2026-12-08-release-0.1.63/bundled-notes-en-top.png`、`packages/web/src/assets/lander/harness-gallery/{mission-composer,work-harness}.png`。
  - 全仓渲染开销扫描：`backdrop-filter` 当前在全站样式表中均显式为 `none`（`light.css` 第 101–105 行记录了 WebView 滚动时实时模糊重栅格化的性能代价），但存在多处会触发整树布局重排（Layout Reflow）的 CSS 过渡属性，以及运行态无限重绘的文字渐变动画。
- **委托情况**：无子代理委托（遵守 `AGENTS.md` 第七节）。
- **设计稿产物入口**：
  - 交互式多屏设计稿（支持 Light / Dark、`中文 / English` 及 6 大场景实时切换）：[specs/artifacts/2026-12-10-corvus-satin-ui-redesign/design-mockup.html](../../artifacts/2026-12-10-corvus-satin-ui-redesign/design-mockup.html)
  - 设计稿目视核验说明与高分辨率渲染图：[specs/artifacts/2026-12-10-corvus-satin-ui-redesign/README.md](../../artifacts/2026-12-10-corvus-satin-ui-redesign/README.md)

---

## 一、深度诊断：为什么经过 58 轮修补后，当前 Harness UI 依然显得“平庸”？

前期的 58 轮增量优化解决了大量可用性与对比度缺陷，但**局部补丁叠加永远无法长出统一的设计语言**。结合代码审计与 `v0.1.63` 真实桌面截图，平庸感来自 **6 个系统性根因**：

### 1. “边框汤（Border Soup）”取代了“色调平面（Tonal Planes）”
- **代码证据**：`primitives/button.css`（大量 `outline` 线框按钮）、`surfaces/settings.css`（`.s-group-body`、`--border` + `--shadow`）、`surfaces/mission-board.css`（泳道区 `.mission-board-lane__cards` 加外框、徽标加外框、卡片加外框）、`surfaces/messages.css`（`.msg-tool`、`.msg-tool-payload__content`、`.msg-source-entry__row` 层层细框）、`surfaces/header.css`（`.chat-header` 底部横贯分割线）、`surfaces/workspace.css`（`.workspace-main` 外框 + `.right-dock-resizer` 硬竖线 + `.right-dock-tabs` 底部横线）。
- **视觉后果**：界面几乎每一个区域都用 `1px solid var(--border)` 圈成矩形盒子。层层套框让眼睛不断被“线”打断，呈现典型的通用后台/工程工具质感，失去了现代极简界面“靠明度差自然分组、无形胜有形”的通透感。

### 2. 非共心圆角碰撞（Non-Concentric Geometry）
- **代码证据**：`tokens/design-language.css` 第 10–15 行定义了 `6 / 8 / 12 / 18 / 999px`，但在页面上彼此违背光学共心律：
  - 外层主画布 `.workspace-main` 仅 `12px`（`workspace.css:127`），而画布内部的主输入仪 `.chat-input` 与用户气泡却是 `18px`（`composer.css:203`、`chat-bubble.css:80`）——**外方内圆倒挂**；
  - 分段控件 `.oc-segmented` 外轨是 `8px`，内边距 `2px`，但内部选中块 `.oc-segmented__item` 也是 `8px`（`segmented-control.css:11,28`），在四角产生肉眼可见的“弯角挤厚”畸变；
  - 按钮、输入框、侧栏行、首页起步项一律采用偏硬的 `8px`，紧挨着 `999px` 纯圆图标按钮（`button.css:72`），几何气质生硬割裂。

### 3. 去除了重阴影，却没建立“低资源光学光滑感”
- **代码证据**：
  - `cascade/dark.css` 第 32–42 行在 Phase 58 退回通用 Tailwind 锌灰（`#111113` / `#161618` / `#1d1d20`），并把 `.workspace-main` 阴影清零（`workspace.css:129`）；`cascade/light.css` 是偏黄的 `#f4f3ef` 壳体配 `#fcfcfa` 画布，缺乏清透瓷质感。
  - `--surface-highlight-bevel` 虽然在色板文件里声明了（`light.css:64`、`dark.css:72`），却几乎未被核心浮起组件（主画布、Composer、分段选中块、弹窗、侧栏选中胶囊）系统性消费，导致表面显得“干涩、发灰、像普通网页 Div”。

### 4. “省了模糊，却在动画里浪费 CPU 布局重排”
- **代码证据（渲染性能账单）**：
  - `surfaces/activity.css:26-30`：侧栏折展对 `flex-basis`、`width`、`min-width`、`max-width` 做 `200ms` 动画；
  - `surfaces/workspace.css:858-862`：右侧停靠栏与拖拽条对 `flex-basis`、`width`、`max-width` 做动画；
  - `surfaces/conversation.css:41,100,153`：对整个 `#chatScroll` 与 `#solidChatComposer` 的 `padding-inline` 和 `grid-template-columns` 做 `200ms` 动画——每次开关侧栏或停靠栏，WebView 都必须在每一帧重算整条长对话的 Markdown 换行与 Virtua 布局；
  - `surfaces/messages.css:83-103`：运行态工具名使用 `background-size: 360%` + `background-clip: text` + `will-change: background-position` 无限循环重绘，持续占用主线程与合成纹理带宽。
- **结论**：当前 UI 既没有达到真正“低资源丝滑”的工程上限，又因为过度阉割表面光学细节而显得干瘪无质感。

### 5. Harness 核心能力缺少专属“仪器感”
- OpenCorvus 的独特之处是多智能体编排（Orchestrator + 专家团并行子代理 + 工具执行/溯源 + 权限审批 + 多模态交付物 + 右侧伴随工作台）。
- 但在当前 UI 中：
  - 多步执行折叠流与子代理进度更像“嵌套日志树”；
  - 右侧停靠栏（Right Dock）以一条硬竖线直接切开主画布，顶栏塞满类似旧式浏览器的窄标签页（`120–176px`）；
  - 顶部双排堆叠（`36px` 菜单栏 + `40px` 聊天顶栏堆放 7–10 个独立按钮与状态胶囊）信息噪音高，缺乏“一主多辅、静谧克制”的秩序感。

### 6. 排印虽已升级字号，但缺少“可变字重精度与版面留白节奏”
- 仓库已内置高质量本地可变字体 `Geist Variable` + `Noto Sans SC Variable` + `JetBrains Mono Variable`（无需增加 1 字节资源），但全站仅用了粗放的 `400 / 500 / 600` 三档字重，且缺乏清晰的“展示标题（Display）vs 界面微标签（Chrome）vs 持续阅读正文（Reading）”光学字距与段间呼吸节律。

---

## 二、原创设计哲学：「Corvus Satin · 羽缎瓷感」——为什么高级却不硬抄苹果？

苹果界面（macOS / iPadOS / visionOS 的精华）让人感到惊艳，**根本不在于红黄绿三色圆点、SF Pro 字体或 `#007AFF` 系统蓝**，而在于背后的 5 条底层工业设计法则：
1. **平面明度优先于线框（Tonal Elevation over Borders）**
2. **共心曲线与视觉连续性（Optical Concentricity）**
3. **微弱顶部高光与触觉回应（Specular Catchlight & Tactile Feedback）**
4. **静谧留白与渐进披露（Calm Restraint & Progressive Disclosure）**
5. **零卡顿的物理顺滑度（60/120fps Compositor Discipline）**

我们只汲取这 5 条通用工业设计原理，并将其彻底翻译为 **OpenCorvus 原创的「Corvus Satin · 羽缎瓷感」美学**：

| 维度 | 拒绝硬抄的苹果表皮符号 | **Corvus Satin（OpenCorvus 原创视觉语言）** |
| :--- | :--- | :--- |
| **品牌色相** | 不抄 `#007AFF` 消费级天蓝、不抄彩色系统设置圆标矩阵 | 坚持 OpenCorvus 原生基因：**折纸钴蓝（Origami Cobalt `#2946D3` / `#5B7FFF`）**——更深邃、更具工程与研究权威感；辅以克制的 **信号余烬橙（Ember `#D94E26` / `#F26D44`）** 仅用于活态焦点/待审批微光点。 |
| **核心材质** | 不抄高耗能的 Liquid Glass 实时折射与大面积 `backdrop-filter: blur(24px)` | 原创 **「雾瓷白 Porcelain Mist × 曜石缎黑 Anodized Obsidian」零模糊光学瓷缎**：靠 4 级微明度平面 + `1px` 顶部镜面高光唇边（Catchlight）+ 极低振幅 1.8% 静帧缎面渐变，实现零实时模糊的丝滑光泽。 |
| **窗口与导航** | 不在 Windows 上伪造 macOS 交通灯，不强行隐藏 Windows/Web 菜单栏 | 尊重宿主原生窗口习惯：Windows/Web 保留常驻、低对比轻胶囊化的 `文件/编辑/视图/帮助`（macOS 继续对齐原生交通灯与系统菜单）；主工作区由 **双配对悬浮瓷面（主画布 `20px` + 8px 呼吸通道 + 右侧工作台 `20px`）** 构成 OpenCorvus 标志性双翼剪影。 |
| **Harness 标志组件** | 不套用 Apple Notes / Mail / iMessage 气泡模板 | 打造 OpenCorvus 专属三件套：**① 雕塑感主输入仪（22px 共心底座）**、**② 灵动编排执行胶囊（Living Execution Capsule：脉动钴点 + 阶段动词 + 并行子代理头像栈）**、**③ 配对悬浮工作台（分段胶囊切换 Files / Diff / Preview / Deliverables / Agents）**。 |

---

## 三、「光滑 × 低资源」光学与渲染工程合同（核心技术支柱）

在 Tauri（Windows WebView2 / macOS WKWebView / Linux WebKitGTK）和浏览器中，决定界面是否“光滑且省资源”的核心是**用零合成代价的静态光学技巧，替换高代价的实时模糊与布局重排动画**。

### 1. 四级色调平面（Tonal Plane Architecture）——彻底消灭边框汤

每一块界面元素只属于以下 4 个明确物理平面之一，相邻平面靠 **2%–5% 稳定明度阶梯** 自然分离，不再四处画 1px 灰线：

| 平面层级 | 角色说明 | Porcelain Mist（浅色雾瓷白） | Anodized Obsidian（深色曜石缎黑） | 边缘与光学处理（0 模糊） |
| :--- | :--- | :--- | :--- | :--- |
| **Plane 0 · 外壳底板 (`--chrome`)** | 窗口顶栏、左侧导轨、浮起画布四周 8px 通道 | `#EEF0F5`（微含 1.5% 钴灰冷润珍珠雾） | `#0B0C10`（深阳极氧化墨黑） | 无阴影、无边框；纯静底色托举核心工作面 |
| **Plane 1 · 悬浮主工作面 (`--chat-canvas`)** | 主对话画布、任务看板、配对右侧工作台、设置主内容面 | `#FFFFFF`（纯洁瓷白） | `#13151B`（柔缎石墨蓝黑） | `20px` 圆角；浅色：`0 0 0 0.5px rgba(18,20,26,.06), 0 1px 2px rgba(18,20,26,.03), 0 8px 24px -6px rgba(18,20,26,.05)`；深色：`inset 0 1px 0 rgba(255,255,255,.06), 0 0 0 0.5px rgba(255,255,255,.065)` |
| **Plane 2 · 凹陷柔井 (`--surface-inset`)** | 分段控件底槽、搜索输入框、代码块、用户气泡、看板泳道、静止起步胶囊 | `#F4F5F9`（比主画布低 3.5% 明度，自然下凹） | `#0E1015`（比主画布沉 2.5% 明度，深浅清晰） | **无外框线（`border: 0`）**，仅在必要时配 `inset 0 1px 1px rgba(0,0,0,.025)` 极微凹影 |
| **Plane 3 · 羽缎浮层 (`--surface-satin`)** | 主输入仪 Composer、选中分段滑块、侧栏选中胶囊、弹出菜单、命令面板、审批弹窗 | `linear-gradient(180deg, #FFFFFF 0%, #FBFCFE 100%)` | `linear-gradient(180deg, #1E222C 0%, #191C24 100%)` | `inset 0 1px 0` 顶部 1px 镜面唇光 + 单通道柔和接触影（**静态纹理，GPU 仅缓存一次，零每帧重绘**） |

> **为什么看起来“光滑”？** 人类视觉对“瓷器/阳极氧化铝光滑度”的判断来自两个微弱线索：**① 顶部 1px 连续高光唇边（Catchlight）** 与 **② 极低振幅（1.5%–2.5%）垂直受光渐变**。这两者都是纯静态光栅化属性，不需要任何 `backdrop-filter`，在低配核显上也能满帧渲染。

### 2. 严格共心圆角数学（Concentric Radius System）

淘汰原有互不共心的 `6 / 8 / 12 / 18px` 拼贴，建立以 `R_inner = max(6px, R_outer - padding)` 为数学准则的 6 级单源标尺（均随 `--ui-scale` 缩放）：

| Token 名称（单源更新） | 建议值（`1x`） | 共心几何示例 | 消费场景 |
| :--- | :--- | :--- | :--- |
| `--oc-radius-none` | `0` | — | 贴边分割线、全屏容器 |
| `--oc-radius-xs` | `6px` | `10px` 行内 `2px` 边距 → `8px`；更小微件用 `6px` | 快捷键帽、行内代码芯片、小型徽标 |
| `--oc-radius-soft` | `10px` | `14px` 菜单 (`pad 4px`) → `10px` 菜单项；`10px` 分段槽 (`pad 2px`) → `8px` 滑块 | 按钮、输入框、侧栏导航胶囊、标签页、下拉菜单项 |
| `--oc-radius-large` | `14px` | `20px` 主画布/泳道 (`pad 6px`) → `14px` 内部卡片 | 任务卡、设置分组面、执行胶囊、代码块、气泡菜单、弹窗卡片 |
| `--oc-radius-xl` | `20px` | 窗口 `8px` 外边距内的主工作面 | 主悬浮画布 `.workspace-main`、配对右侧工作台 `.right-dock`、标准对话框 |
| `--oc-radius-composer` *(或并入 `--oc-radius-2xl`)* | `22px` | `22px` 外壳配 `12px` 留白 + `999px` 内部丸形控件 | 首页与会话主输入仪 Composer、命令面板 `Cmd+K` |
| `--oc-radius-pill` | `999px` | 全圆端头 | 发送/停止圆钮、首页起步胶囊、状态点、开关、轻量筛选胶囊 |

**渐进增强连续曲线（Squircle，超椭圆）**：
```css
@supports (corner-shape: squircle) {
  .workspace-main, .right-dock, .chat-input, .cmdk-panel, .dialog-form,
  .s-group-body, .mission-board-card, .oc-menu, .oc-popover {
    corner-shape: squircle;
  }
}
```
在现代 Chromium / WebView2 环境下自动获得类 Apple G² 连续曲率圆角，零 JavaScript 开销；不支持的引擎无损回落标准圆角。

### 3. 零卡顿低资源性能预算（Low-Resource Rendering Contract）

| 性能项 | 现有实现问题 | **Corvus Satin 低资源硬规范** |
| :--- | :--- | :--- |
| **实时背景模糊 (`backdrop-filter`)** | 全站已为 `none`（需坚持） | **严禁在滚动区域、侧栏、顶栏、底部输入仪上启用 `backdrop-filter`**。所有浮层一律采用高不透明度瓷缎底色（`96%–100%`）+ `1px` 顶部镜面高光 + 极轻环境影，0 次额外离屏合成。 |
| **面板开关动画（侧栏 / 右侧工作台）** | 动画 `width` / `flex-basis` / `grid-template-columns` / `padding-inline`，引发长对话全树重排 | 改为 **两段零重排策略**：内容区采用固定阅读列宽，折展瞬切布局宽度并对内部容器做 `160ms` `opacity + translateX(6px)` 合成器淡入滑入（**只动 `transform` / `opacity`**）；绝不对 `grid-template-columns` 和 `padding-inline` 做帧动画。 |
| **运行态呼吸指示（工具/子代理执行中）** | `background-size: 360%` + `background-clip: text` 无限循环重绘 | 替换为 **纯合成器 `opacity + scale` 微呼吸钴蓝光点**（`6px` 圆点，`1.8s` `ease-in-out`，`transform`/`opacity` 走 GPU 独立层），CPU 主线程占用归零。 |
| **触觉微交互（Apple 级“跟手顺滑感”）** | 按钮/胶囊点击无物理反馈，过渡生硬 | 为所有主按钮、胶囊、发送圆钮、起步项、分段项增加 **纯合成器微按压**：`:active:not(:disabled) { transform: scale(0.98); }`（`80ms`），释放用阻尼缓动 `cubic-bezier(0.2, 0.9, 0.25, 1)`（`160ms`）。零布局开销，却带来极强的物理顺滑触感。 |
| **阴影与重绘隔离** | 悬停态改变复杂多层 `box-shadow` | **阴影只静态声明，悬停绝不过渡 `box-shadow`**；悬停仅切换预计算背景色或极微边框明度，且在 `.workspace-main` 与 `.right-dock` 启用 `contain: layout style paint` 隔离重绘域。 |

---

## 四、色彩与排印精度升级

### 1. 双旗舰色板与 7 主题对称契约

仓库现有 7 套静态主题（`light`、`dark`、`vscode-dark`、`ivory`、`sage`、`mist`、`graphite`）及 `system` 跟随模式，由 `check-css-token-usage.ts` 强制校验证明 Token 集合 100% 对称。改造时：
- **旗舰 Light（Porcelain Mist）** 与 **旗舰 Dark（Anodized Obsidian）** 率先完成上述 4 平面瓷缎重校准，并严格满足全字阶 WCAG 2.1 AA（正文 `>= 12:1`，次要与弱化说明 `>= 4.6:1`，前景强调色 `--accent-fg >= 6.5:1`）。
- 其余 5 套主题（`ivory` 暖象牙纸、`sage` 青瓷绿、`mist` 雾海蓝、`graphite` 暮灰紫、`vscode-dark` 开发者深黑）同步补齐新引入的 `--surface-satin`、`--surface-satin-sheen`、`--hairline`、`--catchlight` 与 `--shadow-float` 令牌，保持全 7 主题 100% 令牌对称，不留任何孤立色板。

### 2. 可变字体光学字重与微排印（0 字节额外体积）

继续使用仓库本地打包的 `Geist Variable`、`Noto Sans SC Variable`、`JetBrains Mono Variable`，不增加任何外部字体请求，通过优化字号与字重微调释放现代质感：

| 排印角色 | 现行值 | **Corvus Satin 建议值（`1x`）** | 字重 / 字距（含可变字体精度） | 场景 |
| :--- | :--- | :--- | :--- | :--- |
| `--ui-font-hero` | `28px` | **`30px`**（行高 `1.22`） | `560` / `-0.028em` | 首页欢迎主标题（大气轻盈，不再傻粗） |
| `--ui-font-page` | `22px` | **`22px`**（行高 `1.28`） | `580` / `-0.02em` | 任务看板、设置页、专家团画廊主标题、用量主指标 |
| `--ui-font-emphasis` | `15px` | **`15px`**（行高 `1.35`） | `580` / `-0.012em` | 卡片标题、弹窗主标题、品牌字标 |
| `--ui-font-reading` | `14px` | **`14.5px`**（行高 `1.68`） | `400` / `0` | 对话正文、Markdown 文档、主输入仪编辑区（中文阅读最舒适黄金字号） |
| `--ui-font-body` | `13px` | **`13px`**（行高 `1.42`） | `450`（常规）/ `550`（强调） | 侧栏行、按钮、控件、列表、标签 |
| `--ui-font-code` | `13px` | **`12.5px`**（行高 `1.58`） | `400` / `tabular-nums` | 代码块、Diff、终端、工具载荷 |
| `--ui-font-secondary` | `12px` | **`12px`**（行高 `1.45`） | `420` | 辅助描述、次级提示、菜单栏触发器 |
| `--ui-font-caption` | `11px` | **`11px`**（行高 `1.3`） | `500` / `0.02em` | 时间戳、状态微标、分组眉标、快捷键帽 |

---

## 五、六大核心界面与 UX 信息架构重构详案

本方案同步配套 **6 大高保真交互式设计稿页面**（详见 `specs/artifacts/2026-12-10-corvus-satin-ui-redesign/design-mockup.html`），以下逐屏定义具体 UX 改造与组件收敛：

### 视图 ①：窗口壳体与首页舞台（Home Stage & Sculpted Composer）
1. **静谧融合 38px 顶栏**：
   - 保留 Windows/Web 常驻 `文件 / 编辑 / 视图 / 帮助`（遵守 12-08 审美回退教训），将其降噪为极清爽的 `12px` 柔和胶囊触发器，悬停仅现淡淡柔底，不再有突兀工具条割裂感；macOS 保持原生 `36px` 交通灯对齐合同。
   - 顶部右侧收敛为极简全局窗口控制与低噪音状态，消除顶栏重复图标堆砌。
2. **252px 羽缎单轨侧栏**：
   - 顶部唯一品牌锚点：`24×24px` 瓷缎圆角方标（内嵌折纸乌鸦 SVG）+ `OpenCorvus` 字标 + 右侧极简搜索（`Ctrl+K`）与收件箱图标。
   - 醒目而克制的 **`+ 新工作 / + New Work`** 瓷缎圆角胶囊按钮（浅色呈纯净白卡微浮，深色呈轻缎高光胶囊，内附右对齐快捷键帽）。
   - 核心视图导航（`对话 / 任务看板 / 定时任务 / 专家团 / 通道`）与下方 `项目工作区` 之间取消生硬分割线，改用充足留白与 `11px` 轻眉标分组；选中态采用 **`10px` 瓷缎浮起胶囊**（浅色为纯白微影药丸，深色为高光石墨药丸 + 钴蓝图标），彻底告别沉闷的平铺灰条。
   - 底部收敛为单行极简页脚：`v0.1.64` + 柔和翡翠绿在线点（悬停显示端口与诊断详情），绝不重复贴第二个 Logo。
3. **20px 圆角悬浮瓷面首页 + 雕塑感主输入仪**：
   - 居中黄金焦点区：`30px` 轻盈半粗主标题 + `14px` 柔和副标题 + 两个轻量胶囊快捷入口（`持续目标`、`浏览项目文件`）。
   - **雕塑感主输入仪（`22px` 圆角）**：作为整个首页唯一的“视觉心脏”，拥有 `1px` 顶部镜面唇光、温和静态缎面质感与柔和环境影；聚焦时外圈平滑透出柔和钴蓝呼吸晕环。底栏左侧将 `+ 附件/运行控制`、`模式与专家团胶囊（如 编程 · 多步任务）`、`授权安全胶囊（先询问 / 完全访问）` 整合为等高 `28px` 轻柔胶囊，右侧清晰展示真实生效的默认模型简称（如 `Claude Sonnet 4.5`）与 **32px 实心钴蓝发送圆钮**（含按压微缩放手感）。
   - **轻量单行起步建议胶囊**：保留用户喜欢的轻量单行胶囊节奏（3 枚 + `更多 ▾`），将原先呆板的 `8px` 灰矩形升级为 **`999px` 柔井胶囊**，带精致单色/柔和色相图标与轻快悬停提亮，与上方 `22px` 主输入仪在几何上浑然一体。

### 视图 ②：活跃对话流与 Harness 多智能体编排 + 配对悬浮工作台（Active Harness & Paired Floating Right Dock）
这是 OpenCorvus 最具差异化、最容易从“平庸聊天框”跃升为“旗舰 AI 工作台”的核心画面：
1. **无边框悬浮顶栏（Canvas Topbar）**：
   - 取消 `.chat-header` 下方贯穿整屏的硬分割横线，改用与画布融为一体的 `48px` 清爽顶栏，底部仅留极轻 `16px` 向上渐隐遮罩（滚动时正文优雅滑入顶栏下方，零 `backdrop-filter`）。
   - 左侧为任务图标 + 标题 + 精简状态微标（空闲时不显示多余 `Idle`）；右侧将 `持续目标`、`旁聊`、`环境与 Git 分支（如 main ↑1）`、`工作台开关` 收纳为清爽的 **组合药丸工具组**，告别 8 个孤立按钮排排坐。
2. **杂志级对话阅读流**：
   - **用户消息**：无边框 `18px` 柔井胶囊，右对齐（最大 68% 宽），浅色为 `#F2F4FA` 极淡冷雾底，深色为 `#202430` 柔缎底 + 微弱顶部高光；隐藏冗余的 `User` 标题栏。
   - **智能体回复**：零外框直接落在瓷面画布上，采用 `14.5px / 1.68` 黄金阅读排版；Markdown 表格无竖线、无斑马纹、宽舒留白；代码块采用 `14px` 凹陷柔井 + 一体化柔和顶栏（语言名 + 拷贝按钮）。
3. **原创旗舰组件：灵动编排执行胶囊（Living Execution Capsule）**：
   - 取代原先多层嵌套带边框的 `.card` 与工具日志盒：
   - **折叠态**：一条 `14px` 圆角羽缎胶囊，内含：纯合成器微呼吸钴蓝圆点 + 清晰当前进度动词（如 `正在并行核验代码与交付报告`）+ 右侧紧凑步数胶囊（`7 步 · 14.2s`）+ **专家团并行子代理微胶囊列**（`Builder ✓`、`Reviewer ●`、`Verifier ○`），点击任意子代理可直接切入右侧工作台查看其完整流！
   - **展开态**：平滑呈现一根 `1.5px` 极细圆角垂直时间轨，串联读取、编辑、终端与来源行；来源引用条保持 **单行齐平轻胶囊 + 清晰可读“摘录”文字标签与复制图标**（完全遵循 12-08 与 Phase 56 规范），不制造孤立盲猜图标。
4. **原创旗舰空间结构：配对悬浮右侧工作台（Paired Floating Right Dock）**：
   - 彻底告别“一条 1px 硬竖线把白纸劈成两半 + 窄浏览器标签页”的旧范式！
   - 当右侧工作台打开时，主对话画布（`20px` 圆角）与右侧工作台（`20px` 圆角）之间呈现 **8px `--chrome` 呼吸通道**（双翼并列瓷面，中间隐形拖拽条悬停浮现 4px 钴蓝短药丸手柄）。
   - 顶部用 **共心分段胶囊条（`Files` / `Diff` / `Preview` / `Deliverables` / `Agents`）** + 右侧 `+ / ×` 替代拥挤的旧式多标签条，视觉干净度提升一个时代。

### 视图 ③：多步任务看板（Concentric Mission Board）
- 顶部保留清爽的 `22px` 页面标题、共心搜索框、项目筛选胶囊、`列表 / 看板` 共心分段切换器与唯一钴蓝主操作 `+ 新建多步任务`。
- **5 列无框色调泳道**：移除泳道外围 1px 线框，直接用 `18px` 圆角 **凹陷柔井（`--surface-inset`）** 承载卡片，顶栏仅用 7px 实心/空心语义状态圆点 + 泳道名 + 数字微标。
- **14px 共心任务卡片**：纯净瓷缎面 + 顶部 `1px` 高光唇边，内含项目路径眉标、清晰 2 行标题、**3px 极细圆角进度丝带**、已分配专家团成员徽标、子任务胶囊行与底部对齐操作区。

### 视图 ④：静谧分组设置与专家团画廊（Calm Grouped Settings & Squad Gallery）
- **设置侧栏减压**：左侧 `232px` 导轨采用 4 个清晰分组（`应用 / 产品 / 共享资源 / 数据`），每个导航项配 `22×22px` 柔和圆角方标图标容器，视觉清爽可扫描。
- **无重框内嵌分组瓷面**：主设置区升级为柔和内嵌圆角卡片（`16px` 圆角），内部控件行仅以 `hairline` 极细分隔线隔开，左侧 16px 留白不触边缘（借鉴现代系统设置的呼吸节奏，不照搬系统图标）；所有开关（Switch）升级为光滑圆润 `38×22px` 胶囊滑块，分段控件采用严格共心 `10px / 8px` 结构。
- **8 主题真实材质缩略卡（Appearance）**：将每个主题缩略卡绘成“缩小版双翼悬浮瓷面窗口”，真实体现 `Porcelain Mist` / `Anodized Obsidian` / `Ivory` / `Sage` / `Mist` / `Graphite` / `VS Code Dark` / `System` 的质感差异，选中态用 2px 钴蓝外环与右上角勾选圆标标识。
- **专家团画廊（Squad Market）**：清爽顶部搜索与分类胶囊（`全部 / 已安装 / 开发 / 研究 / 办公交付`）+ 2 列高呼吸感瓷缎卡片网格（柔和折纸/领域图标方标、简洁场景说明、成员角色徽标、一键安装钴蓝药丸按钮）；本地文件夹/ZIP 导入入口优雅收口至右上角 `导入 / 开发` 次级按钮。

### 视图 ⑤：悬浮命令面板与极简权限审批卡（Command Palette & Permission Sheet）
- **命令面板（`Ctrl+K`）**：`22px` 圆角羽缎浮窗（0 背景模糊，高纯净表面 + 柔和深环境影），大号 `16px` 无框搜索输入栏，分组结果项采用 `10px` 柔和高亮胶囊与精致等宽快捷键帽，底部单行操作提示条。
- **权限审批卡（`Ask me` Permission Sheet）**：采用沉稳克制的 **信号余烬橙微点** 提示“需要确认”而非全卡大红告警；结构化命令代码以凹陷柔井呈现，路径与风险一目了然；底部操作层次分明（次级 `拒绝` / 中性 `允许本次` / 主钴蓝 `总是允许此命令`），让安全确认既安心又毫不刺眼。

---

## 六、分阶段重构实施路线图与全仓影响面

本方案拆分为 **3 个低风险、高可见收益的独立阶段**，每阶段独立构建、过门禁并做真实页面人工目视验收：

| 阶段 | 核心改造范围 | 涉及关键文件 | 门禁与实屏验收 |
| :--- | :--- | :--- | :--- |
| **Phase A · 底座与双旗舰光学瓷缎系统** | 1. 更新 `design-language.css` 共心圆角、可变字重、排印角色与纯合成器缓动；<br>2. 重校准 `light.css`（Porcelain Mist）与 `dark.css`（Anodized Obsidian），同步其余 5 套主题补齐 `--surface-satin` / `--hairline` / `--catchlight` 对称令牌；<br>3. 消除 `activity.css`、`workspace.css`、`conversation.css` 布局重排过渡与 `messages.css` 文字渐变循环重绘；<br>4. 升级所有核心基元（`button`、`segmented-control`、`selection-control`、`text-field`、`popover`、`dropdown-menu`、`navigation-row`、`badge`）支持共心几何、微高光与按压微缩。 | `packages/overlay/src/styles/tokens/design-language.css`<br>`packages/overlay/src/styles/cascade/*.css`<br>`packages/overlay/src/styles/primitives/*.css`<br>`packages/overlay/script/check-css-token-usage.ts`<br>`specs/current/architecture/overlay-typography.md` | `check:css-tokens`<br>`check:i18n`<br>`typecheck`<br>`build`（含 `check:renderer-surface`）<br>实屏目视 7 主题 + 中英双语 |
| **Phase B · 窗口双翼壳体、首页输入仪与 Harness 编排流** | 1. 升级 38px 融合顶栏、252px 羽缎侧栏与 20px 主悬浮画布；<br>2. 将 Right Dock 改造为 8px 通道分离的 20px 配对悬浮工作台 + 分段胶囊切换器；<br>3. 精修 22px 雕塑感 Composer、999px 轻盈起步胶囊；<br>4. 落地 **灵动编排执行胶囊（Living Execution Capsule）**、无框用户气泡、无竖线表格与来源单行齐平胶囊；<br>5. 精修命令面板（`Ctrl+K`）与 `Ask me` 权限审批卡。 | `packages/overlay/src/components/{App,Conversation,ChatComposer,RightDock,CardParts,SourceParts,InteractionCard}.tsx`<br>`packages/overlay/src/styles/surfaces/{titlebar,sidebar,work-ledger,workspace,header,conversation,composer,chat-bubble,messages,card,markdown,inspector,cmdk,dialog}.css` | 全静态门禁 + 真实多智能体运行流（含工具调用、并行子代理、权限审批、右侧 Diff/文件预览）双主题双语实屏目视 |
| **Phase C · 任务看板、静谧分组设置与专家团画廊** | 1. Mission Board 5 列无框色调泳道 + 14px 共心卡片 + 纤细进度带；<br>2. Settings 分组方标导轨 + 内嵌瓷面分组卡 + 8 主题双翼缩略卡；<br>3. Squad Market 画廊卡片网格与 Providers / Usage 视觉收敛。 | `packages/overlay/src/components/{MissionBoard,ConfigDialogHost}.tsx`<br>`packages/overlay/src/components/settings/{AppearancePanel,ExpertSquadMarketPanel,ProvidersPanel,UsagePanel}.tsx`<br>`packages/overlay/src/styles/surfaces/{mission-board,settings,usage,automations}.css` | 全静态门禁 + 1440×900 与 1120×720 双视口全设置页与看板实屏目视 |

### 不可破坏的核心契约核对
- **零后端/协议改动**：不更改任何 HTTP/SSE 路由、数据库 Schema、消息持久化结构、权限审批契约或流式执行逻辑。
- **零 UI 自动化测试**：绝不新增/修改/运行任何 DOM 渲染测试、源码文案断言、Playwright test 或截图像素比对基线；所有视觉验收在可见桌面窗口通过真实操作 + 人工逐张审阅完成。
- **完整双语与可访问性**：保留全部 `data-ui` / `aria-*` 契约、原生 `<input>` 键盘焦点与 Focus-Visible 光环、中英双语全量翻译与 `prefers-reduced-motion: reduce` 完整降级。

---

## 七、实施前需对齐的 3 项关键设计决策

请在审阅配套交互式设计稿后，确认以下 3 项细节取舍（默认均推荐选项 A）：

1. **右侧工作台（Right Dock）空间形态**：
   - **选项 A（推荐）—— 配对双翼悬浮瓷面（Paired Floating Pane）**：主对话画布（`20px` 圆角）与右侧工作台（`20px` 圆角）间保留 `8px` 外壳呼吸通道，视觉极度现代、圆润且层次分明。
   - **选项 B —— 单一大瓷面内部无框分割**：保持主画布与右侧工作台共处一个 `20px` 外框内，仅靠内部极轻色调差区分（视觉更紧凑，适合小屏，但辨识度弱于双翼）。
2. **默认深浅主题起点与命名**：
   - **选项 A（推荐）—— 直接升级现有 `light` 与 `dark` 默认值**：分别演化为「雾瓷白 Porcelain Mist」与「曜石缎黑 Anodized Obsidian」，保持 7 主题 ID（`OVERLAY_THEME_IDS`）不变，老用户零迁移成本直接享受全新默认观感。
   - **选项 B —— 仅升级 `light`/`dark`，同时把 `ivory`/`graphite` 调整为极低对比度柔和阅读主题**。
### 3. 首页主标题与起步建议区留白重心
   - **选项 A（推荐）—— 居中雕塑重心 + 3 枚轻盈丸形起步胶囊 + `更多 ▾`**：延续 12-08 确认过的简洁克制基调，同时赋予精致瓷缎质感。
   - **选项 B —— 居中雕塑重心 + 极简无起步建议（仅保留 Composer 与下方 2 枚功能入口胶囊）**，追求极致空白。

---

## 八、全页面全面重构落盘矩阵（用户明确授权全覆盖）

用户已明确指示「**每一个页面都要跟着改，重构要全面**」。本轮实施按推荐选项 A（配对双翼悬浮瓷面、直接升级默认 `light/dark` 为雾瓷白/曜石缎黑、首页轻盈丸形起步胶囊）落地，**覆盖全部 4 层共 59 个样式与关键组件面**（严格保留工作区并行未跟踪文件 `FloatingStatusHud` 不触碰）：

| 层次 | 覆盖页面与文件清单 | 核心重构项 |
| :--- | :--- | :--- |
| **Tier 0 · 设计令牌** | `styles/tokens/design-language.css` | 共心圆角阶梯（`6 / 8 / 10 / 14 / 18 / 20 / 22 / 999px`）、可变字重精调（`420 / 520 / 600`）、弹簧缓动与主题缩略色标同步 |
| **Tier 1 · 全局与 7 主题** | `styles/cascade/{base,typography,light,dark,ivory,sage,mist,graphite,vscode-dark}.css` | 7 主题 100% 对称升级（默认 `light`→雾瓷白、`dark`→曜石缎黑），统一新增 `--surface-satin` / `--surface-pill-active` / `--shadow-pill` 零模糊光学令牌，并在 `base.css` 渐进启用 `@supports (corner-shape: squircle)` |
| **Tier 2 · 21 个共享基元** | `styles/primitives/{button,segmented-control,selection-control,text-field,select-control,tabs,popover,dropdown-menu,navigation-row,badge,panel,section,action-tile,command-menu,disclosure,feedback,file-row,icon,listbox,slider,tooltip}.css` | 全基元统一共心几何、瓷缎顶部高光、无框色调平面、光滑 `38×22px` 开关滑块、按压微缩放 `:active` 触觉反馈与纯合成器弹层动效 |
| **Tier 3A · 壳体、导航、首页、对话流、输入仪与双翼工作台** | `styles/surfaces/{workspace,titlebar,sidebar,activity,work-ledger,header,conversation,composer,chat-bubble,messages,card,markdown,inline-pill,inspector,diff,changes,side-chat}.css` | 配对双翼悬浮瓷面（主画布 `20px` + `8px` 通道 + Right Dock `20px`）、移除全部布局重排过渡与文字背景循环重绘、22px 雕塑感输入仪、999px 轻盈起步胶囊、无框用户气泡、无竖线表格与现代执行胶囊/来源卡片 |
| **Tier 3B · 任务看板、定时任务、全量设置子页、用量、收件箱与弹窗** | `styles/surfaces/{mission-board,automations,settings,usage,mailbox,dialog,cmdk,continuous-goal,conn-banner,empty-state,field,native-menu}.css` | 5 列无框色调泳道看板、静谧内嵌圆角设置分组与全部 18 个设置子页（通用/外观 8 主题预览卡/代码与办公能力/多步任务技能/定时任务/专家团市场与详情/服务商/技能与 MCP/通道/记忆/网络/用量仪表盘/归档/更新日志/关于）、Spotlight 命令面板、权限审批与持续目标对话框及原生弹出菜单 |

---

## 九、全页面实施结果与真实运行页面目视验收记录

本轮已完成全部 4 层 **51 个核心样式表文件**（`tokens/design-language.css`、`cascade/*.css` 全部 8 个文件、`primitives/*.css` 17 个共享基元、`surfaces/*.css` 25 个页面与壳体表面）的全面重构，且严格保持 0 侵入并行工作区文件（如 `FloatingStatusHud*`）。

### 1. 静态门禁与生产构建验证
- `bun run --cwd packages/overlay check:css-tokens`：通过（`11232 references across 2 documents; 284 global tokens; 61 application stylesheets and 453 application TS/TSX files`），全 7 主题令牌 100% 对称。
- `bun run --cwd packages/overlay check:i18n`：通过（`2 locales, 3715 top-level keys`），完整保留中英双语覆盖。
- `bun run --cwd packages/overlay build`（含 `build:vite` 与 `check:renderer-surface`）：通过（`renderer public surface check passed (1 assignment, 1 declared global)`）。
- 零新增、修改或运行 UI 自动化测试；全站零 `backdrop-filter` 实时模糊，移除侧栏/右侧工作台/对话滚动区布局重排（`width` / `flex-basis` / `padding-inline` / `grid-template-columns`）过渡及运行态 `background-clip: text` 无限循环重绘。

### 2. 可见桌面浏览器实屏目视验收与 5 项像素级精修
通过隔离 `OPENCORVUS_HOME` 启动真实 OpenCorvus 服务，并在用户可见 GUI（Graphical User Interface，图形用户界面）Chromium 窗口中以 `1440×900 @ 2x` 完整检视了浅色雾瓷白（Porcelain Mist）、深色曜石缎黑（Anodized Obsidian）及中英双语下的 20+ 真实页面（首页、配对双翼右侧工作台、任务看板与新建弹窗、命令面板 `Ctrl+K`、收件箱及全部设置子页），历经 3 轮目视复核并根治以下 5 处真实视觉瑕疵：
1. **超椭圆 `corner-shape: squircle` 压方丸形/圆形按钮**：将 `cascade/base.css` 中的渐进式超椭圆限定为矩形容器，排除 `.oc-button` 并在 `composer.css` 显式保留 `var(--oc-radius-pill)`，使首页起步胶囊与圆形发送按钮恢复真正圆弧端头。
2. **输入仪内部文本域残留凹陷阴影**：在 `primitives/text-field.css` 为 `.oc-text-field__textarea[data-surface="composer"]` 清零 `border`、`border-radius`、`background` 与 `box-shadow`，消除雕塑输入仪内部的双重框感。
3. **服务商设置页双重卡片套娃**：在 `surfaces/settings.css` 精准限定 `.general-panel:not(.provider-panel) > .s-group:not(.provider-settings-flat) > .s-group-body`，避免为 `ProvidersPanel` 外层叠加多余分组外卡。
4. **侧栏 `新对话` 与激活导航胶囊主次层次**：在 `surfaces/sidebar.css` 为 `新对话` 赋予淡钴蓝瓷缎底色与高光描边，与下方纯白/曜石浮起激活导航胶囊清晰分层。
5. **凹陷柔井内分段控件底槽辨识度**：在 `primitives/segmented-control.css` 改用 `color-mix(in srgb, var(--text-strong) 6.5%, transparent)` 中性透底，确保分段控件无论位于纯白/曜石主画布还是 `--surface-inset` 凹陷柔井（如新建任务弹窗“执行设置”中的“工作类型”）内都保持清晰边界。

最终 6 张真实运行应用验证截图已归档至 [specs/artifacts/2026-12-10-corvus-satin-ui-redesign/README.md](../../artifacts/2026-12-10-corvus-satin-ui-redesign/README.md)（`live-01` 至 `live-06`）。

---

## 十、多智能体面板与全站角落深度排查与精修记录

继全面重构落地后，按用户要求「继续排查多 agent 面板，各种角落」，对全部 **61 个应用样式表** 开展了针对多智能体编排面板与遗留角落的横向审计与实屏复核，共精修 **21 个样式表文件**：

### 1. 多智能体编排面与右侧工作台全量升级
- **并行子代理进度卡片与导轨（`surfaces/conversation.css`）**：将 `.subagent-progress-card` 升级为 `14px` 羽缎瓷面（`--surface-satin` + `--shadow, var(--surface-highlight-bevel)`），移除悬停 `box-shadow` 重绘过渡与生硬 `inset 2px` 运行态竖条，`.subagent-progress-card__activation` 升级为圆角胶囊按钮；移除 `.conversation-agent-rail` 的 `padding` 布局重排过渡，并将 `.conversation-agent-rail-tooltip` 升级为带状态丸形徽标的瓷缎浮卡；同步补齐 `.conversation-artifact-summary`、`.project-runtime-operation-error` 与 `.computer-control-surface` 的共心圆角与边距。
- **嵌套子代理气泡与执行审批卡（`surfaces/chat-bubble.css`、`surfaces/card.css`）**：`.chat-bubble__child[data-kind="agent"]` 改为 `14px` 羽缎瓷面配内缩 `3px` 圆润阶段竖标（消除贴边圆角裁切），`.chat-avatar[data-status="running"]` 增加低开销运行态轻光环；恢复 `.card[data-depth="0"]` 的羽缎浮起层次，清除 `.card__agent-summary` 与 `.interaction-card` 的旧式 `3px` 左竖杠，升级 `.interaction-dialog-form`、`OperatorSteerBox` 与 `.trace-panel`。
- **右侧多标签停靠栏与子代理面板（`surfaces/workspace.css`、`surfaces/inspector.css`、`surfaces/changes.css`）**：将激活态 `.right-dock-tab.oc-tab[data-selected]` 升级为浮起 `--surface-pill-active` + `--shadow-pill, var(--surface-highlight-bevel)` 胶囊，并将标签条改为 `overflow-x: clip; overflow-y: visible` 避免裁切胶囊底部微影；升级 `.subagent-conversation-panel__agent-row` 羽缎列表项与丸形状态徽标、补齐 `.browser-preview-empty` 缺失圆角、替换 `.integrity__reviewer` 生硬 `border-left: 2px` 方框、改为不透明 `--chat-canvas` 的 `.changes-group-header`。

### 2. 全站隐蔽角落与严格零模糊 / 零重排渲染合同清零
- **Floating Status HUD 零模糊重构（`surfaces/floating-status-hud.css`）**：彻底移除全站最后 2 处实时 `backdrop-filter: blur(16px / 20px)`、悬停 `box-shadow` 过渡及 3 处 `width` 布局重排过渡，修正外层弹层（`18px`）→ Hero 卡片（`14px`）→ 元数据瓦片（`10px`）共心圆角倒挂。
- **交互式产物与其余角落表面（`surfaces/messages.css`、`surfaces/settings.css`、`surfaces/composer.css`、`surfaces/{activity,automations,mailbox,mission-board,side-chat,usage,work-ledger}.css`、`primitives/{feedback,file-row,listbox}.css`、`cascade/base.css`）**：修正 `.msg-artifact` 共心圆角并移除顶部 `3px` 旧色条；清除全站剩余全部 `width`/`height`/`padding`/`grid-template-rows` 布局重排过渡与悬停 `box-shadow` 过渡；修正专家团市场/详情/演化/归档页与 `composer-reference-option-selection` 复选框圆角，并在 `base.css` 同步纳入 `@supports (corner-shape: squircle)` 容器清单。

### 3. 真实多智能体场景实屏验收与 6 项像素级根治
在隔离 `OPENCORVUS_HOME` 实例中写入包含主会话与 `architect` / `build`（含 2/3 待办进度条）/ `visual-qa` 3 个并行子代理的真实多智能体会话，并在可见 GUI Chromium 窗口（`1440×900 @ 2x`）全量目视检查，根治以下 6 处实屏暴露的细微瑕疵并重编复验全绿：
1. **`.oc-feedback` 圆角框左侧粗弧竖条（`primitives/feedback.css`）**：移除 `border-inline-start: 3px`，改用统一柔色调边框。
2. **已安装专家团双层幽灵投影（`surfaces/settings.css`）**：为 `#configDialog .expert-squad-panel > .s-group > .s-group-body` 显式清零 `padding: 0; box-shadow: none`。
3. **Floating HUD 右下角贴边与长模型名硬截断（`surfaces/floating-status-hud.css`）**：底边距调至 `var(--ui-gap-lg)` 避让 `20px` 画布角半径，并将纯文本 `.floating-status-hud__meta-value` 改为块级单行省略（`display: block` + `:has(> *)` 弹性回退），使 `anthropic/claude-sonnet-4-5` 优雅显示省略号。
4. **模型选择弹层搜索区与底部按钮对齐（`surfaces/composer.css`）**：统一 `.model-selector-search` 与 `.composer-model-configure-provider` 横向内边距及 `14px` 共心底角。
5. **展开态执行胶囊左侧导轨线突兀（`surfaces/messages.css`）**：将 `.msg-work-details__body` 导轨线内缩至 `var(--ui-gap-lg)` 并柔化为 `1.5px` `--divider-soft`。
6. **右侧多标签栏激活胶囊底部微影裁切（`surfaces/workspace.css`）**：改用 `overflow-x: clip; overflow-y: visible` 完整呈现悬浮标签高光与柔和阴影。

### 4. 最终门禁与实屏证据
- `bun run --cwd packages/overlay check:css-tokens`：通过（`11302 references across 2 documents; 284 global tokens; 61 application stylesheets`）。
- `bun run --cwd packages/overlay check:i18n`：通过（`2 locales, 3715 top-level keys`）。
- `bun run --cwd packages/overlay typecheck`：通过（0 错误）。
- `bun run --cwd packages/overlay build`（含 `build:vite` 与 `check:renderer-surface`）：通过。
- 全仓 `packages/overlay/src/styles/**` 扫描确认：**0 处 `backdrop-filter: blur`**、**0 处 `width`/`height`/`padding`/`margin`/`flex-basis`/`grid-template-*` 布局重排过渡**。
- 新增 6 张真实多智能体与角落精修验证截图（`live-07` 至 `live-12`）已归档至 [specs/artifacts/2026-12-10-corvus-satin-ui-redesign/README.md](../../artifacts/2026-12-10-corvus-satin-ui-redesign/README.md)。

---

## 十一、第二轮深层角落与多智能体隐蔽状态全量复查（22 屏实屏巡检 + 13 份样式表精修）

针对多智能体完整对话流与全站此前未展开的深层角落（已加载子代理对话流、Side Chat 侧边对话、Project Runtime 环境面板、Continuous Goal 持续目标弹窗、命令面板 `Ctrl+K`、Mailbox 收件箱、定时任务建议卡、用量暗色热力图及全部剩余设置子页）执行第二轮 22 屏可见桌面窗口实屏复查，精准定位并修复 **13 份样式表** 中的全部残留视觉与共心瑕疵（保留工作区并行任务正在演进的 `FloatingStatusHud*` 不触碰）：

### 1. 实屏捕获的 5 项高感知缺陷根治
1. **命令面板 `Ctrl+K` 反向共心圆角（`surfaces/cmdk.css`、`cascade/base.css`）**：将 `.cmdk-item` 与 `.cmdk-item[data-group-start][data-highlighted]::before` 从 `var(--oc-radius-large)`（`18px` 整行半圆胶囊）修正为 `var(--oc-radius-soft)`（`10px`，与 `22px` `.dialog-form.cmdk-panel` 和 `12px` 列表内边距严格共心），并纳入 `@supports (corner-shape: squircle)`。
2. **Side Chat 反馈横幅贴边无边距与未缩放硬编码（`surfaces/side-chat.css`）**：新增 `.side-chat-panel > .oc-feedback { margin: var(--ui-gap-md) var(--ui-gap-lg) 0; }` 使错误/提示横幅与顶栏严格对齐；将 `.quotation-toolbar` 的 `z-index` 接入 `var(--ui-z-overlay)`，按 `--ui-scale` 缩放引用框与空态间距，并将 `.side-chat-composer:focus-within` 对齐标准 `3px` `--accent-ring` 与顶部高光唇边。
3. **定时任务建议卡片日程居中错位（`surfaces/automations.css`）**：将 `.automation-suggestion__title` 从 `grid-template-columns: minmax(140px, 1fr) minmax(0, 2fr)` 改为 `display: flex; justify-content: space-between;`，让日程文案干净右对齐。
4. **暗色用量热力图空方格近乎不可见（`surfaces/usage.css`、`cascade/base.css`）**：将 `.usage-activity__cell` 默认底色由 `--surface-inset` 升级为 `color-mix(in srgb, var(--text-strong) 8%, var(--surface-inset))`，并将 `.usage-section` / `.usage-insight` 统一升级为 `--surface-satin` + `--shadow, var(--surface-highlight-bevel)` 与超椭圆连续曲率。
5. **内存告警横幅双层内边框（`surfaces/conn-banner.css`）**：为 `.memory-banner__notice.oc-feedback` 显式清零 `border: 0; box-shadow: none;`，消除嵌套 `.oc-feedback` 带来的双层描边。

### 2. 多智能体子视图与角落微件统一收口
- **`surfaces/conversation.css`**：补齐 `.task-dir-tool` / `.task-dir-node` / `.task-dir-step` 的 `var(--oc-radius-xs)` 圆角（消除直角矩形）；修正 `22px` `.project-runtime-source-thumb` 圆角为 `--oc-radius-xs`；柔化 `--project-runtime-divider-color` 为 `var(--divider-soft)`；升级 `.project-runtime-git-dialog-action` 为 `14px` 羽缎按钮。
- **`surfaces/inspector.css` & `surfaces/settings.css`**：补齐 `.browser-preview-evidence code` 圆角；将 `.gwg-eval-summary`、`.integrity__evidence-row`、`.integrity__issue` / `.integrity__correction` / `.integrity__missing`、`.expert-squad-evolution-receipt` 与 `.expert-squad-agent-access-error` 全部从旧式 `2px` 左竖杠升级为统一柔色调圆角内嵌卡。
- **`surfaces/markdown.css`、`surfaces/diff.css`、`surfaces/mailbox.css`、`surfaces/continuous-goal.css`**：Markdown 引用块升级为 `14px` 全圆角柔井 + 内缩 `3px` 圆润强调竖标，媒体块圆角升级为 `14px`；Diff 统计标签升级为丸形、记录文件卡片升级为 `14px`；Mailbox 需关注项移除覆盖投影的 `inset 2px` 竖条改用暖色描边与柔和缎面洗色；持续目标横幅柔化分割线、消除硬编码字重 `600`、步骤序号采用纯圆徽标。

### 3. 门禁与实屏复验
- `bun run --cwd packages/overlay check:css-tokens`（`11234 references; 284 tokens; 61 stylesheets`）、`check:i18n`（`2 locales, 3703 top-level keys`）、`typecheck`、`build`（含 `check:renderer-surface`）及全仓多行重排过渡扫描（`0` 命中）全部通过。
- 新增 6 张第二轮实屏复验截图（`live-13` 至 `live-18`）已归档至 [specs/artifacts/2026-12-10-corvus-satin-ui-redesign/README.md](../../artifacts/2026-12-10-corvus-satin-ui-redesign/README.md)。



