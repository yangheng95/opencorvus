# 恢复顶部菜单栏并清理 6 项过度改版改动

## Recall

- **用户原始要求**：用户在看到顶部菜单栏被缩略为 `...` 后指出“恢复，审美不对”，并要求排查近期 overlay 改版中的全部画蛇添足改动，“先恢复，再重新看看那些美感不足的地方”。
- **硬约束**：
  - 单一实现、不保留折叠切换开关或兼容壳；同步清理对应 CSS 与 i18n 键。
  - 禁止新增、修改或运行任何 UI（User Interface，用户界面）自动化测试；必须启动真实隔离服务与可见 GUI（Graphical User Interface，图形用户界面）浏览器，通过真实交互与人工逐张审阅截图完成验收。
  - 仅修改和提交本任务文件，完整保留工作区其他无关改动；提交后自动拉取、普通合并、核查待推送集合并推送。
- **已读资料与全仓搜索结果**：
  - 审计 `3d67dd916` → `dce73f77b` 共 57 个 overlay 改造提交，定位并核实 6 项明显画蛇添足/破坏直觉与美感的改动。

## 恢复范围（6 项）

1. **顶部菜单栏常驻展开**（`packages/overlay/src/components/titlebar/TitlebarMenubar.tsx`、`packages/overlay/src/styles/surfaces/titlebar.css`、`en-US.json`、`zh-CN.json`）：移除 `titlebar-menubar-shell`、`titlebar-menubar-reveal`（`...` 按钮）、`menubarRevealed` 与 `titlebar.menu.toggle`，直接常驻显示 `File / Edit / View / Help`（`文件 / 编辑 / 视图 / 帮助`）。
2. **首页起步建议恢复单行紧凑胶囊**（`packages/overlay/src/components/Conversation.tsx`、`packages/overlay/src/styles/surfaces/conversation.css`）：移除笨重的双行截断提示词大卡片与比例失调的竖排 `More` 方块，恢复轻量单行建议胶囊。
3. **消除首页与侧栏的重复 Logo**（`packages/overlay/src/components/Conversation.tsx`、`packages/overlay/src/components/SidebarVersionLabel.tsx`、`packages/overlay/src/styles/surfaces/conversation.css`、`packages/overlay/src/styles/surfaces/sidebar.css`）：移除首页居中的框式重复徽标（`.chat-home-prompt__mark`），并将侧栏底部触发器简化为简洁版本号（`v0.1.63`），避免与侧栏顶部 `[Logo] OpenCorvus` 上下重复。
4. **移除服务商页顶部重复 6 宫格卡片区**（`packages/overlay/src/components/settings/ProvidersPanel.tsx`、`packages/overlay/src/styles/surfaces/settings.css`、`en-US.json`、`zh-CN.json`）：移除硬编码的 `provider-quick-section` / `provider-quick-grid` 及 4 个对应 i18n 键，避免同一页面重复展示服务商。
5. **恢复来源芯片与“摘录”按钮的可见文字标签**（`packages/overlay/src/components/SourceParts.tsx`、`packages/overlay/src/components/CardParts.tsx`、`packages/overlay/src/styles/surfaces/messages.css`、`specs/current/architecture/07-panel.md`）：移除把单文件来源缩成孤立图标的 `compactSingleFile` / `iconOnly` 逻辑，恢复“摘录”按钮文字标签及分隔线样式，并同步更新架构文档。
6. **移除首页硬塞的未配置服务商横幅**（`packages/overlay/src/components/Conversation.tsx`、`packages/overlay/src/styles/surfaces/conversation.css`、`en-US.json`、`zh-CN.json`）：移除 `home-provider-onboarding` 横幅组件、样式与 2 个 i18n 键。

## 验证结果

- `bun run --cwd packages/overlay typecheck`：通过（exit 0）。
- `bun run --cwd packages/overlay check:i18n`：通过（`2 locales, 3649 top-level keys`）。
- `bun run --cwd packages/overlay check:css-tokens`：通过（`10909 references across 2 documents`）。
- `bun run --cwd packages/overlay build`（含 `build:vite` 与 `check:renderer-surface`）：通过（exit 0）。
- `bun run docs:check` 与 `bun run check:architecture-index`：通过。
- **真实 GUI 视觉验收**：在隔离本地服务（`127.0.0.1:53197` / `53198` / `53199`）上通过 Node.js Playwright 可见桌面窗口（`1360×860`）截取并逐张目视复核浅色中文首页、深色英文首页、顶部菜单下拉（英文 `File` 与中文 `视图`）、设置通用页与设置服务商页，确认上述 6 项均已干净恢复，并记录了下一轮聚焦的 5 处视觉美感不足。
