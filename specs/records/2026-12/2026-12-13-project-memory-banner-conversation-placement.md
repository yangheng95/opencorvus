# 项目记忆维护模型归属调查与提示横幅会话区定位修复方案

> 日期：2026-12-13
> 范围：`packages/overlay`（`App.tsx`、`ProjectMemoryBanner.tsx`、`styles/surfaces/conn-banner.css`、`styles/surfaces/conversation.css`）及 `packages/opencorvus` 记忆模型解析只读架构核查

## Recall

### 1. 用户原始要求
- 2026-12-13：`为什么记忆没有默认的维护模型？而且弹窗位置不在会话区域`（附暗色界面截图：`Project MEMORY.MD needs attention` 横幅浮在输入框左上方，向左越出对话输入框并遮挡输入框本体，且左侧同时出现黄色圆点与黄色竖条；输入框右下角模型选择器显示 `Choose model`）。

### 2. 问题深度分析与已读资料
- **为什么 Project `MEMORY.MD` 没有独立的默认维护模型（架构约束，非缺失字段 bug）**：
  - `specs/current/architecture/06-provider.md`（L449）与 `specs/current/architecture/project-memory.md`（L499）明确规定：Project `MEMORY.MD` Organizer 是固定身份中的显式例外，配置 schema 不提供 `agent.memory.model`（`packages/opencorvus/src/config/config.ts:1012` 定义 `MemoryAgentOverride = NativeAgentOverride.omit({ model: true })`）。
  - `packages/opencorvus/src/memory/project-memory-organizer.ts`（L207–L212）只读取待整理 FIFO 队首证据所属 Task/Session 的 `EffectiveConfig.effective(owner.scope)`，并通过 `configuredDefaultModelRef(config)`（`packages/opencorvus/src/agent/model.ts:145–152`）仅取有效顶层 `model`（即该根 Session 的 `metadata.configOverlay.model`，或项目/全局 `opencorvus.jsonc` 顶层 `model`）。
  - 系统刻意禁止任何隐式回退（`Provider.defaultModel()`、Provider 注册表顺序、最近使用模型、环境变量或请求级模型覆盖；见 `packages/opencorvus/src/agent/model.ts:9–23`），避免自动调度、手动整理、重试和重启恢复使用不同模型或破坏 Prompt Cache 与成本边界。
  - **用户截图触发条件**：截图中输入框右下角显示 `Choose model`（`ComposerModelSelector.tsx:347` 仅在会话有效顶层 `config.model` 为空时展示），说明该会话与 `opencorvus.jsonc` 均未配置有效顶层 `model`（例如历史/CLI 会话或仅配了单 Agent `agent.<role>.model` 未配顶层 `model`）；此外 Overlay 设置面板目前没有直接写入项目/全局顶层 `opencorvus.jsonc` `model` 的入口，只在会话输入框写入 `session.metadata.configOverlay.model`。在对应会话选择模型或配置顶层 `model` 后，`Session.Event.ConfigChanged` / `Config.Event.ProjectChanged` 会自动失效旧不可用状态并重新触发整理。
  - **架构合规决定**：严格遵守 `AGENTS.md` 与 `project-memory.md` 契约，不为 `ProjectMemoryOrganizer` 偷偷增加隐式模型 fallback 或破坏性的 `agent.memory.model` 平行配置。
- **为什么提示弹窗位置不在会话区域，且遮挡输入框、出现双重黄色标记**：
  - `packages/overlay/src/components/App.tsx:1014` 将 `<ProjectMemoryBanner />` 挂载在 `<main>` 之外的根视口层，配合 `packages/overlay/src/styles/surfaces/conn-banner.css:61–77` 的 `position: fixed; bottom: 76px; left: 50%; transform: translateX(-50%); width: min(760px, 100vw - 40px)`。
  - 该固定定位以整个窗口 `100vw` 为参考居中，完全无视左侧工作区边栏宽度（`~256px`）与右侧工具抽屉宽度，导致横幅相对会话列明显向左偏移并直接压盖 `#solidChatComposer` 输入框左上角。
  - 同时 `ProjectMemoryBanner.tsx:91–96` 在外层渲染了 9px 黄色圆点 `.memory-banner__dot`，内层又嵌套 `<Feedback tone="warning" class="memory-banner__notice">`（`primitives/feedback.css:19–31` 仍绘制 3px 黄色左竖条与额外左内边距），导致出现圆点 + 竖条双重黄色指示与双层容器嵌套。

