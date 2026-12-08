# OpenCorvus 桌面端与网页工作台 UI 视觉改造方案

## Recall

- **用户原始要求**：帮我调查并梳理一套 UI（User Interface，用户界面）改造方案，现在的视觉效果非常不容易流行。
- **任务边界**：本轮为全面调查与方案梳理（先落盘规格，不未经方向确认直接大规模改动前端实现代码）。涉及文件仅限本方案文档及 `specs/` 索引更新，严禁混入工作区既有未提交改动。
- **硬约束**：
  - 结论必须建立在真实代码、Token（设计令牌）定义、构建配置与真实运行页面截图目视复核之上，禁止凭想象下结论。
  - 改造方案必须遵守单一事实来源原则：不引入兼容旧视觉的双套样式、平行 Token 或影子状态；排印/色板/动效升级必须同步更新 `packages/overlay/src/styles/tokens/design-language.css`、`specs/current/architecture/overlay-typography.md` 与 `packages/overlay/script/check-css-token-usage.ts`。
  - 严禁在后续实施中新增、修改或运行任何 UI 自动化测试（DOM 渲染测试、源码文案断言、Playwright test、截图基线或像素差异断言）；视觉验收必须通过真实桌面/浏览器页面交互与人工截图目视复核完成。
  - 所有产品界面必须完整接入当前界面语言（中英双语），且保留既有键盘焦点归属、原生控件可访问性与 macOS 原生交通灯几何对齐契约。
- **已读资料与全仓搜索结果**：
  - 架构与规范：`AGENTS.md`、`specs/README.md`、`specs/current/architecture/README.md`、`specs/current/architecture/overlay-typography.md`、`specs/current/architecture/07-panel.md`、`specs/current/architecture/public-website.md`。
  - 设计系统与门禁：`packages/overlay/src/styles/tokens/design-language.css`、`packages/overlay/script/check-css-token-usage.ts`、`packages/overlay/src/styles/cascade/{base,dark,light,vscode-dark,ivory,sage,mist,graphite,typography}.css`。
  - 核心组件与表面样式：`packages/overlay/src/index.html`、`packages/overlay/src/components/{App,Conversation,WorkLedger,ConfigDialogHost}.tsx`、`packages/overlay/src/components/titlebar/TitlebarBrand.tsx`、`packages/overlay/src/components/settings/AppearancePanel.tsx`、`packages/overlay/src/styles/primitives/{button,panel,navigation-row,select-control,text-field}.css`、`packages/overlay/src/styles/surfaces/{activity,sidebar,titlebar,workspace,composer,conversation,chat-bubble,card,messages,mission-board,settings,work-ledger,header,cmdk,empty-state}.css`、`packages/overlay/src-tauri/tauri.conf.json`、`packages/overlay/src/opencorvus-logo-{dark,light}.svg`。
  - 官网设计语言对比：`packages/web/src/styles/tokens.css`（已建立 OpenCorvus 钴蓝品牌色 `#2946d3`、暖橙点缀 `#e04b22`、暖纸底色 `#f9f8f8` 与多层弥散阴影）。
  - 全仓符号检索：`OVERLAY_THEME_IDS`（唯一定义于 `packages/transport-protocol/src/index.ts`，消费者包括 `theme-registry.ts`、`index.html`、`check-css-token-usage.ts`）、`.workspace-navigation` / `.left-activity-shell` 定义与规则。
- **真实运行页面目视取证**：
  - 启动隔离的本地服务（`127.0.0.1:14876/ui/`，加载当前已构建的 `packages/overlay/dist-vite`），在 `1440×900` 桌面视口下通过 Node.js Playwright 驱动真实 Chrome 拍摄并人工目视复核了 14 张实屏截图，覆盖：首页（`dark` / `light` / `ivory` / `graphite` 四主题）、任务看板（`dark` / `light`）、通用设置（`dark` / `light`）、专家团市场（`dark` / `light`）、服务商列表（`dark`）、外观设置（`light`）、用量页（`dark`）与命令面板（`dark`）。
- **委托情况**：无子代理委托。

---

## 一、现状诊断：为什么当前 UI“非常不容易流行”

基于代码审计与 14 张真实桌面截图的目视复核，当前客户端（`packages/overlay`）的工程完成度和可访问性很高，但视觉层面存在 **6 个系统性症结**，共同造成了“内部工程工具 / 老旧后台 / 低配套壳”的第一印象，缺乏主流 AI（Artificial Intelligence，人工智能）桌面产品的吸引力与传播欲：

### 1. “全员 12px 极简工具论”导致层级扁塌与阅读压抑
- **代码与实测证据**：
  - `packages/overlay/src/styles/tokens/design-language.css` 将全应用字号硬锁在 `--ui-font-page: 20px`、`--ui-font-emphasis: 14px`、`--ui-font-body: 12px`、`--ui-font-secondary/caption: 11px`，并由 `packages/overlay/script/check-css-token-usage.ts` 强制锁死。
  - 在 `1440×900` 实屏截图中，首页主标题 `"What shall we work on?"` 仅 20px，输入框正文、副标题、侧栏项目、快捷按钮、卡片文字、设置表单全部拥挤在 **12px**。
- **流行度损伤**：
  - 主流流行 AI 桌面产品（Claude Desktop、ChatGPT Desktop、Linear、Raycast、Notion AI）的主标题普遍在 `26–34px`，阅读正文普遍在 `14–15px`，控件在 `13–14px`。
  - 全员 `12px` 在大屏留白中显得**单薄、怯懦、缺乏焦点**；且 `12px` 简体中文（Noto Sans SC）笔画密度过高，长时间阅读易疲劳，天然把产品气质拉向 2015 年代的 IDE（Integrated Development Environment，集成开发环境）属性检查器而非消费级主力工作台。

### 2. 零品牌识别度与官网“人格分裂”
- **代码与实测证据**：
  - `packages/overlay/src/styles/surfaces/titlebar.css` 第 221–227 行竟然将 `.brand-logo` 设为 **`display: none`**！仓库中已有的折纸乌鸦 SVG（Scalable Vector Graphics，可缩放矢量图形）品牌徽标在主界面里被彻底隐藏，左上角只剩纯文本 `OpenCorvus`，左下角是毫无品牌记忆点的纯灰圆圈 `OC`。
  - 官网 `packages/web/src/styles/tokens.css` 已经确立了极具辨识度的现代视觉人格：**OpenCorvus 钴蓝主色 (`#2946d3`) + 暖橙点缀 (`#e04b22`) + 温润纸白底 (`#f9f8f8`) + 多层弥散阴影**；而客户端 `light.css` 却是医院冷灰（`#f5f5f7` / `#efeff2`）搭配 GitHub 蓝（`#0969da`），`dark.css` 是毫无色温的死黑灰（`#181818` / `#222222`），且 95% 的核心界面几乎看不到品牌色（主按钮默认为纯黑/纯白单色块 `--text-strong`）。
  - 8 套内置主题因被过度扁平化（全站几乎无阴影、无微材质反差）束缚，在实屏中（`dark` / `light` / `ivory` / `graphite`）看起来只是“换了底色滤镜”，且 `Appearance` 页面只是一个干瘪的 `<select>` 下拉框，完全没有视觉愉悦感。

### 3. “三层套娃式”桌面外壳与过时 OA 导航气质
- **代码与实测证据**：
  - **顶部传统菜单栏**：`titlebar.css` 顶部常驻一整行 36px 的 `File  Edit  View  Help` 菜单栏，这种 Win32 时代菜单条在 2026 年主流 AI 桌面端已近乎绝迹，第一眼就制造了“传统跨平台工具软件”的年代感。
  - **左侧双栏叠床架屋**：最左固定 64px 宽的“上图标+下文字”企业 OA（Office Automation，办公自动化）风格导轨（`Chats` / `Tasks` / `Scheduled` / `Expert Squads` / `More` / `Settings`），紧挨着 240px 的第二层侧栏 `left-activity-shell`；进入 `Settings` 时，64px 导轨旁又叠加 240px 的 18 项超长设置树，左侧视觉极度冗重。
  - **实拍发现的两个直接视觉瑕疵**：
    1. **几何撕裂**：`activity.css` 给 `.left-activity-shell` 设了孤立的 `border-top-left-radius: 12px`，但右侧紧邻的 `.workspace-main` 却是硬直角 `border-radius: 0`（`workspace.css`），形成“左圆右方”的不协调拼缝。
    2. **导航宽度挤迫与 Tooltip 遮挡**：64px 导航栏中 `Expert Squads` 被迫折为两行、`Scheduled` 几乎贴边；点击 `Tasks` 时弹出的大尺寸 Tooltip（悬浮提示框）直接压在主画布的搜索输入框上，遮挡核心控件。

### 4. “过度去深度”导致的扁平塑料感与圆角/动效割裂
- **代码与实测证据**：
  - 历史扁平改造将几乎所有界面的 `box-shadow`、`backdrop-filter`、`transform` 清零，并把 `.chat-input`（主输入框）做成 `border-radius: 24px` + `box-shadow: none` 的平框，而其正下方紧贴的 3 个快捷起步按钮却是 `border-radius: 8px` 的硬角灰条——**24px 超大圆角与 8px 紧凑小矩形并排放置，几何语言互相打架**。
  - 暗色模式下，`--bg: #181818`、`--chat-canvas: #181818`、`--rail-surface: #191b1d` 几乎没有亮度与色温阶梯，整个界面像一块被 1px 灰线切开的暗灰铁板，缺乏层次呼吸感。
  - 动效曲线全站写死 `--ui-timing-standard: ease`，缺少现代桌面产品标志性的轻快阻尼缓动（Spring / Out-Expo 曲线），交互手感发僵。

### 5. 核心卖点被“藏进后台表单”，首页缺乏惊喜感与价值表达
- **代码与实测证据**：
  - OpenCorvus 最具差异化和传播潜力的核心能力是 **专家团（Expert Squads）协同、长期自主任务（Missions / Continuous Goals）、交互式多模态产物（Interactive Artifacts）**。
  - 但首屏实际呈现的却是一个“极简弱化版聊天框”：
    - 底部 3 个起步项仅是一行灰底文字（`Build a webpage` / `Create an expert squad` / `Fix a bug`），毫无视觉张力；
    - 输入框工具栏直接暴露晦涩内部工程术语：`Work · Chat`、`Full access`、`Inherit configuration`（普通用户无法一眼理解“继承配置”对应哪个真实模型）；
    - 侧栏直接裸露内部技术痕迹：**`Anonymous 52bdc2`**（匿名项目哈希）与 **`Online · Port 14876`**（本地调试端口），极大削弱了消费级精品软件的信任感。
  - `Squad Market`（专家团市场）本应是全产品最具社区氛围和展示力的“能力商店”，当前却被塞在 Settings 全屏弹窗内，长得像一个系统配置表单（3 行灰框：`Installation scope` / `Install from folder` / `Install from ZIP`）。
  - `Providers` 将 227 个模型服务商平铺成千篇一律的纯文字长表，无厂商图标、无热门/已连接卡片分区；`Usage` 页核心 KPI（Key Performance Indicator，关键绩效指标）数字只有 14px，毫无仪表盘质感。

### 6. 缺乏“截图即传播”的视觉记忆锚点
- 真正能流行的开发者/效率产品（Linear、Raycast、Cursor、Arc、Claude），用户随手截一张工作图发到社交媒体，别人一眼就能认出“这是什么软件”并产生“我也想装一个”的冲动。
- 当前 OpenCorvus 的界面如果遮住左上角 14px 的 `OpenCorvus` 文本，**几乎没有任何可辨识的视觉锚点**——既没有品牌色彩印记，也没有独特的画布材质或标志性组件造型。

---

## 二、流行产品审美基线与目标视觉定位

面向 2026 年主流桌面 AI 工作台用户的审美预期，能流行且耐看的设计不是堆砌赛博朋克发光特效，而是 **“Studio Tactility（温润工作室质感）+ Capability-Forward（能力前置舞台）”**：

| 维度 | 当前状态（问题根源） | 改造目标（流行产品标准） | 参考范式 |
| --- | --- | --- | --- |
| **品牌人格** | 客户端零品牌色、Logo 隐藏，与官网割裂 | 官网与客户端同源：**OpenCorvus Cobalt 钴蓝** + 折纸乌鸦徽标微光锚点 | OpenCorvus 官网 + Linear 品牌一致性 |
| **排印比例** | 全员 12px、最大 20px、字号压抑 | 清晰舒适的阶梯：`28 / 22 / 15 / 14(阅读) / 13(控件) / 11(元数据)` | Claude Desktop + Notion + Cursor |
| **色彩与材质** | 医院冷灰 / 死黑铁板、零阴影纯平 | 暖纸浅色 + 深墨微靛暗色；4 级克制微深度（浅色弥散阴影 / 暗色 1px 顶部微高光） | Linear + Raycast + macOS 原生质感 |
| **窗口壳体** | 36px 传统菜单栏 + 64px OA 栏 + 240px 侧栏三层套娃 | 极简顶部栏 + 单一可折叠 256px 现代侧栏 + 四边一致圆角浮起主画布 | Claude Desktop + Linear + Arc |
| **核心能力舞台** | Squad Market 藏于设置表单、首页单薄且暴露工程术语 | 首页强焦点 Hero + 场景化双行起步卡 + 一等画廊式 Squad Market + 精致对话时间线 | Raycast Store + Cursor + ChatGPT Desktop |

---

## 三、系统改造方案（五大支柱）

### 支柱 A：品牌同源色彩、微深度材质与主题系统重构

#### 1. 统一主色与温润中性色阶（终结医院灰与死黑）
在 `packages/overlay/src/styles/cascade/` 保持全部主题 Token 对称的前提下，重点重塑默认 **Light（暖纸白）** 与 **Dark（深墨靛）** 两大旗舰主题，并与官网 `packages/web/src/styles/tokens.css` 品牌基因打通：

- **Light（Default Studio Paper）**：
  - Shell / Chrome 外壳：`#f4f3ef`（温润浅石纸色，替代冰冷 `#f2f2f4`）
  - 主画布（`--chat-canvas`）：`#fcfcfa`（柔白阅读纸面，久看不刺眼）
  - 浮起卡片 / Composer（`--surface-strong`）：`#ffffff` + 多层轻弥散阴影 `0 1px 2px rgba(15, 23, 42, 0.04), 0 8px 24px rgba(15, 23, 42, 0.06)`
  - 文本阶梯：`--text-strong: #17191e`、`--text: #2e323c`、`--text-soft: #5a606e`、`--text-muted: #7c8392`（保持 WCAG [Web Content Accessibility Guidelines，网页内容无障碍指南] AA 级对比度）
  - 品牌强调色：**`--accent: #2946d3`（OpenCorvus Cobalt）**、`--accent-hover: #1f39b8`，辅以极克制的微暖点缀色 `--brand-ember: #e04b22`（仅用于品牌徽章/关键运行态提示，不泛滥）
- **Dark（Default Obsidian Studio）**：
  - Shell / Chrome 外壳：`#0f1116`（微靛深墨，而非纯黑 `#181818`）
  - 主画布（`--chat-canvas`）：`#14171f`（与外壳形成清晰 2.5% 亮度阶梯）
  - 卡片 / 浮起层（`--surface` / `--surface-strong`）：`#1b1f2a` / `#222736`，搭配 **1px 顶部微高光内描边** `inset 0 1px 0 rgba(255, 255, 255, 0.06)` 与柔和深阴影 `0 10px 28px rgba(0, 0, 0, 0.42)`
  - 文本阶梯：`--text-strong: #f4f6fb`、`--text: #dce1ec`、`--text-soft: #9aa3b5`、`--text-muted: #727b8e`
  - 品牌强调色：**`--accent: #5e82ff`**（在深墨底上通透饱满且高可读）、`--accent-hover: #7595ff`
- **主按钮语义重塑**：
  - 将 `data-variant="solid" data-tone="accent"` 明确用于真正的唯一主行动点（如发送按钮激活态、创建任务、安装专家团），不再让全站主要按钮清一色呈现黑块/白块；常规次要按钮保持精致中性轮廓与微底色。
- **保留多主题扩展但升级质感**：
  - 现有 `ivory` / `sage` / `mist` / `graphite` / `vscode-dark` 同步接入新的微深度阴影/高光 Token，并让 `Appearance` 页面改为**可视化迷你窗口预览卡片网格**（展示外壳/画布/强调色三色结构，一点即换）。

#### 2. 恢复品牌视觉锚点
- 取消 `titlebar.css` 中的 `.brand-logo { display: none; }`：在侧栏顶部清晰呈现 `18×18px` 折纸乌鸦徽标（自动随浅/深主题切换 `opencorvus-logo-light.svg` 与 `opencorvus-logo-dark.svg`）+ 精致字距的 `OpenCorvus` 字标。
- 左下角账号/应用菜单移除冰冷 `OC` 文字圆圈，替换为品牌图标徽章或简洁设置入口。

---

### 支柱 B：排印、圆角与阻尼动效体系升级

必须以**单一事实来源**同步更新 `design-language.css`、`specs/current/architecture/overlay-typography.md` 与 `packages/overlay/script/check-css-token-usage.ts`：

#### 1. 新的排印字号阶梯（`--ui-scale: 1`）
| Token | 原值 | 改造值 | 角色与场景 |
| --- | --- | --- | --- |
| `--ui-font-hero` | *(无)* | **28px**（weight 600, tracking `-0.025em`） | 首页欢迎主标题、重点空状态大标题 |
| `--ui-font-page` | 20px | **22px**（weight 600, tracking `-0.02em`） | 任务看板、专家团市场、设置页大标题、用量主 KPI 数字 |
| `--ui-font-emphasis` | 14px | **15px**（weight 600） | 分组标题、弹窗主标题、重点卡片标题 |
| `--ui-font-reading` | *(复用 12px)* | **14px**（line-height `1.65`） | 对话消息正文、Markdown 文档、主输入框正文 |
| `--ui-font-body` | 12px | **13px**（line-height `1.45`） | 侧栏行、导航标签、按钮、表单控件、列表项 |
| `--ui-font-code` | 12px | **13px**（line-height `1.55`） | 代码块、终端输出、工具载荷正文 |
| `--ui-font-secondary` | 11px | **12px** | 次级说明、表单提示、次级导航 |
| `--ui-font-caption` | 11px | **11px** | 时间戳、状态徽章、快捷键胶囊、技术元数据 |

> **关键收益**：中文（Noto Sans SC）在 `13px / 14px` 下的清晰度与舒适度相比 `12px` 有断崖式提升；`28px` 首页标题让大屏立刻拥有视觉锚点。

#### 2. 协调的圆角与密度比例
- 统一圆角阶梯，消除 `24px` 胶囊贴着 `8px` 硬方框的违和感：
  - `--oc-radius-xs: 6px`（小徽章、快捷键胶囊、微控件）
  - `--oc-radius-soft: 8px`（按钮、输入框、侧栏行）
  - `--oc-radius-large: 12px`（卡片、菜单、浮起工作区画布、起步建议卡）
  - `--oc-radius-xl: 18px`（主 Composer 壳体、模态对话框）
  - `--oc-radius-pill: 999px`（纯圆形发送按钮、状态点）
- 放松核心点击密度：`--oc-density-navigation-row: 30px`（原 24px 过挤）、`--oc-density-button-height: 30px`（原 28px）、`--oc-density-control-height: 34px`（原 30px）。

#### 3. 现代阻尼缓动曲线
- 新增 `--ui-timing-spring: cubic-bezier(0.22, 1, 0.36, 1)` 用于面板展开、右侧 Dock 滑出、弹层入场与卡片选中切换；保留 `--ui-timing-standard: cubic-bezier(0.2, 0, 0, 1)` 用于颜色/背景微交互；所有动画继续严格尊重 `prefers-reduced-motion: reduce`。

---

### 支柱 C：窗口壳体瘦身与“浮起画布”空间架构

```
改造前（三层套娃 + 左圆右方撕裂）：
┌───────────────────────────────────────────────────────────┐
│ [◫] File  Edit  View  Help          (36px 传统菜单条)      │
├───┬───────────┬───────────────────────────────────────────┤
│64p│OpenCorvus │ (直角无层次画布)                            │
│OA │New chat   │                                           │
│栏 │Projects   │   20px 小标题                              │
│两 │Anon 52bd  │   [ 24px 圆角纯平框 ]                      │
│行 │           │   [8px 灰条] [8px 灰条] [8px 灰条]          │
│折 │Port 14876 │                                           │
└───┴───────────┴───────────────────────────────────────────┘

改造后（极简单轨外壳 + 四边圆角浮起主画布）：
┌───────────────────────────────────────────────────────────┐
│  [Logo OpenCorvus ▾] [◫] [🔍] [✉]  ╭─────────────────────╮│
│  ┌───────────────────────┐         │  (12px 统一圆角      ││
│  │ + New Work      Ctrl+N│         │   浮起主画布)        ││
│  └───────────────────────┘         │                     ││
│  ▪ Chats                           │     [乌鸦微光徽标]   ││
│  ▪ Missions              2         │   28px 居中大标题    ││
│  ▪ Squads                          │   14px 清晰引导副文  ││
│  ▪ Automations                     │                     ││
│  ─────────────────────────         │  ╭───────────────╮  ││
│  WORKSPACES          + ⋯           │  │ Hero Composer │  ││
│  ▾ opencorvus                      │  │ (微阴影/聚焦晕)│  ││
│    • 任务项 1        2m            │  ╰───────────────╯  ││
│    • 任务项 2        1h            │                     ││
│                                    │ [场景卡1] [场景卡2]  ││
│  ─────────────────────────         │ [场景卡3] [更多场景] ││
│  ⚙ Settings   ● Connected          ╰─────────────────────╯│
└───────────────────────────────────────────────────────────┘
```

#### 关键壳体改造细则
1. **消除传统 4 项菜单栏（Windows / Web）**：
   - 将 `File / Edit / View / Help` 收纳进左上角品牌图标下拉菜单（点击 `OpenCorvus ▾` 或按 `Alt` 呼出），同时保留全部快捷键与命令面板入口（`Ctrl+K`）。
   - macOS 仍严格遵循原生 `36px` 顶栏与 `tauri.conf.json` 中 `trafficLightPosition` 的对齐合同，不破坏原生体验。
2. **双栏合并为单一 256px 现代侧栏**：
   - 取消最左 64px 的 OA 垂直图标文字栏，将 `Chats`、`Missions`、`Squads`、`Scheduled` 升级为侧栏顶部的紧凑单行导航项（带左侧 16px 线性图标 + 13px 标签 + 右侧活跃计数徽章）。
   - 侧栏最上方置放醒目的 **`+ New Work`** 主操作按钮（带微质感底色与快捷键提示）。
   - **顺带根治两大视觉缺陷**：彻底消除 64px 窄栏英文折行、以及左侧导航 Tooltip 遮挡主区域搜索框的问题。
3. **四边一致的“浮起主画布（Floating Inset Canvas）”**：
   - 侧栏位于安静的 `--chrome` 外壳底色上，主工作区（`.workspace-main`）作为一个内嵌 `6px–8px` 边距（或在满屏模式下保留优雅顶部/左侧过渡）的 `12px` 全圆角浮起画布呈现，自带 1px 极淡描边与微阴影——彻底消灭当前的“左圆右方”撕裂感，立刻具备 Linear / Arc / Claude Desktop 级别的精致工艺感。
4. **隐藏底层调试噪音**：
   - 将侧栏底部的 `Online · Port 14876` 收敛为优雅的绿色微状态点 + `Connected`（或连接异常时才高亮提示），端口号、服务地址与诊断入口收入点击/悬浮弹层。
   - 默认无显式文件夹的匿名工作区不再显示 `Anonymous 52bdc2`，改为人类可读名称（如 `Quick Workspace` / `临时工作区`），原始目录路径保留在 Tooltip/详情中。

---

### 支柱 D：首页舞台、Hero Composer 与对话流旗舰化

#### 1. 首页舞台（Home Stage）
- **视觉重心居中与留白节奏**：在宽屏上居中呈现品牌徽标（`36×36px` 折纸乌鸦 + 极克制的 Cobalt 径向光晕）+ **28px 主标题** + **14px 副标题**，消除左对齐小标题漂浮在大片空白中的空洞感。
- **Hero Composer（视觉心脏）**：
  - `border-radius: 18px`，浅色配备多层柔和阴影，暗色配备 `#202534` 浮起面 + 1px 顶部微高光；
  - 聚焦时外圈平滑展开 `3px` 低透明度 Cobalt 光晕；
  - 输入区正文字号提升至 **14px**，默认最小高度更舒展，视觉呼吸感大幅增强；
  - **控件人话化与分组清晰**：
    - 左侧轻胶囊组：`+`（附件/上下文）、模式与能力选择器（清晰展示当前是 `Chat` / `Work` / 选中了哪个 `Expert Squad`，用微妙品牌色点区分）、权限安全指示（用温和锁形/盾牌图标 + 简洁状态）；
    - 右侧模型选择器：默认不再显示令人费解的 `Inherit configuration`，改为直接解析并显示**实际生效的模型简称**（如 `GPT-5.4` / `Claude Sonnet`，悬浮显示“继承全局默认配置”与完整模型 ID）；
    - 发送按钮：空输入时保持柔和低饱和圆钮，输入内容后平滑亮起为 **OpenCorvus Cobalt 主色实心圆钮**，赋予清晰的视觉反馈与“想按下发送”的愉悦感。
- **双行场景化起步卡（Starter Cards）**：
  - 将 3 个单行扁平灰条升级为 `border-radius: 12px` 的精致 **3 列双行能力卡片**（图标带柔和色相底托 + 13px 加粗标题 + 12px 成果副描述，例如：“多专家团构建网页 — 自动拆解设计、编码与预览”、“分析数据交付交互报表 — 输出表格、图表与原件”），悬浮时轻柔提亮边框与微浮起。

#### 2. 对话流与多智能体执行可视化
- **14px 舒适阅读排版**：对话正文、Markdown 标题/列表/引用/表格按 `14px / 1.65` 重排节奏，宽屏保持 `760px–800px` 黄金阅读行宽。
- **消息身份分层**：
  - 用户气泡：柔和圆角卡片（`14px` 圆角），浅色为温润微灰白底，暗色为微蓝炭灰底，避免死板边框。
  - 智能体回复：无冗余外框，直接落在干净画布上，顶部以紧凑精致的角色徽章（头像 + 名称 + 耗时）引导视线。
  - **工具调用与子智能体进度条去“日志味”**：将折叠态工具组打磨为精致的 **微时间线轨道（Compact Activity Timeline）**——左侧细竖线串联步骤圆点，运行态带轻柔流动光泽，展开后才呈现结构化载荷与源码，彻底告别满屏沉重灰框堆砌。

---

### 支柱 E：差异化核心能力“破壳而出”（一等工作面重构）

1. **Squad Market（专家团市场）独立为一等画廊视图**：
   - 点击侧栏 `Squads` 时，不再直接跳入 Settings 弹窗，而是在主工作区内展示真正的**专家团画廊**：
     - 顶部轻质感 Banner（一句话说明专家团价值 + 搜索框 + 分类筛选胶囊：全部 / 已安装 / 开发 / 研究 / 办公交付）；
     - 主体为 2–3 列响应式展示卡片（柔和圆角、角色色彩徽标、专家团名称、核心场景简介、包含 Agent 成员标签、一键安装/配置按钮）；
     - “从本地文件夹 / ZIP（压缩包）安装”等开发者低频操作收敛到右上角 `Import / Develop` 按钮或抽屉，不再霸占页面 70% 的首屏版面。
2. **Mission Board（多步任务看板）质感升级**：
   - 给 5 个状态泳道提供更清晰的柔和表面分区、卡片顶部状态色条、清晰的子任务进度条与时间信息；
   - 空状态增加更有温度的引导排版与 2–3 个典型多步任务模板快捷启动按钮，避免一片纯黑/纯白中孤零零一个按钮。
3. **Providers / Appearance / Usage 消费级体验升级**：
   - **Providers**：顶部增加“已连接服务商”网格卡片（带明确绿色在线徽章、模型数量与快速配置）与“常用推荐”快捷入口，下方才是完整的 227 家可搜索目录，并接入品牌单色/多色图标。
   - **Appearance**：用 **8 张可视化迷你主题预览卡** 替换纯下拉选择框，让换主题本身成为愉悦的个性化体验；新增字号舒适度/紧凑度快捷切换预览。
   - **Usage**：主 KPI 数字提升至 `22–24px` 等宽数字（`tabular-nums`），热力图升级为 Cobalt 渐变色阶，空状态配以清晰说明与平滑骨架感，达到 Linear / Stripe 级别的数据审美。
4. **Settings 导航瘦身**：
   - 将 `Squad Market`、`Installed Squads`、`Scheduled tasks` 归位到主工作区一等入口后，Settings 左侧菜单从冗长的 18 项精简至 10–12 项高内聚配置项，视觉压力减半。

---

## 四、分阶段实施路线图（低风险、高可见收益）

| 阶段 | 核心交付范围 | 预期视觉跃升 | 风险与门禁同步 |
| --- | --- | --- | --- |
| **Phase 1：底座与首屏脱胎换骨**（建议优先实施） | 1. 升级 `design-language.css`（字号/圆角/密度/阻尼缓动）与 `light.css` / `dark.css` 及全部主题色板（Cobalt + 暖纸/深墨 + 微深度）<br>2. 同步更新 `overlay-typography.md` 与 `check-css-token-usage.ts`<br>3. 壳体改造：恢复折纸乌鸦 Logo、Windows/Web 菜单栏收纳、双左栏合一为单轨 256px 侧栏、四边一致圆角浮起主画布<br>4. 首页重塑：居中 28px Hero + Hero Composer + 双行场景起步卡 + 消除 `Anonymous` / `Port` 裸露与 Tooltip 遮挡 | **第一印象提升 70%+**：打开软件即刻具备 2026 主流精品 AI 客户端气质 | 需同步验证 macOS 原生标题栏对齐、`check:css-tokens`、`check:i18n`、`typecheck`、全主题实屏截图目视 |
| **Phase 2：核心工作流阅读与交互精修** | 1. 对话流 14px 排印节奏、Markdown 与代码块精修<br>2. 工具调用与多智能体执行卡片微时间线化<br>3. 右侧 Dock、交付产物外框与顶部操作栏降噪<br>4. Mission Board 泳道卡片质感与空状态模板化 | **日常高频使用质感跃升**：长对话耐看、多智能体过程直观高级、截图传播力强 | 严格保留 Virtua 虚拟滚动锚点、PDF/Office/图表产物内部布局合同与所有键盘焦点归属 |
| **Phase 3：生态画廊与设置消费级重构** | 1. Squad Market 独立一等画廊页（卡片网格 + 分类筛选 + 本地导入收口）<br>2. Providers 已连接卡片区 + 厂商图标 + 搜索目录<br>3. Appearance 可视化主题预览网格<br>4. Usage 仪表盘排印与 Cobalt 热力图升级 | **产品完整度闭环**：从“工具软件”彻底蜕变为“有生态吸引力的 AI 平台” | 保留现有安装/导入/配置/权限真实后端 API（Application Programming Interface，应用程序编程接口）与错误诊断契约 |

---

## 五、全仓影响面与不可变契约核对

- **设计令牌与门禁影响面**：
  - `packages/overlay/src/styles/tokens/design-language.css`（字号、行高、圆角、密度、缓动唯一权威）
  - `packages/overlay/src/styles/cascade/{light,dark,vscode-dark,ivory,sage,mist,graphite}.css`（7 套主题对称 Token 声明）
  - `packages/overlay/script/check-css-token-usage.ts`（同步更新 `TYPOGRAPHY_ROLE_VALUES` 与新增的 `--ui-font-hero`、`--ui-font-reading`、`--ui-timing-spring` 校验规则）
  - `specs/current/architecture/overlay-typography.md` 与 `specs/current/architecture/07-panel.md`（同步更新排印与壳体契约）
- **组件与宿主影响面**：
  - `packages/overlay/src/components/{App,WorkLedger,Conversation,ChatComposer,ConfigDialogHost,MissionBoard}.tsx`
  - `packages/overlay/src/components/titlebar/{TitlebarBrand,TitlebarMenubar}.tsx`
  - `packages/overlay/src/components/settings/{AppearancePanel,ProvidersPanel,ExpertSquadMarketPanel,UsagePanel}.tsx`
  - `packages/overlay/src/i18n/`（双语新增文案：临时工作区名称、场景起步卡副标题、连接状态等，需过 `check:i18n`）
  - `packages/overlay/src-tauri/tauri.conf.json`（确认 macOS `trafficLightPosition` 与 `36px` 顶栏高度一致）
- **不可破坏的核心契约**：
  - 不更改后端路由、数据库 Schema、消息持久化结构、流式执行机制或权限边界；
  - 不削弱现有键盘快捷键、Focus-Visible 焦点环、Dialog/Popover 焦点归还与双语完整本地化；
  - 全部验证坚持：**不写任何 UI 自动化测试**，每个 Phase 均在真实 `http://localhost:<port>/ui` 启动后进行中英双语、浅/深多主题桌面端真实交互与截图人工目视验收，并运行 `check:css-tokens`、`check:i18n`、`check:renderer-surface`、`typecheck`、`build:vite`。

---

## 六、待确认的关键设计决策（实施前对齐）

在正式启动 Phase 1 代码改造前，需要确认以下 3 项方向选择（每项均已给出推荐项）：

1. **主视觉人格基调**：
   - **选项 A（推荐）—— 温润工作室风（Studio Paper + Obsidian Indigo + Cobalt 钴蓝）**：与官网 `opencorvus.com` 视觉完全统一，兼顾专业感、亲和力与大众流行度（接近 Claude + Linear 融合气质）。
   - **选项 B —— 高锐度极客暗色风**：以深邃高对比暗色为主角，偏 Cursor / Raycast 硬核开发者审美。
   - **选项 C —— 极简原生柔和风**：极度克制的低饱和单色体系，偏 Apple macOS / Craft 办公文档审美。
2. **左侧导航结构**：
   - **选项 A（推荐）—— 单一可折叠 256px 现代侧栏**：取消最左 64px OA 图标文字栏，将主导航 + 项目工作账本整合在一轨内，彻底释放画布宽度并消除折行与遮挡。
   - **选项 B —— 极窄 48px 纯图标栏 + 侧栏**：保留双栏但去掉 64px 栏的文字标签，仅用精致图标 + 优化位置后的 Tooltip。
3. **Windows / Web 顶部传统菜单栏（`File Edit View Help`）**：
   - **选项 A（推荐）—— 收纳进左上角品牌图标下拉菜单**：桌面观感瞬间现代化，垂直空间归还主工作区（macOS 仍保留原生系统菜单）。
   - **选项 B —— 默认隐藏，按 `Alt` 键呼出**：兼顾极简视觉与 Windows 传统快捷键习惯。
   - **选项 C —— 保留常驻菜单栏但做低对比度轻量化处理**。

