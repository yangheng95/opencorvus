# 输入区精简模式按钮（Work / Code / Mission 回归左下角）、工作模式持久化防跳变与隐藏右下角 Queue 标识方案

> 日期：2026-12-18
> 范围：
> - `packages/overlay/src/components/ChatComposer.tsx`
> - `packages/overlay/src/styles/surfaces/composer.css`
> - `packages/overlay/src/styles/surfaces/queue-dock.css`
> - `packages/overlay/src/services/project-composer-preferences.ts`
> - `packages/overlay/src/main.tsx`
> - `packages/overlay/test/project-composer-preferences.test.ts`

## Recall

- **用户原始要求**：
  - `把work/code/mission还原成小按钮，mission的recommanded标识去掉，放回输入框左下角。然后工作模式要支持缓存记住，防止来回跳。把输入框右下角的queue标识去掉，默认还是排队。`
  - 工作区选择授权：`直接在当前 d:\myhexin-local\opencorvus 工作区修改（保留其他未提交改动）`。
- **验收指标**：
  1. **精简 `Work / Code / Mission` 小按钮并放回输入框左下角**：
     - 将三态模式选择器从输入框上方独立浮条移回输入框左下角工具栏（`.chat-compose-meta-left` / `renderToolbarOptions()` 内，仅在新建请求启动态 `!props.conversationActive` 展示）。
     - 还原为紧凑小按钮分段组，与左下角附件/技能/权限/模型按钮高度和视觉密度一致；移除 `Mission` 的 `Recommended`（`推荐`）徽标、脉冲圆点、呼吸光晕与扫光动画。
     - 窄屏时优雅降级（图标态 / 溢出菜单内可用），不挤压或截断模型与发送按钮。
  2. **工作模式缓存记住，彻底根治来回跳**：
     - 在 `project-composer-preferences.ts` 新增按 `serverUrl` 作用域的同步 `localStorage` 最近工作模式缓存（`opencorvus.overlay.lastComposerIntent.v1:<serverUrl>`），同时保留现有 `settingsStore.projectComposerIntents` 持久化项目级偏好作为单一权威来源（不破坏既有 `@opencorvus-ai/transport-protocol` 契约与既有单测）。
     - 无论在具体项目内还是全局空白启动页（`directory === ""`），用户每次显式切换 `Work / Code / Mission` 均立即同步更新缓存；保存失败时按既有原子回滚语义同步回退。
     - 查找优先级：当前项目显式保存偏好 > 当前服务最近缓存偏好 > `DEFAULT_COMPOSER_INTENT`，消除切换未配置新项目或全局新对话时跳回 `Work` 的问题。
     - 修复 `main.tsx` 中 `onNewChat` / `onCreateGlobalChat` 硬编码传入 `DEFAULT_COMPOSER_INTENT` 的缺陷，改为沿用当前记住的工作模式；冷启动首帧直接以缓存模式初始化，避免首帧闪烁跳变。
  3. **移除输入框右下角 `Queue`（排队）标识，默认保持排队**：
     - 移除 `ChatComposer.tsx` 右下角 `.composer-busy-mode-toggle` 按钮及 `queue-dock.css` 对应死样式。
     - 保持 `store/session-inbox.ts` 默认行为为 `"queue"`（即运行中按 `Enter` 默认排队至 `next_turn`，`Ctrl/Cmd+Enter` 补充至 `next_step`，`QueueDock` 正常展示排队项）。
  4. **验证**：
     - 正向单元测试（`project-composer-preferences.test.ts` 全部既有 + 新增全局缓存/未配置项目继承/回滚测试）、`check:i18n`、`check:css-tokens`、`typecheck`、`build`。
     - 隔离服务 + Node.js Playwright 有头可见浏览器（`headless: false`，`1480×920 @2x`）双语（`en-US` 亮色 + `zh-CN` 暗色）实测与人工逐张看图确认：左下角紧凑小按钮、无 Recommended 徽标、切换 `Code`/`Mission` 后点击「新对话」及整页刷新后均稳定保持、运行中右下角无 `Queue` 标识且默认排队行为正常。
- **硬约束**：
  - 严格遵守 `AGENTS.md`：只改动本任务精确文件，保留主工作区所有其他未提交改动；无双源/无平行回退层；全量设计 Token；禁止 UI 自动化测试；独立范围提交并拉取合并后自动推送。
- **已读资料与全仓搜索结果**：
  - 已读 `3cc83de14` 提交历史、`ChatComposer.tsx`、`composer.css`、`queue-dock.css`、`project-composer-preferences.ts`、`persisted-overlay-settings.ts`、`overlay-settings-storage.ts`、`store/settings.ts`、`store/session-inbox.ts`、`main.tsx`、`packages/transport-protocol/src/index.ts`、`project-composer-preferences.test.ts`。