### 3. 全仓搜索与影响面核查
- 全仓检索 `ProjectMemoryBanner`、`memory-banner`、`solidChatComposer`、`--conversation-composer-block-size`：
  - 唯一渲染入口为 `App.tsx:1014`；样式唯一归属为 `conn-banner.css:61–110`。
  - `Conversation.tsx:892–908` 已对 `#solidChatComposer` 挂载 `ResizeObserver`，实时同步 `--conversation-composer-block-size` 驱动 `.chat-scroll` 底部留白，并将 `.conversation-scroll-bottom` 锚定在 `#solidChatComposer` 顶部之上。
  - `conversation.css:102` 为 `#solidChatComposer > .chat-composer-stack` 硬编码了 `grid-row: 1`，需改为自动行排布（或显式支持 `.memory-banner-host` 在其上方占独立行）以免重叠。
  - `specs/current/architecture/project-memory.md:555` 要求启动/切换项目后渲染可操作横幅，保留目录/目录代次/连接权威/通知代次校验、本地化状态摘要、原始诊断 `Details` 折叠与“立即整理 / 暂时忽略”操作不变；主视图切换到任务看板（`mission-board`）时，也应在看板主工作区顶部内联展示，且同一时刻 DOM 最多挂载一个 `<ProjectMemoryBanner />`。
- 触及路径未发现 UI 自动化测试。

---

## 实施方案

1. **将 `<ProjectMemoryBanner />` 归属到当前主工作区（优先会话区）**（`packages/overlay/src/components/App.tsx`）：
   - 移除根视口 `<main>` 外的 `<ProjectMemoryBanner />`。
   - 当 `primarySurface() === "conversation"` 时，挂载在 `#solidChatComposer` 内、`.chat-composer-stack` 正上方：
     - 与输入框和消息列严格同宽（`min(100%, var(--conversation-message-content-width))`）且严格随会话区居中，自动适配左侧边栏展开/折叠、右侧抽屉展开/缩放、Agent Rail 开关、空会话首页居中态与已归档只读会话。
     - 通过 `Conversation.tsx` 既有 `ResizeObserver` 自动计入 `--conversation-composer-block-size`，绝不遮挡输入框、对话消息或回到底部按钮。
   - 当 `primarySurface() === "mission-board"` 时，内联挂载在 `.mission-board-activity` 顶部，保证切换看板时不丢失项目级注意提示，同时受 `<Show>` 互斥约束确保全局最多一个实例。
2. **收口单层扁平圆角单色提示卡片**（`packages/overlay/src/components/ProjectMemoryBanner.tsx`、`packages/overlay/src/styles/surfaces/conn-banner.css`、`packages/overlay/src/styles/surfaces/conversation.css`）：
   - 将 `<ProjectMemoryBanner />` 重构为 `.memory-banner-host` 内单个标准 `<Feedback tone="warning" class="memory-banner" ...>`（自带单条 3px `--warn` 左竖条、标题、本地化摘要、原始诊断 `Details` 折叠与“立即整理 / 暂时忽略”按钮），操作失败时在下方并列 `<Feedback tone="error" class="memory-banner__error">`。
   - 移除冗余 `.memory-banner__dot`、外层嵌套壳与死样式 `.memory-banner__content` / `.memory-banner__notice`，去除 `position: fixed` 与悬浮重阴影 `--shadow-lg`，采用与输入框行内诊断一致的扁平圆角单色风格（`--surface-inset` + `1px solid var(--border)` + `--oc-radius-medium`）。

---

## 验收指标

1. 静态门禁与构建：`check:architecture-index`、`packages/overlay check:i18n`、`packages/overlay check:css-tokens`、`packages/overlay typecheck`、`packages/overlay build`。
2. 隔离真实页面（Node.js Playwright 有界面 GUI 模式，端口 `14897`）构造真实 `Project MEMORY.MD` `unavailable` 通知（无顶层模型配置的项目触发真实待整理记录），实拍 Light & Dark 双主题 2x 截图（含会话常规态、展开 `Details` 态、左侧栏展开/收敛对照），人工视觉复核确认：
   - 提示条完全位于会话区域内，左右边界与输入框精准对齐，不压盖输入框、不压盖消息列表；
   - 仅保留单条克制黄色左竖条，无双黄点/双层边框/悬浮重阴影；
   - `Organize now` / `Dismiss` / `Details >` 真实交互正常。