---

## 七、Phase 1 实施记录、实屏目视验证与后续优化建议

### 7.1 已落地的 Phase 1 改造内容（兼及部分 Phase 3 提前落地）

用户授权按推荐方案启动实施并“一边优化一边测试”。本轮已完成全部 Phase 1 核心改造，并提前落地了 Appearance 可视化 8 主题预览卡与 Usage 仪表盘核心排印与品牌徽标升级：

1. **设计令牌、7 主题色板与架构权威同步**：
   - `packages/overlay/src/styles/tokens/design-language.css`：升级排印体系（`--ui-font-hero: 28px`、`--ui-font-page: 22px`、`--ui-font-emphasis: 15px`、`--ui-font-reading: 14px`、`--ui-font-body: 13px`、`--ui-font-secondary: 12px`、`--ui-font-code: 13px`、`--ui-font-caption: 11px`、`--ui-line-height-reading: 1.65`）、圆角与空间密度（`--oc-radius-xs: 6px`、`--oc-radius-xl: 18px`、`--ui-rail-width: 256px`）、阻尼缓动（`--ui-timing-spring`）及钴蓝选态体系。
   - `packages/overlay/src/styles/cascade/{light,dark,vscode-dark,ivory,sage,mist,graphite}.css`：落地 Warm Studio Paper（浅色暖纸）、Obsidian Indigo（深色靛墨）、OpenCorvus Cobalt（钴蓝主色）、`--brand-ember`、`--shadow-canvas`、`--shadow-composer`、`--surface-highlight-bevel` 全 7 套主题对称 Token。
   - `packages/overlay/script/check-css-token-usage.ts` 与 `specs/current/architecture/overlay-typography.md` 同步更新为单一权威。
2. **现代单轨工作室壳体与品牌识别恢复**：
   - `packages/overlay/src/services/pane.ts`、`App.tsx`、`main.tsx`、`WorkLedger.tsx`：移除最左 64px 独立图标栏（`workspaceNavigation`），整合为单一可折叠 `256px` 侧栏；底部保留品牌版本、连接状态与更新入口，并将 `About` 入口同步收口进 `More` 菜单。
   - `TitlebarBrand.tsx`、`SidebarVersionLabel.tsx`、`UsagePanel.tsx`：恢复并统一主题感知折纸乌鸦品牌 SVG，替换冷冰冰的 `OC` 纯字母圆点；`ConnectionBadge.tsx` 常态仅显示柔和的 `Online / 在线` 等状态，端口与 PID 收入 `title` / `aria-label`。
   - `surfaces/{activity,titlebar,sidebar,workspace,settings}.css`：统一 `--chrome` 无缝壳体、四边圆角浮起主画布（`.workspace-main` 与 `.config-content`）、低噪菜单栏触发器、浮起 `+ New chat` 按钮与钴蓝选中胶囊。
3. **首页、阅读排印、可视化主题画廊与关键按钮升级**：
   - `Conversation.tsx`、`surfaces/{conversation,composer,chat-bubble,messages}.css`、`primitives/text-field.css`：打造居中折纸乌鸦圆角方标 + `28px` Hero 标题 + `18px` 浮起 Hero Composer（`14px` 输入字体、钴蓝聚焦光晕与激活发送按钮）+ 双行着色图标场景起步卡；对话正文升级为 `14px` 阅读字号。
   - `AppearancePanel.tsx` & `surfaces/settings.css`：将主题下拉框升级为无障碍 8 卡迷你窗口预览网格（`role="radiogroup"` + 原生 `radio`）。
   - `MissionBoard.tsx`、`ExpertSquadMarketPanel.tsx`、`ProvidersPanel.tsx`、`surfaces/{mission-board,usage}.css`：主 CTA 升级为 Cobalt 钴蓝，页面主标题升级 `22px`，Usage KPI 主指标升级 `22–28px` 与浮起概览卡。
   - `packages/overlay/src/i18n/{en-US,zh-CN}.json`：将 `Anonymous` / `匿名项目` 软化为 `Quick Workspace` / `Workspace` 与 `临时工作区` / `工作区`。

### 7.2 静态门禁、非 UI 契约测试与两轮真实截图目视验证

- **静态门禁与构建（全部退出码 0）**：
  - `bun run --cwd packages/overlay check:css-tokens`（9,801 条引用、277 个全局 Token、60 份样式表与 444 个 TS/TSX 文件全部通过）
  - `bun run --cwd packages/overlay check:i18n`（2 套语言、3,590 个顶层 key 完整对齐）
  - `bun run --cwd packages/overlay typecheck`（`tsc --noEmit` 通过）
  - `bun run --cwd packages/overlay build`（Vite 生产构建 + `check:renderer-surface` 通过）
  - `bun test packages/overlay/test/i18n-catalog-contract.test.ts packages/overlay/test/connection-projection-authority.test.ts packages/overlay/test/project-directory-hints.test.ts`（31 pass / 0 fail）
  - `bun run check:architecture-index && bun run docs:check`（20 篇现行架构文档与 354 个 API 操作校验通过）
- **实屏目视验证与边测边修闭环（`http://127.0.0.1:14877/ui/`，Node.js Playwright + Chrome，控制台 0 报错）**：
  - **第一轮（18 张全场景桌面截图，1440×900 与 1120×720）**：确认 Light / Dark / Ivory / Graphite、首页激活态、侧栏折叠态、窄屏与各设置页整体质感显著跃升；同时人工目视发现 4 处细节瑕疵：
    1. `System` 主题预览卡多层斜切渐变重叠产生锯齿边缘 → 改为清晰的左侧深色轨 + 右侧暖白画布垂直双拼；
    2. Home 画布大面积径向渐变在深浅色下有轻微 8-bit 色带环 → 移除 `.chat-home-composition` 背景渐变，仅保留徽标方块的精致微光；
    3. `Usage` 页头仍残留旧 `OC` 字母圆点 → 替换为主题感知折纸乌鸦徽标方框；
    4. 点击侧栏 `Tasks` 后若指针停留在按钮上，焦点转移到 Mission Board 触发 `onBlur` 提前清除了抑制标记，导致 Kobalte 450ms 悬停计时器复开 Tooltip 并遮挡搜索栏 → 改用信号 `hintSuppressed` 并透传给 `<Tooltip.Root disabled={hintSuppressed()}>`，仅在 `onPointerLeave` 时解除抑制。
  - **第二轮（重启隔离服务加载最新 `dist-vite` 后复抓中英双语 `en-US` / `zh-CN` 浅深色实屏截图，控制台 0 报错）**：逐张目视确认 4 项修复全部生效——Home 画布纯净无色带、System 预览卡切分利落、Usage 徽标与整体品牌统一、Mission Board 搜索栏零遮挡、中文界面排版节奏舒展均衡。

### 7.3 后续优先级优化建议（Phase 2 & Phase 3）

按“用户体感收益 / 改动成本”排序，建议接下来的迭代重点：

1. **P0（最高体感收益）—— 会话内 14px 阅读节奏与工具调用微时间线化（Phase 2 核心）**：
   - 将对话中的多步工具调用、命令执行与子代理活动从多层嵌套硬边框折叠盒重构为“左侧柔和竖向引导线 + 图标状态行 + 展开轻卡片”的微时间线；
   - 优化 Markdown 标题间距、列表节奏、表格呼吸感与代码块顶部语言栏，使长对话与多智能体执行过程具备极高可读性与截图传播力。
2. **P0 —— 首页与输入框微细节去工程感**：
   - 将 Composer 右下角 `Inherit configuration / 继承配置` 改为展示真实生效的默认模型名称（如 `Claude Sonnet · Default`），仅在下拉菜单中标明继承来源，消除用户对“继承配置”的困惑；
   - 评估将 Windows/Web 顶部 `File Edit View Help` 文本菜单收敛到左上角品牌图标下拉菜单（或按 `Alt` 呼出），进一步释放垂直空间，让窗口顶部更接近现代桌面工作室客户端。
3. **P1 —— 右侧 Dock 面板与 Mission Board 深度打磨（Phase 2）**：
   - 统一右侧交付产物/面板的外框圆角、背景层级与顶部标签切换器，消除多余分割线；
   - 为 Mission Board 的 5 个状态泳道增加柔和表面分区与清晰的任务进度条，空状态补充 2–3 个一键体验的多步任务模板卡片，降低首次使用门槛。
4. **P1 —— Squad Market 与 Providers 消费级画廊重构（Phase 3）**：
   - 将 **Squad Market** 提升为主工作区一等发现画廊（2–3 列大卡片网格、分类胶囊筛选、精选角标），把“从本地文件夹 / ZIP 导入”等开发者操作收口至右上角 `Import / Develop` 入口；
   - 为 **Providers** 顶部增加“已连接服务商”网格卡片（带在线绿点、可用模型计数与快捷入口）及常用厂商图标，减少在 227 家列表里翻找的摩擦。
5. **P2 —— Usage 数据可视化升级与设置项瘦身（Phase 3）**：
   - 为 Usage 增加多周期趋势柱状/折线微图与空状态插画/引导；
   - 将 Squad Market、Installed Squads、Scheduled Tasks 从 Settings 冗长列表中进一步解耦或分组折叠，使 Settings 左侧菜单回归精炼的 10–12 项核心配置。

---

## 八、Phase 2 持续优化实施记录与下一步建议

### 8.1 本轮 Phase 2 落地内容

1. **输入框默认模型展示去工程感**：
   - `packages/overlay/src/components/ComposerModelSelector.tsx`：新建对话且未显式覆盖模型时，优先从 `appStore.config?.model` 解析真实默认模型名称展示；未配置全局默认模型时，在 `en-US.json` / `zh-CN.json` 将生硬的 `Inherit configuration / 继承配置` 优化为更自然的 `Default model / 默认模型`。
2. **对话流气泡、Markdown 排印与工具调用微时间线精修**：
   - `packages/overlay/src/styles/surfaces/chat-bubble.css`：用户消息气泡升级为 `18px` 大圆角（与 Hero Composer 呼应）、轻钴蓝浅层洗色与柔和微阴影，运行态头像环升级为 Cobalt 主色，拉宽轮次垂直呼吸节奏。
   - `packages/overlay/src/styles/surfaces/markdown.css`：建立 `h1`（`22px`）/ `h2`（`15px`）/ `h3`（`14px`）清晰标题阶梯；代码块升级 `12px` 圆角、独立浅底工具栏与宽松内边距；表格正文从 `11px` 提升至 `13px` 并圆角收框；引用块增加轻钴蓝底色洗层。
   - `packages/overlay/src/styles/surfaces/messages.css`：工具调用展开触发行改为轻胶囊悬停交互（运行态图标 Cobalt 高亮），展开主体左侧时间线升级为 `2px` 钴蓝柔和引导线，工具卡片与载荷框统一升级为 `12px` 轻柔圆角表面。
3. **右侧 Dock、Side Chat、Mission Board、Squad Market 与 Providers 视觉统一**：
   - `packages/overlay/src/styles/surfaces/{side-chat,inspector}.css`：Side Chat 输入框与空态图标对齐 Hero Composer 圆角与钴蓝聚焦环；右侧面板分割线与预览证据卡片统一柔和层级。
   - `packages/overlay/src/components/MissionBoard.tsx` & `mission-board.css`：空状态重构为居中浮起工作室卡片 + 钴蓝图标方标；5 泳道增加柔和圆角表面分区，任务卡片升级 `12px` 圆角、顶部泳道状态色条与悬停微抬升。
   - `packages/overlay/src/components/settings/ExpertSquadMarketPanel.tsx` & `settings.css`：将顶部 Squad Market 入口升级为带钴蓝渐变洗色、品牌图标方标与目录计数胶囊的旗舰发现横幅卡，明确主次层级。
   - `packages/overlay/src/components/settings/ProvidersPanel.tsx` & `settings.css`：为已配置与 227 家目录服务商行统一加入 `30px` 圆角首字母徽标（已连接服务商自动呈现翡翠绿徽标，一眼区分在线状态），并将新建/编辑表单保存主按钮升级为 Cobalt 钴蓝。

### 8.2 验证结果

- `bun run --cwd packages/overlay check:css-tokens`（9,937 条引用、277 个全局 Token 通过）
- `bun run --cwd packages/overlay check:i18n`（2 套语言、3,590 项完整对齐）
- `bun run --cwd packages/overlay typecheck` 与 `bun run --cwd packages/overlay build`（含 `check:renderer-surface`）通过
- 聚焦非 UI 契约测试与 `check:architecture-index && docs:check` 通过
- 真实隔离服务 `http://127.0.0.1:14877/ui/`（最新构建 `main-CZ6TOM72.js`）完成中英双语（`en-US` / `zh-CN`）、浅深多主题实屏截图目视复核，控制台 0 报错。

### 8.3 下一步高价值优化建议（Phase 3 路线）

1. **P0 —— Windows / Web 顶栏去传统菜单栏化**：将 `File Edit View Help` 四个传统桌面菜单项收敛到左上角品牌图标下拉菜单（或 `Alt` 呼出），进一步释放顶部留白并对齐现代桌面 AI 客户端视觉。
2. **P0 —— 真实长对话与多步任务动态实屏打磨**：在带真实多轮 Markdown、代码高亮、多步工具调用与 Mission Board 5 泳道卡片的运行态会话中继续精调信息密度、流式输出微动效与右侧交付产物预览外框。
3. **P1 —— Squad Market 应用内卡片画廊与分类筛选**：直接在应用内渲染专家团精选卡片网格（2–3 列、分类胶囊筛选、一键安装状态），不必每次跳出浏览器才能浏览目录。
4. **P1 —— Providers 已连接卡片网格与常用推荐区**：在搜索框上方把当前已连接的 5 家服务商与热门常用厂商（OpenAI / Anthropic / Google / DeepSeek / Moonshot）以 2–3 列状态卡置顶呈现，减少在 227 家列表中滚动查找。
5. **P2 —— Usage 趋势图与 Settings 左侧菜单精简**：为 Usage 补充按日/周柱状趋势微图与费用构成条；将 Settings 左侧 18 项菜单进一步按高频/低频收拢分组，降低视觉负担。

---

## 九、Phase 3 持续优化实施记录与下一步建议

### 9.1 本轮 Phase 3 落地内容

1. **Windows / Web 顶栏传统菜单栏现代化收纳**：
   - `packages/overlay/src/components/titlebar/TitlebarMenubar.tsx` & `packages/overlay/src/styles/surfaces/titlebar.css`：将常驻的 `File Edit View Help` 四个传统文本菜单收敛到一枚紧凑的应用菜单图标按钮（`data-ui="titlebar-menubar-reveal"`）；常态窗口顶部极为清爽，点击按钮或按 `Alt` / `Alt+F/E/V/H` 即可立即展开完整菜单并保留全部快捷键与 macOS 原生菜单行为。
2. **Providers 顶部“已连接 / 常用快速接入”卡片网格**：
   - `packages/overlay/src/components/settings/ProvidersPanel.tsx` & `packages/overlay/src/styles/surfaces/settings.css`：在搜索未激活时自动于目录上方渲染 3 列状态卡片网格——已连接服务商（含翡翠绿徽标、`已连接` 胶囊、标识符与模型数量）一目了然；当尚未连接任何服务商时自动切换为“常用快速接入”卡片（仅从真实目录中筛选 `OpenAI / Anthropic / Google / DeepSeek / OpenRouter / Moonshot AI`），点击任意卡片即平滑展开并聚焦对应配置行，零双源状态。
3. **Settings 侧栏层级纠偏与 Scheduled Automations 卡片化**：
   - `packages/overlay/src/styles/surfaces/settings.css`：将 Settings 左侧分组标题从 `13px` 修正为克制的 `11px` 大写宽字距小标，导航项提升至 `13px` 圆角高亮行，扭转此前“分组标题比条目更大”的层级倒挂问题。
   - `packages/overlay/src/components/settings/ScheduledAutomationsPanel.tsx` & `automations.css`：`+ New automation / 新建自动化` 主按钮升级 Cobalt 钴蓝；下方“建议”模板从无边框文字行升级为带钴蓝图标与微阴影的浮起建议卡片。

### 9.2 边测边修与验证结果

- **实屏目视验证揪出并修复的交互根因**：
  - 首轮截图验证中点击 `···` 紧凑按钮后菜单栏未展开；通过实时 DOM 观测定位根因——`···` 按钮位于 Kobalte `Menubar.Root` 外部，点击触发 `setMenubarRevealed(true)` 后，Kobalte 外部点击监听同帧以 `null` 回调 `handleMenuValueChange(null)`，导致 `closeMenu()` 将 `menubarRevealed` 立即重置回 `false`。改为仅在下拉菜单由打开转为关闭或显式收起时才隐藏菜单栏后，重启隔离服务加载最新构建 `main-C1-f2Q5L.js` 复测，实屏目视确认 `···` 展开 `File Edit View Help` 与打开 `File` 下拉菜单完全正常，中英双语浅深主题控制台 0 报错。
- **静态门禁与构建**：`check:css-tokens`（9,998 条引用通过）、`check:i18n`（3,595 个键位对齐）、`typecheck`、`build`（Vite + `check:renderer-surface`）、31 项非 UI 契约测试与 `check:architecture-index && docs:check` 全部通过。

### 9.3 下一步优化建议（Phase 4 精细化路线）

1. **P0 —— 真实运行态长对话与多步 Mission 看板动态实屏精修**：利用含多轮 Markdown、代码高亮、多步工具调用与多泳道 Mission 卡片的真实会话做动态截图审查，继续打磨流式回复动效、长代码块滚动条与右侧交付产物外框。
2. **P1 —— Squad Market 应用内精选发现画廊**：将已接入的专家团目录在应用内直接以 2–3 列大卡片 + 分类胶囊筛选呈现，无需每次跳出外部浏览器。
3. **P1 —— Usage 趋势图表与费用分布**：在现有年度热力图基础上补充按日/周柱状趋势微图与按模型/服务商占比条，让数据仪表盘真正具备可操作洞察力。
4. **P2 —— 新手首次启动引导与空态温度**：针对未配置任何模型服务商的全新环境，在首页提供一条轻巧可关闭的“30 秒连接你的第一个模型”引导条，直接跳转至 Providers 快速接入卡，打通首次打开到首次对话的最后一公里。

---

## 十、Phase 4 持续优化实施记录与下一步建议

### 10.1 本轮 Phase 4 落地内容

1. **Command Palette（命令面板）与全局模态弹窗工作室化精修**：
   - `packages/overlay/src/styles/surfaces/cmdk.css`：弹窗升级为 `18px` 大圆角（`--oc-radius-xl`）、`760px` 精致聚焦宽度与 `15px` 搜索输入框（配柔和底部分割线）；分组标题升级为 `11px` 大写宽字距小标；高亮选态切换为 Cobalt 钴蓝浅层高亮 + 钴蓝图标；快捷键胶囊升级为等宽键盘键帽质感。
   - `packages/overlay/src/styles/surfaces/dialog.css`：全部模态弹窗（新建任务、目标设置等）升级为 `18px` 大圆角、柔和分割线与阻尼弹簧入场缓动（`--ui-timing-spring`）。
2. **Usage（用量统计）卡片化仪表盘完善**：
   - `packages/overlay/src/styles/surfaces/usage.css`：为 Token 活动热力图（`.usage-section--activity`）、洞察分析卡（`.usage-insight`）与模型明细表（`.usage-section--models`）统一补齐 `12px` 圆角、清晰边框与微浮阴影的 Studio Card 容器，与顶部 KPI 概览卡形成完整视觉闭环。
3. **Squad Market（专家团市场）应用内精选发现画廊**：
   - `packages/overlay/src/components/settings/ExpertSquadMarketPanel.tsx` & `settings.css`：将随附目录查询从 `limit: 1` 升级为 `limit: 12`，并在已连接项目存在目录条目时渲染 2 列应用内“精选专家团”卡片网格（含首字母圆角徽标、版本号、双行简介、Code/Work 分类标签、公开详情链接以及调用 `installExpertSquadMarketPackage` 的一键应用内安装按钮）。
4. **首页零服务商新手引导条**：
   - `packages/overlay/src/components/Conversation.tsx` & `conversation.css`：当服务端已连接且模型目录已就绪、但尚未配置任何可用模型服务商时，在首页起步卡上方自动呈现一条轻巧可关闭的钴蓝引导条（一键直达 Providers 快速接入卡）；已有已连接服务商时完全隐藏，零干扰。

### 10.2 边测边修与验证结果

- **实屏目视验证揪出并修复的运行时异常**：首轮截图检查发现 `Squad Market` 触发了 ErrorBoundary（`Could not display this settings page`），根因是新增的 `marketEntries` `createMemo` 声明早于 `currentMarketRead`，触发了 TDZ（Temporal Dead Zone，暂时性死区）引用错误。调整声明顺序后重新构建 `main-DcYfvem7.js` 并重启隔离服务复测，实屏目视确认 `Command Palette`、`Usage`、`Create Mission` 弹窗与 `Squad Market` 在中英双语、浅深双主题下全部正常渲染且控制台 0 报错。
- **静态门禁与构建**：`check:css-tokens`（10,089 条引用通过）、`check:i18n`（3,602 个键位完整对齐）、`typecheck`、`build`（Vite + `check:renderer-surface`）、31 项非 UI 契约测试与 `check:architecture-index && docs:check` 全部通过。

### 10.3 下一步优化建议（Phase 5 深度打磨路线）

1. **P0 —— 真实运行态长对话与多泳道 Mission 看板实屏精修**：创建包含多轮 Markdown 报告、代码高亮、多步工具调用折叠/展开、右侧交付产物预览与 5 泳道卡片的真实运行态会话，逐像素核验长文本流式渲染动效、时间线呼吸感与产物外框细节。
2. **P1 —— Squad Market 免项目范围浏览能力评估**：当前后端 `/expert-squad/market` 依赖已连接的项目目录（无项目时提示“需要已连接的项目才能读取随附目录”），若后端开放全局只读随附目录浏览接口，应用内精选画廊即可在首次打开时零门槛直接展示全部专家团。
3. **P1 —— Usage 按日/周柱状趋势微图**：在年度热力图之外，针对“今日 / 本周 / 本月”周期提供简洁的 Cobalt 柱状趋势条，让短期调用波峰和费用波动更直观。
4. **P2 —— Settings 其余低频二级页（Skill Library / MCP Connections / Channel / Memory）卡片化收尾**：延续本轮已验证的“首字母圆角徽标 + 状态胶囊 + 统一 Studio Card”语言，把剩余扩展管理页全部拉齐到同一视觉水准。

---

## 十一、Phase 5 持续优化实施记录与下一步建议

### 11.1 本轮 Phase 5 落地内容

1. **Usage 短期柱状趋势图（`Today / This week / This month`）**：
   - `packages/overlay/src/components/settings/UsagePanel.tsx` & `usage.css`：将 `Today / This week / This month` 三个短期视图从单排 18px 小方块升级为 `112px` 高等比 Cobalt 垂直柱状趋势图（保留原有 `ListboxRoot` 键盘导航、无障碍读屏与每柱精确 Tooltip，空态呈现精致 `4px` 基线柱，并仅在年度热力图展示色阶图例）。
2. **`About` 品牌页浅色徽标对比度修复与卡片化**：
   - `packages/overlay/src/components/ConfigDialogHost.tsx` & `settings.css`：修复此前 `About` 页仅硬编码深色模式专用 `opencorvus-logo-dark.svg` 导致浅色模式下徽标发白对比度不足的问题，统一改为深浅双主题感知折纸乌鸦徽标方框，并将页头品牌区与 3 列运行状态摘要升级为 Cobalt 渐变品牌卡与浮起 KPI 摘要卡。
3. **其余扩展设置页（Skill Library / Channel）视觉统一**：
   - `packages/overlay/src/components/settings/SkillMarketPanel.tsx` & `settings.css`：将技能市场主搜索按钮统一为 Cobalt 钴蓝，`Skill Library` 拖放区升级为钴蓝虚线卡片，`Channel` 指南条升级为标准 `12px` 圆角 Studio Card。

### 11.2 验证结果

- `bun run --cwd packages/overlay check:css-tokens`（10,136 条引用、277 个全局 Token 通过）
- `bun run --cwd packages/overlay check:i18n`（3,602 个键位对齐）
- `bun run --cwd packages/overlay typecheck`、`build`（Vite `main-BVUNxyRB.js` + `check:renderer-surface`）、31 项聚焦非 UI 契约测试与 `check:architecture-index && docs:check` 全部通过
- 真实隔离服务 `http://127.0.0.1:14877/ui/` 完成中英双语（`en-US` / `zh-CN`）、浅深双主题实屏截图目视复核（覆盖 `Usage` 周/月柱状趋势图、`About` 浅深色双主题徽标与卡片、`Skill Library` 与 `Channel`），控制台 0 报错。

### 11.3 下一步优化建议（Phase 6 进阶体验路线）

1. **P0 —— 真实运行态长对话与多泳道 Mission 看板逐屏走查**：在含真实多轮 Markdown 报告、代码高亮、多步工具调用折叠/展开、右侧交互产物预览（PDF / 表格 / 图表）与多泳道 Mission 卡片的完整运行会话中进行动态实屏审查，针对真实内容密度与流式动效做最后一公里微调。
2. **P1 —— Squad Market 免项目范围只读目录支持**：评估在后端开放只读随附目录浏览接口，使用户在未选择项目时打开 `Squad Market` 即可直接浏览并预览全部应用内“精选专家团”画廊卡片。
3. **P1 —— 侧栏会话列表与工作账本精细化**：为最近会话与项目分组补充更清晰的运行状态微动效、更柔和的悬停操作按钮过渡，以及长项目名/路径的优雅截断节奏。
4. **P2 —— 自定义主题微调与阅读字号舒适度开关**：在 `Appearance` 8 主题可视化画廊下方补充“阅读字号（紧凑 / 标准 / 舒适）”快捷分段控制，满足不同显示器 DPI（Dots Per Inch，每英寸点数）与长时间阅读偏好。

---

## 十二、Phase 6 持续优化实施记录与下一步建议

### 12.1 本轮 Phase 6 落地内容

1. **侧栏工作台账（Work Ledger）层级与交互微精修**：
   - `packages/overlay/src/styles/surfaces/work-ledger.css` & `sidebar.css`：将侧栏 `PROJECTS / 项目` 等分组标题统一为与 Settings 导航完全一致的 `11px` 大写宽字距小标；将项目组名提升至 `medium` 字重以清晰锚定下属会话，并为文件夹图标补充悬停柔化过渡；为工作行激活态（`[data-active="true"]`）补充 Cobalt 钴蓝浅层选态与图标主色高亮，同时为行尾悬停操作按钮增加轻微位移动效。
2. **外观设置新增“界面缩放 / 阅读舒适度”快捷分段切换**：
   - `packages/overlay/src/components/settings/AppearancePanel.tsx` & `en-US.json` / `zh-CN.json`：在 `Language / 语言` 行下方新增 `Display scale / 界面缩放`（`Compact / 紧凑 90%`、`Standard / 标准 100%`、`Comfortable / 舒适 110%`）三档分段控件，直接复用 `settingsStore.zoom` + `applyZoom` + `saveSettings` 单一权威来源（含保存失败自动回滚与自定义缩放值无损兼容，零影子状态）。
3. **更新日志（Release Notes）编辑级卡片排版与通用设置行距精修**：
   - `packages/overlay/src/components/settings/ReleaseNotesPanel.tsx` & `settings.css`：将版本详情视图 `.release-notes-detail` 升级为带圆角边框与微浮阴影的 Studio Editorial Card，页头版本号与发布日期采用单行基线两端对齐，并将列表与详情中的 `Current version / 当前版本` 徽章统一升级为 Cobalt 钴蓝（`tone="accent"`）；同步微调历史列表行内边距与通用设置行（`.general-panel .s-row`）垂直呼吸节奏。

### 12.2 验证结果

- `bun run --cwd packages/overlay check:css-tokens`（10,163 条引用、277 个全局 Token 通过）
- `bun run --cwd packages/overlay check:i18n`（2 套语言、3,607 个顶层 key 完整对齐）
- `bun run --cwd packages/overlay typecheck`、`build`（Vite `main-BeWMxcQ2.js` + `check:renderer-surface`）、31 项聚焦非 UI 契约测试与 `check:architecture-index && docs:check` 全部通过
- 真实隔离服务 `http://127.0.0.1:14877/ui/`（Node.js Playwright + Chrome）完成 12 张桌面端实屏截图目视复核：
  - 覆盖浅色/深色主题、中英双语（`en-US` / `zh-CN`）、侧栏 `PROJECTS / 项目` 分组标题与项目组字重、`Appearance` 新增三档缩放实时切换实测（`--ui-scale` 实测 `1.000` → `1.100` → `1.000` 完整恢复）、`Release Notes` 详情编辑卡片与历史列表 Cobalt 徽章，以及 `General` 通用设置卡片，控制台 0 报错。

### 12.3 下一步优化建议（Phase 7 深度场景与信息架构路线）

1. **P0 —— 真实运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：利用含真实多轮 Markdown 报告、代码高亮、多步工具调用折叠/展开、右侧交付产物预览（PDF / 表格 / 图表）与多泳道 Mission 卡片的完整运行态会话做实屏走查，微调流式输出动效、代码块滚动条与右侧面板视觉密度。
2. **P1 —— Squad Market 免项目范围只读目录浏览**：评估在后端开放全局只读随附目录接口，使首次启动或尚未打开项目时进入 `Squad Market` 也能直接浏览应用内 2 列精选专家团画廊与简介，进一步降低发现门槛。
3. **P1 —— Archive（归档）与 Network / Memory 设置页视觉收尾**：延续已验证的 Studio Card、Cobalt 主色徽章与列表行悬停节奏，统一 `Archive`、`Network` 与 `Memory & Context` 三个二级页的卡片层次、空状态与筛选栏细节，实现全部 18 个 Settings 子页 100% 视觉闭环。
4. **P2 —— 对话顶部上下文栏与面包屑轻量化**：在进入具体项目/任务会话后，精简主画布顶栏的信息噪点（路径展示、右侧 Dock 切换开关、模式状态胶囊），让阅读区与输入框在 13 寸笔记本分辨率下获得更大净可视高度。

---

## 十三、Phase 7 持续优化实施记录与下一步建议

### 13.1 本轮 Phase 7 落地内容

1. **剩余设置二级页（`Archive`、`Network`、`Memory & Context`）Studio Card 视觉闭环**：
   - `packages/overlay/src/components/settings/ArchivePanel.tsx` & `settings.css`：为归档列表容器（`[data-ui="archive-panel"] .s-detail-section > .s-surface`）补齐与全站一致的 `12px` 圆角边框与微浮阴影 Studio Card 包装，移除多余页头底线；有归档条目时将计数徽章升级为 Cobalt 主色（`tone="accent"`），并为每行类型图标补齐 `28px` 圆角图标底盒（`.archive-row-title__icon`）。
   - `packages/overlay/src/styles/surfaces/settings.css`：优化 `Network`（`.network-panel`）表单卡片内相邻输入项（`.s-row:has(.oc-text-field)`）的纵向节奏，移除输入框之间生硬的表格横线，仅在底部操作栏前保留清晰分隔线，对齐现代工作室表单观感。
   - `packages/overlay/src/components/settings/MemoryContextPanel.tsx` & `settings.css`：为 `Memory & Context` 项目元数据（修订号 / Token 数 / 更新时间）升级圆角胶囊标签与等宽数字，将项目路径改为等宽字体并增大 `MEMORY.MD` 内容预览框圆角与留白；同步将全站设置空状态（`.s-empty`）升级为居中舒展留白布局。
2. **活跃会话顶部上下文栏（Chat Header）轻量化精修**：
   - `packages/overlay/src/styles/surfaces/header.css` & `conversation.css`：淡化主画布顶栏底部分割线（65% 柔和透明度），为标题更多菜单按钮补充柔和悬停洗色；将右侧编辑器启动器与右侧 Dock 切换按钮由常态灰底改为静息透明、悬停浮显边框底色，并为右侧 Dock 激活态（`[aria-pressed="true"]`）引入 Cobalt 钴蓝高亮反馈。

### 13.2 验证结果

- `bun run --cwd packages/overlay check:css-tokens`（10,199 条引用、277 个全局 Token 通过）
- `bun run --cwd packages/overlay check:i18n`（2 套语言、3,607 个顶层 key 完整对齐）
- `bun run --cwd packages/overlay typecheck`、`build`（Vite `main-Amo-MdAO.js` + `check:renderer-surface`）、31 项聚焦非 UI 契约测试与 `check:architecture-index && docs:check` 全部通过
- 真实隔离服务 `http://127.0.0.1:14877/ui/`（Node.js Playwright + Chrome）完成 10 张桌面端实屏截图目视复核，覆盖浅色/深色主题、中英双语（`en-US` / `zh-CN`）下的 `Network`、`Memory & Context`、`Archive` 与 `MCP Connections`，控制台 0 报错。

### 13.3 下一步优化建议（Phase 8 深度运行态与交互打磨路线）

1. **P0 —— 真实运行态长对话、交互交付产物与多泳道 Mission 看板逐屏精修**：利用含真实多轮 Markdown 报告、代码高亮、多步工具调用折叠/展开、右侧交互产物预览（PDF / 表格 / 图表）与多泳道卡片的完整运行态会话做实屏走查，打磨流式回复微动效、长代码块滚动条与右侧面板视觉密度。
2. **P1 —— Squad Market 免项目范围只读目录浏览**：评估在后端开放全局只读随附目录接口，使未打开项目时进入 `Squad Market` 即可直接展示应用内 2 列精选专家团画廊卡片，消除首次发现门槛。
3. **P1 —— `Memory & Context` 搜索栏双放大镜去重与 `Chat / Work / Mission Skills` 细节走查**：检查 `MemoryPanel` 内部搜索框左右重复搜索图标的布局细节，并完成 `Chat`、`Work`、`Mission Skills` 三个产品配置页的浅深色双语实屏复核，确保零遗漏。
4. **P2 —— 多主题长尾调色复核（`Ivory` / `Sage` / `Mist Blue` / `VS Code Dark` / `Graphite Violet`）**：针对 5 套衍生主题在 Home、Usage 柱状图、Release Notes 卡片与 Providers 网格下的对比度与 accent 协调度做一次集中视觉巡检。

---

## 十四、Phase 8 持续优化实施记录与下一步建议

### 14.1 本轮 Phase 8 落地内容

1. **修复 `SearchField` 双放大镜重复渲染问题**：
   - `packages/overlay/src/components/ui/SearchField.tsx`：当传入 `onSubmit` 回调时（应用于 `Memory & Context` 笔记搜索与 `TerminalArtifact` 终端搜索），将右侧提交按钮图标由重复的 `search` 替换为清晰的 `nav-forward`（右向提交箭头），在保持全部无障碍属性与键盘交互契约的同时消除左右双放大镜视觉瑕疵。