---

## 一、实施方案

1. **`ChatComposer.tsx` + `composer.css` + `queue-dock.css`**：
   - 将 `composer-launch-modes` 移入 `renderToolbarOptions()` 最左侧（`!props.conversationActive` 时展示），改为紧凑小按钮样式（高度与底部工具栏对齐、无 `Recommended` 徽标与闪烁动画，窄宽 `icons` 模式自动隐藏文字标签仅保留图标 + Tooltip）。
   - 调整 `toolbarLayout()` 宽度阈值以匹配新增的紧凑模式组，保证全宽与窄屏均不拥挤。
   - 删除右下角 `.composer-busy-mode-toggle` 渲染块与 `queue-dock.css` 中对应规则，保留 `busyQueueModeActive()` 与默认 `"queue"` 发送/快捷键逻辑。
2. **`project-composer-preferences.ts` + `main.tsx`**：
   - 在 `project-composer-preferences.ts` 增加同步 `localStorage` 缓存与响应式信号，使 `rememberProjectComposerIntent` 支持空目录全局记住并在 `projectComposerIntent` 中作为无项目专属配置时的回落值，失败回滚同步恢复缓存。
   - 在 `main.tsx` 中首帧从缓存初始化 `composerIntent`，将 `onNewChat` / `onCreateGlobalChat` 改为沿用记住的工作模式，同步 `createEffect` 仅在无活跃会话时按最新记忆对齐且避免无意义重复写入。
3. **单元测试**：
   - 扩充 `packages/overlay/test/project-composer-preferences.test.ts`，覆盖空目录全局缓存、未配置新项目继承、显式项目偏好优先以及持久化失败回滚。

---

## 二、验证结果

### 1. 单元测试、静态检查与构建

- `bun run --cwd packages/overlay test:unit test/project-composer-preferences.test.ts test/session-inbox-state.test.ts test/global-composer-project.test.ts test/composer-draft.test.ts test/settings-save-transaction.test.ts`：**55 pass, 0 fail**（`project-composer-preferences.test.ts` 6/6、`session-inbox-state.test.ts` 5/5、`global-composer-project.test.ts` 10/10、`composer-draft.test.ts` 22/22、`settings-save-transaction.test.ts` 12/12）。
- `bun run --cwd packages/overlay check:i18n`：通过（`2 locales, 4405 top-level keys`）。
- `bun run --cwd packages/overlay check:css-tokens`：本任务改动的 `composer.css` 与 `queue-dock.css` **0 错误**（输出中的 18 条未解析 Token 报错均来自工作区其他并行会话未提交的 `conversation.css` / `inspector.css` / `workspace.css` / `floating-status-hud.css`）。
- `bun run --cwd packages/overlay typecheck`：本任务全部改动文件 **0 错误**（输出中的 2 条类型错误均来自工作区其他并行会话未提交的 `WorkspaceSearchPanel.tsx:327,365`）。
- `bun run --cwd packages/overlay build`（Vite 构建 + `check:renderer-surface`）：通过。

### 2. 真实可见桌面浏览器视觉与交互验收

- 启动隔离 OpenCorvus 服务（`http://127.0.0.1:48181/ui/`），通过 Node.js Playwright 有头可见浏览器（`headless: false`，`1480×920 @2x`）执行实测，全程 **0 console errors、0 page errors**，并人工逐张复核 4 张真实页面截图：
  1. **英文亮色（`en-US` Light）默认启动页**：`[Work | Code | Mission]` 稳定位于输入框左下角 `.chat-compose-meta-left`（紧跟 `+` 按钮之后），实测高度 `26px` 与 `Skills & squads`（`26px`）完全对齐；`Mission` 无 `Recommended` 徽标、无脉冲圆点与扫光动画；右下角无 `Queue` 标识（`queueToggleCount === 0`）。
  2. **模式切换与缓存防跳变**：切换为 `Code` 后，点击左侧「New chat」仍保持 `Code`（`modeAfterNewChat === "code"`），整页刷新后首帧直接恢复为 `Code`（`modeAfterReloadCode === "code"`）；再切换为 `Mission` 并切换至 `zh-CN` 暗色主题整页刷新，首帧直接恢复为 `多步任务`（`modeAfterReloadMissionZh === "mission"`），未跳回 `通用`（`Work`）。
  3. **中文暗色（`zh-CN` Dark）**：`[通用 | 编程 | 多步任务]`、`技能与专家团`、`完全访问`、`默认模型` 单行排布紧凑清晰，无 `推荐` 标识、无右下角 `排队` 标识，对比度与间距均衡。