2. **`Chat`、`Work` 与 `Mission Skills` 产品配置页视觉纠偏与统一**：
   - `packages/overlay/src/styles/surfaces/settings.css`：取消 `ConversationCapabilityPanel`（`Chat` / `Work`）外层引导分组误套的卡片边框与阴影，避免打开项目后内部 `Skills` / `MCP` 卡片产生双层嵌套边框，同时让无项目时的提示横幅清爽落盘。
   - `packages/overlay/src/components/settings/MissionSkillPanel.tsx` & `settings.css`：为 `Mission Skills` 目录分组补齐 `contentInset` 上下呼吸内边距；将筛选标签升级为圆角胶囊与 Cobalt 选态，为列表行补齐 `28px` 圆角图标底盒与柔和悬停圆角；有可用技能时计数与详情来源徽章统一升级为 Cobalt 主色（`tone="accent"`），详情页升级为 Studio Editorial Card 与大写宽字距眉标。
3. **5 套衍生主题全场景实机视觉巡检（`Ivory` / `Sage` / `Mist Blue` / `VS Code Dark` / `Graphite Violet`）**：
   - 逐一实屏核验 5 套衍生主题的首页画布、折纸乌鸦徽标与 Usage 仪表盘热力图色阶，确认全部 7 套主题（含 `Light` / `Dark`）表面层级、阴影柔和度与主题专属强调色完全协调。

### 14.2 验证结果

- `bun run --cwd packages/overlay check:css-tokens`（10,216 条引用、277 个全局 Token 通过）
- `bun run --cwd packages/overlay check:i18n`（2 套语言、3,607 个顶层 key 完整对齐）
- `bun run --cwd packages/overlay typecheck`、`build`（Vite `main-BYIbIix-.js` + `check:renderer-surface`）、31 项聚焦非 UI 契约测试与 `check:architecture-index && docs:check` 全部通过
- 真实隔离服务 `http://127.0.0.1:14877/ui/`（Node.js Playwright + Chrome）完成 18 张桌面端实屏截图目视复核，覆盖 `Memory & Context` 搜索栏修复、`Chat / Work / Mission Skills` 浅深色双语页面，以及全部 5 套衍生主题首页与 Usage 仪表盘，控制台 0 报错。

### 14.3 下一步优化建议（Phase 9 深度运行态与全栈联动路线）

1. **P0 —— 真实运行态长对话、交付产物与多泳道 Mission 看板逐屏走查**：在真实已连接工作区下驱动含多轮 Markdown 报告、代码块、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道 Mission 卡片的完整会话，逐像素打磨流式输出动效与内容密度。
2. **P1 —— Squad Market 免项目范围只读目录接口（前后端联动）**：在后端开放全局只读随附目录读取能力，使用户未打开项目时进入 `Squad Market` 即可直接预览应用内 2 列精选专家团画廊卡片，彻底消除空态等待。
3. **P1 —— 右侧 Dock 面板工具栏与文件树 / 变更视图精修**：将右侧停靠栏内的 `Files`（文件浏览器）、`Changes`（变更差异）、`Deliverables`（交付物）顶部工具栏与空状态拉齐至统一工作室质感，强化左右双栏协调感。
4. **P2 —— 键盘快捷键速查表与微交互体验打磨**：在 `About` 或 Command Palette 中提供结构化分组的快捷键视觉卡片，并优化多标签切换与抽屉展开的阻尼节奏。

---

## 十五、Phase 9 持续优化实施记录与下一步建议

### 15.1 本轮 Phase 9 落地内容

1. **右侧停靠栏（Right Dock）标签栏与空态启动器工作室化升级**：
   - `packages/overlay/src/styles/surfaces/workspace.css`：柔化 `.right-dock-tabs` 底部边线（65% 透明度，与左侧主画布顶栏保持连贯水平线）；为激活标签（`.right-dock-tab[data-selected]`）升级 Cobalt 钴蓝浅层选态、中等字重与 Cobalt 图标高亮，与左侧侧栏激活态视觉完全对称；为非激活标签关闭按钮引入柔化默认透明度与悬停完全显现过渡；将空态工具启动器（`.right-dock-empty__list`）升级为居中浮起 Studio Card（圆角边框与柔和阴影）。
2. **文件浏览器（File Explorer）与变更审查（Changes）视觉精修**：
   - `packages/overlay/src/styles/surfaces/inspector.css`：为 `.file-explorer-list` 增加柔和水平内边距，文件树行升级为圆角胶囊选态并统一采用 Cobalt 钴蓝激活洗色；空状态改为居中舒展留白。
   - `packages/overlay/src/styles/surfaces/changes.css`：柔化 `.changes-review-workspace` 顶部分割线与 `.changes-file-pane` 左侧分割线，减轻分屏视觉噪音。
3. **通知收件箱（Mailbox）细节精修**：
   - `packages/overlay/src/styles/surfaces/mailbox.css`：柔化头部底部分割线；将未读计数升级为圆角等宽数字胶囊；为未读与选中条目补充柔和 Cobalt 边框与底色层次；将收件箱空态铃铛图标升级为带边框微浮阴影的 Cobalt 圆角图标方框。

### 15.2 验证结果

- `bun run --cwd packages/overlay check:css-tokens`（10,258 条引用、277 个全局 Token 通过）
- `bun run --cwd packages/overlay check:i18n`（2 套语言、3,607 个顶层 key 完整对齐）
- `bun run --cwd packages/overlay typecheck`、`build`（Vite `main-CuePNUJP.js` + `check:renderer-surface`）、31 项聚焦非 UI 契约测试与 `check:architecture-index && docs:check` 全部通过
- 真实隔离服务 `http://127.0.0.1:14877/ui/`（Node.js Playwright + Chrome）完成 10 张桌面端实屏截图目视复核：
  - 覆盖浅色/深色主题、中英双语（`en-US` / `zh-CN`）的 Mailbox 收件箱空态，以及激活真实工作区（`Quick Workspace`）后展开的 Right Dock `Explorer` 文件树、空态工具启动卡与深色模式标签栏，控制台 0 报错。

### 15.3 下一步优化建议（Phase 10 深度交互与全栈联动路线）

1. **P0 —— 真实运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：在配置可用模型服务商后驱动包含多轮 Markdown 报告、代码高亮、多步工具调用折叠/展开、右侧交互产物预览（PDF / 表格 / 图表）与多泳道卡片的完整运行会话，逐像素打磨流式回复微动效与内容密度。
2. **P1 —— Squad Market 免项目范围只读目录接口（前后端联动）**：在后端开放全局只读随附目录浏览接口，使用户未打开项目时进入 `Squad Market` 即可直接预览应用内 2 列精选专家团画廊卡片，消除首次发现门槛。
3. **P1 —— 侧栏 Tooltip 与 Settings 返回焦点微体验打磨**：在从 Settings 返回主工作区时（如点击 `Back to app` 或按 `Esc`），实机截图中偶见侧栏 `Settings` 按钮因焦点回落而短暂弹出介绍 Tooltip；评估仅在鼠标悬停或键盘 Tab 导航时触发 Tooltip，避免从弹窗返回时遮挡画布左侧边缘。
4. **P2 —— 键盘快捷键速查表（Shortcuts Cheatsheet）视觉卡片**：在 `About` 或 Command Palette 中补充按功能分组的键盘键帽速查卡，帮助效率用户快速掌握命令面板、右侧 Dock、缩放与多步任务快捷键。

---

## 十六、Phase 10 持续优化实施记录与下一步建议

### 16.1 本轮 Phase 10 落地内容

1. **根治弹窗关闭焦点回落导致的侧栏 Tooltip 误弹遮挡**：
   - `packages/overlay/src/components/WorkLedger.tsx`：在 `WorkLedgerNavigationAction` 中引入 `suppressNextFocus` 一次消费抑制态，并改由真实指针移动（`onPointerMove`）而非弹窗卸载时浏览器自动合成的 `pointerenter` 解除抑制。无论用户点击 `Back to app` 还是在原地按 `Esc` 退出设置弹窗，侧栏 `Settings` 按钮回落焦点时均不再误弹介绍 Tooltip 遮挡主画布；同时完整保留鼠标悬停（450ms）与键盘 Tab 导航的无障碍提示行为。
2. **`About` 更新日志入口卡与快捷键双列键帽速查卡升级**：
   - `packages/overlay/src/components/ConfigDialogHost.tsx` & `settings.css`：将 `About` 页中 `Release notes` 入口与 `Keyboard Shortcuts` 折叠区统一升级为 Studio Card 容器（`.about-card` / `.about-shortcuts`）；展开后的快捷键改为双列网格（窄屏自动退回单列），每条快捷键封装为独立浅底圆角单元格，搭配带微立体底边的浮起等宽键帽（`kbd`）。

### 16.2 边测边修与验证结果

- **首轮实屏验证揪出的边界场景与修复**：首轮验证确认点击 `Back to app` 已实现 0 误弹（`TOOLTIP_VISIBLE_AFTER_BACK: 0`），但原地按 `Esc` 仍出现 1 次误弹（`TOOLTIP_VISIBLE_AFTER_ESC: 1`），定位原因为弹窗关闭时静止指针触发了合成 `pointerenter`；同时目视发现双列快捷键无底色分隔导致左列说明紧邻右列键帽。将解除抑制改为真实 `onPointerMove` 并为快捷键行补齐独立浅底单元格后，重启隔离服务加载最新构建 `main-DJcT8Mdg.js` 复测：
  - `TOOLTIP_VISIBLE_AFTER_BACK: 0`、`TOOLTIP_VISIBLE_AFTER_ESC: 0`、`TOOLTIP_VISIBLE_ON_HOVER: 1`，控制台 0 报错；
  - 目视复核浅色/深色与中英文（`en-US` / `zh-CN`）下的 `About` 快捷键速查卡与无遮挡 Home 主画布，全部通过。
- **静态门禁与构建**：`check:css-tokens`（10,281 条引用、277 个全局 Token）、`check:i18n`（3,607 个顶层 key 对齐）、`typecheck`、`build`（`main-DJcT8Mdg.js` + `check:renderer-surface`）、31 项聚焦非 UI 契约测试与 `check:architecture-index && docs:check` 全部通过。

### 16.3 下一步优化建议（Phase 11 全栈联动与深度运行态路线）

1. **P0 —— 真实运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：配置真实模型服务商并运行多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道 Mission 卡片，针对真实信息密度与流式回复微动效完成最后一公里调优。
2. **P1 —— Squad Market 免项目范围只读目录接口（前后端联动）**：在后端开放全局只读随附目录浏览能力，使首次启动或未打开项目时进入 `Squad Market` 即可直接预览应用内 2 列精选专家团画廊与简介，彻底打通零门槛发现体验。
3. **P1 —— Installed Expert Squads（已安装专家团）详情与卡片微精修**：在真实项目安装专家团后，实屏审查 `Installed Expert Squads` 列表、筛选标签与详情视图，拉齐至与 `Squad Market` / `Mission Skills` 一致的视觉完成度。
4. **P2 —— 桌面端窄窗口（1120×720 / 1280×800）响应式回归巡检**：针对 13 寸笔记本常见视口尺寸做一轮全面巡检，确认双栏布局（Sidebar + Home/Chat + Right Dock）与设置弹窗在紧凑宽度下无横向溢出与挤压。

---

## 十七、Phase 11 持续优化实施记录与下一步建议

### 17.1 本轮 Phase 11 落地内容

1. **`Squad Market` 应用内精选画廊去双框精修**：
   - `packages/overlay/src/components/settings/ExpertSquadMarketPanel.tsx` & `settings.css`：在激活真实工作区加载出 117 个随附专家团并渲染 2 列精选卡片后，发现外层 `<SettingsGroup>` 的默认卡片规则给卡片网格套了一层冗余外框。为精选分组补充 `.expert-squad-market-featured` 并以更高优先级选择器移除冗余外层卡片边线与内边距，使 2 列精选卡片直接浮于暖白/深靛画布之上，与顶部旗舰横幅左右精准对齐。
2. **`Installed Expert Squads` 工作室卡片列表与激活态强化**：
   - `packages/overlay/src/components/settings/ExpertSquadPanel.tsx` & `settings.css`：将裸排的已安装专家团列表升级为标准 `12px` 圆角 Studio Card（含行间极细分割线与 `52px` 舒适行高）；筛选标签升级为圆角胶囊与 Cobalt 选态；每行左侧图标升级为 `32px` 圆角底盒，并将当前生效专家团（`Effective active / 当前生效`）由浅灰文字升级为翡翠绿状态徽章（`tone="ok"`）+ 翡翠绿图标底盒，与已连接服务商、已安装市场卡片形成统一视觉语义。
3. **紧凑桌面视口（`1120×720`）全场景响应式巡检**：
   - 集中实屏核验 `1120×720` 分辨率下的 `Home`、`Home + Right Dock Explorer` 三栏同屏、`Squad Market`、`Installed Expert Squads`、`Providers`、`Usage` 与 `Appearance`，确认起步卡片自动优雅折排为 2×2、无横向溢出且信息层次清晰。

### 17.2 边测边修与验证结果

- **首轮实屏验证发现并修复的优先级问题**：首轮实屏截图确认 `Installed Expert Squads` 改造立竿见影，同时发现 `.expert-squad-market-featured > .s-group-body` 因选择器优先级 `(0,2,0)` 低于 `.s-group:has(> .s-section-head) > .s-group-body` 的 `(0,3,0)` 未生效；提升为 `.s-group.expert-squad-market-featured:has(> .s-section-head) > .s-group-body` 并重建 `main-C_K33I21.js` 后复测，浅深色、中英文与 `1120×720` 精选画廊全部彻底去双框，页面 0 报错。
- **静态门禁与构建**：`check:css-tokens`（10,295 条引用、277 个全局 Token）、`check:i18n`（3,607 个顶层 key 对齐）、`typecheck`、`build`（`main-C_K33I21.js` + `check:renderer-surface`）、31 项聚焦非 UI 契约测试与 `check:architecture-index && docs:check` 全部通过。

### 17.3 下一步优化建议（Phase 12 深度交互与详情视图路线）

1. **P0 —— 真实运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：配置真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道卡片，针对真实信息密度与流式回复微动效完成最后一公里调优。
2. **P1 —— `Squad Market` 应用内搜索/分类筛选与更多卡片浏览**：当前应用内“精选专家团”固定展示前 12 个按字母排序的条目（导致首屏 6 张卡均为 `A` 开头），建议在应用内画廊顶部增加轻量关键词搜索框与 `All / Code / Work` 分类胶囊筛选，让用户无需离开应用即可按需探索全部 117 个随附专家团。
3. **P1 —— `Installed Expert Squads` 详情页实屏审查与视觉统一**：点进具体专家团（如 `Dynamic` / `Research Studio`）查看成员列表、能力投影（Tools / Skills / MCP）与版本演化子标签页，将详情页卡片与分组层级拉齐至当前工作室标准。
4. **P2 —— `Providers` 加载态骨架屏升级**：本次 `1120×720` 巡检中观察到 `Providers` 初次加载目录时以一条文字型 info 提示条占位，可升级为 3 列轻盈骨架卡片占位，消除加载完成前后的高度跳动。

---

## 十八、Phase 12 持续优化实施记录与下一步建议

### 18.1 本轮 Phase 12 落地内容

1. **`Squad Market` 应用内搜索、分类筛选与分页浏览**：
   - `packages/overlay/src/components/settings/ExpertSquadMarketPanel.tsx` & `settings.css`：在“精选专家团”2 列画廊顶部新增工作室风格工具条（`180ms` 防抖 `SearchField` + `All / Code / Work` 钴蓝分类胶囊），直接复用后端既有 `GET /expert-squad/market` 的 `query`、`productPillar` 与 `cursor` 契约，零后端改动即可在应用内按需探索全部 117 个随附专家团。
   - 新增顶部 `catalogTotalCount` 缓存，搜索或筛选期间顶部横幅仍稳定展示总目录数（`117 bundled Expert Squads / 117 个随附专家团`），不再因筛选结果变化而跳动；无匹配项时渲染圆角工作室空态卡片（`No matching Expert Squads found.`），底部支持 `Load more / 加载更多` 增量加载（实测首屏 12 张扩展至 24 张）。
   - `en-US.json` / `zh-CN.json`：补全 `expert_squad.market_search_placeholder`、`market_filter_all`、`market_filter_code`、`market_filter_work`、`market_empty_results`、`market_load_more` 6 项双语文案。
2. **`Installed Expert Squads` 详情页工作室层级统一**：
   - `packages/overlay/src/styles/surfaces/settings.css`：将专家团详情头标题 `.expert-squad-identity-copy h2` 升级为标准 `--ui-font-emphasis`（`15px` 强视觉锚点），并将概览区的 `.expert-squad-overview-list`（`Project selection / Effective selection`）封装为标准 `12px` 圆角 Studio Card（含行间极细分割线与清晰键值间距），与列表页及设置体系彻底拉齐。
3. **`Providers` 初次加载态 3 列骨架屏升级**：
   - `packages/overlay/src/components/settings/ProvidersPanel.tsx` & `settings.css`：在 `!appStore.providerCatalog` 初始目录加载态下补充 3 列圆角骨架卡片网格（`.provider-skeleton-grid` / `.provider-skeleton-card`，`aria-hidden="true"`），与加载完成后的 3 列卡片网格结构对齐，消除高度跳动。

### 18.2 边测边修与验证结果

- **静态门禁与构建**：构建前 `check:css-tokens` 捕获一处误写的 `--ui-font-title`，当即替换为设计系统权威字号令牌 `--ui-font-emphasis` 后全量通过：`check:css-tokens`（10,323 条引用、277 个全局 Token）、`check:i18n`（3,613 个顶层 key 对齐）、`typecheck`、`build`（`main-7G3wDkz4.js` + `check:renderer-surface`）以及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（10 组截图、0 页面报错）**：
  - 在隔离实例 `http://127.0.0.1:14877/ui/` 上通过真实浏览器逐一交互并人工复核 10 组实屏截图：浅/深色及中/英文 `Squad Market` 工具条与卡片网格、`Code` 分类筛选（`codeCount: 12`）、`security` 跨全量目录搜索（`searchCount: 12` 且顶部保持 `117 bundled Expert Squads`）、无匹配结果空态（`zzzznonexistent`）、`Load more` 增量分页（`12 -> 24`）以及浅/深色与中/英文 `Dynamic` 专家团详情页。

### 18.3 下一步优化建议（Phase 13 深度交互与二级工作面路线）

1. **P0 —— 真实运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：配置真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道卡片，针对真实流式信息密度完成最终体验闭环。
2. **P1 —— `Installed Expert Squads` 二级详情标签页（`Agents & Capabilities` / `Configuration` / `Package Details`）实屏统一**：继续向下检查专家团成员卡片、Tools/Skills/MCP（Model Context Protocol，模型上下文协议）能力列表、配置编辑区与版本详情区，将其容器圆角、图标底盒与留白拉齐至本轮概览页标准。
3. **P1 —— `Skill Library` 与 `Scheduled tasks` 二级交互抽屉精修**：实屏审查技能库已安装/市场双视图及定时任务新建/编辑抽屉的表单节奏、筛选胶囊与提交按钮主次关系。
4. **P2 —— `Squad Market` 卡片点击预览详情弹窗/抽屉**：当前应用内卡片 `Details` 按钮以外链跳转公开市场页，可在应用内补充轻量预览抽屉展示随附专家团的成员角色与能力摘要，进一步减少上下文切换。

---

## 十九、Phase 13 持续优化实施记录与下一步建议

### 19.1 本轮 Phase 13 落地内容

1. **`Installed Expert Squads` 二级详情标签页全面工作室化**（`ExpertSquadPanel.tsx`、`settings.css`）：
   - **钴蓝胶囊详情标签栏**：将 `.expert-squad-detail-tablist > [role="tab"]` 的激活态升级为统一钴蓝柔底胶囊与加粗钴蓝文字，取代旧版浅灰块，与设置体系及应用内市场筛选胶囊保持视觉连贯。
   - **`Agents & Capabilities` 工作室卡片 + 3 列能力矩阵**：将原先裸排条纹式的 `.expert-squad-agent-access-list` 封装为标准 `12px` 圆角 Studio Card（含圆角方框成员图标与丝滑行悬停反馈）；展开单个专家（如 `Research Studio Evidence Analyst`）时，将原先单列纵向堆叠的 `Tools / Skills / MCP` 清单升级为桌面端 3 列（`≤720px` 自动单列）内嵌工作室瓷砖网格，并配等宽数字计数胶囊，大幅提升扫描效率。
   - **`Configuration` 空态升级**：将无配置项时的左侧粗竖条 `<Feedback>` 替换为居中的 `<SettingsEmpty>` 工作室空态。
   - **`Package Details` 元数据卡与阅读卡**：将 `Source / Declaration hash / Projected agents`（`.expert-squad-source-grid`）封装为与 `Overview` 完全一致的 `12px` Studio Card，并将 `README` / `Selector Guidance` 的 `.expert-squad-markdown` 升级为纯白/深曜石工作室阅读卡与清晰标题层级。
2. **`Skill Library` 与 `MCP Connections` 主行动按钮与卡片列表统一**（`SkillMarketPanel.tsx`、`settings.css`）：
   - 将 `+ Install Skill` 与 `+ Add MCP` 由无边框 ghost 文本按钮升级为钴蓝主按钮（`variant="solid" size="sm" tone="accent"`），与 `Reload` / `Delete All` 拉开清晰主次层次。
   - 将已安装技能列表封装进 `<SettingsSurface class="skill-installed-list">` `12px` Studio Card，补齐舒适内边距与行悬停高亮，并将 `MCP Connections` 空态提示（`No MCP servers configured`）居中留白。
3. **`Scheduled tasks` 新建/编辑表单工作室卡片与钴蓝保存按钮**（`ScheduledAutomationsPanel.tsx`、`automations.css`）：
   - 将 `.automation-form-grid` 封装为 `12px` 圆角 Studio Form Card，并将主提交按钮 `Save / 保存` 由 `tone="neutral"` 修正为 `tone="accent"`（启用时呈现明快钴蓝、禁用时柔和降阶，消除旧版灰黑实心块感）。

### 19.2 边测边修与验证结果

- **静态门禁捕获并即刻修正的两处问题**：首次校验捕获 `settings.css` 一处 `1px` 非梯级内边距（改为权威梯级 `var(--ui-gap-3xs)`）及 `SkillMarketPanel.tsx` 缺失 `SettingsSurface` 导入；修正后全量门禁与构建一次性通过：`check:css-tokens`（10,379 条引用、277 个全局 Token）、`check:i18n`（3,613 个顶层 key 对齐）、`typecheck`、`build`（`main-DiLAyQfS.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（10 组截图、0 页面报错）**：
  - 首次截屏脚本日志捕获测试服务仍缓存旧版 `main-7G3wDkz4.js`，当即重启隔离服务至最新构建 `main-DiLAyQfS.js` 并完成 10 组真实页面交互截屏与人工复核：浅/深色 `Research Studio` 成员 3 列能力矩阵、`Configuration` 居中空态、`Package Details` 元数据卡与 README 阅读卡、浅/深色 `Skill Library` 卡片列表与钴蓝 `+ Install Skill`、`MCP Connections` 钴蓝 `+ Add MCP` 与居中空态，以及中/英文 `Create scheduled automation` 表单卡片与钴蓝 `Save / 保存` 按钮。

### 19.3 下一步优化建议（Phase 14 深度工作流与交互打磨路线）

1. **P0 —— 真实运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：配置真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道卡片，针对真实流式信息密度完成最后一公里闭环。
2. **P1 —— `Squad Market` 应用内轻量详情预览抽屉**：在卡片外链 `Details` 之外，为应用内 117 个随附专家团补充应用内详情预览，直接复用本轮统一后的元数据卡与成员能力摘要样式，无需跳出应用即可决定是否安装。
3. **P1 —— `Mission Create` 弹窗与 `Skill Market` 搜索结果卡片视觉拉齐**：实屏审查“新建多步任务（Mission）”对话框（专家团选择、技能挂载与高级参数区）以及 `Skill Library` 上半区在线搜索结果卡片，将其容器圆角、主次按钮与间距节奏拉齐至最新工作室标准。
4. **P2 —— `Channel` 与 `Permissions / General` 表单密度微调**：审查剩余设置页的开关行高、连接表单与内嵌说明块，确保全设置树每一页均达到一致的视觉精致度。

---

## 二十、Phase 14 持续优化实施记录与下一步建议

### 20.1 本轮 Phase 14 落地内容

1. **`Squad Market` 应用内工作室详情预览弹窗**（`ExpertSquadMarketPanel.tsx`、`settings.css`、`en-US.json`、`zh-CN.json`）：
   - 点击任意随附专家团卡片的 `Details / 详情` 按钮，直接弹出应用内工作室预览弹窗（`#expertSquadMarketPreviewDialog`），复用既有后端 `GET /expert-squad/market/detail`（`loadExpertSquadMarketDetail`）接口，零后端改动。
   - 弹窗顶部展示钴蓝首字母圆角标识、专家团名称与 `namespace/id · vX.Y.Z`；内容区呈现 4 列能力指标卡（`Agents / Tools / Skills / MCP` 等宽数字计数）、`When to use / 适用场景` 提示卡以及完整的 `Agents` 工作室卡片名录（含图标底盒、成员名称、角色标签与职责说明）。
   - 底部吸底操作栏保留 `Open public page / 打开公开页面` 外链入口，并配 `Close / 关闭` 与钴蓝 `Install / 安装` 主按钮，用户无需离开应用即可完成评估与安装。
   - 同步补齐 `expert_squad.market_preview_agents`、`tools`、`skills`、`mcp`、`selector`、`open_public`、`failed` 7 项中英文键。
2. **`Create Mission` 多步任务创建弹窗精修**（`MissionCreateDialog.tsx`、`mission-board.css`）：
   - 将底部主提交按钮 `Create and start / 创建并开始` 由 `tone="neutral"` 修正为 `tone="accent"`，消除灰黑实心块感，与 `Start goal`、`Save` 形成全应用一致的钴蓝主行动层次。
   - 将项目路径说明 `.mission-create-form__project-directory` 升级为单行截断等宽字体（`--mono` + `title` 悬停展示完整路径），彻底解决 Windows 长路径在 `Project / Work type` 两列布局下折行 3 行破坏对齐的问题。
   - 将 `Execution settings / 执行设置` 分组封装为内嵌圆角工作室容器（`--surface-inset` + 极细边线），与顶部需求输入区形成清晰层次区隔。

### 20.2 边测边修与验证结果

- **静态门禁与构建**：`check:css-tokens`（10,462 条引用、277 个全局 Token）、`check:i18n`（3,620 个顶层 key 对齐）、`typecheck`、`build`（`main-QarK0kNh.js` + `check:renderer-surface`）与 31 项聚焦非 UI 契约测试全部通过。
- **首轮实屏验证发现并修复的滚动截断缺陷**：首轮实屏截图（8 名专家成员的 `Academic Paper Review`）清晰暴露弹窗内容区未独立滚动导致底部操作栏被视口截断；参考 `#missionCreateDialog` 规范为 `#expertSquadMarketPreviewDialog .dialog-form` 补充 `max-height` + `overflow: hidden`、`.dialog-actions` 吸底分割线与 `.expert-squad-market-preview__body` 独立 `overflow-y: auto; min-height: 0` 后重建复测。
- **复测结果（6 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14879/ui/`（确认加载 `main-QarK0kNh.js`）逐张人工审阅浅/深色及中/英文 `Academic Paper Review`（8 成员）/ `Actuarial Reserving`（5 成员）应用内预览弹窗及 `Create Mission` 对话框，底部吸底、滚动节奏、钴蓝主按钮与中文译文全部达标。

### 20.3 下一步优化建议（Phase 15 运行态交付与高频交互路线）

1. **P0 —— 真实运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道卡片，针对真实流式信息密度完成最终闭环。
2. **P1 —— `Mission Board` 列表/看板双视图与筛选条微调**：实屏审查 `List` 与 `Board` 切换后的空态及多状态筛选体验，并优化工作区顶栏搜索、项目下拉与刷新按钮的紧凑对齐。
3. **P1 —— `Skill Market` 在线搜索结果列表与详情弹窗实屏审查**：对 `Skill Library` 上半区 `skills.sh` 检索结果卡片、详情预览与安装反馈条进行实屏巡检并拉齐至与 `Squad Market` 一致的工作室视觉水准。
4. **P2 —— `Command Palette`（`Ctrl+K`）与 `Settings` 全局搜索交互精修**：实屏审查全局命令面板与设置左侧搜索栏的结果分组、快捷键徽章与键盘导航高亮态，提升重度键盘用户的操作流畅度。

---

## 二十一、Phase 15 持续优化实施记录与下一步建议

### 21.1 本轮 Phase 15 落地内容

1. **真实填充态 `Mission Board`（列表 + 5 泳道看板）卡片与泳道精修**（`MissionBoard.tsx`、`mission-board.css`）：
   - 在隔离实例通过“先存草稿”创建真实多步任务后，逐屏审阅 `List` 视图、`Board` 5 泳道看板视图及草稿任务详情页：将草稿卡片内 `Start / 开始` 按钮由灰边 outline 升级为钴蓝主按钮（`variant="solid" size="sm" tone="accent"`），与 `Edit request` 形成清晰主次区分。
   - 将 5 泳道表头计数（`Backlog / Running / Attention / Review / Completed`）升级为等宽数字圆角胶囊（`.mission-board-lane__header > .oc-badge`），并移除空泳道顶部多余的横线（`.mission-board-lane__empty`），使 5 泳道看板在浅/深色下呈现利落现代质感。
2. **设置页内联创建表单工作室卡片化**（`settings.css`）：
   - 将 `Skill Library`（`+ Install Skill`）与 `MCP Connections`（`+ Add MCP`）共用的 `.config-inline-form` 封装为 `12px` 圆角、带淡钴蓝强调边线的 Studio Form Card，彻底解决展开后的内联创建表单与上方拖拽区或下方连接列表粘连无界的问题。
3. **`Command Palette`（`Ctrl+K`）底部快捷键提示条**（`CommandPalette.tsx`、`cmdk.css`、`en-US.json`、`zh-CN.json`）：
   - 在命令面板底部补充轻盈内嵌键盘提示条（`↑↓ Navigate / 选择` · `↵ Open / 打开` · `Esc Close / 关闭`）与触感微键帽（`.cmdk-hint-key`），进一步提升键盘驱动体验；同步补齐 `cmdk.hint_navigate`、`cmdk.hint_open`、`cmdk.hint_close` 3 项双语文案。

### 21.2 边测边修与验证结果

- **静态门禁与构建**：所有改动一次通过——`check:css-tokens`（10,491 条引用、277 个全局 Token）、`check:i18n`（3,623 个顶层 key 对齐）、`typecheck`、`build`（`main-Cd562Pun.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（8 组截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14880/ui/`（确认加载 `main-Cd562Pun.js`）逐张人工审阅填充态浅色 `List` 视图、浅/深色 5 泳道 `Board` 视图、浅/深色与中/英文 `Ctrl+K` 命令面板，以及 `Skill Library` `+ Install Skill` 与 `MCP Connections` `+ Add MCP` 内联创建表单卡片，视觉层级、对比度与中英文排版全部达标。

### 21.3 下一步优化建议（Phase 16 真实流式运行态与高频弹窗收口路线）

1. **P0 —— 真实运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式场景下的最后一公里调优。
2. **P1 —— `Mission Draft Edit` 编辑弹窗与 `Approvals & history` 权限记录页实屏精修**：实屏审查草稿任务的 `Edit request` 编辑弹窗及 `General -> Approvals & history` 二级详情页，统一其卡片圆角、表单节奏与按钮主次。
3. **P1 —— `Skill Market` 在线搜索结果列表与技能详情弹窗实屏审查**：审查 `Skill Library` 上半区 `skills.sh` 搜索结果与详情预览，将其卡片与能力指标拉齐至 `Squad Market` 工作室标准。
4. **P2 —— `Channel` 具体通道配置编辑抽屉实屏巡检**：点开具体通道（如 Slack / Feishu / DingTalk）的 `Edit` 配置抽屉，检查表单字段分组、凭证输入与测试连接反馈的视觉一致性。

---

## 二十二、Phase 16 持续优化实施记录与下一步建议

### 22.1 本轮 Phase 16 落地内容

1. **全仓清零最后 5 处旧版 `variant="solid" tone="neutral"` 黑块按钮**：
   - 全仓检索 `packages/overlay/src/components/**` 定位剩余 5 处旧式黑色实心按钮并逐一按语义统一：
     - `MissionDraftEditDialog.tsx`（`Save draft / 保存草稿`）→ 升级为钴蓝 `tone="accent"`；
     - `ScheduledAutomationsPanel.tsx`（空态欢迎区 `New automation`）→ 升级为钴蓝 `tone="accent"`；
     - `SideChatPanel.tsx`（侧边对话发送箭头按钮）→ 升级为钴蓝 `tone="accent"`，与主对话发送按钮视觉一致；
     - `ProjectMemoryBanner.tsx`（项目记忆整理主操作按钮）→ 升级为钴蓝 `tone="accent"`；
     - `FileEditorPane.tsx`（磁盘对比弹窗 `Close` 关闭按钮）→ 调整为次级线框 `variant="outline" tone="neutral"`，不再与相邻强调操作争夺主视觉焦点。
   - 至此全 `packages/overlay/src/components/` 树已实现 0 处旧版黑块实心主按钮残留。
2. **`Edit Mission request` 草稿编辑弹窗精修**（`MissionDraftEditDialog.tsx`、`mission-board.css`）：
   - 将顶部 `.mission-draft-edit__context`（任务标题、工作区路径与说明）封装为圆角内嵌工作室信息卡（`--surface-inset` + 极细边线），并将目录路径升级为单行截断等宽字体（`--mono` + `title` 悬停展示完整路径）。
3. **`General -> Permissions -> Approvals & history` 权限记录页精修**（`PermissionsPanel.tsx`、`settings.css`）：
   - 将项目路径工具条 `.permission-records-toolbar` 升级为圆角内嵌等宽路径条，并将 `Refresh / 刷新` 按钮由裸文字 ghost 升级为清晰 `outline` 按钮。
   - 将无操作记录时的左侧粗竖条 `<Feedback>` 替换为居中的 `<SettingsEmpty>` 工作室空态。
4. **`Channel` 通道编辑弹窗巡检**：实屏核验 `Slack Channel` 编辑弹窗，确认其 18px 圆角白卡、钴蓝开关与钴蓝 `Save` 按钮已符合当前工作室标准，无需冗余改动。

### 22.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,511 条引用、277 个全局 Token）、`check:i18n`（3,623 个顶层 key 对齐）、`typecheck`、`build`（`main-BduSyUQ2.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（6 组截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14881/ui/`（确认加载 `main-BduSyUQ2.js`）逐张人工审阅浅/深色与中/英文 `Edit Mission request / 编辑多步任务请求` 弹窗及 `Approvals & history / 批准与操作记录` 展开视图，钴蓝主按钮、单行截断等宽路径条、居中空态与中英文排版全部达标。

### 22.3 下一步优化建议（Phase 17 真实流式运行态与高级工作区路线）

1. **P0 —— 真实运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式场景下的最终体验闭环。
2. **P1 —— `Skill Market` 在线搜索结果列表与技能详情弹窗实屏审查**：在联网或可控测试数据下审查 `Skill Library` 上半区 `skills.sh` 搜索结果与详情预览，将其卡片与能力指标拉齐至 `Squad Market` 工作室标准。
3. **P1 —— 右侧栏 `Side Chat`、`Deliverables` 与 `Screenshots` 真实内容态视觉巡检**：审查右侧工作区抽屉在挂载真实文件编辑、差异对比（Diff）、截图预览与侧边对话气泡时的空间分配、分割线与紧凑响应节奏。
4. **P2 —— 桌面端高缩放与多主题全量回归巡检**：在 `Compact / Standard / Comfortable` 三档显示缩放与 7 套官方主题间进行一轮完整端到端视觉回归，确保字体梯级、按钮圆角与对比度在所有组合下零退化。

---

## 二十三、Phase 17 持续优化实施记录与下一步建议

### 23.1 本轮 Phase 17 落地内容

1. **`Skill Library -> Skill Market`（`skills.sh`）审查卡片与在线搜索结果工作室升级**（`SkillMarketPanel.tsx`、`settings.css`）：
   - **审查卡片（`.skill-market-detail`）**：将点开 `Review / 检查` 后展开的技能详情封装为 `12px` 圆角、带淡钴蓝强调边线的内嵌 Studio Card；仓库地址（`Repository`）与内容哈希（`Content hash`）升级为等宽字体（`--mono`）；将原先以 `·` 拼接成整段纯文本的 `Included files` 升级为独立圆角文件芯片集合（`.skill-market-file-chip`，文件名等宽突出、字节数等宽数字对齐）；底部补充 `Close / 关闭` 按钮与钴蓝 `Install exact Skill` 主按钮并排操作。
   - **在线搜索结果列表（`.skill-market-results`）**：为每条 `skills.sh` 候选技能补充 `32px` 钴蓝柔底首字母圆角方标（`.skill-market-mark`，与 `Squad Market` 卡片形成统一视觉家族）、等宽仓库路径与居中空态 `<SettingsEmpty>`。
2. **右侧栏 `Explorer` 工作区路径单行截断精修**（`FileExplorerPanel.tsx`、`inspector.css`）：
   - 为 `.file-explorer-project-directory` 补齐 `title` 悬停完整路径提示，并将样式升级为单行截断等宽字体（`--mono` + `text-overflow: ellipsis`），解决窄侧栏下 Windows 长路径折行断号（`2026\10\0` / `7\...`）的问题。
3. **右侧栏文件编辑器（`.gitignore`）实屏巡检**：确认 CodeMirror 编辑器、行号沟槽、顶部标签与底部 `Line wrap | Plain text` 状态栏在当前工作室主题下干净利落，无需冗余改动。

### 23.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,549 条引用、277 个全局 Token）、`check:i18n`（3,623 个顶层 key 对齐）、`typecheck`、`build`（`main-SpoAEATW.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（5 组截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14882/ui/`（确认加载 `main-SpoAEATW.js`）通过真实 `skills.sh` 检索 `pdf`（10 条结果 + `anthropics/skills` `pdf` 12 枚文件芯片），逐张人工审阅浅/深色 `Skill Market` 审查卡片、简体中文 10 条候选方标列表与浅/深色右侧栏 `Explorer` 单行等宽路径，全部达标。

### 23.3 下一步优化建议（Phase 18 运行态闭环与多缩放多主题回归路线）

1. **P0 —— 真实运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式场景下的最终体验闭环。
2. **P1 —— 三档显示缩放（`Compact / Standard / Comfortable`）全屏回归巡检**：在 90% / 100% / 110% 三档缩放下实屏核验首页、多步任务 5 泳道看板、专家团市场预览弹窗与技能库审查卡片，确认无文字截断或控件错位。
3. **P1 —— 7 套官方主题全量视觉一致性回归**：集中实屏检查其余 5 套特色主题（`Ivory`、`Sage`、`Mist Blue`、`VS Code Dark`、`Graphite Violet`）下的专家团市场预览弹窗、技能审查卡片与 5 泳道看板，确保所有新组件的对比度与边线和谐。
4. **P2 —— 桌面端 `1120×720` 紧凑视口最终复核**：在紧凑视口下复测 Phase 12–17 新增的专家团市场搜索筛选工具条、应用内预览弹窗、技能文件芯片网格与 5 泳道看板的折排表现。

---

## 二十四、Phase 18 全量主题/缩放/紧凑视口回归与命令面板收紧记录

### 24.1 本轮 Phase 18 压力巡检与落地修复

1. **全量 7 套官方主题、三档缩放与 `1120×720` 紧凑视口回归巡检**：
   - **`1120×720` + `110%` 宽松缩放实屏核验**：实测 5 泳道 `Mission Board`（`docScrollW === docClientW === 1120`，零横向溢出）、`Squad Market` 工具条与 2 列精选画廊、8 成员应用内预览弹窗（吸底与独立滚动无截断）以及 `110%` 缩放下 `Research Studio` 3 列能力矩阵，均稳定无错位。
   - **全部 5 套特色主题逐屏复核**：实屏核验 `Sage`、`Ivory` 下的专家团应用内预览弹窗，`Graphite Violet`、`Mist Blue`、`VS Code Dark` 下的 5 泳道看板与命令面板，确认 7 套官方主题在所有 Phase 12–17 新组件上均具备和谐边线与达标对比度。
2. **`Command Palette`（`Ctrl+K`）工作记录行单行截断收紧**（`CommandPalette.tsx`、`cmdk.css`）：
   - 巡检 `Graphite Violet` 命令面板时发现工作记录条目中的长路径（`Mission · Quick Workspace · C:\Users\...\5bb47c95-...`）会折行撑高行距；将 `.cmdk-item-draft` 与新增的 `.cmdk-item-project-path`（带 `title` 悬停显示完整路径）统一收紧为单行省略号截断，使每条工作记录在 `Ctrl+K` 中保持紧凑锐利的 Raycast 扫描节奏。

### 24.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,550 条引用、277 个全局 Token）、`check:i18n`（3,623 个顶层 key 对齐）、`typecheck`、`build`（`main-Dp3_-v6l.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（累计 12 组压力与复测截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14883/ui/`（确认加载 `main-Dp3_-v6l.js`）逐张人工复核 `1120×720` 紧凑视口、`110%` 宽松缩放、`Sage` / `Graphite Violet` / `Mist Blue` / `Ivory` / `VS Code Dark` 5 套特色主题以及修复后的浅色/石墨紫紧凑命令面板，全部达标。

### 24.3 下一步优化建议（Phase 19 真实运行态最终收口路线）

1. **P0 —— 真实运行态长对话、交付产物与多泳道 Mission 看板逐屏精修（唯一剩余 P0）**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式数据下的最终体验闭环。
2. **P1 —— 右侧栏 `Side Chat` 与 `Changes` 真实 Diff 视图联调精修**：在拥有真实 Git 改动与侧边对话消息的测试工作区中，实屏核验行内差异高亮、侧边气泡密度与代码折叠交互。
3. **P2 —— 桌面端（Tauri）原生窗口边框与菜单栏实机体验走查**：在 Windows / macOS 原生桌面壳中走查顶部拖拽区、原生窗口控制按钮与系统托盘/通知的衔接细节。

---

## 二十五、Phase 19 右侧工作区空态统一工作室标准记录与下一步建议

### 25.1 本轮 Phase 19 实屏巡检与落地内容

1. **右侧工作区（Right Dock）与侧边抽屉实屏巡检**：
   - 在隔离实例上逐一实屏核验 `Side chat`、`Mailbox`、`... More` 菜单、`Multica Import` 弹窗及右侧工作区全部检查器标签页。
   - 确认 `Side chat`、`Mailbox`、`... More` 菜单与 `Multica Import` 已符合当前工作室标准；同时定位到 4 类右侧工作区检查器空态存在明显视觉割裂：`Review` 仅将纯文本 `.empty-hint` 顶贴左上角、`Deliverables` 与 `Requirements / Task acceptance` 使用顶部贴边的左边框中性 `<Feedback>`、`Screenshots` 仅展示裸小图标而缺少工作室图标方圆容器。
2. **统一右侧工作区 5 大检查器空态至钴蓝图标方圆工作室标准**（`inspector.css`、`conversation.css`、`activity.css`、`FileChangesView.tsx`、`ProjectDeliveries.tsx`、`Board.tsx`、`ScreenshotBrowserPanel.tsx`）：
   - 在 `inspector.css` 新增 `.right-dock-panel-empty` / `.right-dock-panel-empty__icon` / `.right-dock-panel-empty__hint` 统一排版规范，复刻 `Side chat` 与 `Mailbox` 的 `44px × 44px` 钴蓝微底图标方圆、加粗标题、居中柔灰正文与次级提示节奏，确保垂直与水平双居中。
   - 为 `.project-deliveries-panel` 补齐 `display: flex; flex-direction: column;`，确保 `Deliverables` 空态能够在整栏高度内自然居中。
   - 将 `Review`（`files` 图标）、`Deliverables`（`file-document` / `loading` 图标）、`Screenshots`（`screenshots` 图标）、`Requirements`（`spec` 图标）与 `Task acceptance`（`goals` 图标）的非报错空态/加载态统一接入 `.right-dock-panel-empty`，同时严格保留错误态下的 `<Feedback tone="error">` 与重试按钮契约。

### 25.2 边测边修与验证结果

- **实屏拦截类名冲突并根治**：首轮实屏截图立即发现初始类名 `.right-dock-empty` 与 `workspace.css` 中空栏工具启动器（默认 `display: none`）产生选择器冲突导致面板空白；第一时间排查并重命名为全局唯一的 `.right-dock-panel-empty`，重建后彻底消除冲突。
- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,571 条引用、277 个全局 Token）、`check:i18n`（3,625 个顶层 key 对齐）、`typecheck`、`build`（`main-DHEneC2X.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（9 组截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14884/ui/`（确认加载最新产物 `main-DHEneC2X.js`）逐张人工审阅浅色英文 5 面板（`Review`、`Deliverables`、`Screenshots`、`Requirements`、`Task acceptance`）、深色英文（`Deliverables`、`Requirements`）与简体中文浅色（`交付物`、`需求`），钴蓝图标方圆、中英文标题层次与垂直居中全部达标。

### 25.3 下一步优化建议（Phase 20 主画布交互浮层与运行态收口路线）

1. **P0 —— 真实运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式数据下的最终体验闭环。
2. **P1 —— 主画布底部输入区（Composer）浮层与顶部工具弹层精修**：实屏审查 `+` 附件菜单、模式与权限切换弹层、`Choose model` 模型选择下拉、`Continuous goal` 持续目标弹层、以及右侧栏 `Browser` 空态和 `Subagent` 对话空态，统一圆角卡片、等宽信息与图标方圆细节。
3. **P1 —— 右侧栏 `Changes` 真实 Git 差异视图与 `LogViewer` 日志抽屉巡检**：在包含真实 Git 改动与运行日志的工作区中实屏核验差异高亮、文件行选择态及日志过滤工具条的紧凑节奏。
4. **P2 —— 桌面端（Tauri）原生窗口边框与菜单栏实机体验走查**：在 Windows / macOS 原生桌面壳中走查顶部拖拽区、原生窗口控制按钮与系统托盘/通知的衔接细节。

---

## 二十六、Phase 20 浏览器空态、持续目标弹窗与模型选择器精修记录与下一步建议

### 26.1 本轮 Phase 20 实屏巡检与落地内容

1. **右侧栏 `Browser` 空态清零最后 1 处旧版左边框中性反馈框**（`BrowserPreviewPanel.tsx`、`inspector.css`）：
   - 实屏巡检确认 `Browser` 标签页在 Web 界面不可内嵌交互页时仍展示旧版左边框 `<Feedback>`（`Open pages in your browser`），是右侧工作区最后一处未对齐工作室标准的空态面板。
   - 将 `stageKind() === "unavailable"` 升级为 `.right-dock-panel-empty`（保留 `data-ui="browser-preview-unavailable"` 契约），展示 `44px × 44px` 钴蓝 `web-search` 图标方圆、强调标题与居中说明文案，至此右侧工作区全部 7 类面板空态已 100% 拉齐统一工作室语言。
2. **`Continuous goal` 持续目标创建与说明弹窗精修**（`ContinuousGoalControl.tsx`、`continuous-goal.css`）：
   - **内嵌工作室语境卡片**：将 `.continuous-goal__scope`（所属多步任务/对话信息）与首页发起时的 `.continuous-goal__launch-context` 封装为圆角内嵌卡片（`--surface-inset` + 极细边线），与表单说明正文形成清晰层次。
   - **左右分栏弹窗底栏**：为 `About goals` / `Back to form` 增加 `.continuous-goal__footer-guide`（`margin-inline-end: auto`）左置锚定；将 `Close / 关闭` 从无框 ghost 升级为 `outline` 次级线框按钮，与右侧钴蓝 `Start goal / 开始执行目标` 形成清晰操作配对。
   - **步骤编号方圆**：将 `About goals` 说明页中的 `1 / 2 / 3` 步骤角标（`.continuous-goal__steps li::before`）升级为钴蓝微底细边圆角方标。
3. **`Choose model` 模型选择器服务商分组视觉精修**（`composer.css`）：
   - 将 `.model-selector-provider-mark`（如 `D` / `H`）由裸字母升级为 `28px × 28px` 钴蓝微底首字母圆角方标，与 `Providers` 设置页及 `Skill Market` 列表形成一致视觉家族。
   - 为服务商标识符（`.model-selector-popover-group-id`）启用等宽字体（`--mono`），并将模型数量（`.model-selector-popover-group-count`）升级为等宽数字圆角胶囊计数标。

### 26.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,607 条引用、277 个全局 Token）、`check:i18n`（3,625 个顶层 key 对齐）、`typecheck`、`build`（`main-CuyJ0fdd.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（9 组截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14885/ui/`（确认加载最新产物 `main-CuyJ0fdd.js`）逐张人工审阅浅色英文（`Browser` 空态、`Choose model` 下拉、`Create a continuous goal`、`About goals`）、深色英文（`Browser`、`Choose model`、`Create a continuous goal`）及简体中文浅色（`在浏览器中打开网页`、`创建持续目标`），全部达标。

### 26.3 下一步优化建议（Phase 21 真实运行态与代码差异收口路线）

1. **P0 —— 真实流式运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式数据下的最终体验闭环。
2. **P1 —— 右侧栏 `Changes` 真实 Git 差异视图与 `FileEditorPane` 对比弹窗巡检**：在包含真实增删改 Git 变动的隔离工作区中实屏核验行内差异高亮、筛选工具条、文件行选择态及磁盘差异弹窗。
3. **P1 —— 侧边栏工作区管理弹窗、对话搜索（`ConversationSearchDialog`）与 `LogViewer` 日志抽屉实屏巡检**：逐一走查工作区项目设置弹窗、全文对话搜索高亮结果与系统日志筛选抽屉的排版密度和空态一致性。
4. **P2 —— 桌面端（Tauri）原生窗口边框与菜单栏实机体验走查**：在 Windows / macOS 原生桌面壳中走查顶部拖拽区、原生窗口控制按钮与系统托盘/通知的衔接细节。

---

## 二十七、Phase 21 对话搜索错位修复、日志查看器与通用弹窗底栏精修记录

### 27.1 本轮 Phase 21 实屏巡检与落地内容

1. **修复 `ConversationSearchDialog`（`Find in conversation / 查找对话`）标题贴边错位缺陷并统一工作室底栏**（`cmdk.css`、`ConversationSearchDialog.tsx`）：
   - **根因**：`ConversationSearchDialog` 复用了 `CommandPalette` 的 `formClass="cmdk-panel"`（`padding: 0`），但未像命令面板那样隐藏标题栏；而通用 `.dialog-form > .dialog-header` 使用了负外边距（`margin: calc(-1 * var(--dialog-form-padding-block)) calc(-1 * var(--dialog-form-padding-inline)) 0`），叠加 `padding: 0` 后将标题 `Find in conversation` 拉出至对话框左上角边界并出现视觉贴边错位。
   - **根治**：在 `cmdk.css` 为 `.conversation-search-dialog .dialog-form.cmdk-panel > .dialog-header` 重置 `margin: 0` 并对齐输入栏与底栏的 `--ui-gap-2xl` 水平内边距及细分割线；同时将底栏升级为 `--surface-inset` 柔底，并将 `Refresh / Retry` 与 `Close` 升级为清晰的 `outline` 线框按钮。
2. **`LogViewer` 系统日志查看器工具条与视口精修**（`LogViewer.tsx`、`settings.css`）：
   - 将右上角 5 枚纯文字按钮中的 `Close / 关闭`（`#btnCloseLog`）升级为 `outline` 线框按钮，明确区分日常工具动作（`Refresh` / `Copy path` / `Copy`）、危险清除（`Clear`）与关闭弹窗动作。
   - 将 `.log-viewer` 日志视口升级为 `--oc-radius-large` 圆角并加宽水平内边距（`var(--ui-gap-lg)`），提升长日志条目扫描舒适度。
3. **`AppDialogHost` 全局确认与重命名弹窗取消按钮统一**（`AppDialogHost.tsx`）：
   - 将 `#btnAppDialogCancel` 由无框 `ghost` 升级为 `outline` 线框按钮，使全应用通用输入/确认弹窗（如 `Rename Mission`、`Rename Chat`、删除确认等）与 `Continuous goal`、`MissionCreateDialog` 及 `Squad Market` 预览弹窗的底栏视觉语言保持 100% 一致。
4. **侧边栏项目菜单与排序弹层巡检**：实屏核验 `PROJECTS` `+` 新建项目菜单、`...` 侧栏整理弹层与对话标题 `...` 菜单，均干净利落，无需冗余改动。

### 27.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,613 条引用、277 个全局 Token）、`check:i18n`（3,625 个顶层 key 对齐）、`typecheck`、`build`（`main-Bx3iEL7d.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（7 组截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14886/ui/`（确认加载最新产物 `main-Bx3iEL7d.js`）逐张人工审阅浅色英文（`Find in conversation`、`Rename Mission`、`Logs`）、深色英文（`Find in conversation`、`Logs`）与简体中文浅色（`查找对话`、`日志`），标题对齐、底栏层次与等宽视口全部达标。

### 27.3 下一步优化建议（Phase 22 真实运行态与工作区差异精修路线）

1. **P0 —— 真实流式运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式数据下的最终体验闭环。
2. **P1 —— 右侧栏 `Changes` 真实 Git 差异视图与 `FileEditorPane` 对比弹窗巡检**：在包含真实增删改 Git 变动的隔离工作区中实屏核验行内差异高亮、筛选工具条、文件行选择态及磁盘差异弹窗。
3. **P1 —— 顶部环境信息弹层（`Environment information` / `TaskDirBar`）与工作区目录切换弹窗实屏精修**：巡检对话标题栏右侧环境与 Git 分支下拉（含目录切换、分支操作、快捷工具入口）在已加载与无 Git 仓库两种状态下的视觉层次。
4. **P2 —— 桌面端（Tauri）原生窗口边框与菜单栏实机体验走查**：在 Windows / macOS 原生桌面壳中走查顶部拖拽区、原生窗口控制按钮与系统托盘/通知的衔接细节。

---

## 二十八、Phase 22 记忆空态统一、更新日志历史卡片化与归档徽章精修记录

### 28.1 本轮 Phase 22 实屏巡检与落地内容

1. **设置页全量剩余视图实屏巡检**：
   - 逐一实屏核验 `Chat`、`Work`、`Channel`、`Memory & Context`、`Archive`、`Release notes`（详情页与 97 版本历史列表）以及顶部环境信息弹层与 `Working Directory` 弹窗；确认 `Chat` / `Work` / `Channel` 的项目范围提示与 `Working Directory` 弹窗已达标，同时锁定 3 处高对比度视觉不一致并逐一根治。
2. **`Settings -> Memory & Context` 笔记空态与上方记忆卡统一**（`MemoryPanel.tsx`）：
   - 将 `Notes and facts` 在未选择项目或加载中时使用的旧式左边框中性 `<Feedback>` 替换为居中的 `<SettingsEmpty>`，使其与紧邻其上的 `Project MEMORY.MD` 卡片呈现完全一致的工作室居中空态（报错态仍严格保留 `<Feedback tone="error">` 与重试入口）。
3. **`Settings -> Release notes -> All versions` 97 版本历史列表工作室卡片升级**（`ReleaseNotesPanel.tsx`、`settings.css`）：
   - 为历史列表 `<SettingsSurface class="release-notes-list">` 补齐与详情卡片一致的 `12px` 圆角、细边框、纯白/深色底面与柔和投影，消除原先无框悬浮列表的割裂感。
   - 重构每行版本条目头部（`.release-notes-row-head`）：左侧展示加粗等宽版本号（`.release-notes-version-tag`，`--mono`）与钴蓝 `Current version / 当前版本` 徽章，右侧基线对齐等宽数字发布日期（`.release-notes-row-date`），下方紧接两行截断预览，显著提升 97 条历史版本的扫描效率。
4. **`Settings -> Archive` 归档计数徽章统一**（`ArchivePanel.tsx`）：
   - 将零条归档时的计数徽章由透明无底的 `tone="muted"` 调整为 `tone="neutral"`，以清晰柔和的胶囊计数徽章替代孤立悬浮数字 `0`。

### 28.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,623 条引用、277 个全局 Token）、`check:i18n`（3,625 个顶层 key 对齐）、`typecheck`、`build`（`main-BlhOFJXu.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（7 组截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14887/ui/`（确认加载最新产物 `main-BlhOFJXu.js`）逐张人工审阅浅色英文（`Memory & Context`、`Archive`、`Release notes -> All versions`）、深色英文（`Memory & Context`、`Release notes -> All versions`）及简体中文浅色（`记忆与上下文`、`更新日志 -> 全部版本`），卡片层次、等宽版本号/日期基线对齐与居中空态全部达标。

### 28.3 下一步优化建议（Phase 23 真实运行态与代码差异收口路线）

1. **P0 —— 真实流式运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式数据下的最终体验闭环。
2. **P1 —— 右侧栏 `Changes` 真实 Git 差异视图与顶部 Git 分支/提交弹窗巡检**：在包含真实增删改 Git 变动的隔离工作区中实屏核验行内差异高亮、筛选工具条、文件行选择态以及顶部环境弹层中的分支切换/提交弹窗。
3. **P1 —— 侧边栏 `Tasks` 多步任务板已填充态与子代理对话抽屉（`SubagentConversationPanel`）巡检**：结合真实任务节点、审批交互卡片（`InteractionCard`）与子代理并行进度条，复核运行态高密度信息排布。
4. **P2 —— 桌面端（Tauri）原生窗口边框与菜单栏实机体验走查**：在 Windows / macOS 原生桌面壳中走查顶部拖拽区、原生窗口控制按钮与系统托盘/通知的衔接细节。

---

## 二十九、Phase 23 真实 Git 提交弹窗与通道列表精修记录与下一步建议

### 29.1 本轮 Phase 23 实屏巡检与落地内容

1. **隔离真实 Git 仓库与项目态设置页实屏巡检**：
   - 在临时目录建立包含真实提交、双分支（`main` / `feature/studio-polish`）及未提交改动的隔离 Git 仓库 `demo-git-repo`，实屏核验顶部环境信息弹层、Git 提交弹窗及项目挂载后的 `Chat`、`Work`、`Channel` 完整页面。
   - 确认 `Chat` / `Work` 已填充技能列表与 `Channel` 外部地址卡片达标，同时锁定 Git 提交弹窗与 8 路通道操作列 3 处可显著提质细节。
2. **Git 提交弹窗（`#projectRuntimeGitDialog`）与环境弹层分支排版精修**（`conversation.css`）：
   - **钴蓝等宽分支胶囊**：将 `.project-runtime-git-dialog-title` 从无框灰字升级为钴蓝微底细边等宽分支胶囊（`--mono` + `--oc-radius-pill`），与环境弹层中的等宽分支名（`.project-runtime-branch-value`）及等宽数字改动计数（`.project-runtime-repository-status`）形成统一代码工具语言。
   - **内嵌工作室提交信息输入框**：将 `.project-runtime-commit-message` 从无边框透明区域升级为 `12px` 圆角内嵌输入卡（`--surface-inset` + `--border`，聚焦切换 `--surface` 与钴蓝焦点环），解决原先输入区边界不可见的问题。
   - **等宽微键帽快捷键**：将 `.project-runtime-git-dialog-action kbd`（`Ctrl+Enter`）统一为与命令面板一致的等宽细边圆角微键帽。
3. **`Settings -> Channel` 8 路通道操作按钮层级精修**（`ChannelsPanel.tsx`）：
   - 将 `Slack`、`Telegram`、`Discord`、`Feishu / Lark`、`WhatsApp`、`Google Chat`、`Microsoft Teams`、`LINE` 每一行右侧的 `Edit / 编辑` 按钮由 `variant="ghost" size="md"` 升级为 `variant="outline" size="sm"`，`Docs / 文档` 同步收紧为 `size="sm"` 次级幽灵按钮，使文档链接与配置操作一目了然。

### 29.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,652 条引用、277 个全局 Token）、`check:i18n`（3,625 个顶层 key 对齐）、`typecheck`、`build`（`main-C9rxtBSH.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（7 组截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14888/ui/`（确认加载最新产物 `main-C9rxtBSH.js`）逐张人工审阅浅色英文（环境弹层、Git 提交弹窗、`Channel` 列表）、深色英文（Git 提交弹窗、`Channel` 列表）与简体中文浅色（Git 提交弹窗、`通道` 列表），分支胶囊、输入卡焦点环、等宽键帽与 8 路通道线框按钮全部达标。

### 29.3 下一步优化建议（Phase 24 真实运行态与代码差异收口路线）

1. **P0 —— 真实流式运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式数据下的最终体验闭环。
2. **P1 —— 右侧栏 `Changes` 真实差异对比与文件编辑器对比弹窗（`FileEditorPane`）联调巡检**：驱动一次带文件改动的真实任务，实屏核验行内差异增删高亮、文件筛选栏及磁盘对比弹窗。
3. **P1 —— 任务审批交互卡片（`InteractionCard`）与子代理对话抽屉（`SubagentConversationPanel`）巡检**：结合真实任务节点、权限/用户输入确认卡与子代理并行对话流，复核高密度运行态排布。
4. **P2 —— 桌面端（Tauri）原生窗口边框与菜单栏实机体验走查**：在 Windows / macOS 原生桌面壳中走查顶部拖拽区、原生窗口控制按钮与系统托盘/通知的衔接细节。

---

## 三十、Phase 24 代码编辑器查找面板重塑与本地环境弹窗精修记录

### 30.1 本轮 Phase 24 实屏巡检与落地内容

1. **代码编辑器、本地环境弹窗与顶栏菜单实屏巡检**：
   - 实屏核验顶栏 `View` 菜单（7 套主题色点与语言切换）、Git 分支下拉菜单（`main` / `feature/studio-polish`）、`FileEditorPane` 代码编辑与查找替换栏以及 `Create local environment` 本地环境配置弹窗。
   - 确认顶栏菜单与分支下拉清晰利落，同时定位到 CodeMirror 6 查找替换面板存在复选框与文字零间距粘连（`☐Regular expression`、`☐Whole word`）、按钮高度不一致与灰框重影问题，以及本地环境弹窗缺少内嵌空态和等宽脚本字体。
2. **全局 CodeMirror 查找替换面板工作室重塑**（`code-editor-theme.ts`）：
   - 在共享主题 `overlayEditorTheme` 中将 `.cm-panels` 统一为 `--surface-inset` 柔底 + 单一细分割线（消除双层外框），将 `.cm-textfield` 与 `.cm-button` 统一为 `28px` 高度、清晰圆角与钴蓝焦点环，覆盖全仓所有文件编辑器与代码/差异预览实例。
   - 为 `.cm-panel.cm-search label` 补齐 `inline-flex` + `gap: var(--ui-gap-xs)` 与合理的组间留白，并为复选框启用 `accentColor: "var(--accent)"`，彻底消除 `☐Regular expression` / `☐Whole word` 零间距粘连问题。
3. **`Create / Edit local environment` 本地环境弹窗精修**（`TaskDirBar.tsx`、`conversation.css`）：
   - 将 `+ Add variable / 添加变量` 由无框 `ghost` 升级为 `outline` 线框按钮。
   - 将 `.project-runtime-local-environment-empty` 封装为居中圆角内嵌工作室空态条（`--surface-inset` + 细边线）。
   - 为环境变量键值（`key` / `value`）与初始化脚本（`setup-script`）输入框启用等宽代码字体（`--mono` + `--ui-font-code`）。

### 30.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,663 条引用、277 个全局 Token）、`check:i18n`（3,625 个顶层 key 对齐）、`typecheck`、`build`（`main-COScVLed.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（6 组截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14889/ui/`（确认加载最新产物 `main-COScVLed.js`）逐张人工审阅浅色英文、深色英文与简体中文浅色下的 `tokens.ts` 编辑器 `Ctrl+F` 查找替换栏及 `Create local environment / 创建本地环境` 弹窗，三行齐整排布、复选框间距、线框按钮与内嵌空态全部达标。

### 30.3 下一步优化建议（Phase 25 真实运行态最终收口路线）

1. **P0 —— 真实流式运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式数据下的最终体验闭环。
2. **P1 —— 任务审批交互卡片（`InteractionCard`）与子代理对话抽屉（`SubagentConversationPanel`）实屏巡检**：结合真实任务节点、权限/用户输入确认卡与子代理并行对话流，复核高密度运行态排布。
3. **P1 —— 右侧栏 `Changes` 真实差异对比与文件编辑器磁盘对比弹窗（`FileEditorPane`）联调巡检**：驱动一次带文件改动的真实任务，实屏核验行内差异增删高亮、文件筛选栏及磁盘对比弹窗。
4. **P2 —— 桌面端（Tauri）原生窗口边框与菜单栏实机体验走查**：在 Windows / macOS 原生桌面壳中走查顶部拖拽区、原生窗口控制按钮与系统托盘/通知的衔接细节。

---

## 三十一、Phase 25 磁盘差异对比弹窗与多步任务技能页精修记录

### 31.1 本轮 Phase 25 实屏巡检与落地内容

1. **真实磁盘冲突差异对比弹窗（`Compare versions`）重塑**（`FileEditorPane.tsx`、`workspace.css`）：
   - 在隔离测试 Git 仓库中触发真实未保存草稿与外部磁盘修改冲突，实屏核验 `Compare versions / 对比版本` 弹窗。
   - 新增内嵌工作室路径上下文卡（`.file-comparison-context`），采用 `--surface-inset` 柔底、`--divider-soft` 细边框与 `--oc-radius-large` 圆角，单行截断展示等宽路径（`--mono`）并承接对比提示语，强化弹窗首屏上下文锚点。
   - 将弹窗底栏左侧 `Read disk again / 重新读取磁盘` 由低对比 `ghost` 升级为 `outline` 线框按钮并通过 `.file-comparison-refresh`（`margin-inline-end: auto`）左置对齐，与右侧钴蓝主动作及线框 `Close` 形成清晰左右操作分区。
   - 将对比加载态由裸文本 `<Feedback>` 替换为居中内嵌工作室加载卡（`.file-comparison-loading` + 旋转加载图标），并将 `.file-comparison-diff` 圆角对齐至 `--oc-radius-large`、`.file-comparison-labels` 提升至中等字重。
2. **设置页 `Multi-step task skills / 多步任务技能` 精修**（`MissionSkillPanel.tsx`）：
   - 将右上角 `Refresh / 刷新` 按钮由 `ghost` 升级为 `outline` 线框按钮，与全仓设置页刷新控件一致。
   - 将技能数量徽标与卡片来源徽标（`Built-in / 内置`）从 `tone="muted"` 统一升级为清晰柔和的 `tone="neutral"` 胶囊，消除浅暗双主题下的低对比发灰感。
   - 将技能目录加载态由 `<Feedback>` 统一替换为 `<SettingsEmpty>` 工作室标准占位容器。

### 31.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,681 条引用、277 个全局 Token）、`check:i18n`（3,625 个顶层 key 对齐）、`typecheck`、`build`（`main-CkPx8SGj.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（6 组截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14890/ui/`（确认加载最新产物 `main-CkPx8SGj.js`）逐张人工审阅浅色英文、深色英文与简体中文浅色下的真实磁盘 vs 草稿差异对比弹窗（含真实增删 diff 行、分段切换栏、左置线框刷新按钮）及 `Multi-step task skills / 多步任务技能` 页（线框刷新按钮、清晰 `Built-in / 内置` 徽标与钴蓝计数胶囊），6 组实屏视觉全部达标。

### 31.3 下一步优化建议（Phase 26 真实运行态与高密度交互收口路线）

1. **P0 —— 真实流式运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式数据下的最终体验闭环。
2. **P1 —— 任务审批交互卡片（`InteractionCard`）与子代理对话抽屉（`SubagentConversationPanel`）实屏巡检**：结合真实任务节点、权限/用户输入确认卡与子代理并行对话流，复核高密度运行态排布。
3. **P1 —— 设置页 `Network`、`Scheduled tasks` 填充态与新建表单走查**：补齐带真实代理配置与定时任务条目时的卡片密度、表单验证提示与按钮层级实屏复核。
4. **P2 —— 桌面端（Tauri）原生窗口边框与菜单栏实机体验走查**：在 Windows / macOS 原生桌面壳中走查顶部拖拽区、原生窗口控制按钮与系统托盘/通知的衔接细节。

---

## 三十二、Phase 26 定时任务列表详情表单与网络页精修记录

### 32.1 本轮 Phase 26 实屏巡检与落地内容

1. **设置页 `Scheduled tasks / 定时任务` 填充态列表、详情页与表单重塑**（`ScheduledAutomationsPanel.tsx`、`automations.css`）：
   - **已创建列表封装为工作室卡片**：将 `.automations-rows` 由无边框透明容器升级为与下方建议卡片一致的工作室圆角卡片（`--oc-radius-large`、`--surface`、`--shadow-canvas` 与行间 `--divider-soft` 分割线），彻底消除列表焦点/悬停态出现的直角灰框问题；为活跃任务图标启用钴蓝标识色（`data-status="active"`），并将行尾删除图标按钮垂直居中对齐。
   - **详情页动作区与运行历史空态统一**：将详情顶栏 `Edit / 编辑`、`Pause / 暂停` 与 `Delete / 删除` 由无框 `ghost` 统一升级为 `outline` 线框按钮，与 `Run now / 立即运行` 组成视觉等重的四联操作区；将 `Run history / 运行历史` 的 `Refresh / 刷新` 升级为 `outline sm`，并将空态/加载态由裸文本升级为居中内嵌工作室占位卡（`.automation-history-empty`）；将已暂停状态徽标由发灰的 `muted` 升级为 `neutral`；为元数据卡片、提示词卡片与历史列表补齐 `--shadow-canvas` 与等宽数字对齐（`tabular-nums`）。
   - **新建/编辑表单细节对齐**：将顶栏 `Cancel / 取消` 与筛选空态 `Clear filters` 升级为 `outline` 线框按钮；将时区输入框（`.automation-time-zone-input`）圆角与前景色对齐至标准输入规范（`--oc-radius-soft`、`--text-strong`），并为自定义 RRULE 文本域启用等宽代码字体（`.automation-advanced-rule-input`）。
2. **设置页 `Network / 网络` 端点输入精修**（`settings.css`）：
   - 为 `.network-panel input[type="url"]`（涵盖服务地址 `Server URL` 与代理地址 `Proxy URL`）启用等宽代码字体（`--mono` + `--ui-font-code`），提升技术端点地址在浅暗双主题下的可读性与专业质感。

### 32.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,709 条引用、277 个全局 Token）、`check:i18n`（3,625 个顶层 key 对齐）、`typecheck`、`build`（`main-BJ0pRmzk.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（10 组截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14892/ui/`（确认加载最新产物 `main-BJ0pRmzk.js`）上真实创建并检查定时任务与代理配置，逐张人工审阅浅色英文（网络页、定时任务表单、详情页、已填充列表）、深色英文（已填充列表、详情页、网络页）与简体中文浅色（已填充列表、详情页、网络页）共 10 组实屏截图，全部达标并已在核验后通过界面删除全部临时测试定时任务、清理隔离进程。

### 32.3 下一步优化建议（Phase 27 真实运行态与高密度交互收口路线）

1. **P0 —— 真实流式运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式数据下的最终体验闭环。
2. **P1 —— 任务审批交互卡片（`InteractionCard`）与子代理对话抽屉（`SubagentConversationPanel`）实屏巡检**：结合真实任务节点、权限/用户输入确认卡与子代理并行对话流，复核高密度运行态排布、边框层级与按钮一致性。
3. **P1 —— 设置页 `Providers` 凭据配置抽屉与 `MCP Connections` 新增连接表单走查**：检查非空服务商密钥表单、自定义模型弹窗及 MCP 连接新增/编辑对话框的按钮层级、等宽端点字段与错误回显。
4. **P2 —— 桌面端（Tauri）原生窗口边框与菜单栏实机体验走查**：在 Windows / macOS 原生桌面壳中走查顶部拖拽区、原生窗口控制按钮与系统托盘/通知的衔接细节。

---

## 三十三、Phase 27 MCP 与服务商配置表单视觉层级精修记录

### 33.1 本轮 Phase 27 实屏巡检与落地内容

1. **修复设置页 `MCP Connections / MCP 连接` 双层盒套盒根因与按钮/排版统一**（`SkillMarketPanel.tsx`、`settings.css`）：
   - **根因定位与修复**：`.config-tab-panel[data-config-panel="mcp"] .extension-settings-group > .s-group-body` 先前仅清除了 `border` 与 `background`，遗漏清除基类 `.s-group-body` 的 `padding-inline`、`border-radius` 与 `box-shadow`，导致新增 MCP 表单与连接列表外围套了一层游离白框阴影。补齐 `padding-inline: 0; border-radius: 0; box-shadow: none;` 并把 `.config-inline-form` 的紫色边框统一为标准工作室卡片（`--border` + `--shadow-canvas` + `--ui-gap-2xl` 内边距），彻底消除双层外框。
   - **动作按钮尺寸与形态统一**：将顶栏 `Delete All / 全部删除` 由 `ghost md` 调整为与 `+ Add MCP` 等高的 `outline sm` 危险按钮；将新增 MCP 与新增技能内联表单中的 `Cancel / 取消` 以及本地路径 `Browse folder` 由无框 `ghost` 升级为 `outline` 线框按钮。
   - **技术字段等宽化**：为远程 MCP URL、凭据名称/密钥、本地启动命令（`Command`）、命令行参数（`Arguments`）以及技能安装源字段统一应用 `.mcp-mono-input`（`--mono` + `--ui-font-code`）。
2. **设置页 `Providers / 模型服务商` 自定义服务商表单与行内密钥抽屉精修**（`settings.css`）：
   - 将 `Add provider / 添加服务商` 表单容器（`.provider-add-card`）由无侧边线的平铺区块升级为圆角工作室卡片（`--surface`、`--border`、`--oc-radius-large`、`--shadow-canvas`、`--ui-gap-2xl` 内边距）。
   - 为自定义服务商 `API URL` / `API Key` 及列表行内展开的 `API Key` 输入框统一启用等宽代码字体，与下方 `Models` 等宽文本域保持一致。
   - 为展开态服务商目录行（`.provider-catalog-row:has(.provider-row-key)`）补齐水平内边距与 `--oc-radius-large` 圆角，并柔化 `.provider-api-key-row` 内嵌边框（`--divider-soft`），消除展开态直角灰条割裂感。

### 33.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,719 条引用、277 个全局 Token）、`check:i18n`（3,625 个顶层 key 对齐）、`typecheck`、`build`（`main-CifebnxG.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（9 组截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14894/ui/`（确认加载最新产物 `main-CifebnxG.js`）逐张人工审阅浅色英文（MCP 远程/本地表单、服务商新增表单、DeepSeek 行内密钥展开）、深色英文（DeepSeek 密钥展开、服务商新增表单、MCP 连接页）与简体中文浅色（MCP 连接页、模型服务商页）共 9 组截图，全部达标且隔离进程已清理。

### 33.3 下一步优化建议（Phase 28 真实运行态与剩余对话体验收口路线）

1. **P0 —— 真实流式运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式数据下的最终体验闭环。
2. **P1 —— 任务审批交互卡片（`InteractionCard`）与子代理对话抽屉（`SubagentConversationPanel`）实屏巡检**：结合真实运行中的权限确认、用户输入表单与并行子代理对话流，复核高密度运行态排布、边框层级与按钮一致性。
3. **P1 —— 设置页 `General`、`Usage` 与 `About`（含桌面更新状态卡）细节走查**：检查高密度设置行、用量统计图表/摘要卡片及更新状态反馈在浅暗双主题与中英双语下的排布节奏与对比度。
4. **P2 —— 桌面端（Tauri）原生窗口边框与菜单栏实机体验走查**：在 Windows / macOS 原生桌面壳中走查顶部拖拽区、原生窗口控制按钮与系统托盘/通知的衔接细节。

---

## 三十四、Phase 28 关于页、用量统计与对话能力设置精修记录

### 34.1 本轮 Phase 28 实屏巡检与落地内容

1. **设置页 `About / 关于` 桌面更新双层框修复与卡片节奏统一**（`settings.css`）：
   - **彻底消除桌面更新提示的双层外框**：通过高优先级规则 `.s-group.about-update-group:has(> .s-section-head) > .s-group-body` 清除基类 `.s-group-body` 的外框、水平内边距与阴影，使浏览器态提示条与桌面端更新卡片齐宽对齐，不再出现提示框被白卡套死的视觉缺陷。
   - **技术详情与版本号精修**：将 `.about-disclosure`（`Technical details / 技术详情`）升级为与 `Keyboard Shortcuts / 快捷键` 同款工作室圆角卡片；为 Hero 卡片版本胶囊（`.about-hero__version`）启用等宽字体（`--mono`）。
2. **设置页 `Usage / 用量统计` 按钮与官方对账卡片统一**（`UsagePanel.tsx`、`usage.css`）：
   - 将 `Token activity / 令牌用量活跃度` 顶栏刷新图标按钮由无框 `ghost` 升级为 `outline` 线框图标按钮，与右侧分段周期切换控件形成整齐工具栏。
   - 将底部 `Official sources & reconciliation / 官方数据源与对账` 折叠区（`.usage-section--official`）封装为与上方图表一致的工作室圆角卡片，消除底部裸边条感。
3. **设置页 `Chat / 对话` 与 `Work / 通用工作` 能力配置精修**（`ConversationCapabilityPanel.tsx`、`settings.css`）：
   - 为 `Built-in tools / 内置工具` 折叠区新增 `.conversation-capability-tools-disclosure` 工作室卡片样式，并将展开指示箭头置于行尾（`indicatorPosition="end"`），与全仓折叠卡片规范一致。
   - 为技能分配列表行（`.conversation-capability-skill-results .s-row`）启用 `align-items: center`，使右侧复选框与展开箭头及多行技能描述保持均衡视觉对齐。

### 34.2 边测边修与验证结果

- **边测边修**：首轮截图复核发现 `.about-update-group > .s-group-body` 优先级低于 `.s-group:has(> .s-section-head) > .s-group-body` 导致外框未被覆盖，立即修正选择器优先级并重建复拍，确认浅暗双主题与中英双语下双层框彻底消失。
- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,747 条引用、277 个全局 Token）、`check:i18n`（3,625 个顶层 key 对齐）、`typecheck`、`build`（最终产物 `main-U0ySPJHw.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（9 组截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14897/ui/`（确认加载最终产物 `main-U0ySPJHw.js`）逐张人工审阅浅色英文、深色英文与简体中文下的 `About / 关于`、`Usage / 用量统计` 与 `Chat / 对话` 页面，全部视觉达标且隔离进程已清理。

### 34.3 下一步优化建议（Phase 29 真实运行态与高密度工作台收口路线）

1. **P0 —— 真实流式运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式数据下的最终体验闭环。
2. **P1 —— 任务审批交互卡片（`InteractionCard`）与子代理对话抽屉（`SubagentConversationPanel`）实屏巡检**：结合真实运行中的权限确认、用户输入表单与并行子代理对话流，复核高密度运行态排布、边框层级与按钮一致性。
3. **P1 —— 专家团创建/编辑弹窗（`MissionCreateDialog` / `MissionDraftEditDialog`）与权限审批历史页（`PermissionsPanel`）填充态走查**：补齐带多条历史审批记录与多专家团步骤编辑表单时的密集排布实屏复核。
4. **P2 —— 桌面端（Tauri）原生窗口边框与菜单栏实机体验走查**：在 Windows / macOS 原生桌面壳中走查顶部拖拽区、原生窗口控制按钮与系统托盘/通知的衔接细节。

---

## 三十五、Phase 29 多步任务看板与新建/草稿编辑弹窗精修记录

### 35.1 本轮 Phase 29 实屏巡检与落地内容

1. **多步任务看板动作按钮层级统一**（`MissionBoard.tsx`）：
   - 将待规划（Backlog）草稿卡片右侧动作栏中的 `Edit request / 编辑请求` 由无框 `ghost` 升级为 `outline` 线框按钮，与下方实心钴蓝 `Start / 开始执行` 组成等宽双层操作区。
   - 将工具栏右上角刷新图标按钮（紧邻 `List | Board / 列表 | 看板` 分段控件）由 `ghost` 升级为 `outline` 线框图标按钮，与用量页工具栏一致。
2. **`Create Mission / 创建多步任务` 弹窗精修**（`MissionCreateDialog.tsx`、`mission-board.css`）：
   - **修复内嵌分段控件轨道隐身问题**：`Work type / 工作类型`（`Code | Work`）位于 `--surface-inset` 柔底的执行设置卡片中，原本的默认轨道色与卡片底色融为一体；为 `.mission-create-form__mission-type .oc-segmented` 补充 `--surface` 填充与 `--border` 细边线后，选项轨道在浅暗双主题下清晰可辨。
   - **项目路径等宽化与动作按钮统一**：为 `.mission-create-form__project-directory` 启用等宽代码字体（`--mono`）与单行截断；将底栏 `Cancel / 取消` 与专家团区域 `Install more Expert Squads / 安装更多专家团` 升级为 `outline` 线框按钮并左对齐（`align-self: flex-start`），将搜索来源徽标由 `muted` 升级为 `neutral`。
3. **`Edit Mission request / 编辑多步任务请求` 弹窗精修**（`MissionDraftEditDialog.tsx`、`mission-board.css`）：
   - 将底栏 `Cancel / 取消` 升级为 `outline` 线框按钮，并将顶部上下文卡片圆角对齐至 `--oc-radius-large`，与新建弹窗和文件对比弹窗视觉统一。

### 35.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,752 条引用、277 个全局 Token）、`check:i18n`（3,625 个顶层 key 对齐）、`typecheck`、`build`（`main-0HJb8UPt.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（9 组截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14899/ui/`（确认加载最新产物 `main-0HJb8UPt.js`）逐张人工审阅浅色英文、深色英文与简体中文三态下的多步任务列表页、新建多步任务弹窗与编辑草稿请求弹窗共 9 组截图，全部视觉达标且隔离进程已清理。

### 35.3 下一步优化建议（Phase 30 真实运行态与剩余交互组件收口路线）

1. **P0 —— 真实流式运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式数据下的最终体验闭环。
2. **P1 —— 任务审批交互卡片（`InteractionCard`）与子代理对话抽屉（`SubagentConversationPanel`）实屏巡检**：结合真实运行中的权限确认、用户输入表单与并行子代理对话流，复核高密度运行态排布、边框层级与按钮一致性。
3. **P1 —— 设置页 `General -> Approvals & history` 权限历史页与 `Sidebar` 快捷操作/收件箱非空态走查**：核验带真实权限规则、历史审计记录与专家团收件箱消息时的列表密度、状态徽标与操作按钮。
4. **P2 —— 桌面端（Tauri）原生窗口边框与菜单栏实机体验走查**：在 Windows / macOS 原生桌面壳中走查顶部拖拽区、原生窗口控制按钮与系统托盘/通知的衔接细节。

---

## 三十六、Phase 30 模式与引用弹层及权限审批历史精修记录

### 36.1 本轮 Phase 30 实屏巡检与落地内容

1. **输入框模式与技能/专家团引用弹层（`ComposerReferenceSelector`）重塑**（`composer.css`）：
   - **工作用途与处理方式下拉控件统一**：为 `.composer-reference-controls .composer-intent-select .oc-select-trigger` 补充全宽对齐、标准输入框细边框与底色（`--border`、`--surface-strong`、`--oc-radius-soft`）及右置下拉箭头，消除原先无框双下拉左右视觉失衡的问题。
   - **可选扩展折叠区与选项标签规范化**：为 `.composer-optional-references > .oc-disclosure__trigger` 增加 `--oc-radius-soft` 圆角与展开后的底部间距，消除平直灰条紧贴搜索框焦点环的压迫感；解除 `.composer-reference-option-name` 的 `52%` 过早截断上限，并将右侧 `.composer-reference-option-meta`（`Skill / 技能`）重塑为与 `@` 引用菜单一致的柔和胶囊徽标（`--oc-radius-pill` + `--surface-inset` + `--divider-soft`）。
2. **设置页 `General -> Approvals & history / 批准与操作记录` 精修**（`PermissionsPanel.tsx`、`settings.css`）：
   - 为 `.permission-records-trigger` 增加圆角与水平内边距，为 `.permission-records-body` 增加顶部与项间呼吸留白，将路径工具栏圆角对齐至 `--oc-radius-large`，并将操作历史空态（`.permission-records-body .s-empty`）封装为居中内嵌工作室占位卡，同时为操作计数启用 `tabular-nums`。
   - 将权限撤销按钮（`Revoke`）与列表分页按钮（`Show more`）由 `ghost` 升级为 `outline` 线框按钮，与同页 `Refresh` 按钮层级统一。

### 36.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,776 条引用、277 个全局 Token）、`check:i18n`（3,627 个顶层 key 对齐）、`typecheck`、`build`（`main-BqUvRbcm.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（6 组截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14901/ui/`（确认加载最新产物 `main-BqUvRbcm.js`）逐张人工审阅浅色英文、深色英文与简体中文三态下的输入框模式/技能弹层与 `General -> Approvals & history` 展开视图共 6 组截图，全部视觉达标且隔离进程已清理。

### 36.3 下一步优化建议（Phase 31 真实运行态最终收口路线）

1. **P0 —— 真实流式运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式数据下的最终体验闭环。
2. **P1 —— 任务审批交互卡片（`InteractionCard`）与子代理对话抽屉（`SubagentConversationPanel`）实屏巡检**：结合真实运行中的权限确认、用户输入表单与并行子代理对话流，复核高密度运行态排布、边框层级与按钮一致性。
3. **P1 —— 侧边栏与对话内右键/溢出菜单（`CardOverflowMenu`、`ProjectLedgerGroup`、`SessionDialogHost`）全量走查**：覆盖项目/会话重命名、归档与删除二次确认流及紧凑窄屏（`1120×720`）下的弹层防裁切复核。
4. **P2 —— 桌面端（Tauri）原生窗口边框与菜单栏实机体验走查**：在 Windows / macOS 原生桌面壳中走查顶部拖拽区、原生窗口控制按钮与系统托盘/通知的衔接细节。

---

## 三十七、Phase 31 侧边对话面板与窄屏布局精修记录

### 37.1 本轮 Phase 31 实屏巡检与落地内容

1. **侧边栏溢出菜单、归档页与 `1120×720` 窄屏实屏走查**：
   - 核验 `More` 菜单、`Archive / 归档`、右侧停靠栏与 `1120×720` 窄屏模式，确认无裁切与重叠；同步打开高频使用的侧边对话面板（`SideChatPanel`），定位到头部新建按钮与选择器层级不一致、空态建议条偏扁偏紧、提示区缺少分割线以及空态图标显灰等问题。
2. **侧边对话面板（`SideChatPanel`）全面工作室精修**（`SideChatPanel.tsx`、`side-chat.css`）：
   - **头部与操作按钮统一**：将新建侧聊 `+` 按钮、错误提示关闭按钮与回复引用至主对话（`Quote in main`）按钮由无框 `ghost` 统一升级为 `outline` 线框按钮；为 `.side-chat-panel__hint` 增加底部细分割线（`--divider-soft`），使侧聊顶部控制区与下方对话区边界清晰。
   - **空态图标与 3 张快捷建议卡重塑**：显式为 `.side-chat-panel__empty-icon .oc-icon` 指定 `color: var(--accent)`，与右侧停靠栏 6 个面板的钴蓝图标方圆一致；将三条快捷提问建议升级为带柔和阴影、舒适点击高度（`min-height: 38px`）、`--oc-radius-large` 圆角及悬停钴蓝微浮效的工作室建议卡片（`.side-chat-suggestion`）。
   - **引用块与输入框细节对齐**：将 `.quotation-chip` 圆角升级至 `--oc-radius-large` 并将左侧引用竖线改为 `2px solid var(--accent)`；为 `.side-chat-composer textarea` 增加水平内边距，使占位文案与底栏动作图标垂直对齐。

### 37.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,810 条引用、277 个全局 Token）、`check:i18n`（3,627 个顶层 key 对齐）、`typecheck`、`build`（`main-BGvHLhsm.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（4 组截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14903/ui/`（确认加载最新产物 `main-BGvHLhsm.js`）逐张人工审阅浅色英文（`1440×900`）、深色英文（`1440×900`）、紧凑窄屏（`1120×720`）与简体中文（`1440×900`）下的 `SideChatPanel` 侧边对话面板，全部视觉达标且隔离进程已清理。

### 37.3 下一步优化建议（Phase 32 真实运行态最终收口路线）

1. **P0 —— 真实流式运行态长对话、交付产物与多泳道 Mission 看板逐屏精修**：接入真实模型服务商并驱动多轮 Markdown 报告、代码高亮、多步工具调用微时间线、右侧交付产物预览（PDF / 表格 / 图表）与多泳道运行中卡片，完成真实流式数据下的最终体验闭环。
2. **P1 —— 任务审批交互卡片（`InteractionCard`）与子代理对话抽屉（`SubagentConversationPanel`）实屏巡检**：结合真实运行中的权限确认、用户输入表单与并行子代理对话流，复核高密度运行态排布、边框层级与按钮一致性。
3. **P1 —— 7 套主题全量收官回归巡检**：在 `light`、`ivory`、`mist`、`sage`、`dark`、`graphite`、`vscode-dark` 全部 7 套主题下复核近期精修的核心弹窗、侧边对话、任务看板与设置表单的对比度与细节一致性。
4. **P2 —— 桌面端（Tauri）原生窗口边框与菜单栏实机体验走查**：在 Windows / macOS 原生桌面壳中走查顶部拖拽区、原生窗口控制按钮与系统托盘/通知的衔接细节。

---

## 三十八、Phase 32 七套主题全量回归与运行态审批/子代理卡片精修记录

### 38.1 本轮 Phase 32 实屏巡检与落地内容

1. **7 套主题全量实屏巡检（`light`、`ivory`、`mist`、`sage`、`dark`、`graphite`、`vscode-dark`）**：
   - 在隔离服务上逐套切换全部 7 套主题并审阅工作区主界面（侧边栏 + 浮起主画布 + 输入区 + 侧边对话）及设置页 `Appearance / 外观` 实屏截图，确认全部 7 套主题的层级、主色自适应与可读性均无退化（`0` 页面报错）。
2. **运行态权限/问答审批卡片（`InteractionCard`）精修**（`InteractionCard.tsx`、`card.css`）：
   - 将 `.interaction-card` 圆角由 `--oc-radius-soft` 升级为 `--oc-radius-large`，并补齐工作室阴影 `--shadow-canvas` 与按 `--card-stage` 语义联动的边框色，使运行态权限（钴蓝）与提问（琥珀）卡片与对话时间线视觉语言一致。
   - 将卡片内次要按钮（`Clear answer`、`Skip`、非首项权限策略）由无框 `ghost` 统一升级为 `outline` 线框按钮，并将权限拒绝按钮（`Reject / Deny`）由 `ghost neutral` 升级为 `outline danger`，显著强化主动作、次动作与危险拒绝动作的视觉区分度。
3. **子代理对话面板（`SubagentConversationPanel`）收口与去重**（`SubagentConversationPanel.tsx`、`inspector.css`）：
   - 将空对话、未选中代理、加载态与空列表 4 处占位状态全部统一收口至右栏共享 Studio 空态 `.right-dock-panel-empty`（配钴蓝 `44px` 方圆图标 `<Icon name="config-agent-models" size="medium" />`），至此右栏全部 8 个面板共享同一份空态视觉契约，并同步删除已无调用方的 `.subagent-conversation-panel__empty` 样式规则。
   - 将面板顶部返回全部代理按钮（`All agents`）与加载失败重试按钮（`Retry`）由 `ghost` 升级为 `outline` 线框按钮，与相邻下拉选择器及错误反馈区保持一致。

### 38.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,806 条引用、277 个全局 Token）、`check:i18n`（3,627 个顶层 key 对齐）、`typecheck`、`build`（`main-CrATzuCz.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（`0` 页面报错）**：
  - 7 套主题全量巡检（`light`、`ivory`、`mist`、`sage`、`dark`、`graphite`、`vscode-dark` 9 组截图）与最新构建产物 `main-CrATzuCz.js` 实屏复核（`Light`、`Dark`、`Ivory`、`VS Code Dark + zh-CN` 4 组截图，端口 `14905`）均已人工审阅通过且隔离进程已清理。
  - 诚实边界说明：在未接入真实外部大模型（LLM）服务商会话时，待审批的 `InteractionCard` 与存在活跃子代理记录时的 `SubagentConversationPanel`（无子代理记录时右栏 `Agents` 标签处于 `aria-disabled="true"`）尚未产生实时运行态截图；二者已通过 Token 图检查、i18n 校验、TypeScript 类型检查、生产构建加载与 DOM 契约核对，实时运行态截图留待 Phase 33 真实 Provider 流式会话一并闭环。

### 38.3 下一步优化建议（Phase 33 真实运行态与原生桌面收口路线）

1. **P0 —— 接入真实模型服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交付产物（PDF / 表格 / 图表）预览，逐屏打磨真实数据密度与滚动体验。
2. **P1 —— 多步任务运行态泳道与状态流转视觉巡检**：在真实运行中任务下复核 `MissionBoard` 多列卡片流转、阶段进度胶囊、`Task acceptance` / `Requirements` 非空内容区与验收结果展示。
3. **P1 —— 侧边栏收件箱（`Mailbox`）与权限审计历史（`PermissionsPanel`）非空高密度走查**：在多条专家团通知消息与历史审批规则状态下检验未读徽标、筛选器、详情抽屉与撤销交互。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与菜单栏实机走查**：在 Windows / macOS 桌面壳中实测顶部窗口拖拽区、原生最小化/最大化/关闭按钮、缩放倍率（`Display Scale`）与系统通知衔接细节。

---

## 三十九、Phase 33 通道配置、更新日志详情与任务列表双层框精修记录

### 39.1 本轮 Phase 33 实屏巡检与落地内容

1. **设置页 `Channel / 通道` 对齐与等宽技术输入精修**（`ChannelsPanel.tsx`、`settings.css`）：
   - **修复外部访问 `Save / 保存` 按钮悬浮偏高问题**：`.channel-public-url-group .extension-head` 改为 `align-items: flex-end`（校验错误态时自动保持居中），使 `Save / 保存` 按钮与左侧 `Public Base URL / 公网基地址` 输入框底边像素级齐平。
   - **技术端点与密钥字段等宽化**：为公网 URL 输入框（`.channel-public-url-field .oc-text-field__input`）及通道编辑弹窗中的密钥输入框（`.channel-credential-field .oc-text-field__input`，如 `Slack Bot Token` / `App Token` / `Signing Secret`）统一启用 `--mono` + `--ui-font-code`。
   - **按钮层级收口**：将通道列表中每行的 `Docs / 文档` 按钮、编辑弹窗顶部的教程卡片 `Docs` 按钮及底栏 `Cancel / 取消` 按钮由 `ghost` 统一升级为 `outline` 线框按钮，与 `Edit / 编辑` 及 `Save / 保存` 形成平衡清晰的操作区。
2. **设置页 `Release notes / 更新日志` 详情页对称化与等宽版本号统一**（`ReleaseNotesPanel.tsx`、`settings.css`）：
   - 将详情顶栏左侧 `← All versions / 全部版本` 与底部 GitHub 源链接按钮由 `ghost` 升级为 `outline` 线框按钮，与右侧 `Read on website` 形成完全对称的工具栏。
   - 为 `.release-notes-heading h2` 补充 `font-family: var(--mono); font-variant-numeric: tabular-nums;`，使详情卡片版本号（如 `v0.1.61`）与版本列表及关于页 Hero 版本胶囊字体完全统一。
3. **消除多步任务 `Missions` 列表模式双层灰框**（`mission-board.css`）：
   - 在 `.mission-board[data-layout="list"]` 下清除 `.mission-board-lane__cards` 沿用看板泳道的 `padding`、`border`、`border-radius` 与 `--surface-inset` 背景，并取消 `.mission-board-lane__header` 水平内边距，使分组标题与下方任务卡片左边缘齐平、单卡直接落于工作室主画布上，同时完整保留看板（`Board`）模式 5 列柔和泳道视觉。

### 39.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,809 条引用、277 个全局 Token）、`check:i18n`（3,627 个顶层 key 对齐）、`typecheck`、`build`（`main-BaCqB_9_.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（10 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14907/ui/`（确认加载最新产物 `main-BaCqB_9_.js`）逐张人工审阅 `Missions` 列表（Light / Dark）与看板（Light）、`Channel / 通道`（Light / Dark / 简体中文）与 `Slack Channel` 编辑弹窗（Light / Dark）以及 `Release notes` 详情页（Light / Dark），全部视觉达标且隔离进程已清理。

### 39.3 下一步优化建议（Phase 34 真实流式运行态与非空数据面收口路线）

1. **P0 —— 接入真实模型服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交付产物（PDF / 表格 / 图表）预览，逐屏打磨高密度真实数据下的阅读节奏与滚动体验。
2. **P1 —— 侧边栏 `Memory & Context / 记忆与上下文`、`Archive / 归档` 与 `Mailbox / 收件箱` 非空填充态走查**：补齐真实记忆条目、归档会话/任务与多条收件箱通知时的搜索过滤、展开详情与危险操作二次确认视觉核验。
3. **P1 —— 右栏代码编辑器（`FileEditorPane`）、差异审查（`FileChangesView`）与多文件标签溢出走查**：在真实 Git 仓库打开多文件与多处 diff 变更，检验行内搜索、自动换行开关、多标签横向滚动与暂存/提交衔接细节。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与菜单栏实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生最小化/最大化/关闭按钮、缩放倍率（`Display Scale`）与系统通知衔接细节。

---

## 四十、Phase 34 代码编辑器、底栏状态条与收件箱精修记录

### 40.1 本轮 Phase 34 实屏巡检与落地内容

1. **右栏文件与 Markdown 编辑器（`FileEditorPane`）层级与等宽路径精修**（`FileEditorPane.tsx`、`workspace.css`）：
   - 将顶栏 `Save / 保存` 按钮由无框 `ghost` 升级为**态感知按钮**：无未保存修改时呈现克制的 `outline` 线框按钮，与右侧 7 枚工具图标清晰分离；产生未保存修改（`dirty`）时立即切换为实心钴蓝 `solid accent`，提供明确的主写动作提示。
   - 将 Markdown 预览工具栏中的 `Contents / 目录` 按钮（紧邻 `Source | Preview` 分段控件）及 `#fileEditorUnsavedDialog` 中的 `Keep editing / 继续编辑` 按钮由 `ghost` 统一升级为 `outline` 线框按钮。
   - 为副标题相对路径（`.file-editor-title-path`，如 `src/badge.css`）启用等宽代码字体（`--mono`），与顶部文件名及文件树路径风格一致。
2. **代码编辑器底栏状态条（`CodeEditor`）质感重塑**（`CodeEditorWrapping.tsx`、`CodeEditor.tsx`、`workspace.css`）：
   - 将 `Line wrap / 自动换行` 切换按钮与语言高亮失败重试按钮由 `ghost` 升级为 `outline`，使 `Line wrap` 在浅暗双主题下呈现清晰可点击的钴蓝线框微胶囊。
   - 为 `.file-editor-language` 底栏补充 `--surface-inset` 柔底与 `--divider-soft` 细顶线，并为右侧语言标签（`.file-editor-language-name`，如 `CSS`、`TypeScript`）启用等宽字体（`--mono`）。
3. **侧边栏收件箱（`MailboxPanel`）计数胶囊与搜索留白精修**（`MailboxPanel.tsx`、`mailbox.css`）：
   - 将收件箱标题旁的计数徽标（`.mailbox-panel__inbox-count`）由无框 `muted` 升级为带 `--divider-soft` 边框与 `--surface` 底色的柔和计数胶囊（`tone="neutral"`），与任务看板分组计数统一，并扩大标题与搜索栏之间的呼吸间距。

### 40.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,814 条引用、277 个全局 Token）、`check:i18n`（3,627 个顶层 key 对齐）、`typecheck`、`build`（`main-BozP97pd.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（6 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14909/ui/`（确认加载最新产物 `main-BozP97pd.js`）打开真实 `demo-git-repo` 文件，逐张人工审阅 `README.md` Markdown 预览与 `Mailbox`（Light）、`src/badge.css` 洁净态与脏态（Light / Dark）、`Unsaved changes` 弹窗（Dark）及简体中文（`收件箱` + `自动换行` + `保存`），全部视觉达标且隔离进程已清理。

### 40.3 下一步优化建议（Phase 35 真实流式运行态与细节收口路线）

1. **P0 —— 接入真实模型服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交付产物（PDF / 表格 / 图表）预览，逐屏打磨高密度真实数据的节奏与滚动体验。
2. **P1 —— 编辑器未保存确认弹窗（`#fileEditorUnsavedDialog`）三按钮单行化 + `Review / FileChangesView` 真实多文件 diff 走查**：实屏核验中观察到窄幅 `#fileEditorUnsavedDialog` 三按钮会折成两行；可在下一轮适当放宽弹窗宽度实现单行排布，并结合真实 Git 多文件修改复核 `Review` 差异视图、暂存与提交按钮状态。
3. **P1 —— `Memory & Context`、`Archive` 与 `Mailbox` 非空填充态走查**：在存在真实记忆条目、归档项目与多条收件箱通知时检验搜索过滤、展开详情与二次确认交互。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与菜单栏实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、缩放倍率（`Display Scale`）与系统通知衔接。

---

## 四十一、Phase 35 差异全文搜索弹窗与未保存离开确认弹窗精修记录

### 41.1 本轮 Phase 35 实屏巡检与落地内容

1. **通用差异组件与版本全文搜索弹窗（`DiffView`）全面工作室化**（`DiffView.tsx`、`diff.css`）：
   - 将差异顶栏中的 `Find in version text / 查找版本文本` 由无框 `ghost` 升级为带搜索图标的 `outline` 线框按钮，明确可点击身份。
   - 为 `Find in version text / 查找版本文本` 弹窗顶部新增与 `Compare versions` 同款的内嵌工作室上下文卡（`.diff-version-reader__context`，含等宽路径与辅助说明），并将工具栏中的 `Find / 查找`、`Go to line / 跳转到行` 以及底栏 `Close / 关闭` 统一升级为 `outline` 线框按钮，编辑器容器圆角同步对齐至 `--oc-radius-large`。
2. **差异审查工具栏（`FileChangesView`）按钮统一**（`FileChangesView.tsx`）：
   - 将 `Reading help / 阅读说明` 弹出触发按钮由 `ghost` 升级为 `outline`，与同栏 `Hide/Show file list` 线框按钮保持一致。
3. **未保存离开确认弹窗（`#fileEditorUnsavedDialog`）单行化与路径上下文卡**（`workspace.css`）：
   - 将 `#fileEditorUnsavedDialog .dialog-form` 最大宽度放宽至 `calc(480px * var(--ui-scale))`，并通过 `margin-inline-end: auto` 将 `Keep editing / 继续编辑` 左置对齐，使三枚动作按钮在中英双语与浅暗双主题下均整齐落在单行内（左：安全留在编辑器，右：危险放弃 + 钴蓝主保存）。
   - 为目标文件路径（`.file-editor-dialog-path`）补充 `--surface-inset` 柔底、`--divider-soft` 边框与 `--oc-radius-large` 圆角，与对比弹窗和全文搜索弹窗形成统一家族语言。

### 41.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,829 条引用、277 个全局 Token）、`check:i18n`（3,627 个顶层 key 对齐）、`typecheck`、`build`（`main-8RdKzzMH.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（7 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14911/ui/`（确认加载最新产物 `main-8RdKzzMH.js`）上对 `demo-git-repo/src/tokens.ts` 触发真实修改对比与关闭离开流，逐张人工审阅 `Compare versions`（Light）、`Find in version text / 查找版本文本`（Light / Dark / 简体中文 `zh-CN`）与 `Unsaved changes / 未保存的更改`（Light / Dark / 简体中文 `zh-CN`）共 7 组截图，全部视觉达标且隔离进程已清理。

### 41.3 下一步优化建议（Phase 36 真实流式运行态与非空数据面收口路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交付产物（PDF / 表格 / 图表）预览，逐屏打磨高密度真实数据的阅读节奏与滚动体验。
2. **P1 —— `Archive / 归档`、`Memory & Context / 记忆与上下文` 与 `Mailbox / 收件箱` 非空填充态走查**：创建真实归档项、项目记忆与收件箱通知，复核高密度列表项的筛选、展开详情、恢复与永久删除二次确认弹窗。
3. **P1 —— 对话内交互式产物与预览器（`ImagePreview`、`PdfPreview`、`ZipPreview`、`ArtifactResourceDownload`）统一走查**：核验图片放大工具栏、PDF 翻页/缩放条与压缩包成员浏览器在浅暗双主题下的按钮层级与对比度。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与菜单栏实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、缩放倍率（`Display Scale`）与系统通知衔接。

---

## 四十二、Phase 36 PDF 预览器工具栏与文档内搜索栏重塑记录

### 42.1 本轮 Phase 36 实屏巡检与落地内容

1. **PDF 预览器工具栏（`PdfPreview`）工作室化重塑**（`PdfPreview.tsx`、`messages.css`）：
   - 在隔离测试仓库中生成真实 2 页 PDF 并在右栏实屏打开，发现原有工具栏与文档搜索栏中的 12 枚按钮全部为无框 `ghost` 纯文本，视觉上混成一片且缺乏激活反馈。
   - 将页码翻页（`Previous / Next`）、工具控制（`Contents / Find in document / Zoom out / Fit width / Fit page / Zoom in / Rotate`）以及文档搜索控制（`Previous match / Next match / Close search`）共 12 枚按钮全部统一升级为 `outline` 线框按钮。
   - 为可切换状态控件（`Contents` 目录、`Find in document` 文档搜索、`Fit page` 适合整页）接入钴蓝激活态（`tone="accent"`），打开时一眼可辨。
   - 为 `.msg-artifact-file__toolbar` 与 `.msg-artifact-file__find` 补充 `--surface-inset` 柔底与 `--divider-soft` 细分割线，收紧页码输入框宽度至 `calc(54px * var(--ui-scale))`，并将页码、总页数（`.msg-artifact-file__page-total`）与缩放百分比胶囊（`.msg-artifact-file__zoom-level`）统一为等宽表格数字（`--mono` + `tabular-nums`）。

### 42.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,849 条引用、277 个全局 Token）、`check:i18n`（3,627 个顶层 key 对齐）、`typecheck`、`build`（`main-CrTCZQ0j.js` / `PdfPreview-DXSl5V5J.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（4 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14913/ui/`（确认加载最新产物 `main-CrTCZQ0j.js`）打开真实 2 页 PDF，逐张人工审阅浅色工具栏、浅色激活搜索与整页缩放高亮、深色激活搜索高亮及简体中文（`zh-CN`）4 组截图，全部视觉达标且隔离进程已清理。

### 42.3 下一步优化建议（Phase 37 真实流式运行态与剩余预览器收口路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交付产物预览，完成真实流式数据下的终验闭环。
2. **P1 —— `ZipPreview`（压缩包成员预览）、`ImagePreview`（图片缩放弹窗）与 `MarkdownOutline`（文档大纲抽屉）实屏走查**：在隔离测试仓库放入真实 `.zip` 与 `.png` 文件，实屏复核压缩包成员列表/预览弹窗、图片灯箱工具栏与 Markdown 大纲跳转。
3. **P1 —— `Archive / 归档`、`Memory & Context / 记忆与上下文` 与 `Mailbox / 收件箱` 非空填充态走查**：创建真实归档项、项目记忆与收件箱通知，复核高密度列表项的筛选、展开详情、恢复与永久删除二次确认弹窗。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与菜单栏实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、缩放倍率（`Display Scale`）与系统通知衔接。

---

## 四十三、Phase 37 压缩包预览器、通用文本预览栏与文档大纲精修记录

### 43.1 本轮 Phase 37 实屏巡检与落地内容

1. **图片灯箱实屏确认与通用文本预览栏（`ResourceTextPreview`）重塑**（`ResourceTextPreview.tsx`、`messages.css`）：
   - 在隔离测试仓库准备真实 `.png` 图片、`.zip` 压缩包与多级标题 Markdown 文档并实屏复核；确认 `ImagePreviewHost` 放大灯箱视觉已达标。
   - 针对 `ZipPreview`、`AttachmentPreview`、`FilePart` 与 `FilePreviewArtifact` 共用的 `ResourceTextPreview`，将顶栏 `Find / 查找` 与 `Go to line / 跳转到行` 由无框 `ghost` 升级为 `outline` 线框按钮，为 `.resource-text-preview__toolbar` 补充 `--surface-inset` 柔底与 `--divider-soft` 细底线，并将 `Read only / 只读` 徽标右置对齐。
2. **压缩包预览器（`ZipPreview`）表格与操作区精修**（`ZipPreview.tsx`、`messages.css`）：
   - 将 `.file-editor-empty--archive > .oc-button` 设为左对齐（`align-self: flex-start`），消除 `Download / 下载` 按钮被异常拉满整行宽度的缺陷。
   - 为披露触发条补充圆角与内边距，将 `.zip-preview__members` 表格容器圆角升级至 `--oc-radius-large`、柔化行间分割线并消除末行多余底线，为成员路径（`.zip-preview__member` / `.zip-preview__path`）与未压缩大小列统一启用等宽代码字体与表格数字（`--mono` + `tabular-nums`），并将成员阅读弹窗底栏 `Close / 关闭` 对齐为标准 `md` 尺寸。
3. **Markdown 文档大纲抽屉（`MarkdownOutline`）对齐**（`FileEditorPane.tsx`、`markdown.css`）：
   - 为 `FileEditorPane` 的 `Contents / 目录` 开关接入钴蓝展开激活态（`tone={markdownOutlineOpen() ? "accent" : "neutral"}`），与 `PdfPreview` 大纲按钮一致；为 `.markdown-outline` 补充 `--surface-inset` 柔底与舒适内边距，清晰区分大纲导航与下方正文。

### 43.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,859 条引用、277 个全局 Token）、`check:i18n`（3,628 个顶层 key 对齐）、`typecheck`、`build`（`main-Dsbyimo8.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（7 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14915/ui/`（确认加载最新产物 `main-Dsbyimo8.js`）逐张人工审阅 `demo-guide.md` 文档大纲（Light / Dark）、`demo-bundle.zip` 展开成员列表（Light / 简体中文 `zh-CN`）与 `Read member 1: src/badge.css` 成员预览弹窗（Light / Dark / 简体中文 `zh-CN`），全部视觉达标且隔离进程已清理。

### 43.3 下一步优化建议（Phase 38 真实流式运行态与非空数据面收口路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交付产物预览，完成真实流式数据下的终验闭环。
2. **P1 —— `Archive / 归档` 非空列表与永久删除二次确认流实屏走查**：归档真实临时会话与多步任务草稿，实屏核验归档行元数据密度、恢复/删除图标按钮层级、加载更多分页及永久删除确认弹窗，并在验证后恢复干净状态。
3. **P1 —— `Memory & Context / 记忆与上下文` 非空条目搜索与展开阅读走查**：核验带真实 `MEMORY.MD` 正文与多条保存笔记时的卡片排版、搜索高亮与折叠展开细节。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与菜单栏实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、缩放倍率（`Display Scale`）与系统通知衔接。

---

## 四十四、Phase 38 归档列表填充态与记忆元数据胶囊精修记录

### 44.1 本轮 Phase 38 实屏巡检与落地内容

1. **设置页 `Archive / 归档` 填充态行视觉与动作层级统一**（`ArchivePanel.tsx`、`settings.css`）：
   - 临时归档真实会话并实屏核验归档列表与永久删除确认弹窗；将行尾恢复（`archive-restore`）与永久删除（`archive-delete`）图标按钮由无框 `ghost` 统一升级为 `outline` 线框图标按钮，与相邻 `Open / 打开` 组成视觉等重的三联操作区（删除保留柔和红色危险轮廓）。
   - 将条目图标方圆（`.archive-row-title__icon`）接入钴蓝强调色（`color: var(--accent)` + `10%` 钴蓝柔底 + `20%` 钴蓝细边），与右栏、收件箱、侧边对话及任务看板的图标视觉体系完全对齐。
   - 为归档工作区路径（`.archive-row-directory`）启用等宽代码字体（`--mono`），并为归档时间戳启用表格数字（`tabular-nums`）。
2. **设置页 `Memory & Context / 记忆与上下文` 元数据胶囊统一**（`settings.css`）：
   - 为 `.memory-project-meta > span` 补充 `--surface` 底色与 `--divider-soft` 细边框，消除平灰底色与全仓标准胶囊的质感差异。

### 44.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,867 条引用、277 个全局 Token）、`check:i18n`（3,628 个顶层 key 对齐）、`typecheck`、`build`（`main-pYKcEF6l.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（3 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14917/ui/`（确认加载最新产物 `main-pYKcEF6l.js`）上真实归档 `demo-git-repo` 会话，逐张人工审阅浅色英文、深色英文与简体中文（`zh-CN`）下的归档列表行，随后自动通过界面还原该会话并清理隔离服务进程。

### 44.3 下一步优化建议（Phase 39 真实流式运行态与原生桌面终验路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交互式交付产物预览，完成真实流式数据下的体验闭环。
2. **P1 —— 侧边栏与对话标题栏弹窗（重命名会话/任务、停止后台活动、项目工作树管理 `Worktree`）实屏走查**：逐一触发侧边栏与顶栏溢出菜单内的重命名、停止确认与工作树管理弹窗，核验输入框、路径上下文与按钮层级。
3. **P1 —— 设置页高密度自定义表单（`ExpertSquadPanel` / `ExpertSquadEvolutionPanel` 专家团详情与演化记录）走查**：核验专家团角色成员列表、模型分配下拉与演化日志在浅暗双主题下的密度与对比度。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与菜单栏实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、缩放倍率（`Display Scale`）与系统通知衔接。

---

## 四十五、Phase 39 专家团市场、已安装详情与演化面板动作层级统一记录

### 45.1 本轮 Phase 39 实屏巡检与落地内容

1. **专家团市场卡片与预览弹窗（`ExpertSquadMarketPanel`）重塑**（`ExpertSquadMarketPanel.tsx`）：
   - 将 117 张随附专家团卡片上的 `Details / 详情` 按钮由无框 `ghost` 升级为 `outline` 线框按钮，与右侧实心钴蓝 `Install / 安装` 形成平衡清晰的操作对。
   - 将专家团预览弹窗（`#expertSquadMarketPreviewDialog`）底栏左侧的 `Open public page / 打开公开页面` 与右侧的 `Close / 关闭`、以及托管安装卡片的 `Cancel / 取消` 全部升级为 `outline` 线框按钮，彻底消除底栏无框漂浮按钮问题。
2. **已安装专家团详情与配置页（`ExpertSquadPanel`）统一**（`ExpertSquadPanel.tsx`）：
   - 将详情顶栏 `← Back to list / 返回列表`、配置页 `Reload / 重新加载` 与字段 `Clear / Keep`、以及目录错误/诊断区域的 `Retry / Dismiss / Load more` 共 6 处次级按钮全部升级为 `outline` 线框按钮，与 `Release notes` 及全仓详情视图一致。
3. **专家团演化记录面板（`ExpertSquadEvolutionPanel`）统一**（`ExpertSquadEvolutionPanel.tsx`）：
   - 将顶栏刷新图标按钮与版本回滚（`Restore`）按钮共 3 处控件升级为 `outline` 线框按钮，与用量统计、多步任务看板及晋升动作按钮视觉层级一致。

### 45.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,867 条引用、277 个全局 Token）、`check:i18n`（3,628 个顶层 key 对齐）、`typecheck`、`build`（`main-CWrcZtHt.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（7 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14919/ui/`（确认加载最新产物 `main-CWrcZtHt.js`）绑定真实项目 `demo-git-repo`，逐张人工审阅已安装专家团详情页（Light）、专家团市场 117 卡片（Light / Dark / 简体中文 `zh-CN`）及 `Academic Paper Review` 预览弹窗（Light / Dark / 简体中文 `zh-CN`）共 7 组截图，全部视觉达标且隔离进程已清理。

### 45.3 下一步优化建议（Phase 40 真实流式运行态与原生桌面终验路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交付产物预览，完成真实流式数据下的体验闭环。
2. **P1 —— 侧边栏项目/会话管理弹窗（重命名、停止后台活动、Worktree 工作树管理）实屏走查**：逐一触发侧边栏与顶栏溢出菜单内的重命名、停止确认与工作树管理弹窗，核验输入框、路径上下文与按钮层级。
3. **P1 —— 设置页 `Providers` 自定义模型编辑与 `Skill Library` 本地安装/详情展开走查**：复核模型目录搜索、自定义模型参数与技能内容展开区的浅暗双主题表现。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与菜单栏实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、缩放倍率（`Display Scale`）与系统通知衔接。

---

## 四十六、Phase 40 技能库双层框修复、搜索卡片内边距与模型服务商顶栏/列表精修记录

### 46.1 本轮 Phase 40 实屏巡检与落地内容

1. **侧边栏项目/会话管理弹窗实屏复核**：在隔离实例 `http://127.0.0.1:14920/ui/` 逐一触发项目动作菜单（`Actions for demo-git-repo`）、重命名对话（`Rename conversation`）与停止后台活动（`Stop background activity?`）弹窗，确认输入框聚焦、按钮层级与危险操作语义均已达标。
2. **设置页 `Skill Library / 技能库` 双层外框消除与动作层级统一**（`SkillMarketPanel.tsx`、`settings.css`）：
   - **彻底移除已安装技能区双层嵌套外框**：将此前仅针对 `data-config-panel="mcp"` 的 `.s-group-body` 外框清除规则扩展覆盖至 `.config-tab-panel[data-config-panel="skill"] .extension-settings-group[data-skill-drop-active] > .s-group-body`，使拖入技能来源区（`.skill-drop-zone`）、内联安装表单卡片（`.config-inline-form`）、告警提示条、搜索框与 `.skill-installed-list` 卡片在工作室画布上平层排列，消除盒套盒视觉拥挤，并将 `.skill-installed-list` 阴影升级为 `--shadow-canvas`，调优 `.extension-settings-body`（`--ui-gap-lg`）与 `#skillList.extension-list`（`--ui-gap-md`）间距节奏。
   - **技能市场卡片内边距补齐**：为 `Skill Market / 技能市场` 分组补齐 `contentInset`、`padding-block: var(--ui-gap-lg)` 与 `--shadow-canvas`，消除 `Find a Skill / 查找技能` 表单贴边感。
   - **全量次要动作按钮升级为 `outline`**：将顶栏 `Reload / 重新加载` 由无框 `ghost md` 升级为与 `+ Install Skill / 安装技能` 等高的 `outline sm` 线框按钮；同步将通知关闭（`Dismiss`）、技能市场详情关闭（`Close`）、已安装技能行内 `Delete`（`danger`）与 `Open`、以及 MCP（Model Context Protocol，模型上下文协议）连接行动作按钮统一升级为 `outline` 线框样式。
3. **设置页 `Providers / 模型服务商` 顶栏溢出菜单、目录配置按钮与项目路径等宽化**（`ProvidersPanel.tsx`、`settings.css`）：
   - 将顶栏位于 `Refresh model catalog / 刷新模型目录` 与 `+ Add / + 添加` 之间的 `...` 更多操作图标按钮由无框 `ghost` 升级为 `outline` 线框图标按钮，使顶栏三按钮视觉均衡。
   - 将 `Available providers / 可用模型服务商` 目录列表每行右侧 `Configure / 配置` 按钮由 `ghost md` 升级为 `outline sm` 线框按钮，与专家团市场（`Details`）和归档页（`Open`）保持一致的可点击层级。
   - 为通用项目作用域路径段 `.settings-project-scope-parent` 应用等宽字体（`--mono`）与 `--ui-font-caption` 字号，使 `Channel`、`Skill Library`、`MCP Connections` 与 `Providers` 的当前项目路径保持单行紧凑且易于扫读。

### 46.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,873 条引用、277 个全局 Token）、`check:i18n`（3,628 个顶层 key 对齐）、`typecheck`、`build`（`main-BU3DcmZx.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（8 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14921/ui/`（确认加载最新产物 `main-BU3DcmZx.js`）逐张人工审阅浅色英文（技能库默认态、技能库内联安装表单态、模型服务商顶栏与目录列表）、暗色英文（模型服务商目录列表、技能库）与简体中文浅色（技能库完整已安装列表、模型服务商）共 8 组截图，全部视觉达标且隔离进程已清理。

### 46.3 下一步优化建议（Phase 41 真实流式运行态与剩余系统弹窗收口路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交付产物预览，完成真实流式数据下的体验闭环。
2. **P1 —— 设置页 `Mission Skills / 多步任务技能`、`Memory & Context / 记忆与上下文` 与 `Network / 网络` 深度填充态复核**：核验含实际工作区记忆条目、规则列表、代理/证书表单与多步任务技能绑定时的卡片层级与按钮一致性。
3. **P1 —— `Worktree` 工作树管理与自定义命令面板（Command Palette）高密度键盘交互复核**：在多分支与多会话场景下逐一检查工作树创建/切换卡片及命令面板分组快捷键胶囊表现。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与菜单栏实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、缩放倍率（`Display Scale`）与系统通知衔接。

---

## 四十七、Phase 41 多步任务技能目录卡片、定时任务与记忆页操作层级收口记录

### 47.1 本轮 Phase 41 实屏巡检与落地内容

1. **全量设置子页与命令面板实屏巡检**：在隔离实例 `http://127.0.0.1:14922/ui/` 逐屏走查了 `Mission Skills`、`Memory & Context`、`Network`、`General`、`Appearance`、`Work`、设置侧栏搜索与全局命令面板（`Ctrl+K`），确认 `Network`、`General`、`Appearance`、`Work` 与命令面板均达标，并精准定位 `Mission Skills`、`Scheduled tasks` 与 `Memory & Context` 的最后一批裸折叠区与 `ghost` 按钮。
2. **设置页 `Mission Skills / 多步任务技能` 卡片体系与动作层级收口**（`MissionSkillPanel.tsx`、`settings.css`）：
   - **规范目录折叠卡片封装**：为底部 `Mission Skill directories / 多步任务技能目录` 折叠组件新增 `.mission-skill-directories-disclosure` 工作室卡片样式（`--border`、`--oc-radius-large`、`--surface`、`--shadow-canvas`）及行尾指示箭头（`indicatorPosition="end"`），并为项目/全局目录路径启用等宽代码字体（`--mono` + `--ui-font-caption`），同步将两个 `Copy path / Open folder` 按钮由 `ghost` 升级为 `outline`。
   - **详情页返回、来源打开与图标徽标精修**：将详情页顶部 `← Back to list / 返回列表` 及 `Open source` 按钮由 `ghost` 升级为 `outline`；为 `@mission("general")` 等调用语法胶囊补齐 `--divider-soft` 边框；将列表项左侧图标容器 `.mission-skill-item .s-row-leading` 升级为钴蓝浅色方圆徽标，并为选中筛选胶囊 `.mission-skill-filter[data-selected="true"]` 补齐钴蓝细边线。
3. **设置页 `Scheduled tasks / 定时任务` 返回与行内操作按钮统一**（`ScheduledAutomationsPanel.tsx`）：
   - 将详情页与新建/编辑表单顶部的两处 `← Scheduled tasks` 返回按钮、左侧任务项危险删除图标按钮（`.automation-list-delete`）及运行历史打开会话按钮（`automation-open-session`）统一由 `ghost` 升级为 `outline`，实现全仓所有设置子页返回按钮 100% 视觉一致。
4. **设置页 `Memory & Context / 记忆与上下文` 卡片呼吸感与删除确认按钮统一**（`MemoryPanel.tsx`、`settings.css`）：
   - 将行内记忆条目删除确认按钮（`delete-memory` `ArmedConfirmButton`）由 `ghost` 升级为 `outline`，与归档页及定时任务删除按钮规范一致；为 `data-config-panel="memory"` 下各 `.s-group-body[data-content-inset="true"]` 卡片统一 `padding-block: var(--ui-gap-lg)` 与 `--shadow-canvas` 阴影。

### 47.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,902 条引用、277 个全局 Token）、`check:i18n`（3,628 个顶层 key 对齐）、`typecheck`、`build`（`main-tYbGOiqx.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（9 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14923/ui/`（确认加载最新产物 `main-tYbGOiqx.js`）逐张人工审阅浅色英文（多步任务技能列表与展开目录卡、技能详情卡、记忆与上下文、定时任务新建表单返回按钮）、暗色英文（多步任务技能列表与展开目录卡、技能详情卡）及简体中文浅色（多步任务技能与展开目录卡、记忆与上下文）共 9 组截图，全部视觉达标且隔离进程已清理。

### 47.3 下一步优化建议（Phase 42 真实流式运行态与原生桌面终验路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交付产物预览，完成真实流式数据下的体验闭环。
2. **P1 —— `Worktree` 工作树管理与多分支 Git 工作流实屏走查**：在真实多分支 Git 仓库中触发 Worktree 创建、切换、分支清理与代码评审（Review）流，核验路径截断、分支徽标与空/错态反馈。
3. **P1 —— 主聊天区底部输入框（Composer）高级交互态巡检**：逐一走查拖拽附件卡片、多文件上下文标签、语音/快捷命令浮层与高密度模型/思考深度切换条在浅暗双主题与窄视口下的表现。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、缩放倍率（`Display Scale`）与系统通知衔接。

---

## 四十八、Phase 42 环境信息浮层、本地环境弹窗、浏览器地址栏与对话上下文胶囊精修记录

### 48.1 本轮 Phase 42 实屏巡检与落地内容

1. **主工作台与右侧停靠栏全量实屏巡检**：在隔离实例 `http://127.0.0.1:14924/ui/` 逐屏走查了欢迎页起始卡片与 `More` 展开菜单、底部输入框权限浮层与对话上下文浮层、侧栏 `More` 菜单、右侧停靠栏 7 项工具面板（`Browser`、`Review`、`Explorer`、`Screenshots`、`Deliverables`、`Requirements`、`Task acceptance`、`Side chat`）、顶栏 `Environment information` 环境与 Git 分支/工作树浮层以及 `Create local environment` 弹窗。
2. **顶栏环境浮层菜单隔离分隔线缺陷修复与本地环境表单精修**（`TaskDirBar.tsx`、`conversation.css`）：
   - **修复孤立底部分隔线缺陷**：将 `ActionsMenu` 中的 `<DropdownMenu.Separator />` 移入 `<Show when={vcs()?.initialized}>` 条件块内部，消除非 Git 目录或仓库元数据加载期间下拉菜单底部悬空横线的视觉 Bug。
   - **本地环境变量删除按钮等高线框化**：将 `Create local environment` 弹窗内环境变量行尾的删除图标按钮（`project-runtime-local-environment-remove-variable`）由无框 `ghost` 升级为 `outline` 危险线框图标按钮，并通过 `--oc-button-height: var(--oc-density-control-height)` 与 `Variable` / `Value` 输入框底边与高度完全齐平。
   - **Worktree 分支名与初始化按钮精修**：为 `.project-worktree-name` 启用等宽字体（`--mono` + `--ui-font-code`），与主分支触发器一致；将非 Git 目录下的 `git.init` 按钮由 `ghost` 升级为 `outline`。
3. **右侧停靠栏浏览器预览地址栏精修**（`inspector.css`）：
   - 为 `.browser-preview-address-input` 启用等宽字体（`--mono` + `--ui-font-caption`）并扩充右内边距至 `calc(38px * var(--ui-scale))`，与全仓所有 URL 输入框统一字体规范并避免地址文本逼近提交箭头。
4. **底部输入框对话上下文浮层标签胶囊化**（`composer.css`）：
   - 将只读 `Conversation context / 对话上下文` 浮层右上角模式标识 `.composer-reference-context`（如 `Code · Chat / 编程 · 对话`）封装为带细边线的圆角柔底胶囊，并与标题行居中对齐。

### 48.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,913 条引用、277 个全局 Token）、`check:i18n`（3,628 个顶层 key 对齐）、`typecheck`、`build`（`main-DPLwwUzT.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（8 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14925/ui/`（确认加载最新产物 `main-DPLwwUzT.js`）逐张人工审阅浅色英文（对话上下文胶囊、浏览器等宽地址栏、环境菜单、本地环境弹窗变量行）、暗色英文（本地环境弹窗、对话上下文与浏览器停靠栏）及简体中文浅色（对话上下文与浏览器停靠栏、本地环境弹窗）共 8 组截图，全部视觉达标且隔离进程已清理。

### 48.3 下一步优化建议（Phase 43 真实流式运行态与原生桌面终验路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交付产物预览，完成真实流式数据下的体验闭环。
2. **P1 —— 真实 Worktree 列表填充态与 Git `Commit / Push` 提交弹窗实屏复核**：在测试 Git 仓库中创建真实托管 Worktree 并走查环境浮层中的多工作树行、删除操作与带 AI 提交信息流式生成态的 `projectRuntimeGitDialog` 提交对话框。
3. **P1 —— 窄视口（1024px–1280px）与多密度缩放倍率（`Compact / Comfortable`）全工作台压力走查**：检查侧栏展开、主画布对话与右侧停靠栏三栏并排在紧凑与宽松缩放下的截断、换行与滚动行为。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、系统托盘与系统通知衔接。

---

## 四十九、Phase 43 窄视口/多密度压力复核、看板卡片操作对齐与 Git 提交弹窗精修记录

### 49.1 本轮 Phase 43 实屏压力巡检与落地内容

1. **全工作台 1024px 窄视口与多密度缩放倍率（`Compact / Comfortable`）压力复核**：在隔离实例 `http://127.0.0.1:14926/ui/` 逐屏走查了 1024×768 窄视口下的主工作台（左侧栏自动折叠 + 主画布 + 右侧停靠栏）、设置页（Providers）与多步任务页（列表与看板模式），以及 1280×800 下的 `Comfortable` 三栏工作台与 `Compact` 技能库页面，确认基础响应式折叠、输入框紧凑回退与文字可读性达标，并精准定位两处可立即收口的视觉缺陷。
2. **多步任务看板模式（Board）草稿卡片按钮等宽对齐修复**（`mission-board.css`）：
   - **根因与修复**：看板模式下 `.mission-board-card__draft-controls` 的子按钮使用固有内容宽度，导致在看板卡片底栏换行时 `Edit request / 编辑请求` 与 `Start / 开始执行` 呈现明显长短错位；为 `.mission-board-card__draft-controls > .oc-button` 补充 `flex: 1 1 calc(104px * var(--ui-scale)); justify-content: center;`，使草稿双按钮在宽泳道与 1024px 窄泳道下均保持完全等宽对称排布，与列表模式视觉统一。
3. **Git 提交弹窗（`projectRuntimeGitDialog`）操作卡片与等宽提交信息精修**（`TaskDirBar.tsx`、`conversation.css`）：
   - 将顶栏 `Regenerate commit message`（`↻`）按钮由无框 `ghost` 升级为 `outline` 线框图标按钮，与右侧关闭按钮（`×`）清晰区分职责。
   - 为 `.project-runtime-commit-message` 文本域启用等宽代码字体（`--mono` + `--ui-font-code`），贴合常规提交（Conventional Commits）阅读习惯。
   - 将底部提交操作行（`.project-runtime-git-dialog-action.oc-button`）由无框 `transparent` 行升级为带细边线的圆角工作室操作卡，并在主提交动作（`data-ui="project-runtime-commit"`）可用态叠加钴蓝柔底与高亮边框，提升主动作可辨识度。

### 49.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,928 条引用、277 个全局 Token）、`check:i18n`（3,629 个顶层 key 对齐）、`typecheck`、`build`（`main-BoM8-rUL.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（7 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14927/ui/`（确认加载最新产物 `main-BoM8-rUL.js`）逐张人工审阅浅色英文（Git 提交弹窗、1440px 与 1024px 多步任务看板）、暗色英文（Git 提交弹窗、1440px 看板）及简体中文浅色（1440px 看板、Git 提交弹窗）共 7 组截图，全部视觉达标且隔离进程已清理。

### 49.3 下一步优化建议（Phase 44 真实流式运行态与原生桌面终验路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交付产物预览，完成真实流式数据下的体验闭环。
2. **P1 —— 真实多工作树（Worktree）填充态与多变更文件 Git Review 差异评审流复核**：在测试仓库中创建真实托管 Worktree 及多文件代码改动，实屏走查环境浮层多工作树行、右侧 `Review` 变更文件树、行内 Diff 折叠与单文件暂存/回退操作。
3. **P1 —— 极长会话历史与大批量列表虚拟滚动/分页态复核**：在含数十条消息、长代码块与折叠工具输出的真实对话流中复核自动滚底、回到最新消息浮钮（Scroll-to-bottom）与消息时间戳/操作栏悬浮表现。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、系统托盘与系统通知衔接。

---

## 五十、Phase 44 连接状态横幅、工具输出载荷、交付物检查器与追踪面板收口记录

### 50.1 本轮 Phase 44 实屏巡检与落地内容

1. **资源管理器与工作区交互全量巡检**：在隔离实例 `http://127.0.0.1:14928/ui/` 实屏走查了顶栏应用菜单栏、`Explorer` 右键上下文菜单（`Open` / `Copy full path` / `Upload files` / `Rename` / `Copy` / `Move` / `Delete`）、`+ New` 新建下拉菜单以及 `Move` / `Rename` 弹窗，确认基础文件管理体验已达标，并聚焦收口运行态恢复横幅与工具/追踪/交付物动作按钮。
2. **连接断线/重连状态横幅（`ConnectionBanner`）恢复动作强化**（`ConnectionBanner.tsx`、`conn-banner.css`）：
   - 将底部悬浮断线横幅内的 `Set up / 去配置` 与 `Retry now / 立即重试` 按钮由无框 `ghost` 升级为 `outline` 线框按钮，并通过 `--oc-button-bg: var(--surface)` 与 `--border` 在红/黄告警胶囊背景上建立清晰高对比度点击靶区。
3. **无损工具输出载荷卡片（`ToolPayload`）工具栏与字段排版精修**（`ToolPayload.tsx`、`messages.css`）：
   - 将工具输出载荷顶栏的 `Raw / Readable` 切换、`Expand / Collapse output` 展开折叠、`Copy` 复制图标及结构化对象列表的 `Show more items` 按钮共 4 处动作统一由 `ghost` 升级为 `outline`，与 `PdfPreview`、`ResourceTextPreview` 及 `CodeEditor` 工具栏风格对齐。
   - 为结构化 JSON 载荷字段名（`.msg-tool-field dt`）启用等宽字体（`--mono` + `--ui-font-caption`），提升键值扫读效率。
4. **交付物检查器与执行追踪面板动作统一**（`ConversationArtifactInspector.tsx`、`TracePanel.tsx`）：
   - 将交付物文件信息折叠区内的 `Browse source snapshot` 按钮与追踪面板顶栏的 `Copy JSON` / `Refresh` 图标按钮由 `ghost` 升级为 `outline`。

### 50.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,933 条引用、277 个全局 Token）、`check:i18n`（3,629 个顶层 key 对齐）、`typecheck`、`build`（`main-CeLf4WCB.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（3 组真实离线态实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14929/ui/`（确认加载最新产物 `main-CeLf4WCB.js`）通过真实网络断线触发 `ConnectionBanner`，逐张人工审阅浅色英文、暗色英文与简体中文浅色下的断线横幅及 `Set up / 去配置`、`Retry now / 立即重试` 按钮对比度与排布，全部达标且隔离进程已清理。

### 50.3 下一步优化建议（Phase 45 真实流式运行态与原生桌面终验路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交付产物预览，完成真实流式数据下的体验闭环。
2. **P1 —— 真实多工作树（Worktree）填充态与多变更文件 Git Review 差异评审流复核**：在测试仓库中创建真实托管 Worktree 及多文件代码改动，实屏走查环境浮层多工作树行、右侧 `Review` 变更文件树、行内 Diff 折叠与单文件暂存/回退操作。
3. **P1 —— 离线态品牌图标内联兜底优化**：本次离线复核中观察到断线后再切换到欢迎页时，外链品牌图标 SVG 若未提前缓存会呈现浏览器破图占位；可考虑将欢迎页品牌图标内联为本地组件/SVG，确保断线离线态同样保持精致呈现。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、系统托盘与系统通知衔接。

---

## 五十一、Phase 45 离线态内联品牌图标单一事实源重构与会话辅助动作收口记录

### 51.1 本轮 Phase 45 根因定位与落地内容

1. **根治离线/断线态品牌图标破图缺陷并消除 5 处重复实现**（新增 `BrandLogo.tsx`，同步重构 `ConfigDialogHost.tsx`、`Conversation.tsx`、`SidebarVersionLabel.tsx`、`TitlebarBrand.tsx`、`UsagePanel.tsx`）：
   - **根因定位**：`opencorvus-logo-light.svg` 与 `opencorvus-logo-dark.svg` 体积均为 6,426 字节，超过 Vite 默认 4,096 字节的 `assetsInlineLimit`，导致构建产物将其拆分为外部 HTTP 静态文件；当后端离线断线后页面挂载欢迎页、关于页或切换主题时，未缓存的外部 SVG 请求失败并直接渲染浏览器破图图标。同时该双主题 `<img>` 组合在全仓 5 个组件中重复粘贴。
   - **根治方案**：抽离单一公共组件 `packages/overlay/src/components/BrandLogo.tsx`，使用 Vite `?inline` 数据 URI（Data Uniform Resource Identifier）内联双主题 SVG（总增量仅 3.8 kB gzip），并全量替换全部 5 处重复标签。断线离线态与任意主题切换均实现零网络依赖、零破图瞬时渲染。
2. **会话加载重试、来源引用与交付摘要次要动作按钮统一**（`App.tsx`、`SourceParts.tsx`、`ConversationArtifactSummary.tsx`）：
   - 将会话读取/恢复失败反馈条中的 `Retry / 重试`（`.conversation-read-retry`）、消息来源引用的单条复制图标 / 收起全部来源 / 复制全部路径共 3 处按钮以及对话底部文件变更摘要的展开更多按钮（`.conversation-artifact-summary__disclosure`）统一由无框 `ghost` 升级为 `outline` 线框按钮。

### 51.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,933 条引用、277 个全局 Token、447 个应用 TS/TSX 文件）、`check:i18n`（3,629 个顶层 key 对齐）、`typecheck`、`build`（`main-DZNm-7KH.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（5 组真实离线态实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14930/ui/`（确认加载最新产物 `main-DZNm-7KH.js`）通过真实网络断线核验页面全部 6 个 `img.brand-logo` 均为 `data:image/svg+xml` 且 `naturalWidth > 0`，逐张人工审阅浅色英文欢迎页、暗色英文欢迎页、关于页、用量页及简体中文欢迎页在真实断线态下的渲染效果，全部达标且隔离进程已清理。

### 51.3 下一步优化建议（Phase 46 真实流式运行态与原生桌面终验路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交付产物预览，完成真实流式数据下的体验闭环。
2. **P1 —— 真实多工作树（Worktree）填充态与多变更文件 Git Review 差异评审流复核**：在测试仓库中创建真实托管 Worktree 及多文件代码改动，实屏走查环境浮层多工作树行、右侧 `Review` 变更文件树、行内 Diff 折叠与单文件暂存/回退操作。
3. **P1 —— 离线态设置页 `Usage / About` 异步加载失败提示视觉精修**：本次离线实屏截图（`03-offline-about-light.png` / `04-offline-usage-light.png`）可见断线时“无法显示此设置页”错误提示条中的 `Retry` 按钮与 `Details >` 折叠细节，可进一步核验暗色与中文下的错误卡片间距与对比度。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、系统托盘与系统通知衔接。

---

## 五十二、Phase 46 全局 Feedback 提示卡基元与持续目标弹窗精修记录

### 52.1 本轮 Phase 46 实屏巡检与落地内容

1. **全局 `<Feedback>` 提示卡基元升级（全仓所有告警/错误/信息提示受益）**（`primitives/feedback.css`）：
   - **四边圆角工作室卡片边框**：将 `.oc-feedback` 由仅左侧直角色条升级为 `--oc-radius-large` 全圆角语义细边线 + `3px` 语义强调左边框，消除直角左边缘与圆角右边缘的不对称感。
   - **右侧操作按钮暗色对比度增强**：为 `.oc-feedback__actions .oc-button[data-variant="outline"]` 明确 `--oc-button-bg: var(--surface)` 与 `--border`，使暗色主题下 `Retry / Dismiss` 等恢复按钮与告警底色形成清晰对比。
   - **诊断详情内嵌代码框化**：为展开态 `.oc-feedback__diagnostic` 增加 `--divider-soft` 边框、圆角、`color-mix(in srgb, var(--surface) 76%, transparent)` 半透明柔底与等宽代码排版，并为 `Details` 触发器补充圆角微内边距，彻底解决诊断栈信息与告警背景融为一体的问题。
2. **`ContinuousGoalControl / 持续目标` 弹窗与运行条动作按钮统一**（`ContinuousGoalControl.tsx`）：
   - 将底部引导按钮（`About goals / 了解持续目标`、`Back to form / 返回表单`）、运行条中的 `Pause / Resume`、`Details` 以及错误反馈中的 `Retry / Review goal` 共 5 处动作按钮由无框 `ghost` 升级为 `outline` 线框按钮，与右侧 `Close` / `Start goal` 形成平衡底栏。

### 52.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,948 条引用、277 个全局 Token）、`check:i18n`（3,629 个顶层 key 对齐）、`typecheck`、`build`（`main-CHRyKDxG.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（7 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14932/ui/`（确认加载最新产物 `main-CHRyKDxG.js`）逐张人工审阅浅色英文（持续目标创建/说明弹窗、离线 `Usage` 错误反馈展开诊断框）、暗色英文（持续目标说明弹窗、离线 `Usage` 错误反馈展开诊断框与琥珀色重连横幅）及简体中文浅色（持续目标创建弹窗）共 7 组截图，全部视觉达标且隔离进程已清理。

### 52.3 下一步优化建议（Phase 47 真实流式运行态与原生桌面终验路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交付产物预览，完成真实流式数据下的体验闭环。
2. **P1 —— 真实多工作树（Worktree）填充态与多变更文件 Git Review 差异评审流复核**：在测试仓库中创建真实托管 Worktree 及多文件代码改动，实屏走查环境浮层多工作树行、右侧 `Review` 变更文件树、行内 Diff 折叠与单文件暂存/回退操作。
3. **P1 —— 7 套主题完整回归巡检（Light / Ivory / Mist / Sage / Dark / Graphite / VS Code Dark）**：基于 Phase 32–46 全部精修组件（含新 `<Feedback>` 卡片、内联 `<BrandLogo />`、技能库、模型服务商、多步任务看板与本地环境弹窗）执行一轮 7 主题全量视觉一致性终检。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、系统托盘与系统通知衔接。

---

## 五十三、Phase 47 七主题实屏回归巡检、WCAG 对比度校准与全局徽标基元精修记录

### 53.1 本轮 Phase 47 全量七主题巡检与落地内容

1. **全量七套主题实屏回归与对比度数学审计**：在隔离实例 `http://127.0.0.1:14933/ui/` 覆盖 `ivory`、`mist`、`sage`、`graphite`、`vscode-dark` 5 套非默认主题与 `light` / `dark` 2 套主主题，对 `Skill Library`、`Providers`、`Mission Board` 看板及 `Appearance` 执行 12 组实屏抽检，并结合 WCAG 2.1（Web Content Accessibility Guidelines，网页内容无障碍指南）相对亮度公式核算全部 7 套主题主强调色、危险色与弱化文字对比度，精准收敛以下 4 项跨主题缺陷：
2. **`VS Code Dark` 主按钮文字对比度与悬停蓝校准**（`cascade/vscode-dark.css`）：
   - **问题现象与根因**：原 `--text-on-accent: #000000` 叠加 `--accent: #007acc`，导致 `+ Install Skill`、`+ Add`、`+ Create Mission`、`Start`、`Search`、选中复选框及外观页选中勾选圆标均在深蓝底上呈现纯黑文字，既违背原生 VS Code Dark+ 视觉规范，又在禁用态严重发糊；且原悬停色 `--accent-hover: #1a8fd4` 搭配白字对比度仅 `3.57:1`，低于 WCAG AA（`4.5:1`）。
   - **修复方案**：将 `--text-on-accent` 修正为 `#ffffff`（与 `#007acc` 达 `4.51:1` WCAG AA），并将 `--accent-hover` 校准为 VS Code 官方按钮悬停蓝 `#1177bb`（白字对比度 `4.79:1`）。
3. **`Dark` 危险实心按钮对比度修复与 `Light` 弱化说明文案可读性增强**（`cascade/dark.css`、`cascade/light.css`）：
   - `dark.css`：原 `--text-on-danger: #ffffff` 搭配浅珊瑚红 `--bad: #f07b7b` 对比度仅 `2.68:1`（未达 WCAG AA）；修正为与 `--text-on-strong` 一致的深黑曜石墨色 `#0f1116`，对比度跃升至 `7.04:1`（WCAG AAA）。
   - `light.css`：将 `--text-muted` 由 `#767d8d`（白底 `4.13:1`）微调为 `#697080`（白底 `4.96:1`、暖白画布 `4.83:1`），显著提升模型计数、快捷键提示与时间戳等小号说明文案可读性，同时保留清晰的次级层级。
4. **全局 `.oc-badge` 语义徽标基元描边精修（全仓 7 套主题受益）**（`primitives/badge.css`）：
   - 为默认 `.oc-badge` 增加柔和细边线 `var(--oc-border-width) solid color-mix(in srgb, var(--border) 90%, transparent)`；为 `accent` / `ok` / `warn` / `bad` 四类语义徽标补充 `12%` 底色混合与 `26%` 语义描边（`color-mix(in srgb, var(--<tone>) 26%, transparent)`）；`muted` 徽标维持无边框透明背景。彻底解决 `vscode-dark` 等暗色卡片中 `Connected / 已连接`、`skills.sh` 与看板计数胶囊边缘发虚的问题。

### 53.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,954 条引用、277 个全局 Token、60 份应用样式表零违规）、`check:i18n`（3,629 个顶层 key 对齐）、`typecheck`、`build`（`main-cubyGfft.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（8 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14934/ui/`（确认加载最新产物 `main-cubyGfft.js`）逐张人工审阅 `vscode-dark`（外观页、模型服务商、技能库、多步任务看板）、`dark`（模型服务商）、`light`（模型服务商）以及简体中文 `vscode-dark`（模型服务商、技能库）共 8 组截图，全部视觉达标且隔离进程已清理。

### 53.3 下一步优化建议（Phase 48 真实流式运行态与细节收口路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交付产物预览，完成真实流式数据下的体验闭环。
2. **P1 —— 技能库空工作区提示卡双层外框去重与剩余设置页跨主题收口**：本轮 `skill-vscode-dark.png` 复核可见，未打开工作区时 `Installed skills / 已安装技能` 内的 `<Feedback>` 提示卡外侧仍套有一层细框容器，可同步排查并去除该冗余外框，并对 `General`、`Network`、`Channel`、`Archive`、`Release notes` 在 `vscode-dark` 与 `graphite` 下的表单与空状态做一轮收口。
3. **P1 —— 真实多工作树（Worktree）填充态与多变更文件 Git Review 差异评审流复核**：在测试仓库中创建真实托管 Worktree 及多文件代码改动，实屏走查环境浮层多工作树行、右侧 `Review` 变更文件树、行内 Diff 折叠与单文件暂存/回退操作。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、系统托盘与系统通知衔接。

---

## 五十四、Phase 48 技能库空工作区去重、全设置页工作区引导统一与关于页暗色链接精修记录

### 54.1 本轮 Phase 48 跨主题设置页巡检与落地内容

1. **剩余设置页跨主题实屏巡检**：在隔离实例 `http://127.0.0.1:14935/ui/` 对 `General`、`Network`、`Chat`、`Work`、`MCP Connections`、`Channel`、`Memory & Context`、`Archive`、`Release notes`、`About` 在 `vscode-dark` 与 `graphite` 下执行 14 组实屏抽检，精准收口以下 3 类跨页视觉与引导一致性缺陷：
2. **彻底消除 `Skill Library` 空工作区提示卡双层外框**（`settings.css`）：
   - **根因与修复**：原规则 `.config-tab-panel[data-config-panel="skill"] .extension-settings-group[data-skill-drop-active] > .s-group-body` 仅匹配已打开工作区时的拖拽容器，导致未打开工作区时的 `Installed skills / 已安装技能` 仍保留 `.s-group-body` 外边框套住 `<Feedback tone="info">`；放宽为 `.config-tab-panel[data-config-panel="skill"] .extension-settings-group > .s-group-body` 后，有/无工作区双态均呈现干净单层工作室卡片，与 `MCP Connections` 完全对齐。
3. **统一全部项目级设置页的空工作区操作引导**（`ConversationCapabilityPanel.tsx`、`PermissionsPanel.tsx`）：
   - **`Chat` 与 `Work`（`ConversationCapabilityPanel.tsx`）**：接入全仓统一的 `createSettingsProjectFolderPicker` 与 `<SettingsProjectFolderButton primary />`，将原无动作的琥珀色 `warning` 死胡同提示升级为与 `Skill Library`、`MCP Connections`、`Channel` 一致的 `info` 引导卡 + `Choose a workspace folder / 选择工作区文件夹` 主按钮，且选中工作区后焦点自动回落至项目作用域切换器。
   - **`General -> Permissions`（`PermissionsPanel.tsx`）**：为未打开工作区时的权限记录占位行接入 `createSettingsProjectFolderPicker` 与 `<SettingsProjectFolderButton />`（居中对齐，选中后焦点回落至权限记录折叠触发器），与 `Network -> Proxy` 空工作区行保持完全一致的交互与排版。
4. **`About` 英雄卡作者链接暗色对比度增强**（`settings.css`）：
   - 将 `.about-hero__byline a` 颜色由纯 `var(--accent)` 升级为 `color-mix(in srgb, var(--accent) 72%, var(--text-strong))`，提升 `vscode-dark` 等暗色卡片表面下的链接通透度与可读性，同时保留浅色主题的钴蓝质感。

### 54.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,955 条引用、277 个全局 Token）、`check:i18n`（3,629 个顶层 key 对齐）、`typecheck`、`build`（`main-CIsWeMOt.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（11 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14936/ui/`（确认加载最新产物 `main-CIsWeMOt.js`）逐张人工审阅 `vscode-dark`（技能库、对话、通用工作、通用权限、关于）、`light`（技能库、对话、通用权限）及简体中文 `vscode-dark`（技能库、通用工作、通用权限）共 11 组截图，全部视觉达标且隔离进程已清理。

### 54.3 下一步优化建议（Phase 49 真实运行态与代码评审流路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流及右侧交付产物预览，完成真实流式数据下的体验闭环。
2. **P1 —— 真实多工作树（Worktree）填充态与多变更文件 Git Review 差异评审流复核**：在测试仓库中创建真实托管 Worktree 及多文件代码改动，实屏走查环境浮层多工作树行、右侧 `Review` 变更文件树、行内 Diff 折叠与单文件暂存/回退操作。
3. **P1 —— 实时多项目切换态与重内容填充态设置页回归**：在已打开真实项目且存在已配置技能、MCP 连接、定时任务与项目记忆（`MEMORY.MD` + Notes）的运行态下，跨 `light / dark / vscode-dark / zh-CN` 复核 `Chat`、`Work`、`Memory & Context`、`General -> Permissions` 审批历史记录列表的密度与滚动体验。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、系统托盘与系统通知衔接。

---

## 五十五、Phase 49 已打开项目设置页实屏巡检、VS Code Dark 控件边框校准与 MCP 卡片化记录

### 55.1 本轮 Phase 49 实屏巡检与落地内容

1. **已打开真实项目（`demo-git-repo`）状态下的设置页与右侧停靠栏巡检**：在隔离实例 `http://127.0.0.1:14937/ui/` 与 `14938/ui/` 打开真实已注册项目 `demo-git-repo`，逐屏走查右侧停靠栏 `Review` 面板以及已填充态的 `General -> Permissions`（展开 `Approvals & history`）、`Network -> Proxy`、`Chat`（已加载全部技能与内置工具列表）、`Work`、`Skill Library`、`MCP Connections`、`Channel`、`Memory & Context`，精准定位并收口 3 项视觉缺陷：
2. **修复 `VS Code Dark` 未勾选复选框/单选框呈现误导性蓝框的全局缺陷**（`cascade/vscode-dark.css`）：
   - **根因定位**：全仓 7 套主题中，`light` / `dark` / `ivory` / `mist` / `sage` / `graphite` 6 套主题均将 `--border-hover` 定义为中性高阶边框，唯独 `vscode-dark.css` 残留旧版 `--border-hover: rgba(0, 122, 204, 0.5)`（强调蓝）；由于 `selection-control.css` 中未勾选复选框（`.oc-checkbox-control`）与未选中单选框（`.oc-radio-control`）均以 `--border-hover` 作为静息边框，导致 `Chat` / `Work` 技能列表中全部未勾选的复选框都呈明亮蓝环。
   - **修复方案**：将 `vscode-dark.css` 的 `--border-hover` 校准为中性半透明白 `rgba(255, 255, 255, 0.24)`，使 7 套主题的控件静息与悬停边框语义完全对称，勾选态继续由 `--accent` 清晰点亮。
3. **`MCP Connections -> Server connections` 升级为统一工作室卡片**（`settings.css`）：
   - 为 `.config-tab-panel[data-config-panel="mcp"] .s-detail-section > .s-section-head` 去除旧式底部分隔横线，并为 `.s-surface` 补充 `--border`、`--oc-radius-large`、`--surface` 与 `--shadow`，使“尚未配置 MCP 服务”空态与服务连接列表与 `Archive`、`Channel`、`Memory & Context` 保持一致的现代卡片质感。
4. **`General -> Permissions` 审批与操作记录折叠触发器像素级左对齐**（`settings.css`）：
   - 将 `.permission-records > .permission-records-trigger` 调整为 `padding: var(--ui-gap-md) var(--ui-gap-sm); margin-inline: calc(-1 * var(--ui-gap-sm));`，消除原 `4px` 内缩错位，使 `Approvals & history` 与上方 `Default authorization` 及下方 `Operation history` 严格垂直左对齐。

### 55.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,962 条引用、277 个全局 Token）、`check:i18n`（3,629 个顶层 key 对齐）、`typecheck`、`build`（`main-CoiQJFsN.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（8 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14939/ui/`（确认加载最新产物 `main-CoiQJFsN.js`）打开 `demo-git-repo` 并逐张人工审阅 `vscode-dark`（对话技能复选框、MCP 连接卡片、通用权限展开态）、`dark`（MCP 连接卡片）、`light`（MCP 连接卡片、通用权限展开态）及简体中文（浅色 MCP 连接、暗色 `vscode-dark` 对话技能复选框）共 8 组截图，全部视觉达标且隔离进程已清理。

### 55.3 下一步优化建议（Phase 50 真实流式运行态与原生桌面终验路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流、右侧 `Review` 真实代理变更文件 Diff 与交付物预览，完成真实运行态体验闭环。
2. **P1 —— 已配置 MCP 连接表单与已填充通道/记忆/定时任务列表的交互态精修**：在 `demo-git-repo` 中实测展开 `+ Add MCP` 内联表单、`Channel -> Edit` 凭据抽屉、`Memory & Context` 已填充 `MEMORY.MD` 与多条 Notes 卡片，以及 `Scheduled tasks` 新建/编辑表单在 `light / dark / vscode-dark / zh-CN` 下的表单密度与错误校验反馈。
3. **P1 —— 真实托管多工作树（Worktree）创建/切换/清理流程实屏复核**：在测试 Git 仓库中通过真实交互创建托管 Worktree，复核顶栏环境浮层的多工作树列表、切换态与删除确认交互。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、系统托盘与系统通知衔接。

---

## 五十六、Phase 50 已打开项目内联表单、通道配置弹窗与定时任务表单精修记录

### 56.1 本轮 Phase 50 实屏巡检与落地内容

1. **已打开项目下的 4 类交互式表单与抽屉巡检**：在隔离实例 `http://127.0.0.1:14940/ui/` 打开 `demo-git-repo` 并逐屏展开 `MCP Connections`（`+ Add MCP` 内联表单）、`Skill Library`（`+ Install Skill` 内联表单）、`Channel`（`Slack Channel` 通道配置弹窗）与 `Scheduled tasks`（`Create scheduled automation` 新建表单），跨浅色与 `vscode-dark` 定位并修复以下 4 项细节缺陷：
2. **`Scheduled tasks` 新建/编辑表单返回按钮对齐与冗余顶部分隔线清理**（`automations.css`）：
   - 移除 Phase 41 将 `.automation-back` 由 `ghost` 升级为 `outline` 后遗留的 `.automation-form .automation-back.oc-button { margin-left: calc(-8px * var(--ui-scale)); }`，消除 `← Scheduled tasks / ← 定时任务` 向左突出 8px 的错位，使其与页面标题及表单卡片左缘像素级齐平。
   - 拆离 `.automation-form-heading` 的旧式 `padding-bottom` 与 `border-bottom`，消除圆角 `.automation-form-grid` 表单卡片正上方叠加冗余横线的视觉杂讯（详情页 `.automation-detail-header` 仍保留原有底部分隔线）。
3. **`Channel` 通道配置弹窗内文档卡质感与项目副标题层级精修**（`settings.css`）：
   - 将弹窗内 `.channel-doc-card` 由白底重阴影（`--surface` + `--shadow-canvas`，在浅色白底弹窗内造成“白卡叠白底投影”的视觉冗余）重构为内嵌柔底卡片（`--surface-inset` + `box-shadow: none` + `var(--ui-gap-md) var(--ui-gap-lg)` 内边距），并强化 `.channel-doc-title` 字重与颜色、将 `.channel-doc-credit` 收敛为 `--ui-font-caption`。
   - 为 `.channel-editor-project-scope` 增加 `margin-block-start: var(--ui-gap-sm)` 与 `font-weight: var(--ui-font-weight-body)`，避免其继承弹窗 `<h2>` 粗体并与主标题粘连。
4. **`MCP / Skill` 内联表单底部动作区统一分隔线**（`settings.css`）：
   - 为 `.config-inline-form .dialog-actions` 增加 `--divider-soft` 顶部细分隔线与 `padding-top: var(--ui-gap-lg)`，使 `+ Add MCP` 与 `+ Install Skill` 表单底栏与 `Network -> Connection / Proxy` 保持完全一致的工作室表单层级。

### 56.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,966 条引用、277 个全局 Token）、`check:i18n`（3,629 个顶层 key 对齐）、`typecheck`、`build`（`main-lj01cIcq.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（9 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14941/ui/`（确认加载最新产物 `main-lj01cIcq.js`）打开 `demo-git-repo` 并逐张人工审阅浅色英文（`+ Add MCP`、`+ Install Skill`、`Slack Channel` 弹窗、新建定时任务表单）、`vscode-dark` 英文（`+ Add MCP`、`Slack Channel` 弹窗、新建定时任务表单）及简体中文（浅色新建定时任务表单、`vscode-dark` Slack 通道配置弹窗）共 9 组截图，全部视觉达标且隔离进程已清理。

### 56.3 下一步优化建议（Phase 51 真实流式运行态与深度交互巡检路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流、右侧 `Review` 真实代理变更文件 Diff 与交付物预览，完成真实运行态体验闭环。
2. **P1 —— `Squad Market`、`Installed Expert Squads` 与 `Mission Skills` 详情抽屉/新建表单实屏复核**：在已打开项目下深入走查专家团详情、创建/编辑专家团、本地安装专家团以及多步任务技能详情视图在 `light / dark / vscode-dark / zh-CN` 下的表单与卡片一致性。
3. **P1 —— 真实托管多工作树（Worktree）创建/切换/清理流程实屏复核**：在测试 Git 仓库中通过真实交互创建托管 Worktree，复核顶栏环境浮层的多工作树列表、切换态与删除确认交互。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、系统托盘与系统通知衔接。

---

## 五十七、Phase 51 专家团市场、已安装专家团与多步任务技能跨主题高对比度胶囊/图标精修记录

### 57.1 本轮 Phase 51 深度巡检与落地内容

1. **专家团与多步任务技能全流程实屏巡检**：在隔离实例 `http://127.0.0.1:14942/ui/` 打开 `demo-git-repo`，逐屏走查 `Squad Market / 专家团市场`、`Installed Expert Squads / 已安装专家团`（列表与 `Advanced` 详情页 4 个子标签）及 `Mission Skills / 多步任务技能`（列表与 `general` 详情卡）在浅色与 `vscode-dark` 下的渲染效果，精准定位全设置页的共性暗色对比度缺陷：
2. **全设置页 12 处强调色柔底胶囊、标签与图标底块对比度及描边统一**（`settings.css`）：
   - **根因定位**：`.mission-skill-filter[data-selected="true"]`、`.expert-squad-market-filter[data-selected="true"]`、`.expert-squad-filter-chip[data-selected="true"]`、`.expert-squad-detail-tablist > [role="tab"][aria-selected="true"]`、`.expert-squad-market-facts > span` 以及 `Mission Skills` / `Squad Market` / `Skill Library` / `Providers` / `Archive` 的图标底块共 12 处规则，均在暗色柔底上直接使用原始 `color: var(--accent)`，导致在 `vscode-dark`（`--accent: #007acc`）上对比度仅约 `2.9:1`，明显暗于同屏的 `.oc-badge[data-tone="accent"]`；且其中 3 处选中筛选胶囊/标签缺少细边线。
   - **修复方案**：全量 12 处统一升级为与 `.oc-badge` 同源的 `color: color-mix(in srgb, var(--accent) 68%, var(--text-strong))`（在 `vscode-dark` 暗色表面提升至 `6.5:1+` 亮天蓝，浅色主题下保持饱满深钴蓝），并为专家团市场筛选、已安装专家团筛选与详情页选中标签补齐 `color-mix(in srgb, var(--accent) 26%, var(--border))` 统一细描边。

### 57.2 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（10,988 条引用、277 个全局 Token）、`check:i18n`（3,629 个顶层 key 对齐）、`typecheck`、`build`（`main-d1vECqxq.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（8 组实屏截图、0 页面报错）**：在隔离实例 `http://127.0.0.1:14943/ui/`（确认加载最新产物 `main-d1vECqxq.js`）打开 `demo-git-repo` 并逐张人工审阅 `vscode-dark`（专家团市场、已安装专家团列表、专家团详情、多步任务技能）、`light`（专家团市场、专家团详情）及简体中文 `vscode-dark`（专家团市场、多步任务技能）共 8 组截图，全部视觉达标且隔离进程已清理。

### 57.3 下一步优化建议（Phase 52 真实流式运行态与深度子视图巡检路线）

1. **P0 —— 接入真实大语言模型（LLM）服务商的流式运行态端到端视觉精修**：驱动真实多轮 Markdown 报告、代码块高亮、多步工具调用折叠时间线、实时 `InteractionCard`（权限审批 + 多选问答）、真实 `SubagentConversationPanel` 并行子代理对话流、右侧 `Review` 真实代理变更文件 Diff 与交付物预览，完成真实运行态体验闭环。
2. **P1 —— 专家团详情子标签（`Agents & Capabilities`、`Configuration`、`Package Details`）与 `Generate Expert Squads` 向导实屏巡检**：深入检查专家团内多代理角色卡片、权限矩阵、模型覆写表单及系统生成器向导在 `light / dark / vscode-dark / zh-CN` 下的排版密度与控件对齐。
3. **P1 —— 真实托管多工作树（Worktree）创建/切换/清理流程实屏复核**：在测试 Git 仓库中通过真实交互创建托管 Worktree，复核顶栏环境浮层的多工作树列表、切换态与删除确认交互。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、系统托盘与系统通知衔接。

---

## 五十八、Phase 52 Codex OAuth + `openai/gpt-6.1-sol` 真实端到端用例实测与流式输出/差异评审精修记录

### 58.1 隔离真实 Provider 预检与端到端实测用例

1. **隔离运行环境与三步预检（零凭据落盘/入日志）**：
   - 在临时隔离根目录 `OPENCORVUS_HOME`（scratch 目录）下同步绑定 Codex OAuth（`openai`）与包含 `openai/gpt-6.1-sol`（`500k` 上下文、`128k` 输出、支持推理与工具调用）的规范 `models.json`，并在 `config/opencorvus.jsonc` 设为默认模型。
   - 启动隔离服务 `http://127.0.0.1:14944` 后，实测 `GET /provider?directory=...` 确认：`openai` 处于 `connected`、`openai/gpt-6.1-sol` 已准确投影且与实际会话请求模型完全一致。
2. **3 轮真实端到端用例（`ses_hlhm3ewtj4ORKHSh33Xq`，全部 `modelID: "gpt-6.1-sol"`、`finish: "stop"`、`error: null`）**：
   - **Case 1（代码缺陷定位 + 修复 + 测试验证 + Markdown 表格/代码报告 + 差异评审）**：在隔离 TypeScript 仓库 `phase52-case-repo` 中驱动 `gpt-6.1-sol` 自主完成 10 轮工具调用（读取 `src/pricing.ts` 与 `src/pricing.test.ts`、修复折扣钳位与四舍五入缺陷、运行 `bun test` 3/3 全部通过并输出 Markdown 表格与代码片段），实屏验证流式过程、工具折叠时间线、来源卡片与右侧 `Review` 差异视图。
   - **Case 2（Shell 工具查询与摘要）**：切换 `Ask me` 后驱动 `gpt-6.1-sol` 调用 `git diff --stat` 并返回单句汇总。
   - **Case 3（文件新建与多记录差异评审）**：驱动 `gpt-6.1-sol` 创建 `NOTES.md`（磁盘核验内容为 `Verified with GPT-6.1-Sol`），使 `Review` 与底部变更摘要卡同时呈现 `Modified`（`src/pricing.ts`）与 `Added`（`NOTES.md`）双记录差异视图。

### 58.2 实测发现的视觉缺陷与根因修复

1. **Markdown 内联链接与行内代码链接暗色对比度修复**（`surfaces/markdown.css`）：
   - 真实 `gpt-6.1-sol` 报告中的文件链接（如 `src/pricing.ts`、`src/pricing.ts:9`）在 `vscode-dark` 暗色表面使用原始 `var(--accent)`（`#007acc`）导致偏暗难读；统一升级为 `color-mix(in srgb, var(--accent) 70%, var(--text-strong))`（悬停/聚焦 `52%`），并补充 `.msg-text a code, .md-content a code { color: inherit; }` 确保链接内的等宽代码标签同步继承高亮对比色。
2. **非实心强调按钮（`outline / ghost` `tone="accent"`）暗色对比度修复**（`primitives/button.css`）：
   - 将 `.oc-button[data-tone="accent"]` 的 `--oc-button-color` 由原始 `var(--accent)` 升级为 `color-mix(in srgb, var(--accent) 68%, var(--text-strong))`（实心按钮仍由 `--text-on-accent` 独立控制），一并修复右侧 `Review` 面板 `Read current file / 阅读当前文件` 等全部线框/透明强调按钮在 `vscode-dark` 下发暗的问题。
3. **`Review` 与变更摘要卡状态胶囊对比度与描边统一**（`surfaces/changes.css`、`surfaces/messages.css`）：
   - 将 `.change-status[data-status="modified"]`、`.file-changes-view__heading-icon`、`.msg-todo-card__stat[data-status="in_progress"]` 与 `.msg-file-download` 统一升级为 `color-mix(in srgb, var(--accent) 68%, var(--text-strong))`，并为 `.change-status`（`added / deleted / modified`）与消息胶囊补充 `26%` 语义细边线，与全局 `.oc-badge` 保持完全一致的视觉质感。

### 58.3 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（11,004 条引用、277 个全局 Token）、`check:i18n`（3,630 个顶层 key 对齐）、`typecheck`、`build`（`main-BKY51Gh5.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实页面实屏视觉核验（4 组最新产物实屏截图、0 页面报错）**：重启隔离实例加载 `main-BKY51Gh5.js` 后，人工逐屏审阅 `vscode-dark`、`dark`、`light` 及简体中文 `vscode-dark` 下的真实 `gpt-6.1-sol` 多轮对话报告与双记录 `Review` 差异评审视图，链接、按钮与 `Modified / Added` 状态胶囊均已达标，隔离进程已清理。

### 58.4 下一步优化建议（Phase 53 真实多步任务 Mission / 子代理流与深度子视图路线）

1. **P0 —— 使用 `openai/gpt-6.1-sol` 执行真实多步任务（Mission）与并行子代理（Subagent）端到端实测**：通过真实 Mission 触发多步编排、并行子代理对话面板（`SubagentConversationPanel`）、看板状态流转（`Running -> Review -> Completed`）及交付物（`Deliverables`）实屏精修。
2. **P1 —— 专家团详情子标签（`Agents & Capabilities`、`Configuration`、`Package Details`）与 `Generate Expert Squads` 向导实屏巡检**：检查专家团内多代理角色卡片、权限矩阵、模型覆写表单及系统生成器向导在多主题下的排版密度与控件对齐。
3. **P1 —— 真实托管多工作树（Worktree）创建/切换/清理流程实屏复核**：在测试 Git 仓库中通过真实交互创建托管 Worktree，复核顶栏环境浮层的多工作树列表、切换态与删除确认交互。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、系统托盘与系统通知衔接。

---

## 五十九、Phase 53 `openai/gpt-6.1-sol` 真实多步任务（Mission）端到端闭环、专家团子标签与交付/右侧栏精修记录

### 59.1 隔离真实 Provider 预检、真实多步 Mission 全链路与子视图实屏巡检

1. **隔离环境与三步预检（零凭据入日志/提交，结束后立即清理临时凭据）**：
   - 在隔离目录 `phase53-runtime` 绑定 Codex OAuth（`openai`）与包含 `openai/gpt-6.1-sol` 的规范 `models.json`，并在 `config/opencorvus.jsonc` 配置默认模型；启动隔离服务 `http://127.0.0.1:14945` 后实测 `GET /provider?directory=...` 确认 `openai` 已连接、`gpt-6.1-sol` 已准确投影并与实际会话请求模型完全一致。
2. **真实多智能体 Mission 端到端闭环（`wake-a82976673370046742ae699439960b6d`）**：
   - 在隔离 Git 仓库 `phase53-mission-repo`（包含 2 个失败用例的 `src/slug.ts` 与 `src/slug.test.ts`）通过真实页面点击 `Tasks -> + Create Mission -> Work type: Code -> Create and start` 发起多步任务，由 `Dynamic` 专家团驱动全链路编排并最终收敛至 `boardLane: "completed"`：
     - 顶层 `mission`（`ses_-zUMu6MPmzz2GthvOl0W`）：20 条消息，驱动任务创建、交付物核验与总结收敛；
     - `orchestrator`（`ses_-zUMu66hUzzAlEG39f9k`）：7 条消息、22 次工具调用；
     - `dynamic-builder`（`ses_h1bFipxwzozZA8lkMtaK`）：29 条消息、27 次工具调用，完成 `src/slug.ts` 修复与 `REPORT.md`（3,259 字节）编写并落盘提交；
     - `dynamic-generalist`（`ses_hF76VHGRuEkqGG2pEG3g`）：18 条消息、16 次工具调用，完成独立代码与报告复核。
   - 以上全部 4 个活跃会话（74 条消息、73+ 次工具调用）均经接口核验 100% 运行于 `openai/gpt-6.1-sol`；隔离仓库实测 `bun test` 由初始 `0 pass / 2 fail` 修复为 `2 pass / 0 fail`，并交付可用 `REPORT.md` 与 `Agent delivery` 成果卡片。
3. **专家团详情子标签与系统生成器实屏巡检**：
   - 逐一检查 `Installed Expert Squads -> Advanced` 详情下的 `Agents & Capabilities`（14 角色折叠清单）、`Configuration` 空态、`Package Details` 元数据/README/调度能力声明，以及 `Generate Expert Squads` 详情页。

### 59.2 实测发现的 5 项视觉缺陷与根因修复

1. **专家团详情 `Configuration` 空态卡片化**（`surfaces/settings.css`）：
   - **现象与根因**：无配置项的内置专家团在 `Configuration` 页签下直接渲染无边框 `.s-empty`，文本孤立漂浮在画布中，与 `Archive`、`MCP Connections`、`Overview` 等 Studio 卡片规范不一致。
   - **修复方案**：为 `.expert-squad-configuration-page > .s-empty` 补充统一边框、圆角与 `--surface-inset` 卡片表面（`border: var(--oc-border-width) solid var(--border); border-radius: var(--oc-radius-large); background: var(--surface-inset)`）。
2. **`MissionCreateDialog` 中 `Work type` 分段控件浅色选中态发白不可辨识与样式去重**（`surfaces/mission-board.css`）：
   - **现象与根因**：`.mission-create-form__mission-type .oc-segmented` 位于 `Execution settings`（`--surface-inset`）内，旧规则强行将轨道背景设为 `var(--surface)`（浅色下纯白），导致选中后的纯白 `Code` 胶囊与纯白轨道几乎融为一体；同时文件中存在重复声明的 `.mission-create-form__project-directory`。
   - **修复方案**：轨道背景改为 `color-mix(in srgb, var(--border) 32%, var(--surface-inset))`，使未选与选中胶囊在浅色、深色与 `vscode-dark` 下均具备清晰层级；删除重复的 `.mission-create-form__project-directory` 声明。
3. **任务看板卡片内 `Child Tasks` 子任务行对齐与层次统一**（`surfaces/mission-board.css`）：
   - **现象与根因**：`.mission-board-card__task.oc-button` 透明无边框且自带 `padding: var(--ui-gap-sm)`，导致列表视图与 5 列看板视图中的子任务标题相对上方 `Child Tasks` 标签莫名右缩 8px。
   - **修复方案**：赋予 `.mission-board-card__task.oc-button` 内嵌浅底子行卡片（`--oc-button-bg: color-mix(in srgb, var(--surface-inset) 70%, transparent)`、细边线 `--divider-soft`、`--oc-radius-soft` 圆角与悬停提亮边框），在 `List` 与 `Board` 双布局下结构利落对齐。
4. **`Agent delivery` 交付行悬停/展开预览底色在右侧操作按钮前截断**（`surfaces/conversation.css`）：
   - **现象与根因**：`.conversation-artifact-summary__resource-row` 内部左侧为 `flex: 1` 的预览触发按钮，右侧为独立的复制/下载图标按钮；悬停与 `[data-selected="true"]` 仅涂在左侧按钮上，导致展开 `REPORT.md` 预览或悬停 `slug.ts` 时在 `Preview` 与复制/下载按钮之间出现突兀的垂直色块断层。
   - **修复方案**：将悬停与选中底色提升至父容器 `.conversation-artifact-summary__resource-row:hover` 与 `.conversation-artifact-summary__resource-row:has(> .conversation-artifact-summary__artifact[data-selected="true"])`，并清除其内部子按钮重复背景，使整行横跨图标、文件名、预览标签与复制/下载按钮无缝贯通。
5. **右侧停靠栏（Right Dock）激活标签图标与顶栏开关按钮暗色对比度修复**（`surfaces/workspace.css`、`surfaces/conversation.css`）：
   - **现象与根因**：`.right-dock-tab.oc-tab[data-selected] .oc-icon` 与 `.chat-header-meta .oc-button[data-chrome="chat-header-toolbar-toggle"][aria-pressed="true"]` 在暗色柔底上仍直接使用原始 `var(--accent)`，在 `vscode-dark` 下偏暗。
   - **修复方案**：统一升级为 `color-mix(in srgb, var(--accent) 68%, var(--text-strong))`，与全站暗色对比度基线保持一致。

### 59.3 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（11,019 条引用、277 个全局 Token、60 个样式表、448 个 TS/TSX 文件）、`check:i18n`（2 语言、3,632 顶层 key 对齐）、`typecheck`、`build`（`main-DCXIrhai.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过；文档与架构索引检查 `check:architecture-index` 与 `docs:check` 均通过。
- **真实页面实屏视觉核验（最新产物 `main-DCXIrhai.js`、0 页面报错）**：重启隔离服务确认命中 `main-DCXIrhai.js` 后，人工逐屏核验 `Expert Squads -> Configuration` 空态卡片（`light` / `dark` / `vscode-dark` / `zh-CN`）、`Tasks` 列表与 5 列看板 `Child Tasks` 内嵌子行（`light` / `vscode-dark` / `zh-CN`）、`MissionCreateDialog` 选中 `Work type: Code`（`light` / `dark` / `vscode-dark`）以及已完成 Mission 的 `Agent delivery` 无缝展开预览行与右侧栏 `Deliverables` 激活标签/顶栏按钮（`light` / `dark` / `vscode-dark`），全部视觉达标；隔离服务已关闭，临时 `phase53-runtime/data/auth.json` 已安全删除。

### 59.4 下一步优化建议（Phase 54 托管工作树、实时审批交互与桌面壳走查路线）

1. **P0 —— 真实托管多工作树（Worktree）创建/切换/清理流程端到端实测与视觉精修**：在隔离 Git 仓库中通过顶栏环境面板（`ProjectRuntimePanel`）真实创建、切换、查看差异并清理托管 Worktree，逐屏走查多分支列表、工作树状态徽章、冲突/脏工作区提示与删除确认弹窗在 `light / dark / vscode-dark / zh-CN` 下的排版与对比度。
2. **P1 —— 真实 `InteractionCard`（权限审批 + 问答表单）与 `SubagentConversationPanel`（运行中并行子代理抽屉）实屏精修**：使用 `Ask me` 授权模式与真实模型触发待审批命令卡片与多选提问卡，并进入运行中子代理对话流核验卡片层级、操作按钮对比度与长输出折叠体验。
3. **P1 —— 专家团生成器（`Generate Expert Squads`）与本地/市场专家团安装更新流程实屏巡检**：实际跑通专家团包详情、版本演进（`Evolution`）子标签与本地安装/卸载弹窗的多主题一致性。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生桌面壳中实测顶部窗口拖拽区、原生窗口按钮、系统托盘与系统通知衔接。

---

## 六十、Phase 54 托管多工作树、真实子代理面板、`Side Chat`、`Mailbox` 与任务验收空态精修记录

### 60.1 真实托管多工作树与深度工作区子视图实屏巡检

1. **真实托管多工作树（Managed Worktree）实操验证**：
   - 在隔离服务 `http://127.0.0.1:14946` 对真实 Git 仓库 `phase53-mission-repo` 调用 `POST /experimental/worktree` 创建 2 个受管工作树（`phase54-wt-alpha`、`phase54-wt-beta`），核验 `GET /project/current/worktrees` 投影出 1 个主工作区 + 2 个可删除受管工作树，并在顶栏环境浮层（`TaskDirBar` / `ProjectRuntimePanel`）中逐项巡检工作树列表、批量删除确认弹窗（`Delete all 2 worktrees?`）与单行删除控件。
2. **深度工作区与右侧停靠栏子视图全覆盖巡检**：
   - 在已完成的真实 `gpt-6.1-sol` 子任务 `Repair slug behavior and report` 中逐屏走查：真实子代理详情与 `All agents (2)` 列表（`dynamic-builder`、`dynamic-generalist`）、`Side chat` 空态与建议卡片、`Create a continuous goal` 弹窗、右侧停靠栏 `Explorer`（含内联 `src/slug.ts` 代码预览）、`Requirements`、`Task acceptance` 以及左侧 `Mailbox` 收件箱卡片。

### 60.2 实测发现的 4 项视觉与可用性缺陷及根因修复

1. **`Mailbox` 侧栏卡片时间戳截断与底部元数据挤扁修复**（`surfaces/mailbox.css`）：
   - **现象与根因**：窄侧栏中 `.mailbox-item__time` 使用 `flex: 0 1 auto; max-width: 40%`，导致 `1h ago` 被截断为 `1h...`；`.mailbox-item__meta` 未开启换行，导致 `Status`、来源标识与任务标题强行挤在一行，`state.task` 被压扁成不可辨识的 `st...`；同时空收件箱图标 `.mailbox-panel__empty > svg` 在暗色主题仍使用原始 `var(--accent)`。
   - **修复方案**：将 `.mailbox-item__time` 调整为 `flex: 0 0 auto; max-width: none` 保障相对时间完整可读；为 `.mailbox-item__meta` 开启 `flex-wrap: wrap` 与紧凑行距（`row-gap: var(--ui-gap-3xs)`），让状态、来源与任务名优雅折行；空态图标同步升级为 `color-mix(in srgb, var(--accent) 68%, var(--text-strong))`。
2. **右侧停靠栏 `Task acceptance` 等 `.empty-hint--card` 宽度不足与孤立圆点排版修复**（`surfaces/empty-state.css`）：
   - **现象与根因**：`.empty-hint--card` 旧规则写死 `width: min(100%, calc(320px * var(--ui-scale)))` 且使用单列 `display: grid`，导致在约 370px 宽的右侧栏中卡片右侧空出一截（与同栏全宽的 `Requirements` 卡片不齐），且 `::before` 强调色圆点独自占满第一行悬在文案上方。
   - **修复方案**：将 `.sidebar-list-cluster > .empty-hint` 与 `.empty-hint--card` 升级为 `display: flex; align-items: center; width: 100%; box-sizing: border-box`（仅保留 `.diff-preview-empty .empty-hint` 居中定宽），并将圆点色值升级为 `color-mix(in srgb, var(--accent) 68%, var(--text-strong))`，使圆点与文案水平同行且卡片铺满容器宽度。
3. **`Side Chat` 空态图标块与建议项悬停箭头暗色对比度修复**（`surfaces/side-chat.css`）：
   - **现象与根因**：`.side-chat-panel__empty-icon`、`.side-chat-panel__empty-icon .oc-icon` 与 `.side-chat-suggestions > .side-chat-suggestion.oc-button:is(:hover, :focus-visible) .oc-icon` 直接使用原始 `var(--accent)`，在 `vscode-dark` 暗色表面发暗。
   - **修复方案**：统一升级为 `color-mix(in srgb, var(--accent) 68%, var(--text-strong))`。
4. **托管工作树单行删除图标静息态可见性修复**（`surfaces/conversation.css`）：
   - **现象与根因**：`.project-worktree-row .oc-button[data-ui="project-worktree-remove"]:not(:hover):not(:focus-visible)` 设 `opacity: var(--ui-opacity-hidden)`（全透明），但网格列仍为该按钮保留 28px 宽度，导致工作树名称右侧留白却看不到操作入口。
   - **修复方案**：将可用状态下的静息不透明度改为与右侧栏标签关闭按钮一致的 `var(--ui-opacity-dim)`（悬停/聚焦升至 `var(--ui-opacity-full)` 与危险色 `--bad`），与标题行 `Delete all` 垃圾桶图标垂直对齐，消除空白断层。

### 60.3 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（11,024 条引用、277 个全局 Token、60 个样式表、448 个 TS/TSX 文件）、`check:i18n`（2 语言、3,632 顶层 key 对齐）、`typecheck`、`build`（`main-DJoOdtFW.js` + `check:renderer-surface`）、31 项聚焦非 UI 契约测试以及 `check:architecture-index` / `docs:check` 全部通过。
- **真实页面实屏视觉核验（最新产物 `main-DJoOdtFW.js`、中英文均 0 页面错误）**：重启隔离服务确认命中 `main-DJoOdtFW.js` 后，人工逐张审阅 `light`、`dark`、`vscode-dark` 与 `zh-CN` 下的托管工作树静息删除按钮、`Side Chat` 亮蓝图标块、全宽同行圆点的 `Task acceptance / 任务验收` 空态卡片与无截断/整齐折行的 `Mailbox / 收件箱` 卡片，全部视觉达标，隔离进程已关闭。

### 60.4 下一步优化建议（Phase 55 实时审批交互、专家团包演进与桌面壳走查路线）

1. **P0 —— 真实 `InteractionCard`（权限审批 + 多选问答表单）流式触发实屏精修**：使用 `Ask me` 授权模式接入真实模型触发待审批命令卡、风险标签与多选提问交互，复核卡片层级、按钮对比度与中文文案排版。
2. **P1 —— 专家团生成器（`Generate Expert Squads`）与本地/市场包安装演进（`Evolution`）流程实屏巡检**：实操安装测试专家团包并检查 `Evolution` 版本演进子标签、配置字段编辑器（含布尔开关、密钥字段）及卸载确认交互。
3. **P1 —— 全局命令面板（`Command Palette`）与快速搜索（`Cmd/Ctrl+K`）全键盘导航与视觉精修**：检查多项目/多任务/多命令分组结果列表、快捷键徽章与空匹配提示在 3 大主题与 `zh-CN` 下的表现。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生桌面壳中验证窗口拖拽区、原生控制按钮与系统托盘/通知衔接。

---

## 六十一、Phase 55 真实 `Ask me` 权限审批模态框、全局命令面板、输入框弹层与首页快捷卡对比度精修记录

### 61.1 真实权限审批流与高频交互弹层实屏巡检

1. **隔离真实 Provider 预检与 `Ask me` 实时审批触发（零凭据落盘/入日志）**：
   - 在隔离实例 `http://127.0.0.1:14947` 完成 Codex OAuth（`openai`）与 `openai/gpt-6.1-sol` 三步预检（`openaiConnected: true`、`solProjected: true`、`defaultOpenai: "gpt-6.1-sol"`），在隔离仓库会话切换至 `Ask me / 先询问` 授权模式，触发真实 `bash` 权限审批请求，实屏走查 `Permission request · bash` 模态框与内联 `InteractionCard` 在 `light`、`dark`、`vscode-dark` 与 `zh-CN` 下的渲染效果。
2. **高频弹层与首页入口全覆盖巡检**：
   - 同步巡检全局命令面板（`Ctrl+K`）、模型选择器（`Model Selector`）、授权模式菜单（`Permission Control`）、附件与运行态菜单（`+`）、单轮用量浮层（`Model usage for this turn`）以及欢迎首页快捷建议卡（`Build a webpage`、`Create an expert squad`、`Fix a bug`）。

### 61.2 实测发现的 5 组暗色对比度缺陷与统一根因修复（共 14 条规则）

1. **权限审批模态框与内联 `InteractionCard` 图标/标题对比度修复**（`surfaces/card.css`）：
   - 将 `.interaction-card__title`、`.interaction-card__icon` 与 `.interaction-dialog-form .interaction-card__icon` 由原始 `color: var(--card-stage)` 统一升级为 `color: color-mix(in srgb, var(--card-stage) 68%, var(--text-strong))`，彻底修复 `Permission request · bash` 锁图标在 `vscode-dark` 暗色蓝底上偏暗的问题。
2. **全局命令面板（`Ctrl+K`）高亮行图标对比度修复**（`surfaces/cmdk.css`）：
   - 将 `.cmdk-item[data-highlighted] .cmdk-item-icon, .cmdk-item[data-selected] .cmdk-item-icon` 升级为 `color-mix(in srgb, var(--accent) 68%, var(--text-strong))`。
3. **输入框弹层全系 7 处强调色图标/徽章对比度统一**（`surfaces/composer.css`）：
   - 统一升级 `.model-selector-provider-mark`（`D` / `H` 等服务商字母标识）、`.model-selector-option-check`、`.composer-runtime-menu-item[data-checked] .composer-runtime-menu-icon`（`Ask me / Full access` 选中锁图标）、`.chat-mention-pill`、`.composer-mention-option[data-selected/highlighted] .composer-mention-option-icon`、`.composer-reference-trigger-count` 与 `.composer-reference-option-icon:is([data-reference-kind="squad"], [data-reference-kind="action"])`。
4. **原生/命令菜单勾选图标对比度统一**（`primitives/command-menu.css`）：
   - 将 `.native-menu-item__check` 升级为 `color-mix(in srgb, var(--accent) 68%, var(--text-strong))`。
5. **欢迎首页快捷建议卡与引导图标块对比度均衡**（`surfaces/conversation.css`）：
   - 将 `.chat-home-suggestion-icon[data-tone="info" | "accent" | "good"]` 与 `.chat-home-onboarding__icon` 统一升级为 `68%` 语义色与 `--text-strong` 混色，使 `Build a webpage`、`Create an expert squad` 与 `Fix a bug` 三张卡片的图标在 `vscode-dark` 与 `dark` 下视觉亮度完全均衡。

### 61.3 边测边修与验证结果

- **静态门禁与构建**：一次全量通过——`check:css-tokens`（11,041 条引用、277 个全局 Token、60 个样式表、448 个 TS/TSX 文件）、`check:i18n`（2 语言、3,632 顶层 key 对齐）、`typecheck`、`build`（`main-BCnDBFZr.js` + `check:renderer-surface`）、31 项聚焦非 UI 契约测试以及 `check:architecture-index` / `docs:check` 全部通过。
- **真实页面实屏视觉核验（最新产物 `main-BCnDBFZr.js`，`en-US` / `zh-CN` / 实时权限审批均 0 页面错误）**：重启隔离服务确认命中 `main-BCnDBFZr.js` 后，人工逐张审阅 `light`、`dark`、`vscode-dark` 与 `zh-CN` 下的全局命令面板、模型选择器服务商徽标、授权模式选中锁图标、首页快捷建议卡及真实触发的 `Permission request · bash / 权限请求 · bash` 模态框，全部视觉达标；隔离服务已关闭，临时 `phase53-runtime/data/auth.json` 已安全删除。

### 61.4 下一步优化建议（Phase 56 定时任务/检查器/专家团包安装演进与桌面壳走查路线）

1. **P0 —— 剩余高可见表面暗色对比度系统性收口（`automations.css`、`inspector.css`、`continuous-goal.css`、`select-control.css`）**：基于本轮全仓扫描发现的剩余原始 `color: var(--accent)` 规则，逐屏实测定时任务（`Scheduled tasks`）、持续目标运行态（`Continuous goal`）、右侧检查器与下拉选择器在 `vscode-dark` 下的细节一致性并统一收口。
2. **P1 —— 专家团本地/市场包安装、配置字段编辑与版本演进（`Evolution`）流程实屏巡检**：实际安装测试专家团包并检查 `Configuration` 表单（文本、开关、密钥字段）与 `Evolution` 版本修订记录在多主题及 `zh-CN` 下的排版。
3. **P1 —— 真实多选问答 `InteractionCard`（`question` 工具）与单/多选+自定义输入交互实屏复核**：驱动真实问答卡片检查选项聚焦框、进度指示器、自定义回答输入框与提交按钮反馈。
4. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生桌面壳中验证窗口拖拽区、原生控制按钮与系统托盘/通知衔接。

---

## 六十二、Phase 56 消息来源引用（`SourceParts`）与执行概览排版回归根治记录

### 62.1 用户实机截图反馈与根因分析

针对用户反馈的对话流来源引用视觉退化（单步 `Read file` 右侧悬空错位、`7 actions` 下方裸序号 + `Source excerpt` + 超大圆形复制框 + `Show N more sources` 阶梯式参差不齐），逐行追溯 `CardParts.tsx`、`SourceParts.tsx`、`surfaces/messages.css`、`primitives/button.css` 与历史提交，确认 4 项叠加根因：

1. **回归引入的超大圆形线框复制按钮（`af639353c` → `SourceParts.tsx:550`）**：`msg-source-copy` 由 `variant="ghost"` 被批量改为 `variant="outline"`，叠合 `.oc-button[data-size="icon"]` 的 `width: var(--oc-density-icon-button)`（28px）与 `border-radius: var(--oc-radius-pill)`，在行内轻量化文本流中渲染为突兀的实心描边椭圆圆盘。
2. **多处垂直基线错位（`messages.css:1384, 1517, 3429`）**：`.msg-execution-overview` 与 `.msg-source-entry__row` 使用 `align-items: flex-start`，而 `.msg-source-chip` 使用 `align-items: baseline` 且缺少垂直居中，导致文件名与图标整体上移约 5–6px，与 `Read file` 行、`Source excerpt` 按钮、复制图标及 `Show N more sources >` 胶囊形成三阶错位。
3. **无容器归属与视觉层级倒挂（`messages.css:1381–1536`）**：次级来源文件名采用 `--ui-font-body`（13px）+ 静态下划线，反而比上方主执行行（`--ui-font-secondary` 12px）更显眼；且 `.msg-source-entry__row` 缺乏统一轻胶囊归属，导致 `1 📄 文件名`、`Source excerpt`、复制按钮与 `Show N more sources >` 呈 4 种不同形态零散拼贴。
4. **单操作紧凑行 `flex: 0 1 40%` 悬空断层（`messages.css:3434–3451`）**：单步工具调用行中 `.msg-work-details` 使用 `flex: 1 1 0` 而 `.msg-sources` 使用 `flex: 0 1 40%`，在宽视口下把来源条悬空推至中右区间并留下大片空白；窄视口下则过早挤压工具路径或来源标签。

### 62.2 收敛方案与实现落地

在不改变任何 DOM（Document Object Model，文档对象模型）契约、`data-*` 标识、`aria-label`、键盘导航、文件打开或已保存摘录弹窗的前提下，完成最小化根治重构：

1. **恢复轻量化复制图标按钮**（`packages/overlay/src/components/SourceParts.tsx`）：将 `.msg-source-copy` 恢复为 `variant="ghost"`，消除突兀的线框圆盘回归。
2. **统一来源条目轻胶囊与像素级居中对齐**（`packages/overlay/src/styles/surfaces/messages.css`）：
   - 将 `.msg-source-entry__row` 封装为紧凑轻胶囊（`inline-flex; align-items: center; min-height: var(--oc-density-chip-height); border: var(--oc-border-width) solid var(--divider-soft); border-radius: var(--oc-radius-soft); background: color-mix(in srgb, var(--surface-inset) 70%, transparent)`），使文件名、`Source excerpt` 与复制图标归属明确。
   - `.msg-source-chip` 改用 `align-items: center` 与 `--ui-font-secondary`（12px，与工具行视觉层级一致），默认去除静态下划线并在 `:hover` / `:focus-visible` 时显现下划线；行号徽标（`.msg-source-chip__range` / `.msg-source-chip__whitespace`）在胶囊内采用 `--surface` + `--divider-soft` 细框保持清晰分层。
   - `.msg-source-excerpt-open` 与 `.msg-source-copy` 统一缩放至 `calc(var(--oc-density-chip-height) - var(--ui-gap-xs))`（22px 高度、22×22px 方圆复制钮与 `--oc-radius-xs` 圆角），并通过 `::before` 细竖线分隔主文件链接与摘录操作，实现单行内部所有元素同高居中（`y + 2px, h: 22px`）。
   - `.msg-sources` 统一为横向换行流，`.msg-sources__remaining[open]` 占满整行（`flex-basis: 100%`），`.msg-sources__remaining > .msg-sources__heading` 对齐相同高度、边线与浅底语言。
3. **单步与多步执行概览自适应收敛**（`packages/overlay/src/styles/surfaces/messages.css`）：
   - `.msg-execution-overview` 调整为 `align-items: center; justify-content: space-between`，`.msg-work-details` 设为 `flex: 1 1 calc(240px * var(--ui-scale))`，`.msg-sources` 设为 `flex: 0 1 auto`——遵守 `specs/current/architecture/07-panel.md` 单操作紧凑行与多操作独立成行契约，同时在宽/窄视口均保持齐平、自然换行且无悬空断层。

### 62.3 验证结果

- **静态门禁、构建与聚焦单测**：一次全量通过——`check:css-tokens`（11,074 条引用、277 个全局 Token、60 份应用样式表、448 个 TS/TSX 文件）、`check:i18n`（2 语言、3,632 个顶层 key 对齐）、`typecheck`、`build`（`main-DegghY9I.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约测试全部通过。
- **真实多文件读取场景实屏视觉核验（最新产物 `main-DegghY9I.js`，0 页面错误）**：重启隔离服务 `http://127.0.0.1:14948/ui/` 验证命中 `main-DegghY9I.js`，在真实多步任务（`dynamic-builder` 8 来源含行号范围 + 单来源 `REPORT.md`、`dynamic-generalist` 单/多来源及主会话 `REPORT.md`）上人工逐张审阅 `dark`、`vscode-dark`、`light` 与 `zh-CN` 全部 4 组组合下的折叠态、展开态与 `Saved source excerpt` 弹窗，几何实测胶囊内 `chip` / `Source excerpt` / `copy` 垂直偏差 0px，视觉层级清晰、克制；隔离服务已关闭。

### 62.4 下一步优化建议

1. **P0 —— 剩余高可见表面暗色对比度系统性收口（`sidebar.css`、`work-ledger.css`、`automations.css`、`select-control.css`、`inspector.css`）**：继续完成剩余 41 处原始 `color: var(--accent)` 的暗色/VS Code Dark 对比度统一校准（优先修复已观测到的侧栏选中图标与定时任务建议卡图标偏暗项）。
2. **P1 —— 专家团包安装、配置表单与演进历史实屏走查**：在多主题与中文环境下验收真实专家团包配置与版本记录。
3. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生壳中核验原生窗口控制与通知衔接。

---

## 六十四、Phase 58 极简克制流全页视觉系统级重塑方案与实施记录

### 64.1 Recall（用户原始诉求、授权方向与硬约束）

- **用户原始反馈**：用户对真实端到端截图（`media_1796690674750_39224a41.jpg`）明确批评「改了这么久为什么还是这么丑」，核心痛点为整体仍停留在蓝灰套框的工程师工具观感，缺少现代产品审美。
- **用户已确认的两项架构级视觉选择**：
  1. **整体视觉气质**：极简克制流（对标 Claude Desktop / Codex Desktop：纯中性炭黑/暖白、无边框轻柔底色气泡、隐藏冗余标签、极简横线表格）。
  2. **来源引用（`SourceParts`）收敛策略**：极简收敛——单步读取不再在右侧重复文件名，来源精简为紧凑行内图标（悬停显示完整信息，点击可打开文件/摘录/复制），去掉满屏重复的 `Source excerpt` / `来源摘录` 文字，并将多来源路径收紧为单行齐平轻胶囊。
- **硬约束与保留契约**：
  - 严格保留全部 DOM 标识（`data-ui="message-sources"`、`data-source-identity`、`data-source-message-id`）、无障碍名称（`aria-label` / `title`）、键盘导航、`Saved source excerpt` 弹窗、文件打开与多语言契约；
  - 遵守 `specs/current/architecture/07-panel.md` 单/多操作来源时序契约与 `check:css-tokens` 调色板对称性约束；
  - 严禁编写或运行 UI 自动化测试，必须通过新编译产物实屏人工审阅 `dark`、`light`、`vscode-dark` 与 `zh-CN` 截图并对比原截图验证视觉跃升。

### 64.2 六大系统级改版要点

1. **中性炭黑暗色色板与去套框画布**（`cascade/dark.css`、`surfaces/workspace.css`）：去除 `dark` 主题蓝紫偏色，切换为纯净炭黑层级（`--bg: #111113`、`--chat-canvas: #171719`、`--surface: #1f1f22`、`--surface-strong: #232327`、`--surface-inset: #1b1b1e`、中性纯白透明细边线与中性锌灰文字梯队），弱化 `.workspace-main` 外层描边与阴影。
2. **无边框轻柔底色用户气泡并隐藏冗余 `User` 标题**（`ChatBubble.tsx`、`surfaces/chat-bubble.css`）：普通用户消息隐藏 `👤 User` 头部行（保留参与者、异常与待处理计数场景），改用无边框无阴影的中性柔底胶囊（`var(--subtle-3)`），并降低气泡下方时间戳操作条静息视觉噪音。
3. **工具行与来源引用极简收敛**（`CardParts.tsx`、`SourceParts.tsx`、`surfaces/messages.css`）：
   - `.msg-source-excerpt-open` 改为纯图标轻按钮（保留完整本地化 `title` / `aria-label` 与摘录弹窗），彻底消除满屏 `Source excerpt / 来源摘录` 文字重复；
   - 单操作 `Read file` 若唯一 `source-file` 与当前工具文件一致，不再在右侧远端重复打印文件名，改为紧贴工具行尾的静息轻图标簇（打开文件 / 查看摘录 / 复制路径），消除 250px 空洞与双倍文件名；
   - 多来源文件胶囊改为单行排布（文件名 + 柔和同行目录前缀），使来源胶囊与 `Show N more sources >` 严格保持同高单行（`24px`）。
4. **杂志级正文排版、柔和行内代码与无竖线现代表格**（`surfaces/markdown.css`）：弱化行内代码为无框柔和底色（`--subtle-2`），将 Markdown 表格重构为无竖线、无斑马纹、仅保留清晰水平分割线与舒展留白的现代排布。
5. **左侧栏去噪与消除双蓝高亮冲突**（`surfaces/sidebar.css`、`surfaces/work-ledger.css`）：移除 `New chat` 硬边框阴影盒；将侧栏选中态收口为克制中性高亮（`var(--subtle-4)`），并取消 `RECENTS` 对已在 `PROJECTS` 选中的同项重复叠加高亮底色。
6. **顶栏隐藏冗余 `Idle / 空闲` 徽标与轻盈悬浮输入框**（`TaskStatusHeader.tsx`、`surfaces/composer.css`）：空闲普通对话不再在顶栏渲染无意义的 `Idle / 空闲` 胶囊（运行中、已完成任务与耗时仍正常展示）；收紧 `.chat-composer-stack` 静息高度与内边距，采用轻盈悬浮质感。

### 64.3 边测边修与验证结果

- **静态门禁、编译与契约单测**：一次全量通过——`check:css-tokens`（11,038 条引用、278 个全局 Token 无环、60 份样式表、449 个 TS/TSX 文件）、`check:i18n`（2 语言、3,649 个顶层 key 对齐）、`typecheck`、`build`（`main-DEH0CCWs.js` + `check:renderer-surface`）及 31 项聚焦非 UI 契约单测全部通过。
- **同会话 1:1 实屏前后对比与边测边修（`ses_hCsmcs8Au0O24xVkvxYw`，0 页面错误）**：
  - 首轮实屏审阅立即发现并修复 3 项细节：单步紧凑行负左边距导致 `29 lines` / `5 lines` 末尾轻微截断、`Show 5 more sources`（26px）与单行来源胶囊（24px）存在 2px 高度差、以及 `.oc-navigation-row` 残留的 `Chats` 激活蓝底；
  - 复编 `main-DEH0CCWs.js` 重启隔离服务 `14951` 后，复核 `dark (en-US)`、`dark (zh-CN)`、`light (en-US)` 与 `vscode-dark (en-US)` 4 组截图：单步 `Read file invoice_totals.mjs · 29 lines` 与 `核对口径.md · 5 lines` 完整展示不截断且右侧紧贴 68px 静息三图标簇，多来源行胶囊与 `Show 5 more sources` 严格 `y: 456, h: 24px` 齐平，用户气泡、横线表格、无双高亮侧栏与无 `Idle` 顶栏全面达到极简克制流标准；隔离服务已关闭。

---

## 六十三、Phase 57 单一前景强调色 Token `--accent-fg` 全仓收口、`ToolPayload` 工具栏对齐与端到端实屏验收记录

### 63.1 根因分析与单一事实源收敛

1. **前景强调色重复散落与 47 处暗色对比度遗漏**：
   - 各主题 `--accent` 按实心按钮底色标定（如 `vscode-dark` 的 `#007acc` 搭配白字达 `4.51:1`），直接用于深色表面上的前景文字/图标时对比度仅约 `3.4:1`（低于 WCAG AA `4.5:1`）。前期已在 35 处重复手写 `color-mix(in srgb, var(--accent) 68%, var(--text-strong))`，而全仓仍残留 47 处原始 `color: var(--accent)` 前景规则（覆盖左侧栏激活图标、工作账本选中行图标、定时任务建议卡图标、下拉选中勾标、持续目标、右侧检查器、内联文件链接与日志级别等）。
   - 在 [design-language.css](file:///d:/myhexin-local/opencorvus/packages/overlay/src/styles/tokens/design-language.css) 新增唯一规范前景强调色 Token `--accent-fg: color-mix(in srgb, var(--accent) 68%, var(--text-strong))`，将 35 处重复混色与 47 处原始前景声明共 **82 条规则**跨 23 份样式表一次性收口到 `var(--accent-fg)`，实现全仓前景强调色零重复、全 7 主题一致达标（实测 `vscode-dark` 提升至 `rgb(76, 159, 215)` / ~`6.7:1`，`dark` 为 `rgb(142, 167, 254)`，`light` 保持深钴蓝 `rgb(35, 56, 153)`）。
2. **`ToolPayload` 载荷工具栏图标按钮形体对齐**（`surfaces/messages.css`）：
   - 全仓排查 `variant="outline" size="icon"` 行内组合时，发现 `.msg-tool-payload__toolbar` 内复制图标按钮因继承 `size="icon"` 的 `28×28px` 与 `999px` 圆形，与相邻 `26px` 高、`8px` 圆角的 `Raw / Expand`（`原始内容 / 展开全文`）按钮错位；补充 `.msg-tool-payload__toolbar > .oc-button[data-size="icon"]` 统一为 `26×26px` 与 `--oc-radius-soft`（`8px`）方圆轮廓。

### 63.2 编译、单测与真实端到端（E2E）验收结果

- **静态门禁、编译与单测**：一次全量通过——`check:css-tokens`（11,046 条引用、278 个全局 Token 无环、60 份应用样式表零违规）、`check:i18n`（2 语言、3,632 个顶层 key 对齐）、`packages/overlay` 生产编译（`main-CR7-2ayU.js` + `check:renderer-surface`）、31 项聚焦非 UI 契约单测、全仓 8 包 `turbo run typecheck`、`check:architecture-index` 与 `docs:check` 全部通过。
- **真实端到端交互与实屏视觉核验（最新产物 `main-CR7-2ayU.js`，0 页面错误）**：
  - 在隔离服务 `http://127.0.0.1:14949/ui/` 确认命中 `main-CR7-2ayU.js`，覆盖 `vscode-dark (en-US)`、`dark (en-US)`、`light (en-US)` 与 `vscode-dark (zh-CN)` 4 组完整场景：
    1. **多步任务 → 子代理会话 → 多来源展开 → `Source excerpt` 弹窗 → `Read current file / 阅读当前文件` 联动打开实时文件工作台**：中英文均成功加载 `src/slug.ts` 快照并在右侧 `File / 文件` 面板打开真实源码。
    2. **展开工具载荷 `ToolPayload` 工具栏几何实测**：英文（`Raw` / `Expand` / `Copy`）与中文（`原始内容` / `展开全文` / `复制`）三按钮均严格对齐 `h: 26px`、`border-radius: 8px`。
    3. **`Continuous goal` 弹窗与 `Scheduled tasks / 定时任务` 建议卡交互**：点击建议卡成功进入预填 4 项输入框的定时任务表单；侧栏激活图标、工作账本选中图标与定时任务 3 张建议卡图标在 `vscode-dark` 与 `dark` 下均明亮清晰；隔离服务已关闭。

### 63.3 下一步优化建议

1. **P1 —— 专家团市场安装、配置表单与演进历史（`Evolution`）端到端实屏走查**：在真实测试专家团包安装态下验证配置表单与修订历史的多主题和中文排版。
2. **P1 —— 多文件 Git 变更差异（`Review`）与行内暂存/撤销交互端到端走查**：在多文件修改仓库中验证差异视图、搜索与文件树交互。
3. **P2 —— 桌面端（Tauri）原生窗口边框、标题栏与缩放倍率实机走查**：在 Windows / macOS 原生壳中核验原生窗口控制与系统通知衔接。




















